import { config, getInternalEvolutionWebhookUrl } from '../config';
import { AppError } from '../middleware/error';
import { EVOLUTION_EVENTS, InstanceIntegration } from '../types';
import { logger } from '../utils/logger';

interface EvolutionFetchOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE';
  body?: unknown;
  timeoutMs?: number;
}

export interface EvolutionInstanceSummary {
  name?: string;
  instanceName?: string;
  id?: string;
  instanceId?: string;
  connectionStatus?: string;
  state?: string;
  status?: string;
  ownerJid?: string;
  owner?: string;
  profileName?: string;
  profilePicUrl?: string;
  token?: string;
}

export interface CreateEvolutionInstanceResponse {
  instance?: {
    instanceName?: string;
    instanceId?: string;
    status?: string;
    state?: string;
  };
  hash?: string | { apikey?: string };
  qrcode?: {
    pairingCode?: string | null;
    code?: string | null;
    base64?: string | null;
    count?: number;
  };
}

class EvolutionClient {
  private readonly baseUrl = config.evolutionApiUrl;
  private readonly apiKey = config.evolutionApiKey;

  private async request<T = unknown>(path: string, options: EvolutionFetchOptions = {}): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 20000);

    try {
      const response = await fetch(`${this.baseUrl}${path}`, {
        method: options.method ?? 'GET',
        headers: {
          apikey: this.apiKey,
          ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });

      const rawText = await response.text();
      let data: unknown = null;
      if (rawText) {
        try {
          data = JSON.parse(rawText);
        } catch {
          data = rawText;
        }
      }

      if (!response.ok) {
        const message = this.extractErrorMessage(data, response.status);
        logger.warn('Evolution API retornou erro', {
          path,
          method: options.method ?? 'GET',
          status: response.status,
          message,
        });
        throw new AppError(
          response.status >= 500 ? 502 : response.status,
          message,
          'EVOLUTION_API_ERROR',
          data,
        );
      }

      return data as T;
    } catch (err) {
      if (err instanceof AppError) throw err;
      const isAbort = err instanceof Error && err.name === 'AbortError';
      logger.error('Falha de comunicação com Evolution API', {
        path,
        error: err instanceof Error ? err.message : String(err),
      });
      throw new AppError(
        502,
        isAbort
          ? 'Tempo limite excedido ao comunicar com a Evolution API'
          : 'Evolution API indisponível no momento',
        'EVOLUTION_UNAVAILABLE',
      );
    } finally {
      clearTimeout(timeout);
    }
  }

  private extractErrorMessage(data: unknown, status: number): string {
    if (typeof data === 'string' && data.trim()) return data.slice(0, 300);
    if (data && typeof data === 'object') {
      const record = data as Record<string, unknown>;
      const response = record.response as Record<string, unknown> | undefined;
      const candidate =
        response?.message ?? record.message ?? record.error ?? `Erro Evolution API (${status})`;
      if (Array.isArray(candidate)) {
        return candidate.map(String).join('; ');
      }
      return String(candidate);
    }
    return `Erro Evolution API (${status})`;
  }

  async checkHealth(): Promise<{ online: boolean; version?: string; message?: string }> {
    try {
      const data = await this.request<{ version?: string; message?: string }>('/', {
        timeoutMs: 5000,
      });
      return { online: true, version: data?.version, message: data?.message };
    } catch {
      return { online: false };
    }
  }

  async fetchInstances(): Promise<EvolutionInstanceSummary[]> {
    const data = await this.request<EvolutionInstanceSummary[] | { instance: EvolutionInstanceSummary }[]>(
      '/instance/fetchInstances',
    );
    if (!Array.isArray(data)) return [];
    return data.map((item) => {
      if ('instance' in item && item.instance && typeof item.instance === 'object') {
        return item.instance;
      }
      return item as EvolutionInstanceSummary;
    });
  }

  async createInstance(params: {
    instanceName: string;
    integration?: InstanceIntegration;
    qrcode?: boolean;
    number?: string;
    token?: string;
    businessId?: string;
  }): Promise<CreateEvolutionInstanceResponse> {
    const webhookUrl = getInternalEvolutionWebhookUrl();
    const integration: InstanceIntegration = params.integration || 'WHATSAPP-BAILEYS';
    const isBusiness = integration === 'WHATSAPP-BUSINESS';

    return this.request<CreateEvolutionInstanceResponse>('/instance/create', {
      method: 'POST',
      body: {
        instanceName: params.instanceName,
        integration,
        qrcode: isBusiness ? false : params.qrcode ?? true,
        ...(params.number ? { number: params.number } : {}),
        ...(isBusiness && params.token ? { token: params.token } : {}),
        ...(isBusiness && params.businessId ? { businessId: params.businessId } : {}),
        webhook: {
          url: webhookUrl,
          byEvents: false,
          base64: true,
          events: [...EVOLUTION_EVENTS],
        },
      },
    });
  }

  async setInternalWebhook(instanceName: string): Promise<unknown> {
    return this.request(`/webhook/set/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      body: {
        webhook: {
          enabled: true,
          url: getInternalEvolutionWebhookUrl(),
          byEvents: false,
          base64: true,
          events: [...EVOLUTION_EVENTS],
        },
      },
    });
  }

  async connectInstance(instanceName: string, number?: string): Promise<{
    pairingCode?: string | null;
    code?: string | null;
    base64?: string | null;
    count?: number;
    state?: string;
  }> {
    const query = number ? `?number=${encodeURIComponent(number)}` : '';
    return this.request(`/instance/connect/${encodeURIComponent(instanceName)}${query}`, {
      method: 'GET',
    });
  }

  async getConnectionState(instanceName: string): Promise<{ state: string; raw: unknown }> {
    const data = await this.request<{
      instance?: { state?: string; connectionStatus?: string; status?: string };
      state?: string;
      connectionStatus?: string;
      status?: string;
    }>(
      `/instance/connectionState/${encodeURIComponent(instanceName)}`,
    );
    const state =
      data?.instance?.state ??
      data?.instance?.connectionStatus ??
      data?.instance?.status ??
      data?.state ??
      data?.connectionStatus ??
      data?.status ??
      'close';
    return { state, raw: data };
  }

  async restartInstance(instanceName: string): Promise<unknown> {
    return this.request(`/instance/restart/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
    });
  }

  async logoutInstance(instanceName: string): Promise<unknown> {
    return this.request(`/instance/logout/${encodeURIComponent(instanceName)}`, {
      method: 'DELETE',
    });
  }

  async deleteInstance(instanceName: string): Promise<unknown> {
    return this.request(`/instance/delete/${encodeURIComponent(instanceName)}`, {
      method: 'DELETE',
    });
  }

  async sendText(
    instanceName: string,
    payload: { number: string; text: string; delay?: number; linkPreview?: boolean },
  ): Promise<unknown> {
    return this.request(`/message/sendText/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      body: {
        number: payload.number,
        text: payload.text,
        ...(payload.delay !== undefined ? { delay: payload.delay } : {}),
        ...(payload.linkPreview !== undefined ? { linkPreview: payload.linkPreview } : {}),
      },
    });
  }

  async sendMedia(
    instanceName: string,
    payload: {
      number: string;
      mediatype: 'image' | 'video' | 'document' | 'audio';
      mimetype?: string;
      media: string;
      caption?: string;
      fileName?: string;
      delay?: number;
    },
  ): Promise<unknown> {
    return this.request(`/message/sendMedia/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      body: {
        number: payload.number,
        mediatype: payload.mediatype,
        ...(payload.mimetype ? { mimetype: payload.mimetype } : {}),
        media: payload.media,
        ...(payload.caption !== undefined ? { caption: payload.caption } : {}),
        ...(payload.fileName ? { fileName: payload.fileName } : {}),
        ...(payload.delay !== undefined ? { delay: payload.delay } : {}),
      },
    });
  }

  async sendAudio(
    instanceName: string,
    payload: { number: string; audio: string; delay?: number },
  ): Promise<unknown> {
    return this.request(`/message/sendWhatsAppAudio/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      body: {
        number: payload.number,
        audio: payload.audio,
        ...(payload.delay !== undefined ? { delay: payload.delay } : {}),
      },
    });
  }

  async sendTemplate(
    instanceName: string,
    payload: {
      number: string;
      name: string;
      language: string;
      components?: Record<string, unknown>[];
    },
  ): Promise<unknown> {
    return this.request(`/message/sendTemplate/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      body: {
        number: payload.number,
        name: payload.name,
        language: payload.language,
        components: payload.components ?? [],
      },
    });
  }

  async checkWhatsappNumbers(instanceName: string, numbers: string[]): Promise<unknown> {
    return this.request(`/chat/whatsappNumbers/${encodeURIComponent(instanceName)}`, {
      method: 'POST',
      body: { numbers },
    });
  }
}

export const evolutionClient = new EvolutionClient();

export function normalizeEvolutionInstanceStatus(summary: EvolutionInstanceSummary): string {
  const raw = summary.connectionStatus || summary.state || summary.status || 'close';
  const normalized = String(raw).toLowerCase();
  if (normalized === 'open' || normalized === 'connected') return 'open';
  if (normalized === 'connecting') return 'connecting';
  return 'close';
}

export function extractPhoneFromJid(jid?: string | null): string | null {
  if (!jid) return null;
  const cleaned = jid.split('@')[0].split(':')[0].replace(/[^\d]/g, '');
  return cleaned || null;
}
