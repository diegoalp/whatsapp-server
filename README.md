# WhatsApp API Gateway (Evolution API)

Projeto pronto para produção em servidores Linux com **Nginx**, composto por:

- **Painel Admin Web** para gerenciar instâncias do WhatsApp (QR Code ao vivo, Pairing Code, reinício, logout, exclusão, envio de teste), aplicações integradas, API Keys e logs de webhooks/mensagens.
- **API de Integração Multi-Aplicação (`/api/v1/*`)** autenticada via `X-API-Key` ou `Authorization: Bearer`, permitindo que outros sistemas criem e gerenciem **suas próprias instâncias do WhatsApp** de forma isolada.
- **Evolution API v2** rodando em rede interna Docker (com **Redis** e **PostgreSQL**), **sem exposição pública direta** na internet.
- **Repasse inteligente de Webhooks** com assinatura **HMAC-SHA256** (`X-Webhook-Signature`), log completo de entregas e reenvio manual pelo painel.
- **Instalador automatizado (`install.sh`)** que configura Docker, Nginx, SSL (Let's Encrypt) e gera todas as chaves/segredos, permitindo escolher entre:
  - **PostgreSQL próprio no Docker** *(recomendado — isolado e mais estável para a Evolution API, sem tocar no banco atual do servidor)*, ou
  - **Banco já existente** (**PostgreSQL** ou **MySQL**).

---

## Arquitetura

```text
Internet (HTTPS via Nginx + Certbot)
   │
   ▼
https://seu-dominio.com
   │
   ▼
Gateway API + Painel Admin (Node.js 22 / TypeScript — 127.0.0.1:3000)
   ├── /                     → Painel Admin Web (SPA)
   ├── /api/admin/*          → API do Painel (JWT)
   ├── /api/v1/*             → API de Integração para outros sistemas (API Key)
   ├── /api/v1/openapi.json  → Especificação OpenAPI 3.0
   ├── /health               → Health check (Gateway, PostgreSQL, Evolution)
   ├── /internal/*           → Bloqueado no Nginx (recebe webhooks da Evolution)
   │
   └── Rede interna Docker (wa_gateway_net)
         ├── Evolution API v2 (evoapicloud/evolution-api)
         ├── Redis 7 (cache/fila da Evolution)
         └── PostgreSQL 16 (opcional via Docker)
                 │
                 ▼
         PostgreSQL (Docker ou externo) ou MySQL (externo)
         ├── Tabelas da Evolution API (Prisma)
         └── Tabelas do Gateway (prefixo gw_*)
```

> **Isolamento de tabelas:** O Gateway cria apenas tabelas com prefixo `gw_` (`gw_admins`, `gw_apps`, `gw_api_keys`, `gw_instances`, `gw_webhook_logs`, `gw_message_logs`), evitando qualquer conflito com as tabelas Prisma da Evolution API no mesmo banco.

---

## Instalação no Servidor Linux (com Git + Nginx)

1. Clone o repositório no servidor:
   ```bash
   git clone https://github.com/SEU_USUARIO/SEU_REPOSITORIO.git whatsapp-gateway
   cd whatsapp-gateway
   ```

2. Execute o script de instalação:
   ```bash
   chmod +x install.sh update.sh
   sudo ./install.sh
   ```

3. O instalador solicitará apenas:
   - **Modo de banco de dados**:
     - `1)` **Subir PostgreSQL 16 próprio no Docker** *(Recomendado — não mexe no banco existente do servidor)*
     - `2)` **Usar banco já existente** — informe `postgresql://usuario:senha@host:5432/banco` ou `mysql://usuario:senha@host:3306/banco`
   - **Domínio da aplicação** — ex: `api.seudominio.com.br`

O script automaticamente:
- Verifica/instala Docker, Docker Compose plugin e Nginx.
- Se optar por PostgreSQL no Docker, ativa o perfil `local-postgres`, cria o container com volume persistente (`postgres_data`) e gera usuário/senha automaticamente.
- Se usar banco externo em `localhost` ou `127.0.0.1`, converte automaticamente para `host.docker.internal` para acesso a partir dos containers Docker.
- Detecta automaticamente `postgresql://` ou `mysql://` tanto no Gateway quanto na Evolution API (`DATABASE_PROVIDER`).
- Gera segredos fortes no arquivo `.env` (`chmod 600`): `JWT_SECRET`, `INTERNAL_WEBHOOK_SECRET`, `EVOLUTION_API_KEY`, `REDIS_PASSWORD`, `POSTGRES_PASSWORD` e a senha inicial do administrador.
- Configura o proxy reverso do Nginx (compatível com Ubuntu/Debian `sites-available` e RHEL/Rocky `conf.d`).
- Bloqueia externamente a rota `/internal/`.
- Sobe `postgres` (se selecionado), `redis`, `evolution-api` e `gateway` via Docker Compose.
- Tenta emitir certificado HTTPS automaticamente com **Certbot (Let's Encrypt)**.
- Exibe no final a URL do painel, URL base da API e as credenciais iniciais de administrador.

### Instalação não-interativa (CI/CD ou automação)

```bash
# Opção 1: PostgreSQL próprio no Docker (recomendado)
sudo ./install.sh --local-postgres --domain "api.seudominio.com.br"

# Opção 2: PostgreSQL já existente
sudo ./install.sh \
  --db-url "postgresql://usuario:senha@host:5432/whatsapp_db" \
  --domain "api.seudominio.com.br"

# Opção 3: MySQL já existente
sudo ./install.sh \
  --db-url "mysql://usuario:senha@host:3306/whatsapp_db" \
  --domain "api.seudominio.com.br"
```

Outras flags opcionais: `--port 3000`, `--admin-email admin@exemplo.com`, `--no-ssl`, `--non-interactive`.

---

## Atualização após `git pull`

```bash
./update.sh
```

---

## Como integrar outras aplicações

1. Acesse o painel admin em `https://seu-dominio.com` e faça login.
2. Vá em **Aplicações & API Keys** → **+ Nova Aplicação**.
3. Configure nome, limite de instâncias, URL de webhook padrão e eventos desejados.
4. Copie a **API Key** (`wga_live_...`) e o **Webhook Secret** (`whsec_...`) exibidos.
5. Utilize a chave nas requisições para `/api/v1/*`:

### Headers de autenticação
```http
X-API-Key: wga_live_...
```
ou:
```http
Authorization: Bearer wga_live_...
```

### Principais endpoints (`/api/v1`)

| Método | Rota | Descrição |
|---|---|---|
| `GET` | `/me` | Dados da aplicação autenticada e limites |
| `GET` | `/instances` | Lista apenas as instâncias da aplicação |
| `POST` | `/instances` | Cria nova instância e retorna QR Code inicial |
| `GET` | `/instances/:name` | Detalhes de uma instância |
| `PATCH` | `/instances/:name` | Atualiza nome, webhook e metadata |
| `GET` | `/instances/:name/connect` | Gera QR Code base64 / Pairing Code (`?number=...`) |
| `GET` | `/instances/:name/status` | Consulta status real (`open`, `connecting`, `close`) |
| `POST` | `/instances/:name/restart` | Reinicia a sessão da instância |
| `POST` | `/instances/:name/logout` | Desconecta o WhatsApp |
| `DELETE` | `/instances/:name` | Exclui a instância |
| `PUT` | `/instances/:name/webhook` | Define webhook específico da instância |
| `POST` | `/instances/:name/messages/text` | Envia mensagem de texto |
| `POST` | `/instances/:name/messages/media` | Envia imagem, vídeo, áudio ou documento |
| `POST` | `/instances/:name/messages/audio` | Envia áudio como mensagem de voz |
| `POST` | `/instances/:name/messages/template` | Envia template aprovado da Meta (`WHATSAPP-BUSINESS`) |
| `POST` | `/instances/:name/contacts/check` | Verifica se números possuem WhatsApp |
| `GET` | `/webhook-logs` | Consulta histórico de entregas de webhook |
| `GET` | `/openapi.json` | Especificação OpenAPI 3.0 |

### Exemplo rápido (cURL)

Criar instância:
```bash
curl -X POST "https://api.seudominio.com.br/api/v1/instances" \
  -H "X-API-Key: wga_live_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "loja-matriz",
    "displayName": "Loja Matriz",
    "qrcode": true,
    "webhookUrl": "https://meu-sistema.com/webhooks/whatsapp"
  }'
```

Enviar mensagem de texto:
```bash
curl -X POST "https://api.seudominio.com.br/api/v1/instances/loja-matriz/messages/text" \
  -H "X-API-Key: wga_live_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
    "number": "5511999999999",
    "text": "Olá! Mensagem enviada via WhatsApp Gateway."
  }'
```

### Exemplo: criar instância usando a API Oficial da Meta (`WHATSAPP-BUSINESS`)

```bash
curl -X POST "https://api.seudominio.com.br/api/v1/instances" \
  -H "X-API-Key: wga_live_SUA_CHAVE" \
  -H "Content-Type: application/json" \
  -d '{
    "name": "meta-oficial-01",
    "displayName": "WhatsApp Oficial",
    "integration": "WHATSAPP-BUSINESS",
    "token": "EAA_SEU_TOKEN_PERMANENTE_META",
    "number": "SEU_PHONE_NUMBER_ID",
    "businessId": "SEU_WABA_ID",
    "webhookUrl": "https://meu-sistema.com/webhooks/whatsapp"
  }'
```

No painel **Meta for Developers → WhatsApp → Configuração → Webhook**, informe:
- **URL de Callback:** `https://api.seudominio.com.br/webhook/meta`
- **Verify Token:** o valor de `WA_BUSINESS_TOKEN_WEBHOOK` gerado no `.env` (também exibido com botão copiar no painel admin ao clicar em **Webhook Meta**).

### Validação de assinatura dos Webhooks (HMAC-SHA256)

Cada webhook enviado para sua aplicação contém os headers:
- `X-Webhook-Event`
- `X-Webhook-Instance`
- `X-Webhook-App`
- `X-Webhook-Timestamp`
- `X-Webhook-Signature: sha256=<hmac_hex>`

Exemplo em Node.js:
```js
import crypto from 'crypto';

function verifySignature(rawBody, headerSignature, webhookSecret) {
  const expected = 'sha256=' + crypto
    .createHmac('sha256', webhookSecret)
    .update(rawBody)
    .digest('hex');

  return crypto.timingSafeEqual(
    Buffer.from(expected),
    Buffer.from(headerSignature || ''),
  );
}
```

---

## Comandos úteis no servidor

```bash
# Ver status dos containers
sudo docker compose ps

# Ver logs em tempo real
sudo docker compose logs -f gateway
sudo docker compose logs -f evolution-api

# Reiniciar serviços
sudo docker compose restart

# Emitir SSL depois que o DNS propagar (caso não tenha ocorrido na instalação)
sudo certbot --nginx -d api.seudominio.com.br
```

---

## Estrutura do projeto

```text
├── Dockerfile
├── docker-compose.yml
├── install.sh
├── update.sh
├── .env.example
├── nginx/
│   └── evolution-gateway.conf.template
├── public/                 # Painel Admin Web (HTML/CSS/JS)
│   ├── index.html
│   ├── styles.css
│   └── app.js
└── src/                    # Gateway API (TypeScript/Express)
    ├── config.ts
    ├── db.ts
    ├── index.ts
    ├── types.ts
    ├── middleware/
    ├── routes/
    ├── services/
    └── utils/
```
