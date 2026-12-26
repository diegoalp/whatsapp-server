import { z } from 'zod';
import { ALL_SCOPES, EVOLUTION_EVENTS } from '../types';

export const instanceNameSchema = z
  .string()
  .trim()
  .min(2, 'Nome da instância deve ter ao menos 2 caracteres')
  .max(60, 'Nome da instância deve ter no máximo 60 caracteres')
  .regex(/^[a-zA-Z0-9_-]+$/, 'Use apenas letras, números, hífen (-) e underline (_)');

export const optionalUrlSchema = z
  .string()
  .trim()
  .url('URL inválida')
  .refine((v) => v.startsWith('http://') || v.startsWith('https://'), 'URL deve começar com http:// ou https://')
  .nullable()
  .optional()
  .or(z.literal('').transform(() => null));

export const webhookEventsSchema = z
  .array(z.enum(EVOLUTION_EVENTS))
  .min(1, 'Selecione ao menos um evento');

export const scopesSchema = z
  .array(z.enum(ALL_SCOPES as [string, ...string[]]))
  .min(1, 'Selecione ao menos uma permissão');

export const phoneNumberSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[^\d]/g, ''))
  .refine((v) => v.length >= 10 && v.length <= 16, 'Informe o número com DDI e DDD (ex: 5511999999999)');

export const recipientSchema = z
  .string()
  .trim()
  .min(8, 'Destinatário inválido')
  .max(120, 'Destinatário inválido')
  .transform((v) => {
    if (v.includes('@g.us') || v.includes('@s.whatsapp.net') || v.includes('@lid')) {
      return v;
    }
    return v.replace(/[^\d]/g, '');
  })
  .refine(
    (v) => v.includes('@') || (v.length >= 10 && v.length <= 16),
    'Informe o número com DDI e DDD (ex: 5511999999999) ou JID de grupo',
  );

export const integrationSchema = z
  .enum(['WHATSAPP-BAILEYS', 'WHATSAPP-BUSINESS'])
  .default('WHATSAPP-BAILEYS');

export const createInstanceSchema = z
  .object({
    name: instanceNameSchema,
    displayName: z.string().trim().max(100).optional(),
    appId: z.string().uuid().nullable().optional(),
    integration: integrationSchema,
    qrcode: z.boolean().optional(),
    number: z
      .string()
      .trim()
      .optional()
      .transform((v) => (v ? v.replace(/[^\d]/g, '') : undefined)),
    token: z.string().trim().max(1024).optional(),
    businessId: z.string().trim().max(120).optional(),
    webhookUrl: optionalUrlSchema,
    webhookEvents: webhookEventsSchema.optional(),
    metadata: z.record(z.unknown()).optional().default({}),
  })
  .superRefine((data, ctx) => {
    if (data.integration === 'WHATSAPP-BUSINESS') {
      if (!data.token) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['token'],
          message: 'Token permanente da Meta é obrigatório para WHATSAPP-BUSINESS',
        });
      }
      if (!data.number) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['number'],
          message: 'Phone Number ID da Meta é obrigatório para WHATSAPP-BUSINESS',
        });
      }
      if (!data.businessId) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['businessId'],
          message: 'WhatsApp Business Account ID (WABA ID) é obrigatório para WHATSAPP-BUSINESS',
        });
      }
    }
  });

export const updateInstanceSchema = z.object({
  displayName: z.string().trim().max(100).nullable().optional(),
  appId: z.string().uuid().nullable().optional(),
  webhookUrl: optionalUrlSchema,
  webhookEvents: webhookEventsSchema.nullable().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export const sendTextSchema = z.object({
  number: recipientSchema,
  text: z.string().min(1, 'Mensagem não pode ser vazia').max(4096),
  delay: z.number().int().min(0).max(60000).optional(),
  linkPreview: z.boolean().optional(),
});

export const sendMediaSchema = z.object({
  number: recipientSchema,
  mediatype: z.enum(['image', 'video', 'document', 'audio']),
  mimetype: z.string().trim().min(3).max(120).optional(),
  media: z.string().trim().min(1, 'Informe a URL ou Base64 da mídia'),
  caption: z.string().max(1024).optional(),
  fileName: z.string().trim().max(200).optional(),
  delay: z.number().int().min(0).max(60000).optional(),
});

export const sendAudioSchema = z.object({
  number: recipientSchema,
  audio: z.string().trim().min(1, 'Informe a URL ou Base64 do áudio'),
  delay: z.number().int().min(0).max(60000).optional(),
});

export const sendTemplateSchema = z.object({
  number: recipientSchema,
  name: z.string().trim().min(1, 'Nome do template é obrigatório').max(120),
  language: z.string().trim().min(2, 'Código de idioma obrigatório (ex: pt_BR)').max(20).default('pt_BR'),
  components: z.array(z.record(z.unknown())).optional().default([]),
});

export const checkNumbersSchema = z.object({
  numbers: z.array(phoneNumberSchema).min(1).max(100),
});

export const setWebhookSchema = z.object({
  webhookUrl: optionalUrlSchema,
  webhookEvents: webhookEventsSchema.optional(),
});

export const createAppSchema = z.object({
  name: z.string().trim().min(2).max(100),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/, 'Slug deve conter apenas letras minúsculas, números e hífen')
    .max(60)
    .optional(),
  description: z.string().trim().max(400).nullable().optional(),
  webhookUrl: optionalUrlSchema,
  webhookEvents: webhookEventsSchema.optional(),
  maxInstances: z.number().int().min(1).max(500).optional().default(10),
  isActive: z.boolean().optional().default(true),
});

export const updateAppSchema = z.object({
  name: z.string().trim().min(2).max(100).optional(),
  description: z.string().trim().max(400).nullable().optional(),
  webhookUrl: optionalUrlSchema,
  webhookEvents: webhookEventsSchema.optional(),
  maxInstances: z.number().int().min(1).max(500).optional(),
  isActive: z.boolean().optional(),
});

export const createApiKeySchema = z.object({
  name: z.string().trim().min(2).max(80),
  scopes: scopesSchema.optional(),
});
