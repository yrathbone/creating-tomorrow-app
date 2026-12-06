#!/usr/bin/env bash
# Decides whether a read-only Codex review may start for one pull request head SHA. No network, no paid call.
# Usage: codex-review-gate.sh <check-runs.json> <head-sha> <check-name> <max-attempts>
# Environment (every value is validated; a missing or malformed required value fails closed):
#   NOW_EPOCH        current time in epoch seconds. Optional; defaults to now. Tests set it.
#   STALE_SECONDS    required. An in-progress claim older than this is 'expired'.
#   RUN_STATUS_FILE  optional. JSON object: workflow run id -> run status, read for each expired claim. Without it,
#                    an expired claim cannot be verified, so it is never recovered automatically.
#   STALE_OUT        optional. The check-run ids of expired claims (verified complete) that the caller must close.
#                    Written on 'proceed' and on every skip that reaches the attempt or daily checks.
#   RECENT_CLAIMS    required. Codex review workflow runs started in the last 24 hours (counted by the caller).
#   DAILY_MAX        required, at least 1. Hard cap on RECENT_CLAIMS. Once reached, nothing new may start.
#
# Prints and exits:
#   0  "proceed"                          no completed review, no live attempt, attempt budget and daily cap not spent.
#                                         Expired claims (verified complete) are listed in STALE_OUT and count as failed attempts.
#   2  "skip:<reason>"                    a finished review exists (complete or partial), an attempt is live,
#                                         an expired claim cannot be verified, or a limit was reached.
#   1  "error:<reason>"                   the input cannot be trusted (malformed, or not every check run was read). Fail closed.
#
# Decision order (first match wins):
#   1. invalid input                                  -> error
#   2. completed success/neutral on this SHA          -> skip:already-reviewed        (no paid call, ever, for this SHA)
#   3. completed action_required (partial review)     -> skip:partial-review-needs-human
#   4. in-progress claim younger than STALE_SECONDS   -> skip:attempt-in-progress
#   5. in-progress claim older than STALE_SECONDS:
#        its workflow run is 'completed'              -> expired; counted as a failed attempt, closed by the caller
#        otherwise, or unknown                        -> skip:expired-claim-needs-review (manual exception)
#   6. attempts on this SHA >= max-attempts           -> skip:attempt-limit-reached
#   7. RECENT_CLAIMS >= DAILY_MAX                     -> skip:daily-budget-reached
#   8. otherwise                                      -> proceed
# Only the reason text is printed, never the response body.
set -euo pipefail

file="$1"
sha="$2"
name="$3"
max="$4"

fail() {
  echo "error:$1"
  exit 1
}

is_uint() {
  case "$1" in
    ''|*[!0-9]*) return 1 ;;
  esac
  return 0
}

is_uint "$max" && [ "$max" -ge 1 ] || fail "bad-max-attempts"
now="${NOW_EPOCH:-$(date +%s)}"
is_uint "$now" || fail "bad-now"
is_uint "${STALE_SECONDS:-}" && [ "$STALE_SECONDS" -ge 1 ] || fail "bad-stale-seconds"
is_uint "${RECENT_CLAIMS:-}" || fail "bad-recent-claims"
is_uint "${DAILY_MAX:-}" && [ "$DAILY_MAX" -ge 1 ] || fail "bad-daily-max"

jq -e '(.total_count | type == "number") and (.check_runs | type == "array")' "$file" >/dev/null 2>&1 \
  || fail "malformed-response"
total=$(jq -r '.total_count' "$file")
listed=$(jq -r '.check_runs | length' "$file")
[ "$total" = "$listed" ] || fail "incomplete-listing"

# Only runs with this exact name on this exact commit count as attempts.
mine=$(jq --arg n "$name" --arg s "$sha" '[.check_runs[] | select(.name == $n and .head_sha == $s)]' "$file")

# 2. A complete review (or a review with no findings) is final for this SHA.
if jq -e 'any(.[]; .status == "completed" and (.conclusion == "success" or .conclusion == "neutral"))' <<<"$mine" >/dev/null; then
  echo "skip:already-reviewed"
  exit 2
fi
# 3. A partial review is final for this SHA too: it is never re-run automatically. A human must decide.
if jq -e 'any(.[]; .status == "completed" and .conclusion == "action_required")' <<<"$mine" >/dev/null; then
  echo "skip:partial-review-needs-human"
  exit 2
fi

# Every unfinished claim needs a readable start time. Otherwise its age, and so its status, cannot be judged.
if jq -e 'any(.[]; .status != "completed" and ((.started_at | type) != "string"))' <<<"$mine" >/dev/null; then
  fail "unreadable-claim-time"
fi
rows=$(jq -r --argjson now "$now" \
  '.[] | select(.status != "completed") | [.id, (.external_id // ""), ($now - (.started_at | fromdateiso8601))] | @tsv' <<<"$mine") \
  || fail "unreadable-claim-time"

live=0
manual=0
expired_ids=()
while IFS=$'\t' read -r run_id ext_run age; do
  [ -n "$run_id" ] || continue
  # 4. Young or clock-skewed (negative age) claims are live. Fail toward waiting, not toward paying again.
  if [ "$age" -lt "$STALE_SECONDS" ]; then
    live=1
    continue
  fi
  # 5. Expired. Recover only with evidence that the workflow run that made the claim has finished, so its
  #    paid review job can no longer start. Anything else is left for a human.
  status="unknown"
  if [ -n "$ext_run" ] && [ -n "${RUN_STATUS_FILE:-}" ] && [ -s "$RUN_STATUS_FILE" ]; then
    status=$(jq -r --arg k "$ext_run" 'if (.[$k] | type) == "string" then .[$k] else "unknown" end' "$RUN_STATUS_FILE" 2>/dev/null) || status="unknown"
  fi
  if [ "$status" = "completed" ]; then
    expired_ids+=("$run_id")
  else
    manual=1
  fi
done <<<"$rows"

if [ "$live" = 1 ]; then
  echo "skip:attempt-in-progress"
  exit 2
fi
if [ "$manual" = 1 ]; then
  echo "skip:expired-claim-needs-review"
  exit 2
fi

# Expired claims verified complete are listed for the caller to close, whatever the decision below.
# Closing them is bookkeeping, not a paid call, and it keeps them from staying open forever.
if [ -n "${STALE_OUT:-}" ]; then
  : > "$STALE_OUT"
  for id in "${expired_ids[@]+"${expired_ids[@]}"}"; do
    printf '%s\n' "$id" >> "$STALE_OUT"
  done
fi

# 6. Expired claims count as attempts, so recovery is bounded by the same limit as a failed review.
attempts=$(jq 'length' <<<"$mine")
if [ "$attempts" -ge "$max" ]; then
  echo "skip:attempt-limit-reached"
  exit 2
fi

# 7. Hard daily cap across all commits. Conservative: the caller counts every run of this workflow in 24 hours.
if [ "$RECENT_CLAIMS" -ge "$DAILY_MAX" ]; then
  echo "skip:daily-budget-reached"
  exit 2
fi

echo "proceed"
exit 0
