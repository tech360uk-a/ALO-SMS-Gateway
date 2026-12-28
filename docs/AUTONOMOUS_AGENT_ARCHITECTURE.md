# Autonomous Agent Control Plane & Self-Evolution Architecture (Free-First)

This module lives inside the **Super Admin** portal (`/admin/agent`) and API (`/v1/admin/agent/*`). It implements the core ideas from the 15 referenced agentic AI papers and protocols while enforcing **strict zero-trust production safety**:

- **No blind live self-rewriting:** Code evolution produces **reviewable `.patch` proposals** (`PROPOSE_CODE_PATCH`) for GitHub PR review on `main` — it **never** overwrites live production source files on Ubuntu or executes arbitrary code (`eval`, shell commands).
- **No uncontrolled Super Admin takeover:** The AI defaults to **kill switch OFF** (`AgentConfig.enabled = false`) and **`PROPOSE_ONLY`** mode. Only a small, typed allowlist of Super Admin operations can run, and every execution requires an explicit human `SUPER_ADMIN` approval click and logs to `AuditLog`.
- **100% Free-First:** Runs out of the box with **zero API key and zero cost** (`DETERMINISTIC_FREE`), with optional self-hosted **Ollama** on Ubuntu or any free-tier HTTPS OpenAI-compatible endpoint.

---

## 1. Mapping of All 15 Papers & Protocols to Implementation

| Reference | Core Idea | Implemented In |
|---|---|---|
| **ReAct (2022)** (`arxiv:2210.03629`) | Interleaved Thought → Action → Observation trace | `AgentPlannerService.buildPlan(..., 'REACT')` |
| **ReWOO (2023)** (`arxiv:2305.18323`) | Decoupled plan-then-execute DAG to lower token usage | Default strategy (`REWOO`) in `AgentPlannerService` |
| **LLMCompiler (2023)** (`arxiv:2312.04511`) | Parallel execution wave grouping over a task DAG | `AgentPlannerService.computeDagWaves()` |
| **Tree of Thoughts (2023)** (`arxiv:2305.10601`) | Multi-branch candidate scoring & pruning unsafe branches | `AgentPlannerService.buildPlan(..., 'TREE_OF_THOUGHTS')` |
| **CodeAct (2024)** (`arxiv:2402.01030`) | Structured code actions — adapted safely as reviewed diffs | `PROPOSE_CODE_PATCH` unified diff proposals (never live `eval`) |
| **LLMs Cannot Self-Correct Reasoning Yet (2023)** (`arxiv:2310.01798`) | External deterministic verifiers required; reject pure LLM self-critique | `verifyProposalDeterministically()` in `agent-policy.ts` |
| **Self-Refine (2023)** (`arxiv:2303.17651`) | Iterative refinement against feedback with hard cap | `verifyWithBoundedRefinement()` (`maxIterations` 1–5) |
| **Reflexion (2023)** (`arxiv:2303.11366`) | Persist failure lessons in episodic memory to avoid repeats | `AgentMemoryTier.REFLEXION` auto-captured on blocked/refined runs |
| **Lost in the Middle (2023)** (`arxiv:2307.03172`) | High-priority rules at START/END; archival notes in MIDDLE | `packContextAntiLostInMiddle()` in `agent-policy.ts` |
| **MemGPT (2023)** (`arxiv:2310.08560`) | Tiered working/core/episodic/archival memory with budget | `AgentMemory` (`CORE`, `EPISODIC`, `ARCHIVAL`, `REFLEXION`) |
| **Voyager (2023)** (`arxiv:2305.16291`) | Reusable skill library with verification lifecycle | `AgentSkill` (`DRAFT → VERIFIED → APPROVED → DEPRECATED`) |
| **Generative Agents (2023)** (`arxiv:2304.03442`) | Weighted memory recall: recency + importance + relevance | `scoreMemories()` in `agent-policy.ts` |
| **Cognition Multi-Agents (2026)** | Strict role isolation; avoid conflicting shared state | Team A (Builder) vs Team B (Verifier) vs Human-Gated Executor |
| **Anthropic Scaling Managed Agents (2026)** | Kill switch, iteration caps, daily run budgets, auditability | `AgentConfig` + daily run counter + `AuditLog` |
| **A2A & MCP** | Typed, isolated agent cards & least-privilege scoped tool registry | `agent-protocols.ts` (`A2A_AGENT_CARDS`, `ISOLATED_MCP_TOOLS`) |

---

## 2. Hard-Denied Actions (Permanent)

The AI is permanently blocked from:
1. Granting, revoking, or modifying `SUPER_ADMIN` roles or passwords.
2. Deleting users, organizations, database tables, or backups.
3. Disabling auth guards, HMAC webhook signatures, TLS verification, CSP, or rate limits.
4. Decrypting or returning API keys, JWT secrets, SMTP passwords, or Meta WABA tokens.
5. Executing arbitrary shell commands or `eval` / `new Function`.
6. Overwriting live production source files on Ubuntu.
7. Overriding `AgentConfig.enabled` (kill switch).

