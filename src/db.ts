import crypto from 'crypto';
import bcrypt from 'bcryptjs';
import mysql, { Pool as MysqlPool, RowDataPacket } from 'mysql2/promise';
import { Pool as PgPool, QueryResultRow } from 'pg';
import { config } from './config';
import { logger } from './utils/logger';

export type DbDialect = 'postgres' | 'mysql';

export const dbDialect: DbDialect = /^mysql2?:\/\//i.test(config.databaseUrl) ? 'mysql' : 'postgres';

let pgPool: PgPool | null = null;
let mysqlPool: MysqlPool | null = null;

function resolvePgSslOption(): boolean | { rejectUnauthorized: boolean } | undefined {
  if (config.databaseSsl === 'false' || config.databaseSsl === '0' || config.databaseSsl === 'disable') {
    return false;
  }
  if (config.databaseSsl === 'true' || config.databaseSsl === '1' || config.databaseSsl === 'require') {
    return { rejectUnauthorized: false };
  }
  const url = config.databaseUrl.toLowerCase();
  if (url.includes('sslmode=require') || url.includes('sslmode=verify-full') || url.includes('sslmode=verify-ca')) {
    return { rejectUnauthorized: false };
  }
  return undefined;
}

function buildMysqlConnectionOptions(rawUrl: string): mysql.PoolOptions {
  const normalized = rawUrl.replace(/^mysql2:\/\//i, 'mysql://');
  const parsed = new URL(normalized);
  const sslMode = (parsed.searchParams.get('sslmode') || parsed.searchParams.get('ssl') || '').toLowerCase();

  let ssl: mysql.PoolOptions['ssl'];
  if (config.databaseSsl === 'true' || config.databaseSsl === '1' || config.databaseSsl === 'require') {
    ssl = { rejectUnauthorized: false };
  } else if (config.databaseSsl === 'auto' && (sslMode === 'require' || sslMode === 'true')) {
    ssl = { rejectUnauthorized: false };
  }

  return {
    host: parsed.hostname,
    port: parsed.port ? Number.parseInt(parsed.port, 10) : 3306,
    user: decodeURIComponent(parsed.username),
    password: decodeURIComponent(parsed.password),
    database: parsed.pathname.replace(/^\//, ''),
    waitForConnections: true,
    connectionLimit: 15,
    connectTimeout: 10000,
    ...(ssl ? { ssl } : {}),
  };
}

if (dbDialect === 'postgres') {
  pgPool = new PgPool({
    connectionString: config.databaseUrl,
    ssl: resolvePgSslOption(),
    max: 15,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 10000,
  });
  pgPool.on('error', (err) => {
    logger.error('Erro inesperado no pool PostgreSQL', { error: err.message });
  });
} else {
  mysqlPool = mysql.createPool(buildMysqlConnectionOptions(config.databaseUrl));
}

function toMysqlSqlAndParams(text: string, params: unknown[] = []): { sql: string; values: unknown[] } {
  const values: unknown[] = [];
  const sql = text.replace(/\$(\d+)/g, (_match, numStr) => {
    const idx = Number.parseInt(numStr, 10) - 1;
    const val = params[idx];
    // Convert Date to MySQL-friendly UTC string? mysql2 handles Date natively!
    values.push(val === undefined ? null : val);
    return '?';
  });
  return { sql, values };
}

export interface UnifiedQueryResult<T = QueryResultRow> {
  rows: T[];
  rowCount: number;
}

export async function query<T = Record<string, unknown>>(
  text: string,
  params: unknown[] = [],
): Promise<UnifiedQueryResult<T>> {
  if (dbDialect === 'postgres') {
    const res = await pgPool!.query<T & QueryResultRow>(text, params);
    return { rows: res.rows, rowCount: res.rowCount ?? res.rows.length };
  }

  const { sql, values } = toMysqlSqlAndParams(text, params);
  const [result] = await mysqlPool!.execute(sql, values as mysql.ExecuteValues);
  if (Array.isArray(result)) {
    return { rows: result as unknown as T[], rowCount: result.length };
  }
  const header = result as mysql.ResultSetHeader;
  return { rows: [], rowCount: header.affectedRows ?? 0 };
}

export function newId(): string {
  return crypto.randomUUID();
}

export function parseJson<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export function toBool(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value === 'string') return value === '1' || value.toLowerCase() === 'true';
  return Boolean(value);
}

export function toInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = Number.parseInt(String(value ?? ''), 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function startOfToday(): Date {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
}

export async function waitForDatabase(maxRetries = 20, delayMs = 2000): Promise<void> {
  const label = dbDialect === 'mysql' ? 'MySQL' : 'PostgreSQL';
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    try {
      await query('SELECT 1');
      logger.info(`Conexão com ${label} estabelecida`);
      return;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn(`Aguardando ${label} (tentativa ${attempt}/${maxRetries})...`, { error: msg });
      if (attempt === maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, delayMs));
    }
  }
}

