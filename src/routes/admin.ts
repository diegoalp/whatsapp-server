import bcrypt from 'bcryptjs';
import { Router } from 'express';
import { z } from 'zod';
import { config } from '../config';
import { checkDatabaseHealth, dbDialect, newId, parseJson, query, startOfToday, toBool, toInt } from '../db';
import { requireAdmin, signAdminToken } from '../middleware/auth';
import { AppError, asyncHandler } from '../middleware/error';
import { evolutionClient } from '../services/evolution';
import {
  createManagedInstance,
  deleteManagedInstance,
  extractExternalMessageId,
  formatInstance,
  getInstanceOrThrow,
  InstanceWithApp,
  logMessageSend,
  syncInstancesWithEvolution,
} from '../services/instance-service';
import { deliverWebhook } from '../services/webhook-dispatcher';
import {
  AdminRecord,
  ALL_SCOPES,
  AppRecord,
  DEFAULT_WEBHOOK_EVENTS,
  EVOLUTION_EVENTS,
  WebhookLogRecord,
} from '../types';
import { generateApiKey, generateWebhookSecret, slugify } from '../utils/crypto';
import {
  createApiKeySchema,
  createAppSchema,
  createInstanceSchema,
  sendMediaSchema,
  sendTemplateSchema,
  sendTextSchema,
  updateAppSchema,
  updateInstanceSchema,
} from '../utils/validation';

export const adminRouter = Router();

const loginSchema = z.object({
  email: z.string().trim().email('E-mail inválido'),
  password: z.string().min(1, 'Informe a senha'),
});

const changePasswordSchema = z.object({
  currentPassword: z.string().min(1),
  newPassword: z.string().min(8, 'A nova senha deve ter pelo menos 8 caracteres').max(128),
});

// ---- Auth (public login) ----
adminRouter.post(
  '/auth/login',
  asyncHandler(async (req, res) => {
    const { email, password } = loginSchema.parse(req.body);
    const result = await query<AdminRecord>(
      'SELECT * FROM gw_admins WHERE LOWER(email) = LOWER($1) LIMIT 1',
      [email],
    );
    const admin = result.rows[0];
    if (!admin) {
      throw new AppError(401, 'E-mail ou senha inválidos', 'INVALID_CREDENTIALS');
    }
    const valid = await bcrypt.compare(password, admin.password_hash);
    if (!valid) {
      throw new AppError(401, 'E-mail ou senha inválidos', 'INVALID_CREDENTIALS');
    }

    const token = signAdminToken({ id: admin.id, email: admin.email, name: admin.name });
    res.json({
      token,
      admin: {
        id: admin.id,
        name: admin.name,
        email: admin.email,
      },
    });
  }),
);

// ---- Protected admin routes ----
adminRouter.use(requireAdmin);

adminRouter.get('/auth/me', (req, res) => {
  res.json({
    admin: req.admin,
    meta: {
      appName: config.appName,
      appDomain: config.appDomain,
      appPublicUrl: config.appPublicUrl,
      databaseDialect: dbDialect,
      metaWebhookUrl: `${config.appPublicUrl}/webhook/meta`,
      metaVerifyToken: config.metaWebhookVerifyToken || null,
      availableEvents: EVOLUTION_EVENTS,
      availableScopes: ALL_SCOPES,
    },
  });
});

adminRouter.post(
  '/auth/change-password',
  asyncHandler(async (req, res) => {
    const { currentPassword, newPassword } = changePasswordSchema.parse(req.body);
    const result = await query<AdminRecord>('SELECT * FROM gw_admins WHERE id = $1 LIMIT 1', [
      req.admin!.id,
    ]);
    const admin = result.rows[0];
    if (!admin) {
      throw new AppError(404, 'Administrador não encontrado', 'ADMIN_NOT_FOUND');
    }

    const matches = await bcrypt.compare(currentPassword, admin.password_hash);
    if (!matches) {
      throw new AppError(400, 'Senha atual incorreta', 'INVALID_CURRENT_PASSWORD');
    }

    const hash = await bcrypt.hash(newPassword, 12);
    await query('UPDATE gw_admins SET password_hash = $1, updated_at = NOW() WHERE id = $2', [
      hash,
      admin.id,
    ]);

    res.json({ success: true, message: 'Senha alterada com sucesso' });
  }),
);

