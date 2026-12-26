import { Router } from 'express';
import { config } from '../config';
import { parseJson, query, toBool, toInt } from '../db';
import { requireApiKey, requireScope } from '../middleware/auth';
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
import { buildOpenApiSpec } from '../services/openapi';
import {
  checkNumbersSchema,
  createInstanceSchema,
  sendAudioSchema,
  sendMediaSchema,
  sendTemplateSchema,
  sendTextSchema,
  setWebhookSchema,
  updateInstanceSchema,
} from '../utils/validation';

export const v1Router = Router();

// Public OpenAPI specification (no API key required)
v1Router.get('/openapi.json', (_req, res) => {
  res.json(buildOpenApiSpec());
});

// All integration routes below require a valid application API Key
v1Router.use(requireApiKey);

v1Router.get(
  '/me',
  asyncHandler(async (req, res) => {
    const integration = req.integration!;
    const countRes = await query<{ count: string | number }>(
      'SELECT COUNT(*) AS count FROM gw_instances WHERE app_id = $1',
      [integration.appId],
    );
    res.json({
      app: {
        id: integration.appId,
        name: integration.appName,
        slug: integration.appSlug,
        maxInstances: integration.maxInstances,
        currentInstances: toInt(countRes.rows[0]?.count, 0),
        webhookUrl: integration.webhookUrl,
        webhookEvents: integration.webhookEvents,
      },
      apiKey: {
        prefix: integration.keyPrefix,
        scopes: integration.scopes,
      },
      gateway: {
        publicUrl: config.appPublicUrl,
      },
    });
  }),
);

v1Router.get(
  '/instances',
  requireScope('instances:read'),
  asyncHandler(async (req, res) => {
    const result = await query<InstanceWithApp>(
      `SELECT i.*, a.name AS app_name, a.slug AS app_slug, a.webhook_url AS app_webhook_url
       FROM gw_instances i
       LEFT JOIN gw_apps a ON a.id = i.app_id
       WHERE i.app_id = $1
       ORDER BY i.created_at DESC`,
      [req.integration!.appId],
    );
    const synced = await syncInstancesWithEvolution(result.rows);
    res.json({
      data: synced.map(formatInstance),
      total: synced.length,
    });
  }),
);

v1Router.post(
  '/instances',
  requireScope('instances:write'),
  asyncHandler(async (req, res) => {
    const payload = createInstanceSchema.parse(req.body);
    const integration = req.integration!;

    const created = await createManagedInstance({
      name: payload.name,
      displayName: payload.displayName,
      appId: integration.appId,
      integration: payload.integration,
      qrcode: payload.qrcode,
      number: payload.number,
      token: payload.token,
      businessId: payload.businessId,
      webhookUrl: payload.webhookUrl ?? null,
      webhookEvents: payload.webhookEvents,
      metadata: payload.metadata,
      maxInstances: integration.maxInstances,
    });

    res.status(201).json(created);
  }),
);

v1Router.get(
  '/instances/:name',
  requireScope('instances:read'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const [synced] = await syncInstancesWithEvolution([row]);
    res.json({ data: formatInstance(synced) });
  }),
);

