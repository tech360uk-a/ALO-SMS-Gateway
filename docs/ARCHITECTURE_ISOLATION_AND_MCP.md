# Architecture Isolation & Future-Tech (MCP / AI) Rules

This document defines how **ALO-SMS-Gateway** stays clean, secure, and maintainable as new technologies (such as **MCP servers**, AI agents, or new messaging channels) are introduced.

## Core Rule: Never Mix Experimental Tech into the Core Gateway

| Layer | Directory | Responsibility | What Must NOT Go Here |
|-------|-----------|----------------|------------------------|
| **Core Cloud Platform** | `platform/backend/`, `platform/frontend/` | Multi-tenant API, Prisma/PostgreSQL, BullMQ worker, dashboard, delivery router | Experimental AI SDKs, MCP servers, unreviewed third-party tools |
| **Android SIM Node** | `app/` | Outbound HTTPS polling, SIM SMS dispatch, status callbacks, Room offline queue | Server secrets, Meta Cloud API tokens, MCP clients |
| **Deployment & Ops** | `platform/docker-compose.yml`, `platform/scripts/`, `deploy/ubuntu/` | Reproducible Ubuntu setup, Nginx TLS, backups, health checks | Hardcoded secrets, ad-hoc manual server edits |
| **New Tech / MCP Adapters** | `integrations/<name>/` (future) | Optional, isolated containers or adapters speaking to the public API via scoped keys | Direct DB access to core tables or shared `JWT_SECRET`/`ENCRYPTION_KEY` |

## Adding an MCP Server or New AI Tool Safely

1. **Create a separate folder** under `integrations/<tool-name>/` (with its own `Dockerfile`, `package.json`/`pyproject.toml`, and `.env.example`).
2. **Authenticate via scoped API key only** (`x-api-key` against `/api/communication/v1/*`) — never share `DATABASE_URL`, `JWT_SECRET`, or `ENCRYPTION_KEY`.
3. **Default to read-only / least privilege** — require explicit opt-in scopes before allowing SMS/OTP send actions.
4. **Enforce rate limits, timeouts, and audit logs** — every external call must be attributable to a dedicated key/tenant and revocable in one click.
5. **No auto-install in core Compose** — keep optional integrations behind a Docker Compose profile (e.g. `profiles: ["integrations"]`).

## Reference Repositories & Engineering Inspiration

The following external repositories were provided as inspiration for engineering discipline, open-source patterns, and security assessment mindset. They are **not vendored** into this repository so dependencies stay small, auditable, and isolated:

- `https://github.com/elie222/learn-from-open-source` — studying clean open-source architecture and DX patterns.
- `https://github.com/BitterSecurity/Decepticon` — offensive/defensive security testing mindset for Maker/Checker reviews.
- `https://github.com/orgs/openai/repositories` — agent/MCP protocol isolation and tool-boundary patterns.
- `https://github.com/elie222` & `https://github.com/EricTechPro` — practical developer tooling and automation patterns.