async function runPostgresMigrations(): Promise<void> {
  await pgPool!.query(`CREATE EXTENSION IF NOT EXISTS pgcrypto;`).catch(() => undefined);

  await pgPool!.query(`
    CREATE TABLE IF NOT EXISTS gw_admins (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS gw_apps (
      id UUID PRIMARY KEY,
      name TEXT NOT NULL,
      slug TEXT NOT NULL UNIQUE,
      description TEXT,
      webhook_url TEXT,
      webhook_secret TEXT NOT NULL,
      webhook_events JSONB NOT NULL,
      max_instances INTEGER NOT NULL DEFAULT 10,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE TABLE IF NOT EXISTS gw_api_keys (
      id UUID PRIMARY KEY,
      app_id UUID NOT NULL REFERENCES gw_apps(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      key_prefix TEXT NOT NULL,
      key_hash TEXT NOT NULL UNIQUE,
      scopes JSONB NOT NULL,
      is_active BOOLEAN NOT NULL DEFAULT TRUE,
      last_used_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_gw_api_keys_app_id ON gw_api_keys(app_id);

    CREATE TABLE IF NOT EXISTS gw_instances (
      id UUID PRIMARY KEY,
      app_id UUID REFERENCES gw_apps(id) ON DELETE CASCADE,
      name TEXT NOT NULL UNIQUE,
      display_name TEXT,
      integration TEXT NOT NULL DEFAULT 'WHATSAPP-BAILEYS',
      business_id TEXT,
      evolution_instance_id TEXT,
      evolution_token TEXT,
      status TEXT NOT NULL DEFAULT 'close',
      phone_number TEXT,
      profile_name TEXT,
      webhook_url TEXT,
      webhook_events JSONB,
      metadata JSONB NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    ALTER TABLE gw_instances ADD COLUMN IF NOT EXISTS integration TEXT NOT NULL DEFAULT 'WHATSAPP-BAILEYS';
    ALTER TABLE gw_instances ADD COLUMN IF NOT EXISTS business_id TEXT;

    CREATE INDEX IF NOT EXISTS idx_gw_instances_app_id ON gw_instances(app_id);

    CREATE TABLE IF NOT EXISTS gw_webhook_logs (
      id UUID PRIMARY KEY,
      app_id UUID REFERENCES gw_apps(id) ON DELETE SET NULL,
      instance_name TEXT,
      event TEXT NOT NULL,
      target_url TEXT,
      status_code INTEGER,
      success BOOLEAN NOT NULL DEFAULT FALSE,
      error_message TEXT,
      payload JSONB,
      duration_ms INTEGER,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_gw_webhook_logs_created_at ON gw_webhook_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gw_webhook_logs_app_id ON gw_webhook_logs(app_id);

    CREATE TABLE IF NOT EXISTS gw_message_logs (
      id UUID PRIMARY KEY,
      app_id UUID REFERENCES gw_apps(id) ON DELETE SET NULL,
      instance_name TEXT NOT NULL,
      recipient TEXT NOT NULL,
      message_type TEXT NOT NULL,
      status TEXT NOT NULL,
      external_id TEXT,
      error_message TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );

    CREATE INDEX IF NOT EXISTS idx_gw_message_logs_created_at ON gw_message_logs(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_gw_message_logs_app_id ON gw_message_logs(app_id);
  `);
}

