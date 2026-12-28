# ALO Gateway platform (independent cloud backend + portals)

This directory is the self-hostable cloud platform for the ALO Gateway Android
app. It has **no runtime dependency on any ALO Labs core service**: the Android
app talks to this backend over authenticated outbound HTTPS only (enrollment,
heartbeat, job polling, status reports, inbound SMS forwarding). No inbound
ports are ever opened toward phones.

## Stack

| Piece     | Technology                                   |
|-----------|----------------------------------------------|
| Backend   | NestJS + TypeScript (`backend/`)             |
| Database  | PostgreSQL 16 via Prisma (`backend/prisma/`) |
| Queues    | Redis 7 + BullMQ (worker in `backend/src/worker.ts`) |
| Frontend  | Next.js 14 customer portal + Super Admin (`frontend/`) |
| Edge      | Nginx TLS termination (`nginx/`)             |
| Certs     | Let's Encrypt (certbot on the host)          |

## Manual Ubuntu Deployment (GitHub `main` → Ubuntu Server)

> **No GitHub auto-deployment is used or required.** The owner clones or pulls the `main` branch directly on the Ubuntu host and runs Docker Compose locally. No GitHub-hosted runner or GitHub Actions workflow is required to deploy to production.

### 1. Initial deployment

```bash
git clone <GITHUB_REPOSITORY_URL> alo-gateway
cd alo-gateway
cp platform/.env.example platform/.env
chmod 600 platform/.env
# Edit platform/.env and fill real secrets (NEVER commit this file):
#   POSTGRES_PASSWORD, DATABASE_URL, JWT_SECRET (openssl rand -hex 32),
#   ENCRYPTION_KEY (openssl rand -hex 32), CORS_ORIGINS, DOMAIN, CERTBOT_EMAIL
# Optional first-run bootstrap: SUPER_ADMIN_EMAIL, SUPER_ADMIN_PASSWORD, OWNER_PHONES

cd platform
docker compose up -d --build postgres redis backend worker frontend
docker compose exec backend npm run prisma:seed   # plans + optional super admin / owner contacts
```

The `backend` container automatically runs `npx prisma migrate deploy` on startup across all 5 ordered migrations under `backend/prisma/migrations/`.

### 2. HTTPS certificate issuance & Nginx startup

Before starting `nginx`, provision TLS certificates for `$DOMAIN` (e.g., via host `certbot certonly --standalone` on port 80 while `nginx` is stopped), copy or bind `/etc/letsencrypt` into the `certs` Docker volume, then start `nginx`:

```bash
# Example: issue cert on host (stop anything bound to port 80 first)
sudo certbot certonly --standalone -d "$DOMAIN" --email "$CERTBOT_EMAIL" --agree-tos --no-eff-email

# Copy host certs into the named Compose volume `certs`
docker volume create platform_certs
docker run --rm -v /etc/letsencrypt:/src:ro -v platform_certs:/dst alpine \
  sh -c "cp -aL /src/. /dst/"

docker compose up -d nginx
```

### 3. Subsequent updates (`main` branch)

```bash
cd alo-gateway
git pull origin main
cd platform
docker compose up -d --build
```

The `backend` container re-runs `npx prisma migrate deploy` safely on startup (idempotent). No manual source-file editing is required on Ubuntu.

### 4. Health checks

```bash
cd alo-gateway/platform
docker compose ps
docker compose exec backend node -e "fetch('http://127.0.0.1:3000/health').then(async r=>{console.log(r.status,await r.text());process.exit(r.ok?0:1)})"
curl -fsS "https://<DOMAIN>/health"
docker compose logs --tail=50 backend worker frontend nginx
```

### 5. Backup, restore & rollback

```bash
# 1) Create verified backup (pg_dump + config archive + .sha256 sidecars)
bash deploy/ubuntu/backup-platform.sh

# 2) Isolated restore test (safe — loads into throwaway DB, never touches production)
bash deploy/ubuntu/restore-platform.sh platform/backups/<db-TIMESTAMP.sql.gz>

# 3) Application rollback to a previous Git commit
cd alo-gateway
git log -n 5 --oneline
git checkout <PREVIOUS_COMMIT_SHA>
cd platform
docker compose up -d --build
```

> **Production DB restore** requires explicit dual confirmation (`CONFIRM_RESTORE=restore-production FORCE_DB_RESTORE=true`) and automatically writes a fresh safety dump before overwriting data.

### 6. Android application build (manual)

Android source and Gradle files live in this same repository. Open the root directory in Android Studio (or run `./gradlew :app:assembleDebug` with JDK 17) to build locally. Signed Play/production builds require your owner-controlled keystore via `KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_ALIAS`, and `KEY_PASSWORD` (see `docs/RELEASING.md`).

> **Note:** Live WhatsApp Cloud API delivery/templates and webhooks remain **`BLOCKED`** until valid Meta Business Platform credentials are configured in **Admin → Delivery administration** (`/admin/delivery`). See `docs/WHATSAPP_SMART_DELIVERY_SETUP.md` and `docs/WHATSAPP_WEBHOOKS.md`.


