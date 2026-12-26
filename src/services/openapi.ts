import { config } from '../config';

export function buildOpenApiSpec() {
  return {
    openapi: '3.0.3',
    info: {
      title: config.appName,
      version: '1.0.0',
      description:
        'API de integração WhatsApp baseada na Evolution API com isolamento por aplicação (API Keys), gerenciamento completo de instâncias, envio de mensagens e repasse de webhooks assinados via HMAC-SHA256.',
    },
    servers: [
      {
        url: `${config.appPublicUrl}/api/v1`,
        description: 'Servidor principal',
      },
    ],
    components: {
      securitySchemes: {
        ApiKeyHeader: {
          type: 'apiKey',
          in: 'header',
          name: 'X-API-Key',
        },
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
        },
      },
    },
    security: [{ ApiKeyHeader: [] }, { BearerAuth: [] }],
    paths: {
      '/me': {
        get: {
          summary: 'Dados da aplicação autenticada e limites',
          tags: ['Aplicação'],
          responses: { '200': { description: 'OK' } },
        },
      },
      '/instances': {
        get: {
          summary: 'Listar instâncias da aplicação',
          tags: ['Instâncias'],
          responses: { '200': { description: 'Lista de instâncias' } },
        },
        post: {
          summary: 'Criar nova instância do WhatsApp',
          tags: ['Instâncias'],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['name'],
                  properties: {
                    name: { type: 'string', example: 'atendimento-principal' },
                    displayName: { type: 'string', example: 'Atendimento Principal' },
                    integration: {
                      type: 'string',
                      enum: ['WHATSAPP-BAILEYS', 'WHATSAPP-BUSINESS'],
                      default: 'WHATSAPP-BAILEYS',
                    },
                    qrcode: { type: 'boolean', default: true },
                    number: {
                      type: 'string',
                      description: 'Para Baileys: telefone opcional para pairing code. Para WHATSAPP-BUSINESS: Phone Number ID da Meta.',
                      example: '5511999999999',
                    },
                    token: {
                      type: 'string',
                      description: 'Obrigatório apenas para WHATSAPP-BUSINESS (Token Permanente da Meta).',
                    },
                    businessId: {
                      type: 'string',
                      description: 'Obrigatório apenas para WHATSAPP-BUSINESS (WhatsApp Business Account ID / WABA ID).',
                    },
                    webhookUrl: { type: 'string', example: 'https://meu-sistema.com/webhook/whatsapp' },
                    webhookEvents: {
                      type: 'array',
                      items: { type: 'string' },
                      example: ['QRCODE_UPDATED', 'CONNECTION_UPDATE', 'MESSAGES_UPSERT'],
                    },
                    metadata: { type: 'object', example: { tenantId: 'empresa-123' } },
                  },
                },
              },
            },
          },
          responses: { '201': { description: 'Instância criada' } },
        },
      },
      '/instances/{name}': {
        get: {
          summary: 'Obter detalhes de uma instância',
          tags: ['Instâncias'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'OK' } },
        },
        patch: {
          summary: 'Atualizar metadados/webhook de uma instância',
          tags: ['Instâncias'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Atualizada' } },
        },
        delete: {
          summary: 'Excluir instância',
          tags: ['Instâncias'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Excluída' } },
        },
      },
      '/instances/{name}/connect': {
        get: {
          summary: 'Gerar QR Code ou Pairing Code para conectar',
          tags: ['Instâncias'],
          parameters: [
            { name: 'name', in: 'path', required: true, schema: { type: 'string' } },
            { name: 'number', in: 'query', required: false, schema: { type: 'string' } },
          ],
          responses: { '200': { description: 'QR Code retornado' } },
        },
      },
      '/instances/{name}/status': {
        get: {
          summary: 'Consultar status em tempo real da conexão',
          tags: ['Instâncias'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Estado da conexão' } },
        },
      },
      '/instances/{name}/restart': {
        post: {
          summary: 'Reiniciar sessão da instância',
          tags: ['Instâncias'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Reiniciada' } },
        },
      },
      '/instances/{name}/logout': {
        post: {
          summary: 'Desconectar WhatsApp da instância (logout)',
          tags: ['Instâncias'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Desconectada' } },
        },
      },
      '/instances/{name}/webhook': {
        put: {
          summary: 'Configurar webhook específico da instância',
          tags: ['Webhooks'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Webhook atualizado' } },
        },
      },
      '/instances/{name}/messages/text': {
        post: {
          summary: 'Enviar mensagem de texto',
          tags: ['Mensagens'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['number', 'text'],
                  properties: {
                    number: { type: 'string', example: '5511999999999' },
                    text: { type: 'string', example: 'Olá! Sua solicitação foi atualizada.' },
                    delay: { type: 'integer', example: 1000 },
                    linkPreview: { type: 'boolean', example: true },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Mensagem enviada' } },
        },
      },
      '/instances/{name}/messages/media': {
        post: {
          summary: 'Enviar imagem, vídeo, áudio ou documento',
          tags: ['Mensagens'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['number', 'mediatype', 'media'],
                  properties: {
                    number: { type: 'string', example: '5511999999999' },
                    mediatype: { type: 'string', enum: ['image', 'video', 'document', 'audio'] },
                    media: { type: 'string', example: 'https://exemplo.com/arquivo.pdf' },
                    mimetype: { type: 'string', example: 'application/pdf' },
                    fileName: { type: 'string', example: 'fatura.pdf' },
                    caption: { type: 'string', example: 'Segue sua fatura.' },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Mídia enviada' } },
        },
      },
      '/instances/{name}/messages/audio': {
        post: {
          summary: 'Enviar áudio como mensagem de voz',
          tags: ['Mensagens'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Áudio enviado' } },
        },
      },
      '/instances/{name}/messages/template': {
        post: {
          summary: 'Enviar template aprovado da Meta (WHATSAPP-BUSINESS)',
          tags: ['Mensagens'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  required: ['number', 'name'],
                  properties: {
                    number: { type: 'string', example: '5511999999999' },
                    name: { type: 'string', example: 'hello_world' },
                    language: { type: 'string', example: 'pt_BR', default: 'pt_BR' },
                    components: { type: 'array', items: { type: 'object' }, example: [] },
                  },
                },
              },
            },
          },
          responses: { '200': { description: 'Template enviado' } },
        },
      },
      '/instances/{name}/contacts/check': {
        post: {
          summary: 'Verificar se números possuem WhatsApp',
          tags: ['Contatos'],
          parameters: [{ name: 'name', in: 'path', required: true, schema: { type: 'string' } }],
          responses: { '200': { description: 'Resultado da verificação' } },
        },
      },
      '/webhook-logs': {
        get: {
          summary: 'Listar últimos logs de entrega de webhook da aplicação',
          tags: ['Webhooks'],
          responses: { '200': { description: 'Logs' } },
        },
      },
    },
  };
}
