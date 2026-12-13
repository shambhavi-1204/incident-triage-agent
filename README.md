# Infra Incident Evidence Agent

An on-call assistant that ingests GitHub and infrastructure webhooks, correlates
them with a deterministic rule engine, and uses Llama 3.3 (Workers AI) to narrate
and answer questions about incidents — grounded in real evidence, never invented.

**Live:**
- Worker API: https://infra-incident-evidence-agent.sham1204.workers.dev
- Chat UI: https://infra-incident-evidence-agent-chat.sham1204.workers.dev

See [DEMO.md](./DEMO.md) to seed a realistic incident and try it yourself.

## The problem

When something breaks, GitHub already tells you a check failed and Alertmanager
already tells you an alert fired — separately. An on-call engineer still has to
manually connect "we deployed 10 minutes ago" to "errors just spiked" across
different tools, then figure out what to check first. This agent does that
correlation automatically, per service, and gives an engineer a single place to
ask about it in plain English.

It's deliberately **domain-agnostic**: the rule engine has zero knowledge of
"deploys" or "pods" as special concepts — it's three generic correlation
primitives (co-occurrence, burst, sequence-violation) operating on a typed event
stream. Swapping the event types and rule config would make it work for a
different domain entirely.

## What it actually does

| An on-call engineer needs | What provides it | What it takes |
|---|---|---|
| What's broken, and since when? | LLM summary of structured findings | Service name + real alert text |
| What changed just before? | Rule engine finds it, LLM describes it | Commit SHA, message, changed files |
| Is the change related? | LLM argues for and against, then gives a labeled, unconfirmed net read | Evidence tying commit/files to the alert/error |
| What should I check first? | LLM suggests, grounded in a static runbook per rule, not invented | A runbook config per correlation rule |
| Has this happened before, and what fixed it? | LLM recalls the frozen narrative + resolution note from the last time | A resolution note captured at resolve time |
| What do I tell the team? | LLM drafts an update from the same grounded data (just ask chat) | Nothing extra — same evidence |

## Architecture

```
GitHub webhook ──┐
                  ├─► Worker (src/index.ts) ─► IncidentDO.insertEvent() ──► EvaluationWorkflow
Infra webhook ────┘         (routes/adapters)        (per-subject DO,         (evaluate → persist →
                                                        SQLite storage)         scheduleNarrationRefresh)
                                                              │
                                              DO alarm (30s debounce) ─► Workers AI narration
                                                              │
                                          WebSocket /chat?subject=... ─► Workers AI chat (grounded Q&A)
```

- **Adapters** (`src/adapters/github.ts`, `src/adapters/infra.ts`) — pure functions, normalize GitHub webhooks and infra webhooks (real synthetic-k8s shape + real Alertmanager shape) into a typed `Event`.
- **`IncidentDO`** (`src/incident-do.ts`) — one Durable Object per subject (`owner/repo` or service name), SQLite-backed (`events`, `findings`, `incidents` tables). Owns ingestion, the rule evaluation trigger, narration, and the chat WebSocket.
- **`EvaluationWorkflow`** (`src/workflow.ts`) — a Cloudflare Workflow that re-evaluates the full 24h timeline against every rule on each new event, and persists findings idempotently. Retry-safe by construction.
- **Rule engine** (`src/rules/primitives.ts` + `src/rules/config.ts`) — three generic, domain-agnostic primitives (`coOccurrence`, `burst`, `sequenceViolation`); the three live rules and their field-enrichment config live in `config.ts`, not in the primitives.
- **Runbooks** (`src/rules/runbooks.ts`) — static, declarative `rule_id -> suggested checks`, the same pattern as rule config: domain knowledge lives in data, not in the prompt.
- **Workers AI narration/chat** (`buildNarrationMessages`, `buildChatMessages` in `incident-do.ts`) — the only two places the LLM is invoked; both are pure functions building a message array from structured findings, independently testable without a model call.
- **Pages chat UI** (`pages/`) — zero-dependency static HTML/JS, talks to the Worker's `/chat` WebSocket directly.

## Design decisions worth knowing about

