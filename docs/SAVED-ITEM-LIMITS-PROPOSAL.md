# Saved-item limits and download/export: design proposal (issue #292)

Status: **Founder policy recorded (2026-12-06). Design only.** No cap enforcement, schema change, migration, or data change
has been written or authorized. This document records the approved product policy, what the code does today, the schema
implications, and the questions that remain open. Review-branch material only. Not release approval; nothing here is
merged, deployed, or migrated.

Policy sources (issue #292, GitHub):
- Comment 7463551006: original blocked report (historical, terminal).
- Comment 7464723772: founder decisions for the design proposal (LinkedIn category, item definition, skill scans, export),
  plus a separate Data recommendation on legacy rows that was not itself a founder decision.
- Comment 7465146867: founder decision on legacy automatically generated documents (approved).
- Comment 7467115159: founder decision on approved-record document links (2026-12-06). Blocking deletion or replacement
  while the link exists; a warning does not override the block. Design rule only.

## 1. Approved policy

| Topic | Decision | Source |
|---|---|---|
| Saved categories | Resumes, job scans, and LinkedIn drafts. LinkedIn drafts **are a stored category**. | 7464723772 |
| Limit | 10 items per category, counted on user-initiated saves only. | 7464723772, 7465146867 |
| Item definition | One item is **one document**, not each version. A user may select a version for download or use without saving that version as a new item. | 7464723772 |
| Skill scans | Skill scans **do not count** as job scans. Only `job_comparison` counts toward the job-scan category. | 7464723772 |
| Automatic rows | Existing automatically generated documents are **preserved**. They are not silently deleted, overwritten, or made inaccessible. They do not count toward the limit unless the user explicitly saves them. | 7465146867 |
| Save direction | Saving is user-initiated only. Automatic writes never create a saved item. | 7464723772, 7465146867 |
| Export and download | Available **without consuming a saved-item slot**. | 7464723772, 7465146867 |
| Approved-document links | Deleting or replacing a saved document that is linked to an approved record is **blocked** while the link exists, so the approved record keeps its document. A warning does not override the block. The link is never stripped silently. | 7467115159 |
| Retention | Unchanged. The 30-day retention decision remains on **founder HOLD**. Nothing in this document enables cleanup. | Standing hold |

Scope of this approval: **product policy and design only.** It does not authorize a database or schema migration, access to
or deletion of real member data, implementation, merge, deployment, retention or cron activation, privacy publication, or
spending. Implementation needs a separate, narrowly scoped assignment after appropriate reviews.

## 2. What the code does today (verified by reading, file:line at commit 1369565)

| Category | Stored object | Written when | Current limit |
|---|---|---|---|
| Resumes | `ResumeVersion` (`backend/models.py:216`) | Automatically on every tailored or general build (`backend/career/routes.py:1224`, `:1268`) | None on writes. Listing shows at most `MAX_HISTORY_LIST = 50` (`routes.py:1438`, `:1564`). |
| Job scans | `ScanHistory` (`backend/models.py:186`) with `scan_type = job_comparison` (counts) or `skill_scan` (does not count) | Automatically on each scan run (`routes.py:999`, `:1310`, `:1418`) | None on writes. Listing is paged (`routes.py:1452`). |
| LinkedIn drafts | **No table.** "Build my LinkedIn" states it saves nothing (`backend/career/linkedin_build.py:5`). | Never persisted | Nothing to count. Approved as a stored category; storage must be added. |
| Saved job links | `Opportunity` | Explicit user save | `MAX_PER_MEMBER = 200` (`backend/career/opportunities.py:53`). Separate from the 10-item policy. |

Downloads and export already work without any slot:
- Per-resume download: `GET /resume-versions/{id}/download` (`routes.py:1717`) rebuilds the DOCX from stored data and does not check any count.
- Scan report: `GET /scan-history/{id}/report` (`routes.py:1530`).
- Full data backup: `GET /export` (JSON, `routes.py:2381`). Readable Word copy: `GET /export/readable` (`routes.py:2394`).

The requirement "download without using a saved slot" is already met, because no slot is consumed by download.

## 3. Schema implications of the approved policy

1. **Explicit save marker.** Add a nullable `saved_at` (default NULL) to `resume_versions` and `scan_histories`. Only rows with
   `saved_at` set count toward the limit. Existing rows default to NULL, so they are uncounted and preserved, and every user
   starts at 0/10 in each category. No backfill and no retroactive counting.
2. **LinkedIn draft table (new).** A stored category needs a new table, for example `linkedin_drafts`, with an owner, a
   user-initiated save marker, and the draft content. Nothing is written automatically. This is a new feature and a
   migration, scheduled separately (Option C below).
3. **Document grouping for resumes.** Because one item is one document, not each version, `resume_versions` needs a way to
   group versions under one document (for example a `document_id` or a parent reference). This is **not** in the founder
   decisions and is an open design question (see section 5). Until it exists, the counter cannot distinguish one document
   from its versions.
4. **Count query, not list length.** The list shows at most 50 rows. The "7/10" counter must come from a count query over
   `saved_at IS NOT NULL` per category, or it will mislead users with more than 50 items.
5. **Job-scan filter.** The count for job scans must filter `scan_type = 'job_comparison'` and `saved_at IS NOT NULL`.
   `skill_scan` rows never count.

## 4. Enforcement design (for a later review branch; not implemented)

- Enforce the 10-per-category cap **at save time only**. A full category returns HTTP 409 with the current count
  (for example "10/10") and requires the user to delete or replace an item explicitly.
- **Never auto-delete or auto-overwrite.** No code path removes or replaces a saved item except a user action.
- **Rows linked to an approved document.** Some rows are referenced by an approved opportunity document
  (`Opportunity.approved_resume_version_id` and `OpportunityDocument.resume_version_id`, SET NULL in `backend/models.py`).
  Founder decision 7467115159 settles the rule: a delete or replace of such a row is **blocked** while the link exists.
  A warning does not override the block, and the link is never stripped silently. An implementation must enforce this
  block; it is not a refuse-or-warn choice.
- **Over-limit data.** Nothing is deleted if a user is already over the limit by a count. The user sees their count and
  chooses what to keep. A downgrade path (drop `saved_at`) must not delete any data.
- **Legacy-row choice.** The founder-approved policy (7465146867) is preservation and opt-in counting: legacy automatic
  rows stay available and uncounted unless the user explicitly saves one. Showing users a clear choice to save or delete
  "when appropriate" is a **Data recommendation** (7464723772), not a founder decision. Its UI and trigger are not
  specified here and need a separate decision.

## 5. Open questions (not answered by the founder decisions)

1. **Document grouping:** the exact mechanism (`document_id`, parent reference, or other) for grouping resume versions under one
   document. Requires a Data or founder decision before a schema change.
2. **Legacy-row choice UI:** when and where the save-or-delete choice appears for existing automatically generated rows.
3. **Account deletion cascades:** not verified in this run. A separate test must confirm cascades on `resume_versions`,
   `scan_histories`, `opportunities`, `opportunity_documents`, and the new LinkedIn table before any cap work.
4. **Retention of unsaved rows:** unsaved automatic rows keep accumulating under this design. The 30-day retention decision
   remains on **founder HOLD** and is not resolved here.
5. **Cost and size impact:** not measured in this run. The formula to measure at 100 / 1,000 / 10,000 synthetic users is
   storage ≈ users × (resume rows × avg `resume_data` JSON bytes + scan rows × avg `result_data` JSON bytes).

Resolved: the former open question on approved-document links is settled by founder decision 7467115159 (blocked while
linked; see section 1 and section 4).

## 6. Options

- **Option A (no code change now).** Keep current behavior. Record that the cap is unimplemented.
- **Option B (recommended for a later review branch, now that the policy is approved).** Add `saved_at` through a new
  migration, enforce the cap at save time only, and add the document grouping from section 5, item 1. Synthetic tests must
  cover the 10/10 boundary, refusal of approved rows, skill-scan exclusion, and account-deletion cascades.
- **Option C (larger scope).** Build the stored LinkedIn-draft table with explicit save. This is a feature and should be
  scheduled separately from Option B.

## 7. Tests

No code was changed in this run, so no new tests were added or run. Existing backend tests were not re-run here.

## 8. Recommended next step

Resolve open questions 1 and 2 (document grouping and legacy-row UI). Approved-document links are settled by 7467115159. Then a separate, narrowly scoped assignment implements
Option B on a review branch with synthetic data. Option C is scheduled separately. Nothing here authorizes a migration, live
data change, or merge.
