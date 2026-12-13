# Infra Incident Evidence Agent

An on-call assistant that ingests GitHub and infrastructure webhooks, correlates
them with a deterministic rule engine, and uses Llama 3.3 (Workers AI) to narrate
and answer questions about incidents — grounded in real evidence, never invented.

**Live:**
- Worker API: https://infra-incident-evidence-agent.sham1204.workers.dev
- Chat UI: https://infra-incident-evidence-agent-chat.sham1204.workers.dev

![Chat UI answering a grounded question with a cited rule_id and a real CI link](./docs/screenshot.jpg)

See [DEMO.md](./DEMO.md) to seed a realistic incident and try it yourself.

## The problem

GitHub tells you a check failed. Alertmanager tells you an alert fired. Nothing
connects "we deployed 10 minutes ago" to "errors just spiked" across those tools
for you. This agent does that correlation automatically, per service, and lets
an engineer ask about it in plain English — grounded only in real evidence.

It's **domain-agnostic**: the rule engine has zero knowledge of "deploys" or
"pods" as special concepts — just three generic correlation primitives
(co-occurrence, burst, sequence-violation) over a typed event stream.

## What it actually does

| An on-call engineer needs | What provides it |
|---|---|
| What's broken, since when? | LLM summary of structured findings, with real alert text |
| What changed just before? | Rule engine finds it (commit SHA/message/files), LLM describes it |
| Is the change related? | LLM argues for and against, then a labeled, unconfirmed net read |
| What should I check first? | LLM suggests, grounded in a static runbook per rule |
| Has this happened before, what fixed it? | LLM recalls the resolution note from last time |
| What do I tell the team? | Same grounded data — just ask chat |

## Architecture

```
GitHub webhook ──┐
                  ├─► Worker ─► IncidentDO.insertEvent() ──► EvaluationWorkflow
Infra webhook ────┘   (routes/adapters)  (per-subject DO,    (evaluate → persist →
                                           SQLite storage)     scheduleNarrationRefresh)
                                                 │
                                 DO alarm (30s debounce) ─► Workers AI narration
                                                 │
                             WebSocket /chat?subject=... ─► Workers AI chat (grounded Q&A)
```

- **Adapters** (`src/adapters/`) — pure functions, GitHub/infra webhooks → typed `Event`.
- **`IncidentDO`** (`src/incident-do.ts`) — one Durable Object per subject, SQLite-backed. Owns ingestion, narration, and the chat WebSocket.
- **`EvaluationWorkflow`** (`src/workflow.ts`) — re-evaluates the full 24h timeline against every rule on each new event; idempotent, retry-safe.
- **Rule engine** (`src/rules/primitives.ts` + `config.ts`) — three generic primitives; the three live rules live in config, not the primitives.
- **Runbooks** (`src/rules/runbooks.ts`) — static `rule_id -> suggested checks`, so "what to check first" is grounded, not invented.
- **Narration/chat** (`incident-do.ts`) — the only two places the LLM is invoked, both pure functions building a message array from structured findings.
- **Pages chat UI** (`pages/`) — zero-dependency static HTML/JS over the Worker's `/chat` WebSocket.

## Key decisions

- **Evidence-first, not fact-free**: the rule engine is the only thing allowed to assert what happened. The LLM may synthesize and offer a hypothesis, but only prefixed `"Possible explanation (unconfirmed):"` — never a settled claim (enforced by asserted prompt language in tests, not just eyeballed output).
- **Rejected Cloudflare's `agents` package** — its Lifecycle silently disables itself if the host class owns `fetch()`/`alarm()`, and `IncidentDO` needs `alarm()` for narration. Used native DO primitives directly.
- **Full-timeline replay, not incremental evaluation** — simpler, and handles out-of-order webhook delivery correctly by construction.
- **No auth on any route** — fine for a demo behind an obscure URL, not for production.
- **Deferred**: fetching actual GitHub Actions log *content* (vs. just the run link) — needs a token/secret and log-truncation handling, a materially bigger lift than everything else here.

<details>
<summary><b>TL;DR / more detail on the above, plus smaller scope cuts</b></summary>

**Evidence-first loosening.** This started out stricter ("never speculate about
root cause at all"), which made the model close to a templating engine.
Conflating "never fabricate facts" with "never reason beyond facts" was the
actual design flaw — loosened it while keeping the fact/hypothesis boundary
hard.

**The `agents` package.** Cloudflare's higher-level `Agent` class /
`Lifecycle.install().use()` composition is designed around the DO owning no
`fetch()`/`alarm()` of its own. Adopting it would have silently disabled its
own capability system per its own docs, so native `ctx.storage.sql`,
`ctx.acceptWebSocket` hibernation, and `ctx.storage.setAlarm` were used
instead.

**Smaller scope cuts, made deliberately:**
- A fourth rule primitive, `absence` ("X should have happened and didn't"), was
  designed but not built — it needs wall-clock-scheduled re-evaluation via a DO
  alarm, a meaningfully different mechanism from the other three.
- `IncidentStatus` is `OPEN | RESOLVED` only — a planned `INVESTIGATING` state
  was dropped because nothing ever set it.
- `EvaluationWorkflow.create()` is fire-and-forget; workflow failure isn't
  surfaced to the caller or chat UI. Fine for a demo, not for production.
- Synthetic k8s signals use a hand-built, realistic-shaped payload instead of a
  real cluster — kept deliberately low-effort since the goal was demonstrating
  correlation and narration, not a k8s webhook relay.

</details>

## Local development

```bash
npm install
npm run typecheck
npm run test              # 72 tests, vitest-pool-workers (real DO/Workflow runtime)
npx wrangler login         # one-time, needed for Workers AI even in local dev
npx wrangler dev           # remote AI proxy; needs a registered workers.dev subdomain
npx wrangler deploy
```

`wrangler dev` without flags proxies the `[ai]` binding to the real Cloudflare
API (no local Workers AI simulator exists) — add `--local` to run everything
else without AI.

**Deploying the Pages site** (`pages/`): do it from an isolated directory
containing *only* `index.html`/`app.js`/`style.css` — running a wrangler
deploy from a directory with `wrangler.toml` anywhere in its parent chain can
deploy a second full Worker and silently reassign a shared Workflow class away
from the real app. (Found this the hard way; see `pages/README.md`.)

## Routes

| Route | Method | Purpose |
|---|---|---|
| `/` | GET | Lists available routes |
| `/chat?subject=<name>` | GET (WS upgrade) | Evidence-grounded chat for a subject |
| `/webhook/github` | POST | GitHub webhook ingestion |
| `/webhook/infra` | POST | k8s/Alertmanager-shaped webhook ingestion |
| `/incidents/resolve?subject=<name>` | POST | Resolve the open incident; optional JSON body `{"resolution_note": "..."}` |

## Lineage

This generalizes a pattern from [ScreenTrust](https://github.com/shambhavi-1204/screen-trust)
(deterministic rules + evidence-first LLM narration for screen-share
detection) into infra incident triage — a problem every backend engineer
recognizes — to demonstrate the pattern is domain-agnostic, not a
content-moderation tool with a new coat of paint.

AI-assisted coding was used throughout; see [PROMPT_HISTORY.md](./PROMPT_HISTORY.md)
for a condensed account of the design conversation.