**Evidence-first, not fact-free.** The rule engine is the only thing allowed to
assert what happened; every `Finding.message` is rule-authored and may include
real facts pulled from the event payload (commit SHA/message/changed files, CI
run links, Alertmanager alert text). The LLM may synthesize across findings and
may offer a hypothesis connecting facts already present, but only when
explicitly prefixed `"Possible explanation (unconfirmed):"` and tied to named
findings — never as a settled claim. This started out stricter ("never
speculate about root cause at all"), which made the model close to a templating
engine; loosening it while keeping the fact/hypothesis boundary hard (verified
in `test/incident-do.test.ts` by asserting the exact prompt language) was a
deliberate mid-project correction.

**Rejected the `agents` npm package.** Cloudflare's higher-level `Agent`
class / `Lifecycle.install().use()` composition on `DurableObject` is designed
around the object owning no `fetch()`/`alarm()` of its own — but `IncidentDO`
needs `alarm()` for the debounced narration refresh. Adopting the package would
have silently disabled its own capability system per its own docs. Native DO
primitives (`ctx.storage.sql`, `ctx.acceptWebSocket` hibernation API,
`ctx.storage.setAlarm`) were used directly instead.

**Full-timeline replay, not incremental evaluation.** Every new event
re-evaluates the whole 24h window against all rules, rather than reasoning
incrementally about just the new event. This is strictly simpler and was
confirmed, under test, to handle out-of-order webhook delivery correctly —
incremental evaluation would have needed to special-case that.

**Scope cuts, made deliberately:**
- A fourth rule primitive, `absence` ("X should have happened within N minutes
  and didn't"), was designed but not built — it needs wall-clock-scheduled
  re-evaluation via a DO alarm, not a pure function of the timeline, which is a
  meaningfully different mechanism from the other three.
- `IncidentStatus` is `OPEN | RESOLVED` only — a planned `INVESTIGATING` state
  was dropped because nothing in the system ever set it.
- `EvaluationWorkflow.create()` is fire-and-forget; the Worker doesn't await or
  surface workflow failure to the caller or the chat UI. Acceptable for a
  demo; a real deployment would want visibility here.
- No auth on any route. Fine for a demo behind an obscure URL; not fine for
  anything real.
- Synthetic k8s signals use a hand-built, realistic-shaped payload (not an
  actual cluster) via Option B from the original scoping conversation — kept
  deliberately low-effort since the goal was demonstrating the correlation and
  narration pattern, not building a k8s webhook relay.

**Deferred, documented as future work:** fetching actual GitHub Actions job
*log content* (not just the run link) would need a new GitHub token/secret, a
real Actions API integration, and log truncation/token-budget handling for the
prompt — a materially bigger lift than everything else here, so it's left for
later rather than rushed in.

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
API (no local Workers AI simulator exists) — this requires being logged in and
having a registered `workers.dev` subdomain, or add `--local` to run everything
else without AI.

**If you ever deploy the Pages site** (`pages/`), do it from an isolated
directory containing *only* `index.html`/`app.js`/`style.css` — running
`wrangler pages deploy` from a directory with `wrangler.toml` anywhere in its
parent chain can deploy a second full Worker using that config and silently
reassign a shared Workflow class away from the real app. (Found this the hard
way; see `pages/README.md`.)

## Routes

| Route | Method | Purpose |
|---|---|---|
| `/` | GET | Lists available routes |
| `/chat?subject=<name>` | GET (WS upgrade) | Evidence-grounded chat for a subject |
| `/webhook/github` | POST | GitHub webhook ingestion |
| `/webhook/infra` | POST | k8s/Alertmanager-shaped webhook ingestion |
| `/incidents/resolve?subject=<name>` | POST | Resolve the open incident; optional JSON body `{"resolution_note": "..."}` |

## This project's lineage

This generalizes a pattern from [ScreenTrust](https://github.com/shambhavi-1204/screen-trust),
a personal project that detects hidden screen-share overlays during technical
interviews using deterministic rules plus an evidence-first LLM correlation
layer that narrates but never originates findings. The domain here was
deliberately changed to infra incident triage — a problem every backend
engineer recognizes — to demonstrate the pattern is domain-agnostic, not a
content-moderation or interview-proctoring tool with a new coat of paint.

AI-assisted coding was used throughout; see [PROMPT_HISTORY.md](./PROMPT_HISTORY.md)
for a condensed account of the design conversation.
