#!/usr/bin/env bash
# Turns a Responses API body into the job-summary text for the read-only Codex review.
# Fail-closed: model text is shown only when the top-level status is exactly "completed", there is no error object,
# and the text is not blank. Anything else exits 1 and writes a FAILED line. Logs only safe metadata
# (an allow-listed status and incomplete reason), never the response body or any secret.
# Usage: codex-review-summary.sh <response.json> <summary-file> <pr-number> <head-sha>
set -euo pipefail

response="$1"
summary="$2"
pr_number="$3"
head_sha="$4"

fail() {
  echo "::error::$1"
  echo "## Codex review (read-only) for PR #$pr_number: FAILED, $2" >> "$summary"
  exit 1
}

status=$(jq -r 'if (.status | type) == "string" then .status else "missing" end' "$response")
reason=$(jq -r 'if (.incomplete_details.reason | type) == "string" then .incomplete_details.reason else "none" end' "$response")
case "$status" in
  completed) ;;
  incomplete|failed|cancelled|error) ;;
  *) status="missing-or-unknown" ;;
esac
case "$reason" in
  max_output_tokens|content_filter|none) ;;
  *) reason="other" ;;
esac

if [ "$status" != "completed" ]; then
  fail "Model response status was '$status' (reason: $reason). No review was produced." "response not completed (status: $status)"
fi

if [ "$(jq -r 'if .error == null then "none" else "present" end' "$response")" != "none" ]; then
  fail "The model response carried an error object. No review was produced." "response carried an error"
fi

# Model text lives under output[].content[] with type output_text (there is no top-level output_text).
text=$(jq -r '[.output[]? | select(.type == "message") | .content[]? | select(.type == "output_text") | .text] | join("\n")' "$response")
if [ -z "$(printf '%s' "$text" | tr -d '[:space:]')" ]; then
  fail "The model response contained no review text. No review was produced." "no review text returned"
fi

{
  echo "## Codex review (read-only) for PR #$pr_number at $head_sha"
  echo
  echo "_Advisory output from a model. A human decides; nothing was posted or changed._"
  echo
  printf '%s\n' "$text"
} >> "$summary"
