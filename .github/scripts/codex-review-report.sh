#!/usr/bin/env bash
# Builds the JSON body that finishes the Codex review check run. Advisory only. No network, no secret.
# Usage: codex-review-report.sh <review-job-result> <review-file> <truncated-marker-file> <pr-number> <head-sha>
# Writes the JSON body to stdout. The review text is model output: it is never put in the check run and never executed.
# Conclusions (nothing is ever 'success'):
#   neutral          a complete review was produced for this PR and SHA, not marked partial.
#   action_required  a review was produced but covers only part of the diff (PARTIAL). The gate never re-runs it
#                    automatically; a human must decide. It is not shown as complete coverage.
#   failure          no usable review: the review job did not succeed, the output is missing, or its header does not
#                    match this PR and SHA (for example, an incomplete or failed model response).
# The full review text stays in the job summary and the short-retention artifact of the Actions run.
set -euo pipefail

result="$1"
review="$2"
marker="$3"
pr="$4"
sha="$5"
header="## Codex review (read-only) for PR #$pr at $sha"

if [ "$result" = "success" ] && [ -s "$review" ] && grep -qxF "$header" "$review"; then
  if [ -e "$marker" ]; then
    conclusion="action_required"
    summary="PARTIAL: the diff was longer than the review limit, so the review covers only its first part. It is not complete coverage. Human decision required: no automatic re-review will run for this commit. Advisory only. This check does not approve or block the merge. The review text is in the job summary of the Actions run."
  else
    conclusion="neutral"
    summary="Advisory review produced for this commit. A human decides. This check does not approve or block the merge. The review text is in the job summary of the Actions run."
  fi
else
  conclusion="failure"
  summary="No usable review was produced for this commit (review job result: '$result'). Nothing was approved or blocked. See the Actions run."
fi

jq -n \
  --arg conclusion "$conclusion" \
  --arg summary "$summary" \
  --arg title "Codex review (read-only), advisory" \
  '{status: "completed", conclusion: $conclusion,
    completed_at: (now | strftime("%Y-%m-%dT%H:%M:%SZ")),
    output: {title: $title, summary: $summary}}'
