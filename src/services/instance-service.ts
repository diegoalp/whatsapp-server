import { newId, parseJson, query, toInt } from '../db';
import { AppError } from '../middleware/error';
import { DEFAULT_WEBHOOK_EVENTS, InstanceIntegration, InstanceRecord } from '../types';
import {
  evolutionClient,
  EvolutionInstanceSummary,
  extractPhoneFromJid,
  normalizeEvolutionInstanceStatus,
} from './evolution';
import { logger } from '../utils/logger';

export interface InstanceWithApp extends InstanceRecord {
  app_name?: string | null;
  app_slug?: string | null;
  app_webhook_url?: string | null;
}

export function formatInstance(row: InstanceWithApp) {
  return {
    id: row.id,
    name: row.name,
    displayName: row.display_name,
    integration: (row.integration || 'WHATSAPP-BAILEYS') as InstanceIntegration,
    businessId: row.business_id ?? null,
    appId: row.app_id,
    appName: row.app_name ?? null,
    appSlug: row.app_slug ?? null,
    status: row.status,
    phoneNumber: row.phone_number,
    profileName: row.profile_name,
    webhookUrl: row.webhook_url,
    effectiveWebhookUrl: row.webhook_url || row.app_webhook_url || null,
    webhookEvents: row.webhook_events ? parseJson<string[] | null>(row.webhook_events, null) : null,
    metadata: parseJson<Record<string, unknown>>(row.metadata, {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function syncInstancesWithEvolution(rows: InstanceWithApp[]): Promise<InstanceWithApp[]> {
  if (rows.length === 0) return rows;

  let remoteList: EvolutionInstanceSummary[] = [];
  try {
    remoteList = await evolutionClient.fetchInstances();
  } catch (err) {
    logger.debug('Não foi possível sincronizar lista com Evolution API', {
      error: err instanceof Error ? err.message : String(err),
    });
    return rows;
  }

  const remoteMap = new Map<string, EvolutionInstanceSummary>();
  for (const item of remoteList) {
    const key = item.name || item.instanceName;
    if (key) remoteMap.set(key, item);
  }

  const updated: InstanceWithApp[] = [];
  for (const row of rows) {
    const remote = remoteMap.get(row.name);
    if (!remote) {
      updated.push(row);
      continue;
    }

    const status = normalizeEvolutionInstanceStatus(remote);
    const phone = extractPhoneFromJid(remote.ownerJid || remote.owner) || row.phone_number;
    const profileName = remote.profileName || row.profile_name;

    if (status !== row.status || phone !== row.phone_number || profileName !== row.profile_name) {
      query(
        `UPDATE gw_instances
         SET status = $1, phone_number = $2, profile_name = $3, updated_at = NOW()
         WHERE id = $4`,
        [status, phone, profileName, row.id],
      ).catch(() => undefined);
    }

    updated.push({
      ...row,
      status,
      phone_number: phone,
      profile_name: profileName,
    });
  }

  return updated;
}

export async function createManagedInstance(input: {
  name: string;
  displayName?: string;
  appId: string | null;
  integration?: InstanceIntegration;
  qrcode?: boolean;
  number?: string;
  token?: string;
  businessId?: string;
  webhookUrl?: string | null;
  webhookEvents?: string[];
  metadata?: Record<string, unknown>;
  maxInstances?: number;
}) {
  const integration: InstanceIntegration = input.integration || 'WHATSAPP-BAILEYS';
  const isBusiness = integration === 'WHATSAPP-BUSINESS';

  // Check uniqueness
  const existing = await query('SELECT id FROM gw_instances WHERE name = $1 LIMIT 1', [input.name]);
  if (existing.rows.length > 0) {
    throw new AppError(409, `Já existe uma instância com o nome "${input.name}"`, 'INSTANCE_EXISTS');
  }

  // Check app quota when bound to an application
  if (input.appId && input.maxInstances !== undefined) {
    const countRes = await query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM gw_instances WHERE app_id = $1',
      [input.appId],
    );
    const currentCount = toInt(countRes.rows[0]?.count, 0);
    if (currentCount >= input.maxInstances) {
      throw new AppError(
        403,
        `Limite máximo de instâncias atingido para esta aplicação (${input.maxInstances})`,
        'INSTANCE_LIMIT_REACHED',
      );
    }
  }

  const evoResponse = await evolutionClient.createInstance({
    instanceName: input.name,
    integration,
    qrcode: isBusiness ? false : input.qrcode ?? true,
    number: input.number,
    token: input.token,
    businessId: input.businessId,
  });

  // Ensure webhook is explicitly configured (compatibility across Evolution v2 minor versions)
  evolutionClient.setInternalWebhook(input.name).catch((err) => {
    logger.warn('Aviso ao confirmar webhook interno na Evolution', {
      instance: input.name,
      error: err instanceof Error ? err.message : String(err),
    });
  });

  const evolutionInstanceId = evoResponse.instance?.instanceId ?? null;
  const evolutionToken = isBusiness
    ? null
    : typeof evoResponse.hash === 'string'
      ? evoResponse.hash
      : evoResponse.hash?.apikey ?? null;
  const initialStatus = isBusiness
    ? 'open'
    : evoResponse.instance?.state || evoResponse.instance?.status || 'connecting';
  const normalizedStatus =
    initialStatus === 'open' ? 'open' : initialStatus === 'connecting' ? 'connecting' : 'close';

  const id = newId();
  await query(
    `INSERT INTO gw_instances
      (id, app_id, name, display_name, integration, business_id, evolution_instance_id, evolution_token, status, phone_number, webhook_url, webhook_events, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
    [
      id,
      input.appId,
      input.name,
      input.displayName || input.name,
      integration,
      isBusiness ? input.businessId ?? null : null,
      evolutionInstanceId,
      evolutionToken,
      normalizedStatus,
      isBusiness ? input.number ?? null : null,
      input.webhookUrl ?? null,
      input.webhookEvents ? JSON.stringify(input.webhookEvents) : null,
      JSON.stringify(input.metadata ?? {}),
    ],
  );

  const createdRow = await query<InstanceWithApp>(
    `SELECT i.*, a.name AS app_name, a.slug AS app_slug, a.webhook_url AS app_webhook_url
     FROM gw_instances i
     LEFT JOIN gw_apps a ON a.id = i.app_id
     WHERE i.id = $1 LIMIT 1`,
    [id],
  );

  return {
    instance: formatInstance(createdRow.rows[0]),
    qrcode: evoResponse.qrcode ?? null,
  };
}

export async function getInstanceOrThrow(name: string, appId?: string): Promise<InstanceWithApp> {
  const params: unknown[] = [name];
  let sql = `
    SELECT i.*, a.name AS app_name, a.slug AS app_slug, a.webhook_url AS app_webhook_url
    FROM gw_instances i
    LEFT JOIN gw_apps a ON a.id = i.app_id
    WHERE i.name = $1
  `;
  if (appId) {
    params.push(appId);
    sql += ` AND i.app_id = $2`;
  }
  sql += ` LIMIT 1`;

  const result = await query<InstanceWithApp>(sql, params);
  const row = result.rows[0];
  if (!row) {
    throw new AppError(404, `Instância "${name}" não encontrada`, 'INSTANCE_NOT_FOUND');
  }
  return row;
}

export async function deleteManagedInstance(row: InstanceWithApp): Promise<void> {
  try {
    await evolutionClient.logoutInstance(row.name).catch(() => undefined);
    await evolutionClient.deleteInstance(row.name);
  } catch (err) {
    // If Evolution says 404, proceed removing stale local record
    if (!(err instanceof AppError && err.statusCode === 404)) {
      logger.warn('Erro ao remover instância na Evolution, removendo registro local mesmo assim', {
        instance: row.name,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  await query('DELETE FROM gw_instances WHERE id = $1', [row.id]);
}

export async function logMessageSend(input: {
  appId: string | null;
  instanceName: string;
  recipient: string;
  messageType: 'text' | 'media' | 'audio' | 'template';
  status: 'sent' | 'failed';
  externalId?: string | null;
  errorMessage?: string | null;
}): Promise<void> {
  await query(
    `INSERT INTO gw_message_logs (id, app_id, instance_name, recipient, message_type, status, external_id, error_message)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      newId(),
      input.appId,
      input.instanceName,
      input.recipient,
      input.messageType,
      input.status,
      input.externalId ?? null,
      input.errorMessage ?? null,
    ],
  ).catch(() => undefined);
}

export function extractExternalMessageId(result: unknown): string | null {
  if (!result || typeof result !== 'object') return null;
  const record = result as Record<string, unknown>;
  const key = record.key as Record<string, unknown> | undefined;
  return typeof key?.id === 'string' ? key.id : null;
}

export { DEFAULT_WEBHOOK_EVENTS };
