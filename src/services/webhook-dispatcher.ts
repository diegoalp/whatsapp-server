import { config } from '../config';
import { newId, parseJson, query, toBool } from '../db';
import { signWebhookPayload } from '../utils/crypto';
import { logger } from '../utils/logger';

export function normalizeEventName(eventName: string): string {
  return eventName.trim().toUpperCase().replace(/[.-]/g, '_');
}

interface DeliveryInput {
  appId: string | null;
  appSlug: string | null;
  instanceName: string | null;
  event: string;
  targetUrl: string;
  secret: string;
  payload: unknown;
}

export async function deliverWebhook(input: DeliveryInput): Promise<{
  success: boolean;
  statusCode: number | null;
  errorMessage: string | null;
  durationMs: number;
}> {
  const startedAt = Date.now();
  const body = JSON.stringify(input.payload);
  const signature = signWebhookPayload(input.secret, body);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), config.webhookTimeoutMs);

  let statusCode: number | null = null;
  let success = false;
  let errorMessage: string | null = null;

  try {
    const response = await fetch(input.targetUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'WhatsApp-Gateway-Webhook/1.0',
        'X-Webhook-Event': input.event,
        'X-Webhook-Signature': signature,
        'X-Webhook-Timestamp': new Date().toISOString(),
        ...(input.instanceName ? { 'X-Webhook-Instance': input.instanceName } : {}),
        ...(input.appSlug ? { 'X-Webhook-App': input.appSlug } : {}),
      },
      body,
      signal: controller.signal,
    });

    statusCode = response.status;
    success = response.ok;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      errorMessage = `HTTP ${response.status}${text ? `: ${text.slice(0, 200)}` : ''}`;
    }
  } catch (err) {
    const isAbort = err instanceof Error && err.name === 'AbortError';
    errorMessage = isAbort
      ? `Timeout após ${config.webhookTimeoutMs}ms`
      : err instanceof Error
        ? err.message
        : String(err);
  } finally {
    clearTimeout(timeout);
  }

  const durationMs = Date.now() - startedAt;

  await query(
    `INSERT INTO gw_webhook_logs
      (id, app_id, instance_name, event, target_url, status_code, success, error_message, payload, duration_ms)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
    [
      newId(),
      input.appId,
      input.instanceName,
      input.event,
      input.targetUrl,
      statusCode,
      success,
      errorMessage,
      JSON.stringify(input.payload),
      durationMs,
    ],
  ).catch((err) => {
    logger.error('Erro ao salvar log de webhook', { error: err instanceof Error ? err.message : String(err) });
  });

  return { success, statusCode, errorMessage, durationMs };
}

export async function handleIncomingEvolutionWebhook(rawBody: Record<string, unknown>): Promise<void> {
  const rawEvent = String(rawBody.event || 'UNKNOWN');
  const event = normalizeEventName(rawEvent);
  const instanceName = typeof rawBody.instance === 'string' ? rawBody.instance : null;
  const data = (rawBody.data && typeof rawBody.data === 'object' ? rawBody.data : {}) as Record<
    string,
    unknown
  >;

  if (!instanceName) {
    logger.debug('Webhook da Evolution recebido sem nome de instância', { event });
    return;
  }

  // Sync instance status directly from CONNECTION_UPDATE
  if (event === 'CONNECTION_UPDATE') {
    const state = typeof data.state === 'string' ? data.state.toLowerCase() : null;
    if (state) {
      const normalizedState =
        state === 'open' || state === 'connected' ? 'open' : state === 'connecting' ? 'connecting' : 'close';
      const wuid = typeof data.wuid === 'string' ? data.wuid.split('@')[0].replace(/[^\d]/g, '') : null;

      await query(
        `UPDATE gw_instances
         SET status = $1,
             phone_number = COALESCE($2, phone_number),
             updated_at = NOW()
         WHERE name = $3`,
        [normalizedState, wuid, instanceName],
      ).catch(() => undefined);
    }
  }

  const lookup = await query<{
    instance_id: string;
    instance_webhook_url: string | null;
    instance_webhook_events: string[] | null;
    app_id: string | null;
    app_slug: string | null;
    app_webhook_url: string | null;
    app_webhook_events: string[] | null;
    webhook_secret: string | null;
    app_active: boolean | null;
  }>(
    `SELECT
       i.id AS instance_id,
       i.webhook_url AS instance_webhook_url,
       i.webhook_events AS instance_webhook_events,
       a.id AS app_id,
       a.slug AS app_slug,
       a.webhook_url AS app_webhook_url,
       a.webhook_events AS app_webhook_events,
       a.webhook_secret,
       a.is_active AS app_active
     FROM gw_instances i
     LEFT JOIN gw_apps a ON a.id = i.app_id
     WHERE i.name = $1
     LIMIT 1`,
    [instanceName],
  );

  const row = lookup.rows[0];
  if (!row) {
    logger.debug('Evento recebido para instância não cadastrada no gateway', { instanceName, event });
    return;
  }

  if (row.app_active !== null && !toBool(row.app_active)) {
    return;
  }

  const targetUrl = row.instance_webhook_url || row.app_webhook_url;
  const subscribedEvents =
    parseJson<string[] | null>(row.instance_webhook_events, null) ||
    parseJson<string[]>(row.app_webhook_events, []);

  if (!targetUrl) {
    return;
  }

  if (subscribedEvents.length > 0 && !subscribedEvents.map(normalizeEventName).includes(event)) {
    return;
  }

  const outboundPayload = {
    event,
    instance: instanceName,
    app: row.app_slug,
    receivedAt: new Date().toISOString(),
    data: rawBody.data ?? rawBody,
  };

  await deliverWebhook({
    appId: row.app_id,
    appSlug: row.app_slug,
    instanceName,
    event,
    targetUrl,
    secret: row.webhook_secret || config.internalWebhookSecret,
    payload: outboundPayload,
  });
}
