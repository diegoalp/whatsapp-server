#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$SCRIPT_DIR"

SUDO=""
if [[ "${EUID:-$(id -u)}" -ne 0 ]] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

echo "==> Atualizando repositório git..."
git pull --ff-only

echo "==> Atualizando imagem da Evolution API e reconstruindo Gateway..."
$SUDO docker compose pull evolution-api redis
$SUDO docker compose up -d --build

echo "==> Verificando saúde da aplicação..."
APP_PORT="$(grep -E '^APP_PORT=' .env | tail -n 1 | cut -d= -f2- | tr -d "'\"")"
APP_PORT="${APP_PORT:-3000}"

for i in $(seq 1 20); do
  if curl -sf "http://127.0.0.1:${APP_PORT}/health" >/dev/null 2>&1; then
    echo "OK: Aplicação atualizada e saudável!"
    exit 0
  fi
  sleep 2
done

echo "AVISO: A aplicação ainda está inicializando. Verifique: sudo docker compose logs -f gateway"
