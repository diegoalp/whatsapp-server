#!/usr/bin/env bash
set -euo pipefail

# ==============================================================================
# Instalador Completo — WhatsApp API Gateway (Evolution API) + Nginx + SSL
# Suporta:
#   1) PostgreSQL próprio no Docker (recomendado, isolado e mais estável)
#   2) Banco já existente: PostgreSQL (postgresql://...) ou MySQL (mysql://...)
#
# Uso interativo:
#   chmod +x install.sh && sudo ./install.sh
#
# Uso não-interativo (opcional):
#   sudo ./install.sh --local-postgres --domain "api.exemplo.com"
#   sudo ./install.sh --db-url "mysql://user:pass@host:3306/db" --domain "api.exemplo.com"
#   sudo ./install.sh --db-url "postgresql://user:pass@host:5432/db" --domain "api.exemplo.com"
# ==============================================================================

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

# Cores
GREEN='\033[0;32m'
BLUE='\033[0;34m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BOLD='\033[1m'
NC='\033[0m'

log()  { echo -e "${BLUE}[INFO]${NC} $*"; }
ok()   { echo -e "${GREEN}[OK]${NC} $*"; }
warn() { echo -e "${YELLOW}[AVISO]${NC} $*"; }
err()  { echo -e "${RED}[ERRO]${NC} $*" >&2; }

DB_URL_ARG=""
LOCAL_POSTGRES_ARG="false"
DOMAIN_ARG=""
PORT_ARG="3000"
ADMIN_EMAIL_ARG=""
NO_SSL="false"
NON_INTERACTIVE="false"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --local-postgres)  LOCAL_POSTGRES_ARG="true"; shift ;;
    --db-url)          DB_URL_ARG="$2"; shift 2 ;;
    --domain)          DOMAIN_ARG="$2"; shift 2 ;;
    --port)            PORT_ARG="$2"; shift 2 ;;
    --admin-email)     ADMIN_EMAIL_ARG="$2"; shift 2 ;;
    --no-ssl)          NO_SSL="true"; shift ;;
    --non-interactive) NON_INTERACTIVE="true"; shift ;;
    -h|--help)
      cat <<EOF
Uso: sudo ./install.sh [opções]

Opções:
  --local-postgres     Sobe um PostgreSQL isolado no próprio Docker (recomendado)
  --db-url URL         Usa banco existente: postgresql://... ou mysql://...
  --domain DOMINIO     Domínio da aplicação (ex: api.seudominio.com.br)
  --port PORTA         Porta local do Gateway para o proxy do Nginx (padrão: 3000)
  --admin-email EMAIL  E-mail do administrador inicial (padrão: admin@<dominio>)
  --no-ssl             Pula tentativa automática de emissão SSL via Certbot
  --non-interactive    Não faz perguntas interativas (exige --domain e --local-postgres ou --db-url)
EOF
      exit 0
      ;;
    *)
      err "Opção desconhecida: $1"
      exit 1
      ;;
  esac
done

# Helper para sudo quando não estiver como root
SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]]; then
  if command -v sudo >/dev/null 2>&1; then
    SUDO="sudo"
  else
    err "Execute este script como root ou instale sudo."
    exit 1
  fi
fi

# Detecta gerenciador de pacotes Linux
PKG_MGR=""
if command -v apt-get >/dev/null 2>&1; then
  PKG_MGR="apt"
elif command -v dnf >/dev/null 2>&1; then
  PKG_MGR="dnf"
elif command -v yum >/dev/null 2>&1; then
  PKG_MGR="yum"
fi

generate_secret() {
  local bytes="${1:-32}"
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$bytes"
  else
    tr -dc 'A-Za-z0-9' </dev/urandom | head -c "$((bytes * 2))"
  fi
}

generate_password() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 18 | tr -d '/+=' | head -c 20
  else
    tr -dc 'A-Za-z0-9' </dev/urandom | head -c 20
  fi
}

read_env_value() {
  local key="$1"
  local file="$2"
  if [[ -f "$file" ]]; then
    local line
    line="$(grep -E "^${key}=" "$file" | tail -n 1 || true)"
    if [[ -n "$line" ]]; then
      local val="${line#*=}"
      val="${val%\"}"
      val="${val#\"}"
      val="${val%\'}"
      val="${val#\'}"
      echo "$val"
    fi
  fi
}

# Reescreve localhost / 127.0.0.1 para host.docker.internal (banco instalado no host Linux)
rewrite_localhost_for_docker() {
  local url="$1"
  echo "$url" | sed -E 's#(@)(localhost|127\.0\.0\.1)([:/?]|$)#\1host.docker.internal\3#'
}

