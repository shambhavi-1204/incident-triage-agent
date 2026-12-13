# Prompt history (condensed)

This project was built with Claude Code. This is a condensed account of the
design conversation, not a full transcript — kept to the decisions that shaped
the system.

## Framing

Started from the Cloudflare SWE role's optional fast-track assignment (LLM on
Workers AI, Workflows/Workers/Durable Objects for coordination, chat/voice
input, memory/state) and two existing assets: a personal project,
**ScreenTrust** (deterministic rules + evidence-first LLM narration to detect
screen-share overlays in interviews), and content-moderation experience at
LinkedIn. The explicit goal, stated up front: signal domain-agnostic backend
strength, not a repackaged proctoring/moderation tool. We generalized
ScreenTrust's pattern — rules produce facts, the LLM only narrates them — into
**infra incident triage**, a problem every backend engineer recognizes, rather
than building in either source domain.

## Scoping the correlation problem

Pushed on "how is this different from GitHub's own failed-check notification."
Answer: it's not about any single signal, it's about correlating signals
*across* sources (GitHub + infra) per service, which nothing does today. Asked
for a decision log for each component before building (event-type enum,
per-repo/service DO sharding, idempotency via dedupe_key, synthetic signal
strategy for k8s, hard-reject vs. soft-skip on malformed webhooks) — each
decision was discussed and confirmed before implementation, component by
component (events/adapters → Durable Object schema → rule engine → Workflow
orchestration), with components built and reviewed together once all four
existed, to check they actually composed into a working pipeline.

## The "is this actually using the model" pushback

After the pipeline worked, the sharpest recurring question was whether the LLM
was adding real value or just templating. First pass: added severity ordering,
shared-evidence synthesis across findings, and past-incident recall to chat.
Second, sharper pass: pointed out the evidence itself was too thin for the
model to ever answer "which change broke it" — no commit, no error text, no
alert description ever reached the prompt, by design (the original "evidence-
first" contract read as "never speculate" and was interpreted too literally).
That led to the core correction: conflating "never fabricate facts" with
"never reason beyond facts" was the actual design flaw. Fixed by (a) surfacing
facts already captured but unused into rule messages (commit SHA/message/
changed files, CI run links, Alertmanager annotation text), and (b) loosening
the prompt contract to permit a clearly-labeled, evidence-grounded hypothesis —
never an unlabeled causal claim — enforced by asserting the exact prompt
language in tests, not just eyeballing output.

## From "summary" to "what an on-call engineer actually needs"

Reframed again around a concrete capability table (what's broken / what
changed / is it related / what to check first / has this happened before /
what to tell the team) instead of generic "narration." Closed the remaining
real gaps: argue both *for and against* a correlation before concluding
(previously only argued for one); capture a resolution note at incident-resolve
time so "has this happened before" can answer with what actually fixed it, not
just recall the old narrative; ground "what should I check first" in a static
runbook per rule instead of letting the model invent plausible-sounding steps.
GitHub Actions log *content* fetching was explicitly scoped out as a
materially bigger lift (new token, new API integration, log-truncation
handling) and left as documented future work rather than rushed in.

## Rejecting the `agents` package

Considered Cloudflare's higher-level `agents` npm package (the `Agent` class /
`Lifecycle.install().use()` composition on `DurableObject`) before committing
to native DO primitives. Read its docs closely and found a hard
incompatibility: its Lifecycle/capability composition silently disables itself
if the host class defines its own `fetch()`/`alarm()` — and `IncidentDO`
already needed `alarm()` for debounced narration refresh. Adopting the package
at that point would have meant either a silent regression or reopening
already-tested work, so native `ctx.storage.sql`, `ctx.acceptWebSocket`
hibernation, and `ctx.storage.setAlarm` were used directly instead.