v1Router.patch(
  '/instances/:name',
  requireScope('instances:write'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = updateInstanceSchema.parse(req.body);

    const nextDisplayName = payload.displayName !== undefined ? payload.displayName : row.display_name;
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
           webhook_url = $2,
           webhook_events = $3,
           metadata = $4,
           updated_at = NOW()
       WHERE id = $5`,
      [nextDisplayName, nextWebhookUrl, nextWebhookEvents, nextMetadata, row.id],
    );

    const refreshed = await getInstanceOrThrow(row.name, req.integration!.appId);
    res.json({ data: formatInstance(refreshed) });
  }),
);

v1Router.get(
  '/instances/:name/connect',
  requireScope('instances:write'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const number = typeof req.query.number === 'string' ? req.query.number.replace(/[^\d]/g, '') : undefined;
    const qr = await evolutionClient.connectInstance(row.name, number || undefined);
    res.json({
      instance: row.name,
      ...qr,
    });
  }),
);

v1Router.get(
  '/instances/:name/status',
  requireScope('instances:read'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const { state } = await evolutionClient.getConnectionState(row.name);
    const normalized = state === 'open' ? 'open' : state === 'connecting' ? 'connecting' : 'close';

    if (normalized !== row.status) {
      await query('UPDATE gw_instances SET status = $1, updated_at = NOW() WHERE id = $2', [
        normalized,
        row.id,
      ]);
    }

    res.json({
      instance: row.name,
      status: normalized,
      phoneNumber: row.phone_number,
      profileName: row.profile_name,
    });
  }),
);

v1Router.post(
  '/instances/:name/restart',
  requireScope('instances:write'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const result = await evolutionClient.restartInstance(row.name);
    res.json({ instance: row.name, restarted: true, result });
  }),
);

v1Router.post(
  '/instances/:name/logout',
  requireScope('instances:write'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    await evolutionClient.logoutInstance(row.name);
    await query(`UPDATE gw_instances SET status = 'close', updated_at = NOW() WHERE id = $1`, [row.id]);
    res.json({ instance: row.name, status: 'close', loggedOut: true });
  }),
);

v1Router.delete(
  '/instances/:name',
  requireScope('instances:write'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    await deleteManagedInstance(row);
    res.json({ instance: row.name, deleted: true });
  }),
);

v1Router.put(
  '/instances/:name/webhook',
  requireScope('webhooks:write'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = setWebhookSchema.parse(req.body);

    const nextWebhookUrl = payload.webhookUrl !== undefined ? payload.webhookUrl : row.webhook_url;
    const nextWebhookEvents =
      payload.webhookEvents !== undefined
        ? payload.webhookEvents
          ? JSON.stringify(payload.webhookEvents)
          : null
        : row.webhook_events
          ? JSON.stringify(parseJson(row.webhook_events, null))
          : null;

    await query(
      `UPDATE gw_instances
       SET webhook_url = $1,
           webhook_events = $2,
           updated_at = NOW()
       WHERE id = $3`,
      [nextWebhookUrl, nextWebhookEvents, row.id],
    );

    const refreshed = await getInstanceOrThrow(row.name, req.integration!.appId);
    res.json({ data: formatInstance(refreshed) });
  }),
);

v1Router.post(
  '/instances/:name/messages/text',
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = sendTextSchema.parse(req.body);

    try {
      const result = await evolutionClient.sendText(row.name, payload);
      await logMessageSend({
        appId: req.integration!.appId,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'text',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: req.integration!.appId,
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

v1Router.post(
  '/instances/:name/messages/media',
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = sendMediaSchema.parse(req.body);

    try {
      const result = await evolutionClient.sendMedia(row.name, payload);
      await logMessageSend({
        appId: req.integration!.appId,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'media',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: req.integration!.appId,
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

v1Router.post(
  '/instances/:name/messages/audio',
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = sendAudioSchema.parse(req.body);

    try {
      const result = await evolutionClient.sendAudio(row.name, payload);
      await logMessageSend({
        appId: req.integration!.appId,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'audio',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: req.integration!.appId,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'audio',
        status: 'failed',
        errorMessage: err instanceof Error ? err.message : String(err),
      });
      throw err;
    }
  }),
);

v1Router.post(
  '/instances/:name/messages/template',
  requireScope('messages:send'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = sendTemplateSchema.parse(req.body);

    try {
      const result = await evolutionClient.sendTemplate(row.name, payload);
      await logMessageSend({
        appId: req.integration!.appId,
        instanceName: row.name,
        recipient: payload.number,
        messageType: 'template',
        status: 'sent',
        externalId: extractExternalMessageId(result),
      });
      res.json({ success: true, data: result });
    } catch (err) {
      await logMessageSend({
        appId: req.integration!.appId,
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

v1Router.post(
  '/instances/:name/contacts/check',
  requireScope('instances:read'),
  asyncHandler(async (req, res) => {
    const row = await getInstanceOrThrow(String(req.params.name), req.integration!.appId);
    const payload = checkNumbersSchema.parse(req.body);
    const result = await evolutionClient.checkWhatsappNumbers(row.name, payload.numbers);
    res.json({ data: result });
  }),
);

v1Router.get(
  '/webhook-logs',
  requireScope('instances:read'),
  asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(Number.parseInt(String(req.query.limit || '50'), 10) || 50, 1), 200);
    const instanceName = typeof req.query.instance === 'string' ? req.query.instance : null;
    if (instanceName) {
      // Ensure instance belongs to app
      await getInstanceOrThrow(instanceName, req.integration!.appId);
    }

    const params: unknown[] = [req.integration!.appId];
    let sql = `
      SELECT id, instance_name, event, target_url, status_code, success, error_message, duration_ms, created_at
      FROM gw_webhook_logs
      WHERE app_id = $1
    `;
    if (instanceName) {
      params.push(instanceName);
      sql += ` AND instance_name = $2`;
    }
    params.push(limit);
    sql += ` ORDER BY created_at DESC LIMIT $${params.length}`;

    const result = await query<Record<string, unknown>>(sql, params);
    res.json({
      data: result.rows.map((r) => ({ ...r, success: toBool(r.success) })),
    });
  }),
);

// Guard for unknown v1 endpoints
v1Router.use((_req, _res, next) => {
  next(new AppError(404, 'Endpoint da API v1 não encontrado', 'NOT_FOUND'));
});
