# Two-Team Engineering Workflow (Maker / Checker)

Every change to **ALO-SMS-Gateway** follows a **Maker / Checker** split so one team never merges and self-approves its own production code.

## Team A — Builder Team (Maker)

Responsibilities:
- Implement features, bug fixes, Prisma migrations, UI updates, and docs on a **dedicated branch**.
- Keep changes minimal and strictly scoped (do not mix core gateway code with experimental MCP/AI tools).
- Update `.env.example` whenever a new configuration variable is introduced (never commit real secrets).
- Run available unit tests, typechecks, and build checks before opening a Pull Request.
- Summarize: what changed, why, how to test, and what was **not** verified in the sandbox.

## Team B — Higher-Tech Security & QA Team (Checker)

Responsibilities (independent of Team A):
- **Code & Architecture Review**: Verify tenant isolation (`organizationId` scoping), modular boundaries, and zero duplicate/conflicting Prisma migrations.
- **Security & Red-Team Review**: Check authentication, authorization, HMAC/webhook verification, rate limits, secret handling, injection risks, and SSRF/XSS exposure.
- **Dependency & Supply-Chain Check**: Reject unnecessary or unreviewed packages; verify no secrets, `.env`, `.jks`, `.apk`, or `.pem` files are committed.
- **Regression & Deployment Check**: Confirm `docker compose` / Nginx / `install-ubuntu.sh` stay reproducible and backwards-compatible.
- **Approval Gate**: Only after Team B approves and checks pass should the PR be merged to `main`.

## Release Flow: GitHub `main` → Manual Ubuntu Server

```text
Builder Team (branch + PR)
        │
        ▼
Security & QA Checker Team (review + security gate)
        │
        ▼
Merge to GitHub `main`
        │
        ▼
Owner on Ubuntu: bash platform/scripts/install-ubuntu.sh update
```

- **No GitHub Actions auto-deployment** is required or configured.
- The owner always deploys deliberately from `main` using `platform/scripts/install-ubuntu.sh`.
