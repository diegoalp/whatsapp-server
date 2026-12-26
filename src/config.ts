import dotenv from 'dotenv';

dotenv.config();

function required(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (!value || value.trim() === '') {
    throw new Error(`Variável de ambiente obrigatória ausente: ${name}`);
  }
  return value.trim();
}

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export const config = {
  nodeEnv: process.env.NODE_ENV || 'production',
  isDev: process.env.NODE_ENV === 'development',
  appName: process.env.APP_NAME || 'WhatsApp API Gateway',
  appDomain: process.env.APP_DOMAIN || 'localhost',
  appPublicUrl: (process.env.APP_PUBLIC_URL || `http://localhost:${parseIntEnv('APP_PORT', 3000)}`).replace(/\/+$/, ''),
  appPort: parseIntEnv('APP_PORT', 3000),

  databaseUrl: required('DATABASE_URL'),
  databaseSsl: (process.env.DATABASE_SSL || 'auto').toLowerCase(),

  adminName: process.env.ADMIN_NAME || 'Administrador',
  adminEmail: (process.env.ADMIN_EMAIL || 'admin@localhost').toLowerCase(),
  adminPassword: process.env.ADMIN_PASSWORD || 'admin123456',

  jwtSecret: required('JWT_SECRET'),
  jwtExpiresIn: process.env.JWT_EXPIRES_IN || '24h',
  internalWebhookSecret: required('INTERNAL_WEBHOOK_SECRET'),

  evolutionApiUrl: (process.env.EVOLUTION_API_URL || 'http://127.0.0.1:8080').replace(/\/+$/, ''),
  evolutionApiKey: required('EVOLUTION_API_KEY'),
  metaWebhookVerifyToken: (process.env.WA_BUSINESS_TOKEN_WEBHOOK || '').trim(),

  gatewayInternalUrl: (
    process.env.GATEWAY_INTERNAL_URL || `http://127.0.0.1:${parseIntEnv('APP_PORT', 3000)}`
  ).replace(/\/+$/, ''),

  webhookTimeoutMs: parseIntEnv('WEBHOOK_TIMEOUT_MS', 10000),
  corsOrigins: process.env.CORS_ORIGINS || '*',
  rateLimitMaxPerMin: parseIntEnv('RATE_LIMIT_MAX_PER_MIN', 240),
  logLevel: (process.env.LOG_LEVEL || 'info').toLowerCase(),
};

export function getInternalEvolutionWebhookUrl(): string {
  return `${config.gatewayInternalUrl}/internal/webhooks/evolution/${config.internalWebhookSecret}`;
}
