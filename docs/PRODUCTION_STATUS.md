# Production status & task register

_Last updated: 2026-12-28 (manual GitHub `main` → Ubuntu `git clone`/`git pull` workflow; no GitHub auto-deploy required)._

This is the live register for the master execution directive. **No gate below
is claimed PASS without executed evidence.** Final state remains
**BLOCKED — NOT PRODUCTION-READY** until every mandatory gate has real
build/test/deployment/device evidence.

## Release gates

| Gate | State | Evidence / blocker |
|---|---|---|
| SOURCE IMPLEMENTED | DONE (LOCAL) | Android app + `platform/` backend/frontend unified on `DeliveryModule` (WhatsApp-first smart delivery, template management with live status polling & variable preview modal, dry-run OTP simulator, Recharts monthly savings chart, configurable webhook exponential-backoff retry & timeout admin settings, low-battery Email/WhatsApp alert preferences with cooldown deduplication, free-first **Autonomous Agent Control Plane** at `/admin/agent` & `docs/AUTONOMOUS_AGENT_ARCHITECTURE.md` covering ReAct/ReWOO/LLMCompiler/ToT, proposal-only evolution, Voyager skills, MemGPT/Reflexion/Generative Agents memory, Lost-in-the-Middle context packing, isolated A2A/MCP registry, and human-gated Super Admin kill-switch controls). All 16 prior snapshot-regression defects repaired. **GitHub `main` push required externally** (this sandbox has no `.git` checkout or push credentials). |
| AUTOMATED TESTS PASSED | PARTIAL | Android debug compilation verified via `compile_applet`. `platform/` backend/frontend static checks clean (0 conflict markers, 0 broken imports, 0 `Decepticon` references, 8 ordered migrations / 39 tables / 20 enums matched 1:1, all controller route orders verified, 9/9 `deploy/ubuntu/*.sh` pass `bash -n`). `tsc`, Jest, `prisma validate`/`migrate deploy`, `next build`, and Docker builds not executed here (`node_modules`, PostgreSQL, Redis, Docker unavailable). |
| CLOUD DEPLOYMENT VERIFIED | BLOCKED | Needs live Ubuntu execution from `main`: `git clone` / `git pull origin main`, configure `platform/.env` (`chmod 600`), `cd platform && docker compose up -d --build`, TLS cert setup, `prisma:seed`, and `GET /health` returning HTTP 200. |
| ANDROID HARDWARE VERIFIED | BLOCKED | Needs a physical Android device with updated APK installed, permissions granted, QR paired to `platform/`, and **Send Heartbeat** returning **HTTP 200**. |
| PHYSICAL SIM SMS VERIFIED | BLOCKED | Needs one verified E2E run on a real SIM: create API Key → `POST /api/communication/v1/sms/send` → `SENDING → SENT → DELIVERED` → signed webhook received. |
| WHATSAPP PROVIDER VERIFIED | BLOCKED | Needs real Meta WABA credentials (`accessToken`, `phoneNumberId`, `businessAccountId`, `webhookSecret`, `webhookVerifyToken`), approved templates, and live webhook `delivered`/`failed` verification in `/admin/delivery`. |
| OWNER CONTACTS VERIFIED | NOT_STARTED | Bootstrap via protected server env (`OWNER_PHONES`) on the deployed backend only, then execute `docs/OWNER_VERIFICATION_PROCEDURE.md` (no owner phone numbers hardcoded). |
| SECURITY REVIEW PASSED | PARTIAL | Code-level hardening, raw-body HMAC-SHA256 webhook verification, AES-256-GCM secret storage, and zero leaked live keys confirmed statically. Live CI secret-scan/ShellCheck/lint and staging review pending. |
| BACKUP RESTORE VERIFIED | BLOCKED | Scripts written (`deploy/ubuntu/backup-platform.sh`, `restore-platform.sh`, `bash -n` clean); execute isolated restore test against staging PostgreSQL and record evidence. |
| PRODUCTION RELEASE PUBLISHED | BLOCKED | Requires pushing to GitHub `main` + owner upload keystore (`KEYSTORE_PATH`, `STORE_PASSWORD`, `KEY_ALIAS`, `KEY_PASSWORD`) — see `docs/RELEASING.md`. |

## Done (this branch)

**Phase 0 — release engineering & startup**
- Env-only release signing (no default keystore/password), R8 + shrink on,
  env-driven versioning, `.gitignore` for keystores/secrets/platform artifacts.
- `Application.onCreate` no longer blocks: async fail-soft startup recovery
  (6 independent steps, per-step timeout + 1 retry, `StateFlow` diagnostics,
  best-effort audit, dispatch gate opened in `finally`). Dispatch paths await
  the gate; interrupted submissions are marked UNKNOWN, never resent/discarded.
- CI: SHA-pinned actions, least-privilege permissions, concurrency cancel,
  gitleaks secret-scan job, ShellCheck job, lint, unsigned `assembleRelease`
  (R8 validation), Room-schema upload, optional owner-signed AAB.

**Phase 1 — security/correctness**
- Local API auth throttling (10 failures/10 min → 15 min lockout, 429s,
  single audit event) + per-credential 900/min limiter.
- OTP issuance limits: 30 s/recipient cooldown, 5/hr recipient, 100/hr company
  (DB-backed); masked audit recipients.
- Structured URI URL validation (rejects userinfo, lookalike private hosts,
  leading-zero octets, public-IP HTTP); LAN HTTP is `BuildConfig.DEBUG`-only at
  every caller; debug-only cleartext network-security config.
