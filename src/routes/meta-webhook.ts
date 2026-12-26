import { Router } from 'express';
import { config } from '../config';
import { logger } from '../utils/logger';

export const metaWebhookRouter = Router();

// Proxy público EXCLUSIVO para /webhook/meta da Evolution API (Meta Cloud API)
// GET: validação de webhook (hub.mode, hub.verify_token, hub.challenge)
// POST: recebimento de eventos oficiais da Meta
metaWebhookRouter.all('/', async (req, res) => {
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.status(405).json({ error: 'Method Not Allowed' });
    return;
  }

  const queryIndex = req.originalUrl.indexOf('?');
  const queryString = queryIndex >= 0 ? req.originalUrl.slice(queryIndex) : '';
  const targetUrl = `${config.evolutionApiUrl}/webhook/meta${queryString}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 15000);

  try {
    const forwardHeaders: Record<string, string> = {};
    if (typeof req.headers['content-type'] === 'string') {
      forwardHeaders['content-type'] = req.headers['content-type'];
    }
    if (typeof req.headers['x-hub-signature-256'] === 'string') {
      forwardHeaders['x-hub-signature-256'] = req.headers['x-hub-signature-256'];
    }
    if (typeof req.headers['x-hub-signature'] === 'string') {
      forwardHeaders['x-hub-signature'] = req.headers['x-hub-signature'];
    }

    const response = await fetch(targetUrl, {
      method: req.method,
      headers: forwardHeaders,
      body: req.method === 'POST' ? JSON.stringify(req.body ?? {}) : undefined,
      signal: controller.signal,
    });

    const contentType = response.headers.get('content-type');
    if (contentType) {
      res.setHeader('content-type', contentType);
    }
    const text = await response.text();
    res.status(response.status).send(text);
  } catch (err) {
    logger.error('Falha ao repassar /webhook/meta para Evolution API', {
      method: req.method,
      error: err instanceof Error ? err.message : String(err),
    });
    res.status(502).json({ error: 'Bad Gateway' });
  } finally {
    clearTimeout(timeout);
  }
});
