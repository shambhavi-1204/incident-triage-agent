#!/usr/bin/env bash
# Resolves every incident a demo/e2e-test.sh run opened, then confirms none are left open.
# Usage: ./demo/e2e-cleanup.sh <STAMP>
set -uo pipefail

STAMP="${1:?usage: e2e-cleanup.sh <STAMP>}"
BASE="${BASE_URL:-https://infra-incident-evidence-agent.sham1204.workers.dev}"
SUBJECTS="payments-demo checkout-api fulfillment-worker notification-service idempotency-check
out-of-order-check window-just-outside window-just-inside burst-edge-check unused-types-check
load-test burst-below-threshold injection-check billing-api alert-injection note-injection
oversized-commit flapping-alert"

resolved=0
for s in $SUBJECTS; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/incidents/resolve?subject=acme/$s-$STAMP" \
    -X POST -H "Content-Type: application/json" -d '{"resolution_note":"e2e test run cleanup"}')
  [ "$code" = "200" ] && resolved=$((resolved + 1))
done

left=0
for s in $SUBJECTS; do
  code=$(curl -s -o /dev/null -w "%{http_code}" "$BASE/incidents/resolve?subject=acme/$s-$STAMP" \
    -X POST -H "Content-Type: application/json" -d '{}')
  if [ "$code" = "200" ]; then left=$((left + 1)); echo "  was still open (now resolved): acme/$s-$STAMP"; fi
done
echo "Resolved $resolved incident(s); $left found still open on recheck."
