import { Router } from 'express';
import { config } from '../config';
import { handleIncomingEvolutionWebhook } from '../services/webhook-dispatcher';
import { timingSafeEqualStr } from '../utils/crypto';
import { logger } from '../utils/logger';

export const internalRouter = Router();

internalRouter.post('/webhooks/evolution/:secret', (req, res) => {
  const provided = req.params.secret || '';
  if (!timingSafeEqualStr(provided, config.internalWebhookSecret)) {
    res.status(401).json({ error: 'Unauthorized' });
    return;
  }

  // Acknowledge immediately so Evolution API doesn't retry or block
  res.status(200).json({ received: true });

  const body = req.body && typeof req.body === 'object' ? (req.body as Record<string, unknown>) : {};
  handleIncomingEvolutionWebhook(body).catch((err) => {
    logger.error('Erro ao processar webhook da Evolution', {
      error: err instanceof Error ? err.message : String(err),
    });
  });
});