## Environment (platform/.env)

- `POSTGRES_USER/PASSWORD/DB`, `DATABASE_URL`
- `REDIS_URL`
- `JWT_SECRET` — access-token signing secret (required, fail-fast if unset)
- `ENCRYPTION_KEY` — 32 bytes hex/base64 (`openssl rand -hex 32`); encrypts device
  secrets, webhook secrets, SMTP passwords at rest
- `CORS_ORIGINS` — comma-separated dashboard origins
- `SUPER_ADMIN_EMAIL/SUPER_ADMIN_PASSWORD` — seed only; remove after first seed
- `OWNER_PHONES` — comma-separated E.164 owner numbers for bootstrap; only
  SHA-256 hash + last 2 digits are stored, status starts `PENDING_VERIFICATION`
- `DOMAIN`, `CERTBOT_EMAIL`

## Android compatibility (existing contract, implemented exactly)

Base paths under `/api/internal/communication/`:

- `POST devices/enroll` — public; consumes a single-use enrollment/pairing
  token (SHA-256 checked), returns `deviceToken` + `deviceSecret` (stored
  hashed/encrypted server-side), 90-day expiry, device policy.
- `POST devices/heartbeat` — Bearer device token + `X-ALO-Device-Id/Timestamp/Signature`
  (HMAC `deviceId:timestamp:heartbeat`, ±5 min).
- `POST devices/token/rotate`, `POST devices/revoke` — Bearer device token.
- `GET jobs/poll?deviceId&limit` — assigns QUEUED messages to this device and
  returns them as `RemoteSmsJobDto`.
- `POST jobs/{jobId}/status` — signed `deviceId:jobId:status:timestamp`;
  monotonic mapping `in_flight/submitted → SENDING`, `sent → SENT`,
  `delivered → DELIVERED`, `unknown → UNKNOWN`, `rate_limited → QUEUED`.
- `POST devices/inbound` — deduplicated by (device, messageId); STOP/START
  auto-applies consent suppression/opt-in.

Public hub API under `/api/communication/v1/` (`health`, `usage`, `sms/send`,
`email/send`, `otp/send`, `otp/verify`) requires a scoped customer API key
(`x-api-key` or `Authorization: Bearer alo_live_…`). Keys are high-entropy,
shown once, stored as SHA-256, with scopes, expiry, rotation, revocation,
per-key rate limiting (600/min), and audit logging.

## Core flows

1. **Register** → user + personal organization (FREE plan) → login → JWT.
2. **API key** → created in dashboard with scopes → shown once → used by apps.
3. **Pair device** → dashboard creates a 10-minute single-use pairing token →
   QR payload `{clusterUrl, enrollmentToken, organizationId, deviceName}` (the
   exact format the Android app's `QrProvisioningManager` already parses; no
   permanent credential in the QR) → app enrolls → device-specific token+secret.
4. **Send SMS** → API/dashboard validates phone, suppression, and monthly plan
   quota → message `QUEUED`→(device poll/worker)→`ASSIGNED`→ device reports
   `SENDING/SENT/DELIVERED|UNKNOWN|FAILED` → webhooks fan out per transition.
5. **Campaigns** → contacts/groups/templates → launch rechecks consent +
   suppression per contact server-side, caps at remaining quota, reports
   created/skipped counts in the audit log; pause/resume/cancel; scheduled
   launches via the worker tick; completion webhook.
6. **OTP** → 6-digit code, SHA-256 challenge hash, 10-min expiry, 5 attempts,
   30 s recipient cooldown, 5/hr recipient, 100/hr organization; delivered by
   device SMS or configured SMTP. Codes are never logged or returned.
7. **Super Admin** → platform overview, organizations/users/plans, SMTP and
   integration secrets (write-only, encrypted), owner-contact verification
   (explicit action only), immutable audit log.

## Tenancy

Every organization-owned row carries `organizationId`. The auth guard resolves
exactly one principal (device token, API key, or user JWT + membership) and
every service query is scoped by the resolved organization. Cross-tenant IDs
return 404. Membership roles (OWNER/ADMIN/MEMBER) gate member/device admin.

## Development

```bash
cd backend && npm install && npx prisma generate && npm run typecheck && npm test && npm run build
cd frontend && npm install && npm run typecheck && npm run build
```

CI (`.github/workflows/platform-ci.yml`) runs backend typecheck/tests/build,
frontend typecheck/build, and Docker image smoke builds on changes under
`platform/`.

## Backup / restore

- `deploy/ubuntu/backup-platform.sh` — `pg_dump` + config archive, atomic
  writes with `.sha256` sidecars, retention pruning.
- `deploy/ubuntu/restore-platform.sh <dump>` — **isolated** restore test into a
  throwaway database by default (production untouched); production restore
  requires `CONFIRM_RESTORE=restore-production` + `FORCE_DB_RESTORE=true` and
  writes a safety dump first. See `docs/PRODUCTION_STATUS.md` for gate status.
