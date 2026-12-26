import { Router } from 'express';
import { checkDatabaseHealth } from '../db';
import { evolutionClient } from '../services/evolution';

export const healthRouter = Router();

healthRouter.get('/', async (_req, res) => {
  const [dbOk, evolution] = await Promise.all([
    checkDatabaseHealth(),
    evolutionClient.checkHealth(),
  ]);

  const healthy = dbOk && evolution.online;
  res.status(dbOk ? 200 : 503).json({
    status: healthy ? 'ok' : dbOk ? 'degraded' : 'error',
    timestamp: new Date().toISOString(),
    uptimeSeconds: Math.floor(process.uptime()),
    services: {
      database: dbOk ? 'online' : 'offline',
      evolution: evolution.online ? 'online' : 'offline',
      ...(evolution.version ? { evolutionVersion: evolution.version } : {}),
    },
  });
});