// ---- Overview ----
adminRouter.get(
  '/overview',
  asyncHandler(async (_req, res) => {
    const todayStart = startOfToday();
    const [dbOk, evolution, appsStats, instancesRes, messagesStats, webhooksStats] = await Promise.all([
      checkDatabaseHealth(),
      evolutionClient.checkHealth(),
      query<{ total: string | number; active: string | number }>(
        `SELECT COUNT(*) AS total, COALESCE(SUM(CASE WHEN is_active THEN 1 ELSE 0 END), 0) AS active FROM gw_apps`,
      ),
      query<InstanceWithApp>(
        `SELECT i.*, a.name AS app_name, a.slug AS app_slug, a.webhook_url AS app_webhook_url
         FROM gw_instances i
         LEFT JOIN gw_apps a ON a.id = i.app_id`,
      ),
      query<{ today_total: string | number; today_failed: string | number }>(
        `SELECT
           COUNT(*) AS today_total,
           COALESCE(SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END), 0) AS today_failed
         FROM gw_message_logs
         WHERE created_at >= $1`,
        [todayStart],
      ),
      query<{ today_total: string | number; today_success: string | number }>(
        `SELECT
           COUNT(*) AS today_total,
           COALESCE(SUM(CASE WHEN success THEN 1 ELSE 0 END), 0) AS today_success
         FROM gw_webhook_logs
         WHERE created_at >= $1`,
        [todayStart],
      ),
    ]);

    const synced = await syncInstancesWithEvolution(instancesRes.rows);
    const connected = synced.filter((i) => i.status === 'open').length;
    const connecting = synced.filter((i) => i.status === 'connecting').length;

    const whTotal = toInt(webhooksStats.rows[0]?.today_total, 0);
    const whSuccess = toInt(webhooksStats.rows[0]?.today_success, 0);

    res.json({
      health: {
        database: dbOk,
        databaseDialect: dbDialect,
        evolution: evolution.online,
        evolutionVersion: evolution.version || null,
      },
      stats: {
        appsTotal: toInt(appsStats.rows[0]?.total, 0),
        appsActive: toInt(appsStats.rows[0]?.active, 0),
        instancesTotal: synced.length,
        instancesConnected: connected,
        instancesConnecting: connecting,
        instancesOffline: Math.max(synced.length - connected - connecting, 0),
        messagesToday: toInt(messagesStats.rows[0]?.today_total, 0),
        messagesFailedToday: toInt(messagesStats.rows[0]?.today_failed, 0),
        webhooksToday: whTotal,
        webhooksSuccessRate: whTotal > 0 ? Math.round((whSuccess / whTotal) * 100) : 100,
      },
      recentInstances: synced.slice(0, 6).map(formatInstance),
    });
  }),
);

