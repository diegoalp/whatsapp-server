export type ApiScope =
  | 'instances:read'
  | 'instances:write'
  | 'messages:send'
  | 'webhooks:write';

export const ALL_SCOPES: ApiScope[] = [
  'instances:read',
  'instances:write',
  'messages:send',
  'webhooks:write',
];

export const EVOLUTION_EVENTS = [
  'QRCODE_UPDATED',
  'CONNECTION_UPDATE',
  'MESSAGES_UPSERT',
  'MESSAGES_UPDATE',
  'MESSAGES_DELETE',
  'SEND_MESSAGE',
  'CONTACTS_UPSERT',
  'CONTACTS_UPDATE',
  'CHATS_UPSERT',
  'CHATS_UPDATE',
  'GROUPS_UPSERT',
  'GROUP_UPDATE',
  'CALL',
] as const;

export const DEFAULT_WEBHOOK_EVENTS: string[] = [
  'QRCODE_UPDATED',
  'CONNECTION_UPDATE',
  'MESSAGES_UPSERT',
  'MESSAGES_UPDATE',
  'SEND_MESSAGE',
];

export interface AdminRecord {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  created_at: string;
  updated_at: string;
}

export interface AppRecord {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  webhook_url: string | null;
  webhook_secret: string;
  webhook_events: string[];
  max_instances: number;
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface ApiKeyRecord {
  id: string;
  app_id: string;
  name: string;
  key_prefix: string;
  key_hash: string;
  scopes: ApiScope[];
  is_active: boolean;
  last_used_at: string | null;
  created_at: string;
}

export type InstanceIntegration = 'WHATSAPP-BAILEYS' | 'WHATSAPP-BUSINESS';

export interface InstanceRecord {
  id: string;
  app_id: string | null;
  name: string;
  display_name: string | null;
  integration: InstanceIntegration;
  business_id: string | null;
  evolution_instance_id: string | null;
  evolution_token: string | null;
  status: string;
  phone_number: string | null;
  profile_name: string | null;
  webhook_url: string | null;
  webhook_events: string[] | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

export interface WebhookLogRecord {
  id: string;
  app_id: string | null;
  instance_name: string | null;
  event: string;
  target_url: string | null;
  status_code: number | null;
  success: boolean;
  error_message: string | null;
  payload: unknown;
  duration_ms: number | null;
  created_at: string;
}

export interface AuthenticatedAdmin {
  id: string;
  email: string;
  name: string;
}

export interface AuthenticatedApp {
  appId: string;
  appName: string;
  appSlug: string;
  maxInstances: number;
  webhookUrl: string | null;
  webhookSecret: string;
  webhookEvents: string[];
  keyId: string;
  keyPrefix: string;
  scopes: ApiScope[];
}

declare global {
  namespace Express {
    interface Request {
      admin?: AuthenticatedAdmin;
      integration?: AuthenticatedApp;
    }
  }
}