async function runMysqlMigrations(): Promise<void> {
  const statements = [
    `CREATE TABLE IF NOT EXISTS gw_admins (
      id CHAR(36) PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      email VARCHAR(191) NOT NULL UNIQUE,
      password_hash VARCHAR(255) NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS gw_apps (
      id CHAR(36) PRIMARY KEY,
      name VARCHAR(150) NOT NULL,
      slug VARCHAR(120) NOT NULL UNIQUE,
      description TEXT NULL,
      webhook_url VARCHAR(512) NULL,
      webhook_secret VARCHAR(191) NOT NULL,
      webhook_events JSON NOT NULL,
      max_instances INT NOT NULL DEFAULT 10,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS gw_api_keys (
      id CHAR(36) PRIMARY KEY,
      app_id CHAR(36) NOT NULL,
      name VARCHAR(120) NOT NULL,
      key_prefix VARCHAR(32) NOT NULL,
      key_hash VARCHAR(128) NOT NULL UNIQUE,
      scopes JSON NOT NULL,
      is_active TINYINT(1) NOT NULL DEFAULT 1,
      last_used_at DATETIME(3) NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_gw_api_keys_app_id (app_id),
      CONSTRAINT fk_gw_api_keys_app FOREIGN KEY (app_id) REFERENCES gw_apps(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS gw_instances (
      id CHAR(36) PRIMARY KEY,
      app_id CHAR(36) NULL,
      name VARCHAR(100) NOT NULL UNIQUE,
      display_name VARCHAR(150) NULL,
      integration VARCHAR(40) NOT NULL DEFAULT 'WHATSAPP-BAILEYS',
      business_id VARCHAR(120) NULL,
      evolution_instance_id VARCHAR(191) NULL,
      evolution_token VARCHAR(255) NULL,
      status VARCHAR(32) NOT NULL DEFAULT 'close',
      phone_number VARCHAR(40) NULL,
      profile_name VARCHAR(191) NULL,
      webhook_url VARCHAR(512) NULL,
      webhook_events JSON NULL,
      metadata JSON NOT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3) ON UPDATE CURRENT_TIMESTAMP(3),
      INDEX idx_gw_instances_app_id (app_id),
      CONSTRAINT fk_gw_instances_app FOREIGN KEY (app_id) REFERENCES gw_apps(id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS gw_webhook_logs (
      id CHAR(36) PRIMARY KEY,
      app_id CHAR(36) NULL,
      instance_name VARCHAR(100) NULL,
      event VARCHAR(80) NOT NULL,
      target_url VARCHAR(512) NULL,
      status_code INT NULL,
      success TINYINT(1) NOT NULL DEFAULT 0,
      error_message TEXT NULL,
      payload JSON NULL,
      duration_ms INT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_gw_webhook_logs_created_at (created_at),
      INDEX idx_gw_webhook_logs_app_id (app_id),
      CONSTRAINT fk_gw_webhook_logs_app FOREIGN KEY (app_id) REFERENCES gw_apps(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,

    `CREATE TABLE IF NOT EXISTS gw_message_logs (
      id CHAR(36) PRIMARY KEY,
      app_id CHAR(36) NULL,
      instance_name VARCHAR(100) NOT NULL,
      recipient VARCHAR(120) NOT NULL,
      message_type VARCHAR(32) NOT NULL,
      status VARCHAR(32) NOT NULL,
      external_id VARCHAR(191) NULL,
      error_message TEXT NULL,
      created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
      INDEX idx_gw_message_logs_created_at (created_at),
      INDEX idx_gw_message_logs_app_id (app_id),
      CONSTRAINT fk_gw_message_logs_app FOREIGN KEY (app_id) REFERENCES gw_apps(id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  ];

  for (const stmt of statements) {
    await mysqlPool!.query<RowDataPacket[]>(stmt);
  }

  // Upgrade existing MySQL installations safely
  for (const alter of [
    `ALTER TABLE gw_instances ADD COLUMN integration VARCHAR(40) NOT NULL DEFAULT 'WHATSAPP-BAILEYS'`,
    `ALTER TABLE gw_instances ADD COLUMN business_id VARCHAR(120) NULL`,
  ]) {
    await mysqlPool!.query<RowDataPacket[]>(alter).catch((err: { errno?: number; code?: string }) => {
      if (err?.errno !== 1060 && err?.code !== 'ER_DUP_FIELDNAME') {
        throw err;
      }
    });
  }
}

export async function runMigrations(): Promise<void> {
  if (dbDialect === 'postgres') {
    await runPostgresMigrations();
  } else {
    await runMysqlMigrations();
  }
  logger.info(`Migrações gw_* verificadas com sucesso (${dbDialect})`);
}

export async function ensureInitialAdmin(): Promise<void> {
  const existing = await query<{ count: string | number }>('SELECT COUNT(*) AS count FROM gw_admins');
  const count = toInt(existing.rows[0]?.count, 0);

  if (count === 0) {
    const hash = await bcrypt.hash(config.adminPassword, 12);
    const id = newId();
    await query(
      `INSERT INTO gw_admins (id, name, email, password_hash)
       VALUES ($1, $2, $3, $4)`,
      [id, config.adminName, config.adminEmail, hash],
    );
    logger.info('Usuário administrador inicial criado', { email: config.adminEmail });
  }
}

export async function checkDatabaseHealth(): Promise<boolean> {
  try {
    await query('SELECT 1');
    return true;
  } catch {
    return false;
  }
}

export async function closeDatabase(): Promise<void> {
  if (pgPool) await pgPool.end().catch(() => undefined);
  if (mysqlPool) await mysqlPool.end().catch(() => undefined);
}