// ---- Apps ----
adminRouter.get(
  '/apps',
  asyncHandler(async (_req, res) => {
    const result = await query<
      AppRecord & { instances_count: string | number; active_keys_count: string | number }
    >(
      `SELECT
         a.*,
         (SELECT COUNT(*) FROM gw_instances i WHERE i.app_id = a.id) AS instances_count,
         (SELECT COUNT(*) FROM gw_api_keys k WHERE k.app_id = a.id AND k.is_active) AS active_keys_count
       FROM gw_apps a
       ORDER BY a.created_at DESC`,
    );

    res.json({
      data: result.rows.map((row) => ({
        id: row.id,
        name: row.name,
        slug: row.slug,
        description: row.description,
        webhookUrl: row.webhook_url,
        webhookSecret: row.webhook_secret,
        webhookEvents: parseJson<string[]>(row.webhook_events, DEFAULT_WEBHOOK_EVENTS),
        maxInstances: row.max_instances,
        isActive: toBool(row.is_active),
        instancesCount: toInt(row.instances_count, 0),
        activeKeysCount: toInt(row.active_keys_count, 0),
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  }),
);

adminRouter.post(
  '/apps',
  asyncHandler(async (req, res) => {
    const payload = createAppSchema.parse(req.body);
    const slug = payload.slug || slugify(payload.name);
    if (!slug) {
      throw new AppError(400, 'Não foi possível gerar um slug válido para esta aplicação', 'INVALID_SLUG');
    }

    const webhookSecret = generateWebhookSecret();
    const events = payload.webhookEvents || DEFAULT_WEBHOOK_EVENTS;

    const appId = newId();
    await query(
      `INSERT INTO gw_apps (id, name, slug, description, webhook_url, webhook_secret, webhook_events, max_instances, is_active)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        appId,
        payload.name,
        slug,
        payload.description ?? null,
        payload.webhookUrl ?? null,
        webhookSecret,
        JSON.stringify(events),
        payload.maxInstances,
        payload.isActive,
      ],
    );

    const appRes = await query<AppRecord>('SELECT * FROM gw_apps WHERE id = $1 LIMIT 1', [appId]);
    const app = appRes.rows[0];

    // Generate an initial default API key so the user can integrate immediately
    const { rawKey, keyPrefix, keyHash } = generateApiKey();
    const keyId = newId();
    await query(
      `INSERT INTO gw_api_keys (id, app_id, name, key_prefix, key_hash, scopes)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [keyId, app.id, 'Chave Principal', keyPrefix, keyHash, JSON.stringify(ALL_SCOPES)],
    );
    const keyRes = await query<Record<string, unknown>>(
      `SELECT id, name, key_prefix, scopes, is_active, last_used_at, created_at FROM gw_api_keys WHERE id = $1 LIMIT 1`,
      [keyId],
    );
    const keyRow = keyRes.rows[0];

    res.status(201).json({
      app: {
        id: app.id,
        name: app.name,
        slug: app.slug,
        description: app.description,
        webhookUrl: app.webhook_url,
        webhookSecret: app.webhook_secret,
        webhookEvents: parseJson<string[]>(app.webhook_events, DEFAULT_WEBHOOK_EVENTS),
        maxInstances: app.max_instances,
        isActive: toBool(app.is_active),
        createdAt: app.created_at,
      },
      initialApiKey: {
        ...keyRow,
        scopes: parseJson<string[]>(keyRow.scopes, ALL_SCOPES),
        is_active: toBool(keyRow.is_active),
        apiKey: rawKey,
      },
    });
  }),
);

adminRouter.get(
  '/apps/:id',
  asyncHandler(async (req, res) => {
    const appRes = await query<AppRecord>('SELECT * FROM gw_apps WHERE id = $1 LIMIT 1', [req.params.id]);
    const app = appRes.rows[0];
    if (!app) {
      throw new AppError(404, 'Aplicação não encontrada', 'APP_NOT_FOUND');
    }

    const [keysRes, instancesRes] = await Promise.all([
      query<Record<string, unknown>>(
        `SELECT id, name, key_prefix, scopes, is_active, last_used_at, created_at
         FROM gw_api_keys
         WHERE app_id = $1
         ORDER BY created_at DESC`,
        [app.id],
      ),
      query<InstanceWithApp>(
        `SELECT i.*, a.name AS app_name, a.slug AS app_slug, a.webhook_url AS app_webhook_url
         FROM gw_instances i
         LEFT JOIN gw_apps a ON a.id = i.app_id
         WHERE i.app_id = $1
         ORDER BY i.created_at DESC`,
        [app.id],
      ),
    ]);

    res.json({
      app: {
        id: app.id,
        name: app.name,
        slug: app.slug,
        description: app.description,
        webhookUrl: app.webhook_url,
        webhookSecret: app.webhook_secret,
        webhookEvents: parseJson<string[]>(app.webhook_events, DEFAULT_WEBHOOK_EVENTS),
        maxInstances: app.max_instances,
        isActive: toBool(app.is_active),
        createdAt: app.created_at,
        updatedAt: app.updated_at,
      },
      keys: keysRes.rows.map((k) => ({
        ...k,
        scopes: parseJson<string[]>(k.scopes, []),
        is_active: toBool(k.is_active),
      })),
      instances: instancesRes.rows.map(formatInstance),
    });
  }),
);

adminRouter.patch(
  '/apps/:id',
  asyncHandler(async (req, res) => {
    const payload = updateAppSchema.parse(req.body);
    const existingRes = await query<AppRecord>('SELECT * FROM gw_apps WHERE id = $1 LIMIT 1', [req.params.id]);
    const existing = existingRes.rows[0];
    if (!existing) {
      throw new AppError(404, 'Aplicação não encontrada', 'APP_NOT_FOUND');
    }

    const nextName = payload.name ?? existing.name;
    const nextDescription = payload.description !== undefined ? payload.description : existing.description;
    const nextWebhookUrl = payload.webhookUrl !== undefined ? payload.webhookUrl : existing.webhook_url;
    const nextWebhookEvents = JSON.stringify(
      payload.webhookEvents ?? parseJson<string[]>(existing.webhook_events, DEFAULT_WEBHOOK_EVENTS),
    );
    const nextMaxInstances = payload.maxInstances ?? existing.max_instances;
    const nextIsActive = payload.isActive !== undefined ? payload.isActive : toBool(existing.is_active);

    await query(
      `UPDATE gw_apps
       SET name = $1,
           description = $2,
           webhook_url = $3,
           webhook_events = $4,
           max_instances = $5,
           is_active = $6,
           updated_at = NOW()
       WHERE id = $7`,
      [nextName, nextDescription, nextWebhookUrl, nextWebhookEvents, nextMaxInstances, nextIsActive, req.params.id],
    );

    const updatedRes = await query<AppRecord>('SELECT * FROM gw_apps WHERE id = $1 LIMIT 1', [req.params.id]);
    const app = updatedRes.rows[0];

    res.json({
      app: {
        id: app.id,
        name: app.name,
        slug: app.slug,
        description: app.description,
        webhookUrl: app.webhook_url,
        webhookSecret: app.webhook_secret,
        webhookEvents: parseJson<string[]>(app.webhook_events, DEFAULT_WEBHOOK_EVENTS),
        maxInstances: app.max_instances,
        isActive: toBool(app.is_active),
        createdAt: app.created_at,
        updatedAt: app.updated_at,
      },
    });
  }),
);

adminRouter.delete(
  '/apps/:id',
  asyncHandler(async (req, res) => {
    const instancesRes = await query<InstanceWithApp>(
      'SELECT * FROM gw_instances WHERE app_id = $1',
      [req.params.id],
    );
    for (const inst of instancesRes.rows) {
      await deleteManagedInstance(inst);
    }

    const del = await query('DELETE FROM gw_apps WHERE id = $1', [req.params.id]);
    if (del.rowCount === 0) {
      throw new AppError(404, 'Aplicação não encontrada', 'APP_NOT_FOUND');
    }
    res.json({ deleted: true });
  }),
);

adminRouter.post(
  '/apps/:id/keys',
  asyncHandler(async (req, res) => {
    const payload = createApiKeySchema.parse(req.body);
    const appCheck = await query('SELECT id FROM gw_apps WHERE id = $1 LIMIT 1', [req.params.id]);
    if (appCheck.rows.length === 0) {
      throw new AppError(404, 'Aplicação não encontrada', 'APP_NOT_FOUND');
    }

    const { rawKey, keyPrefix, keyHash } = generateApiKey();
    const scopes = payload.scopes || ALL_SCOPES;
    const keyId = newId();

    await query(
      `INSERT INTO gw_api_keys (id, app_id, name, key_prefix, key_hash, scopes)
       VALUES ($1, $2, $3, $4, $5, $6)`,
      [keyId, req.params.id, payload.name, keyPrefix, keyHash, JSON.stringify(scopes)],
    );

    const inserted = await query<Record<string, unknown>>(
      `SELECT id, name, key_prefix, scopes, is_active, last_used_at, created_at FROM gw_api_keys WHERE id = $1 LIMIT 1`,
      [keyId],
    );
    const keyRow = inserted.rows[0];

    res.status(201).json({
      ...keyRow,
      scopes: parseJson<string[]>(keyRow.scopes, []),
      is_active: toBool(keyRow.is_active),
      apiKey: rawKey,
    });
  }),
);

adminRouter.delete(
  '/apps/:id/keys/:keyId',
  asyncHandler(async (req, res) => {
    const updated = await query(
      `UPDATE gw_api_keys SET is_active = FALSE WHERE id = $1 AND app_id = $2`,
      [req.params.keyId, req.params.id],
    );
    if (updated.rowCount === 0) {
      throw new AppError(404, 'Chave de API não encontrada', 'KEY_NOT_FOUND');
    }
    res.json({ revoked: true });
  }),
);

adminRouter.post(
  '/apps/:id/rotate-webhook-secret',
  asyncHandler(async (req, res) => {
    const newSecret = generateWebhookSecret();
    const updated = await query(
      `UPDATE gw_apps SET webhook_secret = $1, updated_at = NOW() WHERE id = $2`,
      [newSecret, req.params.id],
    );
    if (updated.rowCount === 0) {
      throw new AppError(404, 'Aplicação não encontrada', 'APP_NOT_FOUND');
    }
    res.json({ webhookSecret: newSecret });
  }),
);

// ---- Instances ----
adminRouter.get(
  '/instances',
  asyncHandler(async (req, res) => {
    const appId = typeof req.query.appId === 'string' && req.query.appId ? req.query.appId : null;
    const params: unknown[] = [];
    let sql = `
      SELECT i.*, a.name AS app_name, a.slug AS app_slug, a.webhook_url AS app_webhook_url
      FROM gw_instances i
      LEFT JOIN gw_apps a ON a.id = i.app_id
    `;
    if (appId) {
      params.push(appId);
      sql += ` WHERE i.app_id = $1`;
    }
    sql += ` ORDER BY i.created_at DESC`;

    const result = await query<InstanceWithApp>(sql, params);
    const synced = await syncInstancesWithEvolution(result.rows);
    res.json({ data: synced.map(formatInstance) });
  }),
);

adminRouter.post(
  '/instances',
  asyncHandler(async (req, res) => {
    const payload = createInstanceSchema.parse(req.body);
    let maxInstances: number | undefined;

    if (payload.appId) {
      const appRes = await query<AppRecord>('SELECT id, max_instances FROM gw_apps WHERE id = $1 LIMIT 1', [
        payload.appId,
      ]);
      if (!appRes.rows[0]) {
        throw new AppError(404, 'Aplicação selecionada não encontrada', 'APP_NOT_FOUND');
      }
      maxInstances = appRes.rows[0].max_instances;
    }

    const created = await createManagedInstance({
      name: payload.name,
      displayName: payload.displayName,
      appId: payload.appId ?? null,
      integration: payload.integration,
      qrcode: payload.qrcode,
      number: payload.number,
      token: payload.token,
      businessId: payload.businessId,
      webhookUrl: payload.webhookUrl ?? null,
      webhookEvents: payload.webhookEvents,
      metadata: payload.metadata,
      maxInstances,
    });

    res.status(201).json(created);
  }),
);

adminRouter.get(
  '/instances/:name',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const [synced] = await syncInstancesWithEvolution([row]);
    res.json({ data: formatInstance(synced) });
  }),
);

adminRouter.patch(
  '/instances/:name',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const payload = updateInstanceSchema.parse(req.body);

    const nextDisplayName = payload.displayName !== undefined ? payload.displayName : row.display_name;
    const nextAppId = payload.appId !== undefined ? payload.appId : row.app_id;
    const nextWebhookUrl = payload.webhookUrl !== undefined ? payload.webhookUrl : row.webhook_url;
    const nextWebhookEvents =
      payload.webhookEvents !== undefined
        ? payload.webhookEvents
          ? JSON.stringify(payload.webhookEvents)
          : null
        : row.webhook_events
          ? JSON.stringify(parseJson(row.webhook_events, null))
          : null;
    const nextMetadata =
      payload.metadata !== undefined
        ? JSON.stringify(payload.metadata)
        : JSON.stringify(parseJson(row.metadata, {}));

    await query(
      `UPDATE gw_instances
       SET display_name = $1,
           app_id = $2,
           webhook_url = $3,
           webhook_events = $4,
           metadata = $5,
           updated_at = NOW()
       WHERE id = $6`,
      [nextDisplayName, nextAppId, nextWebhookUrl, nextWebhookEvents, nextMetadata, row.id],
    );

    const refreshed = await getInstanceOrThrow(row.name);
    res.json({ data: formatInstance(refreshed) });
  }),
);

adminRouter.get(
  '/instances/:name/connect',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const number = typeof req.query.number === 'string' ? req.query.number.replace(/[^\d]/g, '') : undefined;
    const qr = await evolutionClient.connectInstance(row.name, number || undefined);
    res.json({ instance: row.name, ...qr });
  }),
);

