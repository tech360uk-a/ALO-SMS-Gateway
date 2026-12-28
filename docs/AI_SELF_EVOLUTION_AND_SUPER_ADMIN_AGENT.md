# Free Self-Evolving AI & Super Admin Agent Architecture (Guarded)

This document defines how to add an **isolated, free-tier / self-hosted AI agent layer** (`integrations/ai-agent/`) to **ALO-SMS-Gateway** that can propose code improvements, learn from verified feedback, and assist with **Super Admin** operations — **without** risking silent corruption of production code or unapproved privileged actions.

> **Core Safety Principle (Maker / Checker + External Verification):**
> Research shows LLMs cannot reliably self-correct their own reasoning without *external* feedback. Therefore, the AI agent **never** writes directly to the live `main` branch, live database, or running containers. It opens **branch PRs** and executes **read-only or approval-gated Super Admin actions** through scoped APIs.

---

## 1. Safe Self-Evolving Loop ("Rewrite Its Own Code")

```text
1. Observe    ── Read logs, metrics, health, error traces (read-only scoped key)
2. Plan       ── Decompose task (ReWOO / LLMCompiler / Tree of Thoughts)
3. Act (Sandboxed)
              ── Draft patch + tests in a sandboxed workspace (CodeAct)
              ── Commit ONLY to a dedicated agent branch & open a PR
4. External Verify (Checker)
              ── Run tests, typecheck, Prisma validate, secret/SAST scan
              ── Feed exact compiler/test errors back (Reflexion / Self-Refine)
5. Human Gate ── Owner / Super Admin reviews & approves the PR
6. Deploy     ── Owner runs: bash platform/scripts/install-ubuntu.sh update
```

- **Memory & Skill Growth (MemGPT + Voyager + Generative Agents):**
  - Store verified fixes, runbooks, and tool scripts in an isolated vector/JSON skill library under `integrations/ai-agent/memory/`.
  - Only skills that passed external verification (tests + human approval) are promoted to reusable memory.
- **No Unattended Production Self-Modification:**
  - Disallow direct `docker exec`, live `ALTER TABLE`, or `git push --force main` from the agent container.

---

## 2. Super Admin Control via MCP & A2A (Least Privilege)

Run the Super Admin assistant as a **separate container** (`integrations/ai-agent/`) behind a Docker Compose profile (`profiles: ["ai"]`).

| Tier | Examples | Mode |
|------|----------|------|
| **Tier 1 — Read-Only (Auto)** | System health, queue depth, failed jobs, delivery analytics, audit log summaries, draft PRs | Automatic via read-only scoped token |
| **Tier 2 — Reversible Ops (Notify / Soft Gate)** | Pause a failing campaign, retry dead-letter jobs, create a draft config recommendation | Explicit audit log + rate limit |
| **Tier 3 — Critical Super Admin (Hard Human Gate)** | Merge/deploy code, rotate/revoke API keys, delete orgs/users, enable paid SMS fallback, change `JWT_SECRET`/`ENCRYPTION_KEY`, modify WhatsApp credentials | **Always requires explicit human approval** |

- Communicate using **MCP** (agent-to-tool) and **A2A** (Builder agent ↔ Checker agent).
- Every agent action is logged to the existing immutable `AuditLog` table with a distinct `agent:*` actor identifier.

---

## 3. Free & Zero-Lock-In Model Routing

Use an isolated **LiteLLM**-compatible OpenAI proxy container (`integrations/litellm/`) so you can route tasks to free or local models with no code changes:

- **Local / Free forever:** Ollama (Llama / Qwen / DeepSeek Coder) on your own hardware.
- **Free-tier APIs:** Configurable fallback chain via environment variables (no keys committed to Git).
- **Cost control:** Set per-agent daily token/request budgets and timeouts in the proxy.

---

## 4. Mapping the Referenced Research & Repos

| Concept / Reference | Role in This Architecture |
|---------------------|---------------------------|
| **ReAct** (`arXiv:2210.03629`) | Step-by-step reason → tool call → observe loop for diagnostics |
| **LLMCompiler** (`arXiv:2312.04511`) & **ReWOO** (`arXiv:2305.18323`) | Parallel planning and fewer redundant LLM calls (lower cost/latency) |
| **Tree of Thoughts** (`arXiv:2305.10601`) | Explore multiple fix hypotheses before editing code |
| **CodeAct** (`arXiv:2402.01030`) | Execute code actions inside an isolated sandbox container |
| **LLMs Cannot Self-Correct** (`arXiv:2310.01798`) | Enforces mandatory external verification (tests/compiler/human) |
| **Self-Refine** (`arXiv:2303.17651`) & **Reflexion** (`arXiv:2303.11366`) | Iterate on patches using real test/CI failure output and store lessons |
| **Lost in the Middle** (`arXiv:2307.03172`) | Retrieve only minimal, high-signal snippets instead of dumping whole files |
| **MemGPT** (`arXiv:2310.08560`) & **Voyager** (`arXiv:2305.16291`) | Tiered memory + reusable verified skill library |
| **Generative Agents** (`arXiv:2304.03442`) | Periodic reflection summarizing incidents into concise runbooks |
| **MCP & A2A** (`a2a-protocol.org`) | Standard boundaries between tools, Builder agent, and Checker agent |
| **BerriAI/litellm** (`github.com/BerriAI/litellm`) | Open-source multi-provider / free-model routing gateway |
| **openhinge / moyai / multi-agent engineering blogs** | External inspiration only (not vendored into the core gateway) |

---

## 5. Status

- **Documented architecture & security guardrails:** Complete in this file.
- **Core gateway isolation:** Preserved (`platform/` and `app/` remain clean with zero experimental AI dependencies added).
- **Runtime implementation:** Not yet built or deployed — build inside `integrations/ai-agent/` and `integrations/litellm/` when you are ready to allocate a host and free/local model endpoint.