# Garante ?schema=public para o Prisma da Evolution em PostgreSQL
ensure_pg_prisma_schema() {
  local url="$1"
  if [[ "$url" == *"schema="* ]]; then
    echo "$url"
  elif [[ "$url" == *"?"* ]]; then
    echo "${url}&schema=public"
  else
    echo "${url}?schema=public"
  fi
}

port_in_use() {
  local p="$1"
  if command -v ss >/dev/null 2>&1; then
    ss -tlnH "sport = :${p}" 2>/dev/null | grep -q .
  elif command -v lsof >/dev/null 2>&1; then
    lsof -iTCP:"${p}" -sTCP:LISTEN >/dev/null 2>&1
  else
    return 1
  fi
}

normalize_domain() {
  local d="$1"
  d="${d#http://}"
  d="${d#https://}"
  d="${d%%/*}"
  d="${d%%:*}"
  echo "$d" | tr '[:upper:]' '[:lower:]' | tr -d '[:space:]'
}

echo ""
echo -e "${BOLD}${GREEN}================================================================${NC}"
echo -e "${BOLD}  WhatsApp API Gateway (Evolution API) — Instalador Linux       ${NC}"
echo -e "${BOLD}${GREEN}================================================================${NC}"
echo ""

# ------------------------------------------------------------------------------
# 1. Lê valores existentes (re-execução segura preserva segredos!)
# ------------------------------------------------------------------------------
EXISTING_DB=""
EXISTING_PROFILES=""
EXISTING_PG_DB=""
EXISTING_PG_USER=""
EXISTING_PG_PASS=""
EXISTING_DOMAIN=""
EXISTING_PORT=""
EXISTING_ADMIN_EMAIL=""
EXISTING_ADMIN_PASSWORD=""
EXISTING_JWT=""
EXISTING_EVO_KEY=""
EXISTING_REDIS_PASS=""
EXISTING_WH_SECRET=""
EXISTING_META_TOKEN=""

if [[ -f ".env" ]]; then
  EXISTING_DB="$(read_env_value "DATABASE_URL" ".env")"
  EXISTING_PROFILES="$(read_env_value "COMPOSE_PROFILES" ".env")"
  EXISTING_PG_DB="$(read_env_value "POSTGRES_DB" ".env")"
  EXISTING_PG_USER="$(read_env_value "POSTGRES_USER" ".env")"
  EXISTING_PG_PASS="$(read_env_value "POSTGRES_PASSWORD" ".env")"
  EXISTING_DOMAIN="$(read_env_value "APP_DOMAIN" ".env")"
  EXISTING_PORT="$(read_env_value "APP_PORT" ".env")"
  EXISTING_ADMIN_EMAIL="$(read_env_value "ADMIN_EMAIL" ".env")"
  EXISTING_ADMIN_PASSWORD="$(read_env_value "ADMIN_PASSWORD" ".env")"
  EXISTING_JWT="$(read_env_value "JWT_SECRET" ".env")"
  EXISTING_EVO_KEY="$(read_env_value "EVOLUTION_API_KEY" ".env")"
  EXISTING_REDIS_PASS="$(read_env_value "REDIS_PASSWORD" ".env")"
  EXISTING_WH_SECRET="$(read_env_value "INTERNAL_WEBHOOK_SECRET" ".env")"
  EXISTING_META_TOKEN="$(read_env_value "WA_BUSINESS_TOKEN_WEBHOOK" ".env")"
  warn "Arquivo .env existente detectado. Segredos existentes serão preservados."
fi

# ------------------------------------------------------------------------------
# 2. Escolha do Banco de Dados (Docker Postgres OU Banco Existente PG/MySQL)
# ------------------------------------------------------------------------------
USE_LOCAL_POSTGRES="false"
DB_URL=""
COMPOSE_PROFILES=""
DATABASE_PROVIDER="postgresql"
POSTGRES_DB="${EXISTING_PG_DB:-evolution_gateway}"
POSTGRES_USER="${EXISTING_PG_USER:-evolution}"
POSTGRES_PASSWORD="${EXISTING_PG_PASS:-$(generate_secret 18)}"

if [[ "$LOCAL_POSTGRES_ARG" == "true" ]]; then
  USE_LOCAL_POSTGRES="true"
elif [[ -n "$DB_URL_ARG" ]]; then
  DB_URL="$DB_URL_ARG"