adminRouter.get(
  '/instances/:name/status',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const { state } = await evolutionClient.getConnectionState(row.name);
    const normalized = state === 'open' ? 'open' : state === 'connecting' ? 'connecting' : 'close';
    if (normalized !== row.status) {
      await query('UPDATE gw_instances SET status = $1, updated_at = NOW() WHERE id = $2', [
        normalized,
        row.id,
      ]);
    }
    res.json({ instance: row.name, status: normalized });
  }),
);

adminRouter.post(
  '/instances/:name/restart',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const result = await evolutionClient.restartInstance(row.name);
    res.json({ instance: row.name, restarted: true, result });
  }),
);

adminRouter.post(
  '/instances/:name/logout',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    await evolutionClient.logoutInstance(row.name);
    await query(`UPDATE gw_instances SET status = 'close', updated_at = NOW() WHERE id = $1`, [row.id]);
    res.json({ instance: row.name, status: 'close', loggedOut: true });
  }),
);

adminRouter.delete(
  '/instances/:name',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    await deleteManagedInstance(row);
    res.json({ instance: row.name, deleted: true });
  }),
);

adminRouter.post(
  '/instances/:name/messages/text',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const payload = sendTextSchema.parse(req.body);
    try {
      const result = await evolutionClient.sendText(row.name, payload);
      await logMessageSend({
        appId: row.app_id,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'text',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: row.app_id,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'text',
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }),
);

adminRouter.post(
  '/instances/:name/messages/media',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const payload = sendMediaSchema.parse(req.body);
    try {
      const result = await evolutionClient.sendMedia(row.name, payload);
      await logMessageSend({
        appId: row.app_id,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'media',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: row.app_id,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'media',
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }),
);

adminRouter.post(
  '/instances/:name/messages/template',
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name));
    const payload = sendTemplateSchema.parse(req.body);
    try {
      const result = await evolutionClient.sendTemplate(row.name, payload);
      await logMessageSend({
        appId: row.app_id,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'template',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: row.app_id,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'template',
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }),
);

// ---- Logs ----
adminRouter.get(
  '/logs/webhooks',
  asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '50'), 10) || 50, 1), 200);
    const successFilter = req.query.success;
    const conditions: string[] = [];
    const params: unknown[] = [];

    if (successFilter === 'true' || successFilter === 'false') {
      params.push(successFilter === 'true');
      conditions.push(`l.success = $${params.length}`);
    }
    if (typeof req.query.appId === 'string' && req.query.appId) {
      params.push(req.query.appId);
      conditions.push(`l.app_id = $${params.length}`);
    }

    params.push(limit);
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const result = await query<Record<string, unknown>>(
      `SELECT l.*, a.name AS app_name
       FROM gw_webhook_logs l
       LEFT JOIN gw_apps a ON a.id = l.app_id
       ${where}
       ORDER BY l.created_at DESC
       LIMIT $${params.length}`,
      params,
    );

    res.json({
      data: result.rows.map((r) => ({
        ...r,
        success: toBool(r.success),
        payload: parseJson(r.payload, null),
      })),
    });
  }),
);

