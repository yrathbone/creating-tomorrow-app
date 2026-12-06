#!/usr/bin/env bash
# Builds the JSON body that finishes the Codex review check run. Advisory only. No network, no secret.
# Usage: codex-review-report.sh <review-job-result> <review-file> <truncated-marker-file> <pr-number> <head-sha>
# Writes the JSON body to stdout. The review text is model output: it is read as data and never executed.
# Only a review that finished, carries the exact header for this PR and SHA, and is not marked partial is 'neutral'.
# Every other case, including a missing or truncated-to-nothing review, is 'failure'. Nothing is ever 'success'.
set -euo pipefail

result="$1"
review="$2"
marker="$3"
pr="$4"
sha="$5"
header="## Codex review (read-only) for PR #$pr at $sha"

text_file=$(mktemp)
trap 'rm -f "$text_file"' EXIT
if [ -s "$review" ]; then head -c 60000 "$review" > "$text_file"; else : > "$text_file"; fi

if [ "$result" = "success" ] && [ -s "$review" ] && grep -qxF "$header" "$review"; then
  if [ -e "$marker" ]; then
    conclusion="neutral"
    summary="PARTIAL: the diff was longer than the review limit, so the review covers only its first part. Advisory only. A human decides. This check does not approve or block the merge."
  else
    conclusion="neutral"
    summary="Advisory review produced for this commit. A human decides. This check does not approve or block the merge."
  fi
else
  conclusion="failure"
  summary="No review was produced for this commit (review job result: '$result'). Nothing was approved or blocked. See the Actions run."
fi

jq -n \
  --arg conclusion "$conclusion" \
  --arg summary "$summary" \
  --arg title "Codex review (read-only), advisory" \
  --rawfile text "$text_file" \
  '{status: "completed", conclusion: $conclusion,
    completed_at: (now | strftime("%Y-%m-%dT%H:%M:%SZ")),
    output: ({title: $title, summary: $summary} + (if $text == "" then {} else {text: $text} end))}'