elif [[ "$NON_INTERACTIVE" == "true" ]]; then
  err "Em modo --non-interactive, informe --local-postgres ou --db-url."
  exit 1
elif [[ -n "$EXISTING_DB" ]]; then
  echo -e "${BOLD}Banco de dados atual detectado no .env${NC}"
  read -r -p "Pressione Enter para manter atual, digite 'docker' para PostgreSQL no Docker, ou cole nova URL: " DB_CHOICE
  if [[ "$DB_CHOICE" == "docker" ]]; then
    USE_LOCAL_POSTGRES="true"
  elif [[ -n "$DB_CHOICE" ]]; then
    DB_URL="$DB_CHOICE"
  else
    DB_URL="$EXISTING_DB"
    if [[ "$EXISTING_PROFILES" == *"local-postgres"* ]]; then
      USE_LOCAL_POSTGRES="true"
    fi
  fi
else
  echo -e "${BOLD}Como deseja configurar o banco de dados?${NC}"
  echo "  1) Subir PostgreSQL próprio no Docker (Recomendado — isolado e mais estável para a Evolution)"
  echo "  2) Usar um banco já existente (PostgreSQL ou MySQL)"
  echo ""
  read -r -p "Escolha [1]: " DB_MODE
  DB_MODE="${DB_MODE:-1}"

  if [[ "$DB_MODE" == "1" ]]; then
    USE_LOCAL_POSTGRES="true"
  else
    echo ""
    echo -e "${BOLD}Informe a string de conexão do banco existente${NC}"
    echo "  PostgreSQL: postgresql://usuario:senha@host:5432/whatsapp_db"
    echo "  MySQL:      mysql://usuario:senha@host:3306/whatsapp_db"
    read -r -p "DATABASE_URL: " DB_URL
  fi
fi

if [[ "$USE_LOCAL_POSTGRES" == "true" ]]; then
  COMPOSE_PROFILES="local-postgres"
  DATABASE_PROVIDER="postgresql"
  DOCKER_DB_URL="postgresql://${POSTGRES_USER}:${POSTGRES_PASSWORD}@postgres:5432/${POSTGRES_DB}"
  EVOLUTION_DB_URL="${DOCKER_DB_URL}?schema=public"
  DB_LABEL="PostgreSQL (Docker interno)"
  ok "Será criado um container PostgreSQL 16 isolado no Docker."
