# Saved-item limits and download/export: design proposal (issue #292)

Status: **BLOCKED on product decisions.** No cap enforcement has been written. This document records what the code does
today, which parts of the founder direction are ambiguous against the current schema, and the options for decision.
Review-branch material only. Not release approval; nothing here is merged, deployed or migrated.

## 1. What the code does today (verified by reading, file:line at this commit)

| Category (founder wording) | Stored object | Written when | Current limit |
|---|---|---|---|
| Resumes | `ResumeVersion` (`backend/models.py:216`) | Automatically on every tailored or general build (`backend/career/routes.py:1224`, `:1268`) | None on writes. Listing shows at most `MAX_HISTORY_LIST = 50` (`routes.py:1438`, `:1564`). |
| Job scans | `ScanHistory` (`backend/models.py:186`) with `scan_type` `job_comparison` or `skill_scan` | Automatically on each scan run (`routes.py:999`, `:1310`, `:1418`) | None on writes. Listing is paged (`routes.py:1452`). |
| LinkedIn reviews/drafts | **No table.** "Build my LinkedIn" states it saves nothing (`backend/career/linkedin_build.py:5`). | Never persisted | Nothing to count |
| Saved job links | `Opportunity` | Explicit user save | `MAX_PER_MEMBER = 200` (`backend/career/opportunities.py:53`). Unrelated to the 10-item founder direction. |

Downloads and export already work without any slot:
- Per-resume download: `GET /resume-versions/{id}/download` (`routes.py:1717`) rebuilds the DOCX from stored data and does not check any count.
- Scan report: `GET /scan-history/{id}/report` (`routes.py:1530`).
- Full data backup: `GET /export` (JSON, `routes.py:2381`). Readable Word copy: `GET /export/readable` (`routes.py:2394`).

So the requirement "download without using a saved slot" is already met. There is no slot.

## 2. Blockers: ambiguities in the founder direction against the schema

1. **LinkedIn reviews/drafts are not stored.** A 10-item cap needs a persisted object to count. Options: (a) add a new table
   and an explicit "save this draft" action (a new feature and migration); (b) drop this category until it is stored. This
   needs a founder decision. It should not be assumed.
2. **"Item" is undefined for resumes.** Is the item a `ResumeVersion` row (one per build), or one resume document (a row can
   be downloaded in several ATS/template variants)? Founder comment on #280 flags this as open.
3. **Automatic rows would consume a cap they never asked for.** Every build and scan writes a row today. A 10-per-category cap
   applied to those rows would either block normal use or force silent deletion. Founder direction says never auto-delete.
   So a cap needs an explicit "saved" intent, which the schema does not have. This requires a new column (for example
   `saved_at`, nullable, default NULL) and a migration. Existing rows would default to unsaved, which means existing users start
   at 0/10. Whether to grandfather existing rows is a decision.
4. **Job scans: is a `skill_scan` a "job scan"?** `ScanHistory` mixes both types. The founder wording says "job scans/comparisons",
   which suggests `job_comparison` only. Needs confirmation.
5. **Links from other tables.** `Opportunity.approved_resume_version_id` and `OpportunityDocument.resume_version_id`
   (`backend/models.py`, SET NULL) point at `resume_versions`. Deleting a version to make room would silently strip an approved
   document's link. Any replace/delete flow must refuse rows that are approved, or warn first.
6. **Display cap versus count.** The list shows at most 50 rows. A "7/10" counter must come from a count query, not the list length,
   or it will mislead users who have more than 50 items in total.

## 3. Options for the founder (or Data) to choose

- **Option A (no code change now).** Keep the current behavior. Record that the cap is unimplemented, and resolve blockers 1-4 first.
- **Option B (recommended for a later review branch, after decisions 1-4).** Add `saved_at` to `resume_versions` and
  `scan_histories` through a new migration, default NULL. Enforce 10 per category at save time only. A full category returns a
  409 with the count (for example "10/10") and requires the user to delete or replace an item explicitly. Never auto-delete.
  Refuse to delete or replace rows referenced by an approved opportunity document. Leave LinkedIn out until it is stored.
- **Option C (larger scope).** Build a new stored LinkedIn-draft table with explicit save. This is a feature, not a cap, and should be
  scheduled separately.

## 4. Cost and size impact (not measured in this run)

No measurements were taken, so no numbers are reported. The formula to measure at 100 / 1,000 / 10,000 synthetic users is:
storage ≈ users × (resume rows × avg `resume_data` JSON bytes + scan rows × avg `result_data` JSON bytes). Caps of 10 per category
bound resume and scan rows only if they are saved rows. Under Option B the unsaved rows still accumulate, so a retention
decision remains needed for them, and that decision is still on founder HOLD.

## 5. Export formats, account deletion, migration safeguards

- Export formats: JSON backup (`/export`) and Word readable copy (`/export/readable`) already exist. Per-resume DOCX exists.
- Account deletion: not verified in this run. Requires a separate test of cascades on `resume_versions`, `scan_histories`,
  `opportunities` and `opportunity_documents` before any cap work.
- Over-limit existing data: under Option B nothing is deleted. Users already above 10 (through the 50-row list only, or by row
  count) are shown their count and choose what to keep. A downgrade path (drop `saved_at`) must not delete any data.

## 6. Tests

No code was changed in this run, so no new tests were added or run. Existing backend tests were not re-run here.

## 7. Recommended next step

Founder or Data to decide blockers 1-4. Then a separate, narrowly scoped assignment implements Option B on a review branch with
synthetic tests, including the 10/10 boundary, refusal of approved rows, and account-deletion cascades.
