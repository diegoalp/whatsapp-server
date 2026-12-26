import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { config } from '../config';
import { parseJson, query, toBool } from '../db';
import { ApiScope } from '../types';
import { hashApiKey } from '../utils/crypto';
import { AppError } from './error';

interface AdminJwtPayload {
  sub: string;
  email: string;
  name: string;
}

export function signAdminToken(admin: { id: string; email: string; name: string }): string {
  return jwt.sign(
    { sub: admin.id, email: admin.email, name: admin.name },
    config.jwtSecret,
    { expiresIn: config.jwtExpiresIn as jwt.SignOptions['expiresIn'] },
  );
}

export function requireAdmin(req: Request, _res: Response, next: NextFunction): void {
  const authHeader = req.headers.authorization;
  let token: string | undefined;

  if (authHeader && authHeader.startsWith('Bearer ')) {
    token = authHeader.slice(7).trim();
  }

  if (!token) {
    return next(new AppError(401, 'Autenticação de administrador necessária', 'ADMIN_AUTH_REQUIRED'));
  }

  try {
    const payload = jwt.verify(token, config.jwtSecret) as AdminJwtPayload;
    req.admin = {
      id: payload.sub,
      email: payload.email,
      name: payload.name,
    };
    return next();
  } catch {
    return next(new AppError(401, 'Token de administrador inválido ou expirado', 'INVALID_ADMIN_TOKEN'));
  }
}

export async function requireApiKey(req: Request, _res: Response, next: NextFunction): Promise<void> {
  try {
    const xApiKey = req.headers['x-api-key'];
    const authHeader = req.headers.authorization;

    let rawKey: string | undefined;
    if (typeof xApiKey === 'string' && xApiKey.trim()) {
      rawKey = xApiKey.trim();
    } else if (authHeader && authHeader.startsWith('Bearer ')) {
      rawKey = authHeader.slice(7).trim();
    }

    if (!rawKey) {
      throw new AppError(401, 'Informe a chave de API no header X-API-Key ou Authorization: Bearer', 'API_KEY_REQUIRED');
    }

    const keyHash = hashApiKey(rawKey);
    const result = await query<{
      key_id: string;
      key_prefix: string;
      scopes: ApiScope[];
      key_active: boolean;
      app_id: string;
      app_name: string;
      app_slug: string;
      max_instances: number;
      webhook_url: string | null;
      webhook_secret: string;
      webhook_events: string[];
      app_active: boolean;
    }>(
      `SELECT
        k.id AS key_id,
        k.key_prefix,
        k.scopes,
        k.is_active AS key_active,
        a.id AS app_id,
        a.name AS app_name,
        a.slug AS app_slug,
        a.max_instances,
        a.webhook_url,
        a.webhook_secret,
        a.webhook_events,
        a.is_active AS app_active
      FROM gw_api_keys k
      JOIN gw_apps a ON a.id = k.app_id
      WHERE k.key_hash = $1
      LIMIT 1`,
      [keyHash],
    );

    const row = result.rows[0];
    if (!row || !toBool(row.key_active)) {
      throw new AppError(401, 'Chave de API inválida ou revogada', 'INVALID_API_KEY');
    }

    if (!toBool(row.app_active)) {
      throw new AppError(403, 'Aplicação integrada está desativada', 'APP_DISABLED');
    }

    req.integration = {
      appId: row.app_id,
      appName: row.app_name,
      appSlug: row.app_slug,
      maxInstances: row.max_instances,
      webhookUrl: row.webhook_url,
      webhookSecret: row.webhook_secret,
      webhookEvents: parseJson<string[]>(row.webhook_events, []),
      keyId: row.key_id,
      keyPrefix: row.key_prefix,
      scopes: parseJson<ApiScope[]>(row.scopes, []),
    };

    // Non-blocking last_used_at update
    query('UPDATE gw_api_keys SET last_used_at = NOW() WHERE id = $1', [row.key_id]).catch(() => undefined);

    next();
  } catch (err) {
    next(err);
  }
}

export function requireScope(scope: ApiScope) {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.integration) {
      return next(new AppError(401, 'Não autenticado', 'API_KEY_REQUIRED'));
    }
    if (!req.integration.scopes.includes(scope)) {
      return next(
        new AppError(403, `Esta API Key não possui a permissão necessária: ${scope}`, 'INSUFFICIENT_SCOPE'),
      );
    }
    return next();
  };
}