- Webhook delivery: exactly one record per attempt, HTTP status preserved,
  transport failures distinguished (`null` code), retries only on
  transport/5xx (max 3, backoff), identical CloudEvent id across attempts.
- Credential decrypt states: empty vs success vs failure (`decryptResult`),
  single-entry ciphertext-keyed cache (anti decrypt-storm), UI flag
  `credentialDecryptFailed`; legacy-plaintext purge covers all 7 ENC keys.
- E2EE v2 (`e2ee:v2:<iterations>:…`, PBKDF2-HMAC-SHA256 600k, params stored,
  legacy v1 decrypt retained, iteration range enforced).
- Room schema export enabled (`app/schemas`, committed after first CI build);
  `MigrationTestHelper` instrumented test added (v1→v8, v6→v8) — needs an
  emulator run once schemas exist.

**Phase 3–7 — independent platform (`platform/`)**
- NestJS backend: auth (register/login/refresh, scrypt passwords), organizations
  + memberships/RBAC, scoped hashed API keys (shown once, rotate/revoke/expire),
  device enrollment (single-use pairing/enrollment tokens), heartbeat with HMAC
  signature verification, job polling/assignment, monotonic status ingestion,
  inbound SMS with STOP/START consent automation, messages + usage quotas,
  contacts/groups/templates/suppressions, campaign engine (launch eligibility,
  pause/resume/cancel, scheduler tick, completion webhooks), webhooks (HTTPS,
  HMAC-signed, recorded retries), OTP (hash-at-rest challenges), email via
  admin SMTP, audit log, notifications, Super Admin (overview, orgs, users,
  plans, SMTP/integrations write-only secrets, owner contacts hash-only +
  explicit verification), `/health` with DB/Redis checks.
- BullMQ worker: SMS assignment (delayed requeue while no device online),
  webhook delivery attempts, email sending, campaign tick every 30 s.
- Next.js portal: login/register, overview, devices, QR pairing (payload format
  the Android app already parses), send SMS, history, inbox, campaigns,
  contacts (+import), groups, templates, suppressions, API keys, webhooks,
  usage, notifications, settings/members; Super Admin section with its own guard.
- Docker Compose (postgres/redis/backend/worker/frontend/nginx), nginx TLS
  template with ACME location, initial Prisma migration SQL (parser-validated).
- Platform CI workflow (typecheck/test/build both apps + Docker smoke builds).

**Phase 8 — deploy safety**
- `backup.sh`/`restore.sh`/`rollback.sh`: atomic archives + sha256 sidecars,
  archive-member allowlist + traversal rejection, staged nginx validation,
  `.env.production` overwrite only with `FORCE_ENV_RESTORE=true`, rollback
  skips corrupt archives and falls back to older verified ones.
- `backup-platform.sh` / `restore-platform.sh`: pg_dump/config backups with
  checksums + retention; isolated restore-test into a throwaway database by
  default; production restore gated by dual confirmation + safety dump.

## Remaining / blocked

1. **First CI run on this branch** — Android compile (validates all Phase 0/1
   edits + new tests), lint, R8 release assemble, gitleaks, ShellCheck; commit
   generated `app/schemas/*.json`; platform CI (backend/frontend/docker).
2. **Staging deployment** (`docs/DEPLOYMENT_UBUNTU.md` + `platform/README.md`):
   real domain/DNS/TLS, env secrets, `migrate deploy`, seed, `/health` evidence.
3. **Real-device acceptance** on staging: enroll via QR → send real SMS →
   SENT/DELIVERED evidence → incoming SMS → STOP suppression → campaign run →
   webhook receipt. Record outputs here.
4. **Backup/restore evidence**: run `backup-platform.sh`, then isolated
   `restore-platform.sh` on staging; record row counts.
5. **Owner bootstrap**: set `SUPER_ADMIN_*`/`OWNER_PHONES` in staging env only,
   run seed, follow `docs/OWNER_VERIFICATION_PROCEDURE.md`.
6. **Signed release**: owner provides `ANDROID_KEYSTORE_BASE64` CI secret;
   publish signed AAB per `docs/RELEASING.md`.
7. Docs sync still partial: `docs/openapi.yaml` and `DATABASE_SCHEMA.md` predate
   the platform (platform API documented in `platform/README.md`); update when
   staging evidence is captured. No LICENSE file yet (owner to confirm).

## Exact owner inputs needed (never commit these)

- GitHub repo secret `ANDROID_KEYSTORE_BASE64` (+ optional `VERSION_CODE/NAME`).
- Staging Ubuntu host: `platform/.env` (DB/JWT/encryption secrets, domain,
  Let's Encrypt email), optional `SUPER_ADMIN_EMAIL/PASSWORD`, `OWNER_PHONES`.
- Physical Android device + SIM for acceptance; reachable HTTPS domain pointing
  at the staging host.

## Local verification performed in this sandbox (no JDK/Docker/Postgres/Redis available)

- Backend: `npm install`, `prisma generate` (types; engine binary download is
  network-blocked here and happens in Docker/CI), `tsc --noEmit` clean,
  `nest build` OK, Jest 10/10 pass.
- Frontend: `npm install`, `next build` OK (29 routes, Next patched 14.2.35).
- Migration SQL: generated from `schema.prisma`, parsed OK with pglast
  (26 tables, 9 enums, 38 indexes, 31 FKs).
- Deploy scripts: `bash -n` clean; backup flow previously smoke-tested.
- Android: **not compiled** — static review only (constructor/signature checks
  against current sources). Do not treat as verified.