adminRouter.post(
  '/logs/webhooks/:id/retry',
  asyncHandler(async (req, res) => {
    const logRes = await query<WebhookLogRecord & { app_slug: string | null; webhook_secret: string | null }>(
      `SELECT l.*, a.slug AS app_slug, a.webhook_secret
       FROM gw_webhook_logs l
       LEFT JOIN gw_apps a ON a.id = l.app_id
       WHERE l.id = $1
       LIMIT 1`,
      [req.params.id],
    );
    const logRow = logRes.rows[0];
    if (!logRow || !logRow.target_url) {
      throw new AppError(404, 'Log de webhook não encontrado ou sem URL de destino', 'LOG_NOT_FOUND');
    }

    const result = await deliverWebhook({
      appId: logRow.app_id,
      appSlug: logRow.app_slug,
      instanceName: logRow.instance_name,
      event: logRow.event,
      targetUrl: logRow.target_url,
      secret: logRow.webhook_secret || config.internalWebhookSecret,
      payload: parseJson(logRow.payload, {}),
    });

    res.json({ retried: true, ...result });
  }),
);

adminRouter.get(
  '/logs/messages',
  asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '50'), 10) || 50, 1), 200);
    const result = await query(
      `SELECT m.*, a.name AS app_name
       FROM gw_message_logs m
       LEFT JOIN gw_apps a ON a.id = m.app_id
       ORDER BY m.created_at DESC
       LIMIT $1`,
      [limit],
    );
    res.json({ data: result.rows });
  }),
);