else
  # Normaliza prefixos postgres:// e mysql2://
  if [[ "$DB_URL" == postgres://* ]]; then
    DB_URL="postgresql://${DB_URL#postgres://}"
  elif [[ "$DB_URL" == mysql2://* ]]; then
    DB_URL="mysql://${DB_URL#mysql2://}"
  fi

  if [[ "$DB_URL" =~ ^postgresql:// ]]; then
    DATABASE_PROVIDER="postgresql"
    DOCKER_DB_URL="$(rewrite_localhost_for_docker "$DB_URL")"
    EVOLUTION_DB_URL="$(ensure_pg_prisma_schema "$DOCKER_DB_URL")"
    DB_LABEL="PostgreSQL (externo)"
  elif [[ "$DB_URL" =~ ^mysql:// ]]; then
    DATABASE_PROVIDER="mysql"
    DOCKER_DB_URL="$(rewrite_localhost_for_docker "$DB_URL")"
    # Remove eventual ?schema=... em URLs MySQL
    EVOLUTION_DB_URL="$(echo "$DOCKER_DB_URL" | sed -E 's#([?&])schema=[^&]*&?#\1#g; s#[?&]$##')"
    DB_LABEL="MySQL (externo)"
    warn "Usando MySQL externo. O Gateway e a Evolution API suportam MySQL, mas caso note alguma incompatibilidade de migration na Evolution, prefira a opção 1 (PostgreSQL no Docker)."
  else
    err "A conexão deve começar com postgresql://, postgres:// ou mysql://"
    exit 1
  fi

  if [[ "$DOCKER_DB_URL" != "$DB_URL" ]]; then
    warn "Detectado banco em localhost/127.0.0.1 — usando 'host.docker.internal' dentro dos containers."
    warn "Certifique-se de que o banco do host aceita conexões da rede Docker."
  fi
fi

# ------------------------------------------------------------------------------
# 3. Domínio e Porta
# ------------------------------------------------------------------------------
APP_DOMAIN="$DOMAIN_ARG"
if [[ -z "$APP_DOMAIN" ]]; then
  if [[ "$NON_INTERACTIVE" == "true" ]]; then
    err "Em modo --non-interactive, informe --domain."
    exit 1
  fi
  if [[ -n "$EXISTING_DOMAIN" ]]; then
    read -r -p "Domínio da aplicação [$EXISTING_DOMAIN]: " APP_DOMAIN
    APP_DOMAIN="${APP_DOMAIN:-$EXISTING_DOMAIN}"
  else
    echo ""
    echo -e "${BOLD}Informe o domínio onde a API e o Painel ficarão disponíveis${NC}"
    echo "Exemplo: api.seudominio.com.br"
    read -r -p "Domínio: " APP_DOMAIN
  fi
fi

APP_DOMAIN="$(normalize_domain "$APP_DOMAIN")"
if [[ -z "$APP_DOMAIN" || "$APP_DOMAIN" != *.* ]]; then
  err "Domínio inválido: '$APP_DOMAIN'"
  exit 1
fi

APP_PORT="${EXISTING_PORT:-$PORT_ARG}"
if [[ "$PORT_ARG" != "3000" ]]; then
  APP_PORT="$PORT_ARG"
fi

if port_in_use "$APP_PORT"; then
  if ! (command -v docker >/dev/null 2>&1 && $SUDO docker ps --format '{{.Names}}' 2>/dev/null | grep -q '^wa_gateway_api$'); then
    warn "A porta local $APP_PORT já está em uso por outro processo."
    while port_in_use "$APP_PORT"; do
      APP_PORT=$((APP_PORT + 1))
    done
    ok "Usando porta local livre automaticamente: $APP_PORT"
  fi
fi

# ------------------------------------------------------------------------------
# 4. Dependências do sistema (Docker, Docker Compose, Nginx, curl, openssl)
# ------------------------------------------------------------------------------
log "Verificando dependências do sistema..."

if ! command -v curl >/dev/null 2>&1 || ! command -v openssl >/dev/null 2>&1; then
  if [[ "$PKG_MGR" == "apt" ]]; then
    $SUDO apt-get update -y
    $SUDO apt-get install -y curl openssl ca-certificates
  elif [[ "$PKG_MGR" == "dnf" || "$PKG_MGR" == "yum" ]]; then
    $SUDO "$PKG_MGR" install -y curl openssl ca-certificates
  fi
fi

if ! command -v docker >/dev/null 2>&1; then
  log "Docker não encontrado. Instalando Docker..."
  curl -fsSL https://get.docker.com | $SUDO sh
  $SUDO systemctl enable --now docker || true
  ok "Docker instalado com sucesso."
else
  ok "Docker já instalado."
fi

if ! $SUDO docker compose version >/dev/null 2>&1; then
  log "Instalando plugin Docker Compose..."
  if [[ "$PKG_MGR" == "apt" ]]; then
    $SUDO apt-get update -y
    $SUDO apt-get install -y docker-compose-plugin
  elif [[ "$PKG_MGR" == "dnf" || "$PKG_MGR" == "yum" ]]; then
    $SUDO "$PKG_MGR" install -y docker-compose-plugin
  else
    err "Não foi possível instalar o plugin docker-compose automaticamente."
    exit 1
  fi
fi

if ! command -v nginx >/dev/null 2>&1; then
  log "Nginx não encontrado. Instalando Nginx..."
  if [[ "$PKG_MGR" == "apt" ]]; then
    $SUDO apt-get update -y
    $SUDO apt-get install -y nginx
  elif [[ "$PKG_MGR" == "dnf" || "$PKG_MGR" == "yum" ]]; then
    $SUDO "$PKG_MGR" install -y nginx
  else
    err "Instale o Nginx manualmente e execute o script novamente."
    exit 1
  fi
  $SUDO systemctl enable --now nginx || true
  ok "Nginx instalado com sucesso."
else
  ok "Nginx já instalado."
fi

# ------------------------------------------------------------------------------
# 5. Geração do arquivo .env seguro
# ------------------------------------------------------------------------------
ADMIN_EMAIL="${ADMIN_EMAIL_ARG:-${EXISTING_ADMIN_EMAIL:-admin@${APP_DOMAIN}}}"
ADMIN_PASSWORD="${EXISTING_ADMIN_PASSWORD:-$(generate_password)}"
JWT_SECRET="${EXISTING_JWT:-$(generate_secret 32)}"
INTERNAL_WEBHOOK_SECRET="${EXISTING_WH_SECRET:-$(generate_secret 24)}"
EVOLUTION_API_KEY="${EXISTING_EVO_KEY:-$(generate_secret 24)}"
WA_BUSINESS_TOKEN_WEBHOOK="${EXISTING_META_TOKEN:-$(generate_secret 20)}"
REDIS_PASSWORD="${EXISTING_REDIS_PASS:-$(generate_secret 18)}"

APP_PUBLIC_URL="https://${APP_DOMAIN}"
if [[ "$NO_SSL" == "true" ]]; then
  APP_PUBLIC_URL="http://${APP_DOMAIN}"
fi

log "Gerando arquivo .env..."
cat > .env <<EOF
# Gerado automaticamente por ./install.sh em $(date -u +"%Y-%m-%dT%H:%M:%SZ")
NODE_ENV=production
APP_NAME="WhatsApp API Gateway"
APP_DOMAIN='${APP_DOMAIN}'
APP_PUBLIC_URL='${APP_PUBLIC_URL}'
APP_PORT='${APP_PORT}'

COMPOSE_PROFILES='${COMPOSE_PROFILES}'
POSTGRES_DB='${POSTGRES_DB}'
POSTGRES_USER='${POSTGRES_USER}'
POSTGRES_PASSWORD='${POSTGRES_PASSWORD}'

DATABASE_PROVIDER='${DATABASE_PROVIDER}'
DATABASE_URL='${DOCKER_DB_URL}'
EVOLUTION_DATABASE_URL='${EVOLUTION_DB_URL}'
DATABASE_SSL='auto'

ADMIN_NAME='Administrador'
ADMIN_EMAIL='${ADMIN_EMAIL}'
ADMIN_PASSWORD='${ADMIN_PASSWORD}'

JWT_SECRET='${JWT_SECRET}'
JWT_EXPIRES_IN='24h'
INTERNAL_WEBHOOK_SECRET='${INTERNAL_WEBHOOK_SECRET}'

EVOLUTION_IMAGE='evoapicloud/evolution-api:latest'
EVOLUTION_API_URL='http://evolution-api:8080'
EVOLUTION_API_KEY='${EVOLUTION_API_KEY}'
WA_BUSINESS_TOKEN_WEBHOOK='${WA_BUSINESS_TOKEN_WEBHOOK}'
EVOLUTION_DEL_INSTANCE='false'
EVOLUTION_LOG_LEVEL='ERROR,WARN,INFO'

REDIS_PASSWORD='${REDIS_PASSWORD}'
GATEWAY_INTERNAL_URL='http://gateway:3000'

WEBHOOK_TIMEOUT_MS='10000'
CORS_ORIGINS='*'
RATE_LIMIT_MAX_PER_MIN='240'
LOG_LEVEL='info'
EOF
chmod 600 .env
ok "Arquivo .env salvo com permissão 600."

# ------------------------------------------------------------------------------
# 6. Configuração do Nginx (reverse proxy)
# ------------------------------------------------------------------------------
log "Configurando Nginx para ${APP_DOMAIN} -> 127.0.0.1:${APP_PORT}..."

NGINX_CONF_CONTENT="$(sed -e "s/__APP_DOMAIN__/${APP_DOMAIN}/g" -e "s/__APP_PORT__/${APP_PORT}/g" nginx/evolution-gateway.conf.template)"

if [[ -d /etc/nginx/sites-available ]]; then
  NGINX_TARGET="/etc/nginx/sites-available/${APP_DOMAIN}.conf"
  echo "$NGINX_CONF_CONTENT" | $SUDO tee "$NGINX_TARGET" >/dev/null
  $SUDO ln -sf "$NGINX_TARGET" "/etc/nginx/sites-enabled/${APP_DOMAIN}.conf"
else
  NGINX_TARGET="/etc/nginx/conf.d/${APP_DOMAIN}.conf"
  echo "$NGINX_CONF_CONTENT" | $SUDO tee "$NGINX_TARGET" >/dev/null
fi

$SUDO nginx -t
$SUDO systemctl reload nginx || $SUDO systemctl restart nginx
ok "Nginx configurado e recarregado (${NGINX_TARGET})."

# ------------------------------------------------------------------------------
# 7. Subida dos containers
# ------------------------------------------------------------------------------
log "Construindo e iniciando containers Docker..."
if [[ "$USE_LOCAL_POSTGRES" == "true" ]]; then
  $SUDO docker compose pull postgres redis evolution-api || true
  log "Iniciando PostgreSQL e Redis internos..."
  $SUDO docker compose up -d postgres redis
  for i in $(seq 1 30); do
    if $SUDO docker exec wa_gateway_postgres pg_isready -U "$POSTGRES_USER" -d "$POSTGRES_DB" >/dev/null 2>&1; then
      ok "PostgreSQL Docker pronto!"
      break
    fi
    sleep 2
  done
else
  $SUDO docker compose pull redis evolution-api || true
fi

$SUDO docker compose up -d --build

log "Aguardando inicialização do Gateway API..."
HEALTH_OK="false"
for i in $(seq 1 35); do
  if curl -sf "http://127.0.0.1:${APP_PORT}/health" >/dev/null 2>&1; then
    HEALTH_OK="true"
    break
  fi
  sleep 2
done

if [[ "$HEALTH_OK" == "true" ]]; then
  ok "Gateway API respondeu em http://127.0.0.1:${APP_PORT}/health"
else
  warn "O Gateway ainda está inicializando. Verifique os logs com: sudo docker compose logs -f gateway"
fi

# ------------------------------------------------------------------------------
# 8. SSL automático via Certbot (Let's Encrypt)
# ------------------------------------------------------------------------------
SSL_STATUS="Não configurado (--no-ssl)"
if [[ "$NO_SSL" != "true" ]]; then
  if ! command -v certbot >/dev/null 2>&1; then
    log "Instalando Certbot para SSL automático..."
    if [[ "$PKG_MGR" == "apt" ]]; then
      $SUDO apt-get update -y && $SUDO apt-get install -y certbot python3-certbot-nginx || true
    elif [[ "$PKG_MGR" == "dnf" || "$PKG_MGR" == "yum" ]]; then
      $SUDO "$PKG_MGR" install -y certbot python3-certbot-nginx || true
    fi
  fi

  if command -v certbot >/dev/null 2>&1; then
    log "Tentando emitir certificado SSL (Let's Encrypt) para ${APP_DOMAIN}..."
    if $SUDO certbot --nginx -d "$APP_DOMAIN" --non-interactive --agree-tos -m "$ADMIN_EMAIL" --redirect; then
      SSL_STATUS="HTTPS ativo (Let's Encrypt)"
      ok "SSL configurado com sucesso!"
    else
      warn "Não foi possível emitir o certificado SSL agora (provavelmente o DNS ainda não aponta para este servidor)."
      SSL_STATUS="Pendente — execute: sudo certbot --nginx -d ${APP_DOMAIN}"
      APP_PUBLIC_URL="http://${APP_DOMAIN}"
      sed -i.bak "s|^APP_PUBLIC_URL=.*|APP_PUBLIC_URL='http://${APP_DOMAIN}'|" .env && rm -f .env.bak
      $SUDO docker compose up -d gateway evolution-api
    fi
  else
    SSL_STATUS="Certbot não disponível"
  fi
fi

# ------------------------------------------------------------------------------
# 9. Resumo final
# ------------------------------------------------------------------------------
echo ""
echo -e "${BOLD}${GREEN}================================================================${NC}"
echo -e "${BOLD}  Instalação concluída!                                         ${NC}"
echo -e "${BOLD}${GREEN}================================================================${NC}"
echo -e "  ${BOLD}Painel Admin:${NC}   ${APP_PUBLIC_URL}"
echo -e "  ${BOLD}API v1 Base:${NC}    ${APP_PUBLIC_URL}/api/v1"
echo -e "  ${BOLD}OpenAPI JSON:${NC}   ${APP_PUBLIC_URL}/api/v1/openapi.json"
echo -e "  ${BOLD}Webhook Meta:${NC}   ${APP_PUBLIC_URL}/webhook/meta"
echo -e "  ${BOLD}Health Check:${NC}   ${APP_PUBLIC_URL}/health"
echo -e "  ${BOLD}Banco de Dados:${NC} ${DB_LABEL}"
echo -e "  ${BOLD}SSL:${NC}            ${SSL_STATUS}"
echo -e "----------------------------------------------------------------"
echo -e "  ${BOLD}Admin E-mail:${NC}   ${ADMIN_EMAIL}"
echo -e "  ${BOLD}Admin Senha:${NC}    ${ADMIN_PASSWORD}"
echo -e "----------------------------------------------------------------"
echo -e "  ${YELLOW}Salve essas credenciais e altere a senha no primeiro login!${NC}"
echo -e "  ${BOLD}Logs:${NC}           sudo docker compose logs -f"
echo -e "  ${BOLD}Atualizar:${NC}      ./update.sh"
echo -e "${BOLD}${GREEN}================================================================${NC}"
echo ""
