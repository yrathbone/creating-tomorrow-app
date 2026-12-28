# Jo's manual steps (not run by Claude)

Claude does not have, and must not receive, console or Render credentials. Section A (the console check) and the legacy count (section C) were reported by Jo; Claude did not run them. Nothing else below has been done. Do not paste any key,
password or connection string into GitHub or chat.

## A. Read-only check: workspace retention override (Anthropic Console) - REPORTED BY JO (steps kept as reference)

Status: Jo reported the organization default as Data retention On · 30 days, with API keys in this organization per Jo. Workspace override and effective per-key setting are NOT independently verified. Claude did not run these steps.

Goal: confirm the effective data-retention setting for the workspace that holds the app's API keys. Change nothing.

1. Open the Claude Console in your own browser and sign in yourself.
2. Confirm which workspace the app's API key belongs to. Look at the key's list entry in API keys. Do not copy, reveal or
   paste the key value anywhere.
3. Switch to that workspace (if the console offers workspaces).
4. Open Settings, then Privacy Controls, then Data retention. Record the value shown for this workspace. Do not edit it.
5. If the workspace shows a value different from the organisation default, record that it is an override. If it matches
   the organisation default ("On · 30 days" as previously reported), record that no override was shown.
6. Report back only: workspace name (as shown), the retention value shown, and whether an override is shown. No key values.

If you cannot find the workspace or the setting, stop and report that. Do not change any settings.

## B. Withdrawn (2026-12-22): the 30-day draft sweep

WITHDRAWN. Do not create this cron job. Founder direction on 2026-12-22 (issue #503): interview drafts are kept until the
member discards them or completes the save. The automatic deletion by age and by a missing timestamp is removed from the
code, and the cron declaration and the sweep script are removed from this branch. Nothing in this section should be
followed, and no Render cron job is needed for drafts.

Any future draft-retention rule needs a new founder decision and its own reviewed runbook, with the rollback and the backup
restore checked first (AGENTS.md section 5).

## C. Legacy count and cleanup status

- The legacy-history count: run by Jo on 2026-11-22 (read-only, counts only). Recorded: 16 job-comparison scans with Q&A; 7 at least 30 days old; 9 newer than 30 days. Stop condition triggered.
- The legacy-history cleanup: BLOCKED by the stop condition. Needs the stop condition resolved, a fresh count, review of the exact statements, and separate approval of a written plan.
- PR #74 stays a draft. No merge, deploy, staging or production change.
