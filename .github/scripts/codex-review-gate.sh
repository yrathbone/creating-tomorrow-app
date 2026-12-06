#!/usr/bin/env bash
# Decides whether a read-only Codex review may start for one pull request head SHA. No network, no paid call.
# Usage: codex-review-gate.sh <check-runs.json> <head-sha> <check-name> <max-attempts>
# Prints and exits:
#   0  "proceed"              no review exists, none is live, and the attempt budget is not spent.
#   2  "skip:<reason>"        a review already exists for this SHA, an attempt is still live, or the limit was reached.
#   1  "error:<reason>"       the input cannot be trusted (malformed, or not every check run was read). Fail closed.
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

case "$max" in
  ''|*[!0-9]*) fail "bad-max-attempts" ;;
esac
[ "$max" -ge 1 ] || fail "bad-max-attempts"

jq -e '(.total_count | type == "number") and (.check_runs | type == "array")' "$file" >/dev/null 2>&1 \
  || fail "malformed-response"
total=$(jq -r '.total_count' "$file")
listed=$(jq -r '.check_runs | length' "$file")
[ "$total" = "$listed" ] || fail "incomplete-listing"

# Only runs with this exact name on this exact commit count as attempts.
mine=$(jq --arg n "$name" --arg s "$sha" '[.check_runs[] | select(.name == $n and .head_sha == $s)]' "$file")

if jq -e 'any(.[]; .status == "completed" and (.conclusion == "success" or .conclusion == "neutral"))' <<<"$mine" >/dev/null; then
  echo "skip:already-reviewed"
  exit 2
fi
if jq -e 'any(.[]; .status != "completed")' <<<"$mine" >/dev/null; then
  echo "skip:attempt-in-progress"
  exit 2
fi
attempts=$(jq 'length' <<<"$mine")
if [ "$attempts" -ge "$max" ]; then
  echo "skip:attempt-limit-reached"
  exit 2
fi
echo "proceed"
exit 0
