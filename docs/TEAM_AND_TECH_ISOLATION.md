# Team workflow, tech isolation & Ubuntu operations guide

This guide keeps the core **ALO Gateway** messaging platform clean, easy to deploy manually on Ubuntu, and safe from experimental tool sprawl.

---

## 1. Keep core gateway separate from new tools (no mixing)

Whenever adopting a new technology (for example: MCP servers, AI agents, workflow automations, or third-party SDKs), **do not mix it directly into the core SMS/WhatsApp/webhook runtime**.

| Layer | Allowed here | Keep separate |
|---|---|---|
| **Core production (`platform/backend`, `platform/frontend`, Android app)** | NestJS API, BullMQ workers, Prisma schema/migrations, signed webhooks, WhatsApp Cloud API, own Android SIM gateway, Next.js admin UI | Unverified AI/MCP servers, scraping scripts, experimental prototypes, offensive security tools |
| **Optional integrations (separate repo or isolated container)** | Standalone MCP bridge or assistant calling ALO's public REST API using a **least-privilege scoped API key** (`webhooks:read`, etc.) | Direct database access, master encryption keys, root server credentials, admin JWT secrets |
| **Learning & research (`docs/` notes only)** | Architecture patterns, checklists, documentation notes | Vendored runtime code from unrelated repos |

### Integration rule
Every new external tool connects **outside** the core gateway over HTTPS using scoped API keys and signed webhooks — never by importing experimental dependencies into `platform/backend/package.json` or Android Gradle.

---

## 2. Two-team maker / checker workflow before merging to `main`

Work in two independent roles before anything reaches the `main` branch used for Ubuntu deployment:

### Team A — Builder (Maker)
1. Branch from latest `main` (`git checkout -b feat/<short-name>`).
2. Implement one focused change (backend + migration + frontend + unit tests + docs).
3. Verify locally:
   - Schema & migration ordering (`prisma/migrations/*`).
   - Strict TypeScript compilation (`tsc --noEmit`).
   - Automated tests (`npm test` / `./gradlew :app:testDebugUnitTest`).
   - Secret check (no `.env`, API keys, tokens, keystores, or phone numbers committed).
4. Open a pull request describing what changed, what was tested, and what still needs live verification.

### Team B — Independent Reviewer (Checker)
Reviews the exact PR diff **before merging to `main`**:
1. **Architecture & isolation:** Does this touch only the necessary module without pulling experimental tools/MCPs into core services?
2. **Security & access control:** Are endpoints protected by role checks (`OWNER`/`ADMIN` for settings), scoped API keys, strict input bounds, parameterized Prisma queries, and safe output rendering?
3. **Database safety:** Is every migration additive, properly ordered, and safe to roll back?
4. **Reliability & retries:** Are timeouts, backoff caps, idempotency, and audit logging enforced on the server (not just UI)?
5. **Honest verification:** Are unverified runtime checks (live Meta WABA, physical SIM, staging Ubuntu) explicitly listed rather than assumed?

Only after Team B approves should changes be merged to `main`.

---

## 3. Manual Ubuntu server deployment (no GitHub auto-deploy)

Full reproducible commands live in `platform/README.md`. Summary:

**First install:**
```bash
git clone <GITHUB_REPOSITORY_URL>
cd <PROJECT_DIRECTORY>
cp platform/.env.example platform/.env
chmod 600 platform/.env
# Fill production secrets securely in platform/.env
cd platform
docker compose up -d --build
```

**Later updates from approved `main`:**
```bash
cd <PROJECT_DIRECTORY>
git pull origin main
cd platform
docker compose up -d --build
```

**Health & security checks after deploy:**
- `GET /health` returns HTTP `200` (database + Redis healthy).
- Verify HTTPS/TLS headers via `docs/SECURITY.md`.
- Run `deploy/ubuntu/backup-platform.sh` on a schedule and periodically verify restore against a staging database with `deploy/ubuntu/restore-platform.sh`.

---

## 4. Policy for referenced external GitHub repositories

External repositories shared as references are categorized strictly by safety and purpose:

- **Read-only learning / engineering study** (do not auto-import or vendor into ALO production runtime):
  - `elie222/learn-from-open-source` — study reference for understanding open-source architectures.
  - `openai` public repositories (`github.com/orgs/openai/repositories`) — reference SDK/protocol docs; integrate only if a dedicated future product feature explicitly needs one, behind a separate service boundary.
  - `elie222` and `EricTechPro` public repositories — reference patterns only; review licenses and security before reusing any individual concept.
- **Optional isolated AI sidecars / external sandbox runners** (separate containers/clusters only, zero core DB/encryption key access):
  - `BerriAI/litellm` — optional OpenAI-compatible AI proxy sidecar (`--profile ai-litellm` in `platform/docker-compose.ai-sidecars.yml`) connected via `LITELLM_PROXY` with virtual keys.
  - `openhinge/openhinge` — optional self-hosted AI gateway sidecar (`--profile ai-openhinge`) connected via `OPENHINGE_GATEWAY` with scoped `ohk_` keys (verify upstream provider Terms of Service before routing consumer subscriptions).
  - `BerriAI/moyai` — optional external background coding-agent platform run on isolated Kubernetes/microVM infrastructure to open PRs on GitHub branches for Team B review — never inside the live Ubuntu gateway host.
- **Strictly excluded from production code, CI, Docker images, and Android APKs:**
  - `BitterSecurity/Decepticon` — offensive autonomous red-team framework. **Do not clone, install, bundle, or execute it** inside ALO Gateway infrastructure or CI pipelines. Any authorized security testing must be performed separately on explicitly approved isolated staging targets with written permission.
