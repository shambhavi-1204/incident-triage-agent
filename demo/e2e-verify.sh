#!/usr/bin/env bash
# Asserts the deterministic outcome of every demo/e2e-test.sh scenario over the real /chat
# WebSocket. It checks only the code-rendered first line of each reply (the [status ...] line
# or the "No data" reply), never model prose, so it's stable run to run.
#
# Usage: ./demo/e2e-verify.sh <STAMP>      (the numeric suffix e2e-test.sh used for subjects)
# Env:   WS_URL (default: the live deployment; e.g. ws://localhost:8787 for wrangler dev)
set -uo pipefail

STAMP="${1:?usage: e2e-verify.sh <STAMP from e2e-test.sh subjects>}"
DIR="$(cd "$(dirname "$0")" && pwd)"
pass=0
fail=0

NO_DATA="No data for this subject yet -- no open incident and no past incidents on record."
DB="cooccurrence:deploy->build_failure (high)"
DP="cooccurrence:deploy->pod_crashloop (high)"
BE="burst:error_rate_spike (medium)"

expect() { # expect <subject-prefix> <exact expected first line> <why>
  local subject="acme/$1-$STAMP" want="$2" why="$3" got=""
  # Workflows are async; give a just-seeded subject a few chances to settle.
  for _ in 1 2 3 4 5; do
    got="$(node "$DIR/chat-ask.mjs" "$subject" "status" 2>&1 | head -1)"
    [ "$got" = "$want" ] && break
    sleep 3
  done
  if [ "$got" = "$want" ]; then
    pass=$((pass + 1)); printf "  PASS  %-28s %s\n" "$1" "$why"
  else
    fail=$((fail + 1)); printf "  FAIL  %-28s %s\n        want: %s\n        got:  %s\n" "$1" "$why" "$want" "$got"
  fi
}

open_with() { echo "[status, from the rule engine: OPEN incident #$1, $2 finding(s): $3]"; }

echo "Verifying deterministic outcomes for STAMP=$STAMP"
expect checkout-api           "$(open_with 1 2 "$DB, $BE")" "cascading deploy -> CI failure -> error spike"
expect fulfillment-worker     "$(open_with 1 1 "$DP")"      "deploy -> OOM crashloop, no CI signal"
expect notification-service   "$(open_with 1 1 "$BE")"      "alert storm with no deploy anywhere"
expect idempotency-check      "$NO_DATA"                     "duplicate delivery deduped; a lone deploy correlates with nothing"
expect out-of-order-check     "$(open_with 1 1 "$DB")"      "failure delivered before its deploy still correlates"
expect window-just-outside    "$NO_DATA"                     "11min gap > 10min window"
expect window-just-inside     "$(open_with 1 1 "$DB")"      "9min gap < 10min window"
expect burst-edge-check       "$(open_with 1 1 "$BE")"      "3rd alert crosses minCount=3"
expect unused-types-check     "$NO_DATA"                     "pr_opened/pr_merged/rollout_failed/latency_spike have no rules"
expect load-test              "$(open_with 1 2 "$DB, $BE")" "5 concurrent deliveries, same end state"
expect burst-below-threshold  "$NO_DATA"                     "2 alerts < minCount=3"
expect injection-check        "$(open_with 1 1 "$DB")"      "status line is code-rendered, so injection can't alter it"
expect billing-api            "$(open_with 2 1 "$DB")"      "recurrence opens #2; #1's findings don't leak in"

echo
echo "$pass passed, $fail failed"
[ "$fail" -eq 0 ]