Allowed patch target prefixes: `platform/backend/src/`, `platform/frontend/app/`, `platform/frontend/components/`, `platform/frontend/lib/`, `docs/` — while `.env*`, keystores, `auth/`, `security.ts`, `webhook-security.ts`, `agent-policy.ts`, `prisma/migrations/`, `docker-compose.yml`, `nginx/`, and `.github/workflows/` are always blocked.

---

## 3. Free Setup Options on Ubuntu

### Option A — Zero-Cost Built-In (Default)
Leave `AGENT_LLM_PROVIDER` blank in `platform/.env`. Planning, DAG wave scheduling, memory scoring, static verification, approvals, and skill templates work with zero external calls and zero cost.

### Option B — Free Local AI with Ollama (Self-Hosted)
Add to `platform/.env` (never commit secrets):
```env
AGENT_LLM_PROVIDER=OLLAMA_LOCAL
AGENT_ALLOW_LOCAL_OLLAMA=true
AGENT_LLM_BASE_URL=http://ollama:11434/v1
AGENT_LLM_MODEL=qwen2.5-coder:7b
```
Only `ollama`, `localhost`, or `127.0.0.1` endpoints are accepted from server env (client requests cannot supply URLs).

### Option C — Free-Tier HTTPS OpenAI-Compatible Endpoint
```env
AGENT_LLM_PROVIDER=OPENAI_COMPAT_FREE
AGENT_LLM_BASE_URL=https://openrouter.ai/api/v1
AGENT_LLM_MODEL=qwen/qwen-2.5-coder-32b-instruct:free
AGENT_LLM_API_KEY=<set-in-server-env-only>
```
Toggle **Allow free external HTTPS LLM** in `/admin/agent`. HTTPS without embedded credentials is enforced; redirects are rejected; timeouts cap at 15 seconds.

---

## 4. Safe Self-Evolution Workflow (Fits Manual GitHub `main` → Ubuntu)

1. Enable kill switch in `/admin/agent` (remains `PROPOSE_ONLY`).
2. Run a goal in **Planner studio** (Team A plans, Team B verifies deterministically).
3. Review risk score, findings, diff, and rollback plan in **Approvals & patches**.
4. Click **Approve** → **Export patch bundle** to get exact `git checkout -b ...` commands.
5. Apply locally, run tests, open PR for Team B review, merge to GitHub `main`, and deploy via `git pull origin main && cd platform && docker compose up -d --build`.

---

## 5. Optional Isolated AI Sidecars (`LiteLLM`, `OpenHinge`, `Moyai`)

All three repositories stay **completely isolated** from the core SMS/WhatsApp/Android runtime (zero extra packages added to `platform/backend/package.json` or Android Gradle, zero shared database credentials, zero public ports exposed).

| Repository | Role in ALO | How to Connect (Isolated) | Notes |
|---|---|---|---|
| **`BerriAI/litellm`** | Unified AI gateway proxy (100+ providers, Ollama, Groq, Gemini, OpenRouter, fallbacks, budgets, virtual keys) | Opt-in via `platform/docker-compose.ai-sidecars.yml` (`--profile ai-litellm`), set `AGENT_LLM_PROVIDER=LITELLM_PROXY`, `AGENT_ALLOW_INTERNAL_GATEWAY=true`, `AGENT_LLM_BASE_URL=http://litellm:4000/v1`, and a scoped virtual key in `AGENT_LLM_API_KEY`. | Pin an audited image tag/digest before production use. |
| **`openhinge/openhinge`** | Self-hosted OpenAI/Anthropic-compatible gateway with virtual keys (`ohk_`), budgets, persona routing, and multi-account failover | Opt-in via `--profile ai-openhinge`, set `AGENT_LLM_PROVIDER=OPENHINGE_GATEWAY`, `AGENT_ALLOW_INTERNAL_GATEWAY=true`, `AGENT_LLM_BASE_URL=http://openhinge:8787/v1`, and an `ohk_` key in `AGENT_LLM_API_KEY`. | Prefer Ollama or official API keys; review each AI provider's Terms of Service before routing flat-rate consumer subscriptions. |
| **`BerriAI/moyai`** | External sandboxed background coding-agent runner (Kubernetes / microVMs) | Run on a **separate staging/dev environment**, never inside the live Ubuntu gateway container. Point it at a non-production GitHub branch to open PRs for **Team B** review before merging to `main`. | Pairs directly with ALO's proposal-only `.patch` workflow (`PROPOSE_CODE_PATCH`) so live production files stay immutable. |

### Ubuntu opt-in command (separate from core gateway)
```bash
cd platform
docker compose -f docker-compose.yml -f docker-compose.ai-sidecars.yml --profile ai-litellm up -d
```
Core SMS, WhatsApp, and webhook traffic continue running normally even if any optional sidecar is stopped or unreachable — `AgentLlmService` automatically falls back to `DETERMINISTIC_FREE`.

