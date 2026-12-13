#!/usr/bin/env bash
# Seeds a realistic incident against a running instance (local `wrangler dev`
# or the live deployment) so you can try the chat UI / API yourself.
#
# Usage:
#   BASE_URL=https://infra-incident-evidence-agent.sham1204.workers.dev ./demo/seed-scenario.sh
#   BASE_URL=http://localhost:8787 ./demo/seed-scenario.sh
#
# Story: a commit touching the payment retry handler gets deployed, CI fails,
# and error-rate alerts start firing on the same endpoint a few minutes later.
set -euo pipefail

BASE="${BASE_URL:?set BASE_URL to the Worker origin, e.g. https://infra-incident-evidence-agent.sham1204.workers.dev}"
SUBJECT="${SUBJECT:-acme/payments-service-demo-$(date +%s)}"

T0=$(date -u -v-20M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '-20 minutes' +%Y-%m-%dT%H:%M:%SZ)
T1=$(date -u -v-17M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '-17 minutes' +%Y-%m-%dT%H:%M:%SZ)
T2=$(date -u -v-14M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '-14 minutes' +%Y-%m-%dT%H:%M:%SZ)
T3=$(date -u -v-12M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '-12 minutes' +%Y-%m-%dT%H:%M:%SZ)
T4=$(date -u -v-10M +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '-10 minutes' +%Y-%m-%dT%H:%M:%SZ)

echo "Seeding incident for subject: $SUBJECT"
echo

echo "-- deploy (commit touching the retry handler) --"
curl -s "$BASE/webhook/github" -X POST -H "Content-Type: application/json" \
  -H "X-GitHub-Event: push" -H "X-GitHub-Delivery: demo-deploy-$(date +%s)" \
  -d "{\"ref\":\"refs/heads/main\",\"repository\":{\"full_name\":\"$SUBJECT\",\"default_branch\":\"main\"},\"head_commit\":{\"id\":\"deadbeef\",\"message\":\"fix payment retry handler timeout\",\"timestamp\":\"$T0\",\"modified\":[\"src/retry.ts\"]},\"pusher\":{\"name\":\"demo\"}}"
echo

echo "-- CI build failure --"
curl -s "$BASE/webhook/github" -X POST -H "Content-Type: application/json" \
  -H "X-GitHub-Event: workflow_run" -H "X-GitHub-Delivery: demo-fail-$(date +%s)" \
  -d "{\"repository\":{\"full_name\":\"$SUBJECT\"},\"workflow_run\":{\"conclusion\":\"failure\",\"updated_at\":\"$T1\",\"name\":\"CI\",\"id\":9001,\"html_url\":\"https://github.com/$SUBJECT/actions/runs/9001\"}}"
echo

echo "-- error-rate spikes on the same endpoint (x3) --"
# "|" as separator: the timestamps themselves contain ":".
for triple in "1|$T2|11" "2|$T3|13" "3|$T4|15"; do
  IFS="|" read -r i ts pct <<< "$triple"
  curl -s "$BASE/webhook/infra" -X POST -H "Content-Type: application/json" \
    -d "{\"source\":\"alertmanager\",\"alerts\":[{\"status\":\"firing\",\"fingerprint\":\"demo-spike-$i-$(date +%s)\",\"labels\":{\"alertname\":\"HighErrorRate\",\"service\":\"$SUBJECT\"},\"annotations\":{\"description\":\"5xx rate exceeded ${pct}% on /payments/retry endpoint\"},\"startsAt\":\"$ts\"}]}"
  echo
done

echo
echo "Done. Subject: $SUBJECT"
echo
echo "Try asking the chat UI (or 'npx wrangler tail' to watch it process), e.g.:"
echo "  - What's broken, and since when?"
echo "  - What changed just before this started?"
echo "  - Is the deploy related to the failure? Argue both sides."
echo "  - What should I check first?"
echo
echo "To resolve it with a note (so 'has this happened before' has something to recall):"
echo "  curl -X POST \"$BASE/incidents/resolve?subject=$SUBJECT\" \\"
echo "    -H 'Content-Type: application/json' \\"
echo "    -d '{\"resolution_note\":\"Reverted the retry handler change; root cause was an off-by-one in backoff calculation.\"}'"
