import path from 'path';
import cors from 'cors';
import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { config } from './config';
import { closeDatabase, dbDialect, ensureInitialAdmin, runMigrations, waitForDatabase } from './db';
import { AppError, errorHandler } from './middleware/error';
import { adminRouter } from './routes/admin';
import { healthRouter } from './routes/health';
import { internalRouter } from './routes/internal';
import { metaWebhookRouter } from './routes/meta-webhook';
import { v1Router } from './routes/v1';
import { logger } from './utils/logger';

function createApp() {
  const app = express();

  app.set('trust proxy', 1);

  app.use(
    helmet({
      contentSecurityPolicy: false,
      crossOriginEmbedderPolicy: false,
    }),
  );

  const allowedOrigins = config.corsOrigins
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);

  app.use(
    cors({
      origin: allowedOrigins.includes('*') ? true : allowedOrigins,
      credentials: true,
    }),
  );

  app.use(express.json({ limit: '25mb' }));
  app.use(express.urlencoded({ extended: true, limit: '25mb' }));

  const apiLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: config.rateLimitMaxPerMin,
    standardHeaders: true,
    legacyHeaders: false,
    message: {
      error: {
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Limite de requisições por minuto excedido. Tente novamente em instantes.',
      },
    },
  });

  // Healthcheck
  app.use('/health', healthRouter);

  // Public proxy ONLY for Meta Cloud API webhook verification & events
  app.use('/webhook/meta', metaWebhookRouter);

  // Internal Evolution webhook receiver (excluded from public rate limit)
  app.use('/internal', internalRouter);

  // Admin & Integration APIs
  app.use('/api/admin', apiLimiter, adminRouter);
  app.use('/api/v1', apiLimiter, v1Router);

  // Unknown API route
  app.use('/api', (_req, _res, next) => {
    next(new AppError(404, 'Rota da API não encontrada', 'NOT_FOUND'));
  });

  // Admin Panel SPA static assets
  const publicDir = path.resolve(__dirname, '../public');
  app.use(express.static(publicDir, { index: 'index.html' }));

  // SPA fallback for client routes
  app.get('*', (_req, res) => {
    res.sendFile(path.join(publicDir, 'index.html'));
  });

  app.use(errorHandler);
  return app;
}

async function bootstrap() {
  await waitForDatabase();
  await runMigrations();
  await ensureInitialAdmin();

  const app = createApp();
  const server = app.listen(config.appPort, '0.0.0.0', () => {
    logger.info(`${config.appName} iniciado`, {
      port: config.appPort,
      domain: config.appDomain,
      publicUrl: config.appPublicUrl,
      database: dbDialect,
      evolutionApiUrl: config.evolutionApiUrl,
    });
  });

  const shutdown = async (signal: string) => {
    logger.info(`Recebido ${signal}, encerrando com segurança...`);
    server.close(async () => {
      await closeDatabase();
      process.exit(0);
    });
    setTimeout(() => process.exit(1), 10000).unref();
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  logger.error('Falha fatal ao inicializar aplicação', {
    error: err instanceof Error ? err.message : String(err),
  });
  process.exit(1);
});
