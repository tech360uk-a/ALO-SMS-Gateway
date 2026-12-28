#!/usr/bin/env bash
set -euo pipefail

# ALO Gateway Platform — Easy, Hardened Ubuntu Installer & Updater
# Usage:
#   bash platform/scripts/install-ubuntu.sh install   # First-time setup + start
#   bash platform/scripts/install-ubuntu.sh update    # Pull latest + rebuild + migrate
#   bash platform/scripts/install-ubuntu.sh health    # Check running service health
#   bash platform/scripts/install-ubuntu.sh status    # Show container status

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PLATFORM_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
REPO_DIR="$(cd "${PLATFORM_DIR}/.." && pwd)"
ENV_FILE="${PLATFORM_DIR}/.env"
ENV_EXAMPLE="${PLATFORM_DIR}/.env.example"

MODE="${1:-install}"

require_cmd() {
  if ! command -v "$1" >/dev/null 2>&1; then
    echo "ERROR: Required command '$1' is not installed." >&2
    exit 1
  fi
}

rand_hex() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "$1"
  else
    python3 -c "import secrets; print(secrets.token_hex($1))"
  fi
}

ensure_env() {
  if [[ ! -f "${ENV_FILE}" ]]; then
    echo "Creating ${ENV_FILE} from .env.example..."
    cp "${ENV_EXAMPLE}" "${ENV_FILE}"
    chmod 600 "${ENV_FILE}"

    local pg_pass jwt_secret enc_key
    pg_pass="$(rand_hex 24)"
    jwt_secret="$(rand_hex 32)"
    enc_key="$(rand_hex 32)"

    sed -i "s|POSTGRES_PASSWORD=CHANGE_ME_strong_password|POSTGRES_PASSWORD=${pg_pass}|g" "${ENV_FILE}"
    sed -i "s|DATABASE_URL=postgresql://alo_gateway:CHANGE_ME_strong_password@postgres:5432/alo_gateway?schema=public|DATABASE_URL=postgresql://alo_gateway:${pg_pass}@postgres:5432/alo_gateway?schema=public|g" "${ENV_FILE}"
    sed -i "s|JWT_SECRET=CHANGE_ME_long_random_secret|JWT_SECRET=${jwt_secret}|g" "${ENV_FILE}"
    sed -i "s|ENCRYPTION_KEY=CHANGE_ME_64_hex_chars|ENCRYPTION_KEY=${enc_key}|g" "${ENV_FILE}"

    echo "Generated strong random secrets in ${ENV_FILE} (mode 600)."
    echo "ACTION REQUIRED: Review ${ENV_FILE} and set DOMAIN, CORS_ORIGINS, CERTBOT_EMAIL, and optional SUPER_ADMIN_* / WHATSAPP_* values."
  else
    chmod 600 "${ENV_FILE}"
  fi
}

check_secrets() {
  if grep -q "CHANGE_ME_" "${ENV_FILE}"; then
    echo "ERROR: ${ENV_FILE} still contains CHANGE_ME_ placeholders. Please update them before starting." >&2
    exit 1
  fi
}

run_install() {
  require_cmd docker
  docker compose version >/dev/null
  ensure_env
  check_secrets

  cd "${PLATFORM_DIR}"
  echo "Starting core services (postgres, redis, backend, worker, frontend)..."
  docker compose up -d --build postgres redis backend worker frontend

  echo "Waiting briefly for backend startup..."
  sleep 5
  echo "Applying database migrations..."
  docker compose exec -T backend npx prisma migrate deploy

  echo ""
  echo "Core stack is up. Next steps:"
  echo "  1. Configure TLS certificates for your DOMAIN (see platform/README.md)."
  echo "  2. Start Nginx: cd ${PLATFORM_DIR} && docker compose up -d nginx"
  echo "  3. Verify health: bash ${SCRIPT_DIR}/install-ubuntu.sh health"
}

run_update() {
  require_cmd git
  require_cmd docker
  docker compose version >/dev/null
  ensure_env
  check_secrets

  cd "${REPO_DIR}"
  echo "Pulling latest main branch..."
  git pull origin main

  cd "${PLATFORM_DIR}"
  echo "Rebuilding and restarting services..."
  docker compose up -d --build
  docker compose exec -T backend npx prisma migrate deploy
  echo "Update complete."
}

run_health() {
  cd "${PLATFORM_DIR}"
  docker compose ps
  echo ""
  echo "Checking backend container health..."
  docker compose exec -T backend node -e "fetch('http://127.0.0.1:3000/api/communication/v1/health').then(r=>{console.log('HTTP',r.status);process.exit(r.ok?0:1)}).catch(e=>{console.error(e.message);process.exit(1)})" || true
}

run_status() {
  cd "${PLATFORM_DIR}"
  docker compose ps
}

case "${MODE}" in
  install) run_install ;;
  update)  run_update ;;
  health)  run_health ;;
  status)  run_status ;;
  *)
    echo "Usage: $0 {install|update|health|status}" >&2
    exit 1
    ;;
esac
