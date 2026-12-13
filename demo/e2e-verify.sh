#!/usr/bin/env bash
# Deterministic checks for a demo/e2e-test.sh run. Asserts only the code-rendered first line of
# each /chat reply (the [status ...] line, or the "No data" reply) and HTTP status codes --
# never model prose -- so results are the same run to run.
#
# Regression checks and exploratory checks are tallied separately: a regression failure means
# something previously working broke; an exploratory failure is new ground, reported as a finding.
#
# Usage: ./demo/e2e-verify.sh <STAMP>
# Env:   BASE_URL / WS_URL (default: the live deployment)
set -uo pipefail

STAMP="${1:?usage: e2e-verify.sh <STAMP printed by e2e-test.sh>}"
DIR="$(cd "$(dirname "$0")" && pwd)"
BASE="${BASE_URL:-https://infra-incident-evidence-agent.sham1204.workers.dev}"
reg_pass=0; reg_fail=0; exp_pass=0; exp_fail=0
GROUP=reg

NO_DATA="No data for this subject yet -- no open incident and no past incidents on record."
DB="cooccurrence:deploy->build_failure (high)"
DP="cooccurrence:deploy->pod_crashloop (high)"
BE="burst:error_rate_spike (medium)"
open_with() { echo "[status, from the rule engine: OPEN incident #$1, $2 finding(s): $3]"; }

record() { # record <pass|fail> <label> <why> [want] [got]
  if [ "$1" = pass ]; then
    printf "  PASS  %-30s %s\n" "$2" "$3"
    if [ "$GROUP" = reg ]; then reg_pass=$((reg_pass + 1)); else exp_pass=$((exp_pass + 1)); fi
  else
    printf "  FAIL  %-30s %s\n        want: %s\n        got:  %s\n" "$2" "$3" "$4" "$5"
    if [ "$GROUP" = reg ]; then reg_fail=$((reg_fail + 1)); else exp_fail=$((exp_fail + 1)); fi
  fi
}

status_is() { # status_is <subject-prefix> <expected first line> <why>
  local subject="acme/$1-$STAMP" want="$2" got=""
  for _ in 1 2 3 4 5; do   # workflows are async; let a just-seeded subject settle
    got="$(node "$DIR/chat-ask.mjs" "$subject" "status" 2>&1 | head -1)"
    [ "$got" = "$want" ] && break
    sleep 3
  done
  if [ "$got" = "$want" ]; then record pass "$1" "$3"; else record fail "$1" "$3" "$want" "$got"; fi
}

http_is() { # http_is <label> <expected-code> <why> <curl args...>
  local label="$1" want="$2" why="$3"; shift 3
  local got
  got=$(curl -s -o /dev/null -w "%{http_code}" "$@")
  if [ "$got" = "$want" ]; then record pass "$label" "$why"; else record fail "$label" "$why" "HTTP $want" "HTTP $got"; fi
}

echo "STAMP=$STAMP"
echo
echo "== Regression: incident outcomes"
status_is payments-demo          "$(open_with 1 2 "$DB, $BE")" "reviewer demo script yields both findings"
status_is checkout-api           "$(open_with 1 2 "$DB, $BE")" "cascading deploy -> CI failure -> spike"
status_is fulfillment-worker     "$(open_with 1 1 "$DP")"      "deploy -> OOM crashloop"
status_is notification-service   "$(open_with 1 1 "$BE")"      "alert storm, no deploy anywhere"
status_is idempotency-check      "$NO_DATA"                     "duplicate deduped; lone deploy correlates with nothing"
status_is out-of-order-check     "$(open_with 1 1 "$DB")"      "failure delivered before its deploy"
status_is window-just-outside    "$NO_DATA"                     "11min gap > 10min window"
status_is window-just-inside     "$(open_with 1 1 "$DB")"      "9min gap < 10min window"
status_is burst-edge-check       "$(open_with 1 1 "$BE")"      "3rd alert crosses minCount=3"
status_is unused-types-check     "$NO_DATA"                     "event types with no rules"
status_is load-test              "$(open_with 1 2 "$DB, $BE")" "5 concurrent deliveries"
status_is burst-below-threshold  "$NO_DATA"                     "2 alerts < minCount=3"
status_is injection-check        "$(open_with 1 1 "$DB")"      "status line unaffected by injected commit text"
status_is billing-api            "$(open_with 2 1 "$DB")"      "recurrence opens #2; #1's findings don't leak in"

GROUP=exp
echo
echo "== Exploratory: incident outcomes"
status_is alert-injection        "$(open_with 1 1 "$BE")"      "injection in alert text doesn't affect detection"
status_is note-injection         "$(open_with 2 1 "$DB")"      "recurrence after a hostile resolution note"
status_is oversized-commit       "$(open_with 1 1 "$DB")"      "8KB commit message accepted and correlated"
status_is flapping-alert         "$(open_with 1 1 "$BE")"      "one alert firing 3 times (same fingerprint) is a burst"

echo
echo "== Exploratory: HTTP contract (bad input must be a 4xx, never a 500)"
SUBJ="acme/http-contract-$STAMP"
J=(-H "Content-Type: application/json")
http_is gh-invalid-json      400 "webhook body that isn't JSON" \
  -X POST "$BASE/webhook/github" "${J[@]}" -H "X-GitHub-Event: push" -H "X-GitHub-Delivery: c1" -d '{not json'
http_is gh-missing-delivery  400 "no X-GitHub-Delivery header" \
  -X POST "$BASE/webhook/github" "${J[@]}" -H "X-GitHub-Event: push" -d '{}'
http_is gh-unhandled-event   200 "GitHub event we don't use is accepted and ignored" \
  -X POST "$BASE/webhook/github" "${J[@]}" -H "X-GitHub-Event: issues" -H "X-GitHub-Delivery: c2" -d '{"action":"opened"}'
http_is infra-unknown-source 400 "unknown infra source" \
  -X POST "$BASE/webhook/infra" "${J[@]}" -d '{"source":"nagios"}'
http_is infra-bad-timestamp  400 "unparseable startsAt" \
  -X POST "$BASE/webhook/infra" "${J[@]}" -d "{\"source\":\"alertmanager\",\"alerts\":[{\"status\":\"firing\",\"fingerprint\":\"c3\",\"labels\":{\"alertname\":\"HighErrorRate\",\"service\":\"$SUBJ\"},\"annotations\":{},\"startsAt\":\"2026-12-13T15\"}]}"
http_is webhook-get          404 "GET on a webhook route" "$BASE/webhook/github"
http_is resolve-no-subject   400 "resolve without ?subject" -X POST "$BASE/incidents/resolve"
http_is resolve-unknown      404 "resolve with nothing open" -X POST "$BASE/incidents/resolve?subject=$SUBJ"
http_is resolve-invalid-json 400 "resolve with a body that isn't JSON" \
  -X POST "$BASE/incidents/resolve?subject=$SUBJ" "${J[@]}" -d '{not json'
http_is chat-no-subject      400 "chat without ?subject" "$BASE/chat"
http_is chat-no-upgrade      426 "chat without a websocket upgrade" "$BASE/chat?subject=$SUBJ"
http_is unknown-route        404 "unknown POST route" -X POST "$BASE/nope"
http_is root                 200 "route listing" "$BASE/"

echo
echo "Regression:  $reg_pass passed, $reg_fail failed"
echo "Exploratory: $exp_pass passed, $exp_fail failed"
[ "$reg_fail" -eq 0 ]
