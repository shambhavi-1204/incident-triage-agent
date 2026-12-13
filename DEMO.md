# Demo

## 1. Seed a realistic incident

```bash
BASE_URL=https://infra-incident-evidence-agent.sham1204.workers.dev ./demo/seed-scenario.sh
```

This sends real webhook payloads (shaped like GitHub's and Alertmanager's
actual wire formats) to the live Worker: a deploy touching the payment retry
handler, a CI failure shortly after, and three error-rate alerts on the same
endpoint. It prints the generated subject name and the questions below, plus
the `curl` command to resolve the incident afterward.

Run it against `http://localhost:8787` instead if you have `npx wrangler dev`
running locally.

## 2. Open the chat UI

https://infra-incident-evidence-agent-chat.sham1204.workers.dev

Enter the subject name the script printed, click connect, and ask:

1. **"What's broken, and since when?"** — a grounded summary citing the
   actual findings and their timestamps, not a generic "something's wrong."
2. **"What changed just before this started?"** — the real commit message
   (`fix payment retry handler timeout`) and the changed file
   (`src/retry.ts`), not a placeholder.
3. **"Is the deploy related to the failure? Argue both sides."** — watch it
   weigh evidence for a connection against evidence against, then give a
   clearly labeled, unconfirmed net read — never a flat assertion.
4. **"What should I check first?"** — a suggestion grounded in the static
   runbook for that rule (e.g. "open the CI run link and read the actual
   failure output"), not an invented-sounding generic tip.

Then resolve the incident with the `curl` command the script printed (it
includes a resolution note), seed a second deploy+failure for the *same*
subject, and ask:

5. **"Has this happened before, and what fixed it?"** — it should recall the
   actual resolution note from step above, not just the old narrative.

## 3. Watch it process in real time (optional)

```bash
npx wrangler tail
```

Re-run the seed script in another terminal and watch `insertEvent → getTimeline
→ upsertFinding → scheduleNarrationRefresh` fire live as the Workflow
evaluates the new events.

## 4. The "never invent" guardrail

Ask about a subject with no correlated findings at all — e.g. connect to a
brand-new, never-seeded subject name and ask "what's broken?". It should say
there's no data, not hallucinate an incident. This is also covered by
`test/incident-do.test.ts`, which asserts the exact prompt language that
enforces it.

## 5. Full end-to-end suite (12 scenarios, self-verifying)

```bash
BASE_URL=https://infra-incident-evidence-agent.sham1204.workers.dev ./demo/e2e-test.sh
./demo/e2e-verify.sh <STAMP>   # the numeric suffix on the printed subjects
```

`e2e-test.sh` seeds 12 independent scenarios: a cascading deploy → CI failure →
error spike, a deploy → OOM crashloop, an alert storm with no deploy anywhere,
a recurrence after a documented fix, a **prompt-injection commit message**, and
edge cases (correlation-window boundaries on both sides, burst threshold,
duplicate, out-of-order and concurrent delivery, event types with no rules).

`e2e-verify.sh` then asserts each scenario's outcome over the real `/chat`
WebSocket (13 checks). It only checks the code-rendered `[status ...]` line
that starts every answer, never model prose, so it gives the same result on
every run. To spot-check the LLM layer, ask questions per subject (the script
prints suggestions):

```bash
node demo/chat-ask.mjs acme/billing-api-<STAMP> "Has this happened before? What fixed it last time?"
```
