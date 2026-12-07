# Saved-item limits and download/export: design proposal (issue #292)

Status: **Founder policy and design decisions recorded. Design only.** No cap enforcement, schema change, migration, or data
change has been written or authorized. This document records the approved product policy, the founder decisions on the
design points, what the code does today, the engineering questions that remain, and the synthetic acceptance criteria.
Review-branch material only. Not release approval; nothing here is merged, deployed, or migrated.

Policy sources (issue #292 and draft PR #293, GitHub):
- #292 comment 7463551006: original blocked report (historical, terminal).
- #292 comment 7464723772: founder decisions for the design proposal (LinkedIn category, item definition, skill scans, export),
  plus a separate Data recommendation on legacy rows that was not itself a founder decision.
- #292 comment 7465146867: founder decision on legacy automatically generated documents (approved).
- #292 comment 7467115159: founder decision on approved-record document links. Blocking deletion or replacement while the link
  exists; a warning does not override the block. Design rule only.
- #292 comment 7467550944: founder approval of this proposal for review. Not implementation, migration, or deletion of member data.
- PR #293 comment 7467981687: founder decisions on section 9.7 (grouping, versions, saved-document removal, in-place edits,
  list paging), and a separate narrow authorization for the live Delete gap.
- PR #293 comment 7468711266: founder decisions on the section 5.2 items (dismissed jobs, Replace, page size of 20 rows).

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
| Legacy grouping | Legacy versions stay **ungrouped** in the first release. No grouping is inferred and no backfill is run. | PR #293 7467981687 |
| Versions per document | **One version per saved document** in the first release. | PR #293 7467981687 |
| Removing a saved document | Removes the saved item only. Its versions **stay as unsaved rows**, still downloadable. Nothing a member did not ask to remove is deleted. | PR #293 7467981687 |
| Approved-document links | Deleting or replacing a saved document that is linked to an approved record is **blocked** while the link exists, so the approved record keeps its document. A warning does not override the block. The link is never stripped silently. A dismissed saved job that still holds an approval continues to protect its linked document; dismissal does not silently remove the approval. | 7467115159, 7468711266 |
| Replace | No separate Replace UI in this release. Any later Replace workflow needs its own explicit review and gives no implied permission to replace a linked approved document. | PR #293 7468711266 |
| In-place edits to a linked version | **Allowed.** The approved snapshot is preserved, and the approval shows a changed-since-approval indicator. | PR #293 7467981687 |
| List paging | The list is **paged before** per-document legacy Save and Delete controls ship, so rows beyond 50 stay reachable. Page size is **20 rows** initially, with accessible pagination. | PR #293 7467981687, 7468711266 |
| Live Delete gap | The current history-screen Delete can sever an approved link. It is handled as a **separate narrow fix** on review branch (PR #305), not as part of the saved-item feature. | PR #293 7467981687 |
| Retention | Unchanged. The 30-day retention decision remains on **founder HOLD**. Nothing in this document enables cleanup. | Standing hold |

Scope of these approvals: **product policy and design only.** They do not authorize a database or schema migration, access to
or deletion of real member data, implementation, merge, deployment, retention or cron activation, privacy publication, or
spending. Implementation needs a separate, narrowly scoped assignment after appropriate reviews.

## 2. What the code does today (verified by reading; code refs at `33b6e97`, unchanged on `d89497d`)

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

## 3. Schema implications (superseded in part by section 9.5)

1. **Resume save state.** Section 3 of the earlier draft put `saved_at` on `resume_versions`. **That is superseded by section 9.5:**
   the saved state lives on a new `resume_documents` row, because one item is one document. Nothing is written to `resume_versions`
   for saving.
2. **Scan save state.** Add a nullable `saved_at` (default NULL) to `scan_histories`. Only rows with `saved_at` set count. Existing
   rows default to NULL, so they are uncounted and preserved, and every user starts at 0/10. No backfill, no retroactive counting.
3. **LinkedIn draft table (new).** A stored category needs a new table, for example `linkedin_drafts`, with an owner, a
   user-initiated save marker, and the draft content. Nothing is written automatically. This is a new feature and a migration,
   scheduled separately (Option C below).
4. **Document grouping for resumes.** Founder decision 7467981687 chooses one version per saved document and ungrouped legacy
   rows. The `resume_documents` table and `resume_versions.document_id` in section 9.2 implement that choice.
5. **Count query, not list length.** The list shows at most 50 rows today. The counter must come from a count query over saved
   rows per category, not from the list.
6. **Job-scan filter.** The count for job scans must filter `scan_type = 'job_comparison'` and `saved_at IS NOT NULL`.
   `skill_scan` rows never count.

## 4. Enforcement design (for a later review branch; not implemented)

- Enforce the 10-per-category cap **at save time only**. A full category returns HTTP 409 with the current count
  (for example "10/10") and requires the user to delete or replace an item explicitly.
- **Never auto-delete or auto-overwrite.** No code path removes or replaces a saved item except a user action.
- **Rows linked to an approved document.** Some rows are referenced by an approved opportunity document
  (`Opportunity.approved_resume_version_id` and `OpportunityDocument.resume_version_id`, `ON DELETE SET NULL` in `backend/models.py:315`, `:333`).
  Founder decision 7467115159 settles the rule: a delete or replace of such a row is **blocked** while the link exists.
  A warning does not override the block, and the link is never stripped silently. An implementation must enforce this
  block; it is not a refuse-or-warn choice. A dismissed job that still holds an approval also protects its linked row (PR #293
  comment 7468711266): dismissal does not silently remove the approval.
- **Over-limit data.** Nothing is deleted if a user is already over the limit by a count. The user sees their count and
  chooses what to keep. A downgrade path (clearing `saved_at`) must not delete any data.
- **Legacy-row choice.** The founder-approved policy (7465146867) is preservation and opt-in counting: legacy automatic
  rows stay available and uncounted unless the user explicitly saves one. The UI for that choice is specified in section 9.4.

## 5. Questions

### 5.1 Resolved by founder decision

- Document grouping for legacy rows: ungrouped, no inference, no backfill (PR #293 7467981687).
- One version per saved document in the first release (PR #293 7467981687).
- Removing a saved document keeps its versions as unsaved rows (PR #293 7467981687).
- Approved-record links block delete and replace; warnings do not override (7467115159).
- In-place edits to linked versions are allowed; the approved snapshot and changed-since-approval indicator apply (PR #293 7467981687).
- List paging before per-document legacy controls (PR #293 7467981687).

### 5.2 Product questions: decided by Jo (PR #293 comment 7468711266)

1. **Dismissed jobs (decided).** A dismissed saved job that still holds an approval continues to protect its linked document or
   resume. Dismissal does not silently remove the approval. Claude's PR #305 report (not independently reproduced) that a dismissed
   job holding an approval blocks deletion of its version is therefore the intended behavior. Implementation tests must cover it.
2. **"Replace" (decided).** No separate Replace UI in this release. A Replace action is deferred to a later, explicitly reviewed
   workflow, with no implied permission to replace a linked approved document. The block in sections 4 and 9.4 applies to any
   future action that would point a saved document at a different version.
3. **Legacy-row page size (decided).** 20 rows per page initially, with accessible pagination shipped before the legacy Save and
   Delete controls.

### 5.3 Engineering unknowns (not founder policy; resolved by tests and reading during implementation)

1. **Account deletion cascades** are not verified. Section 9.5 requires a cascade test for `resume_versions`, `resume_documents`,
   `scan_histories`, `opportunities`, `opportunity_documents`, and the LinkedIn table if built.
2. **Count-then-insert race.** Two concurrent Saves could both read 9/10 and both insert, reaching 11/10. The implementation must
   take a row lock on the member's profile or use a conditional insert. The existing delete route already uses `lock=True`
   (`routes.py:1636`) as a pattern.
3. **Delete versus approval race.** A delete and an approval running at the same time may interleave. PostgreSQL row-lock ordering
   is not verified. The PostgreSQL concurrency suites are skipped without a disposable database (AGENTS section 8), so this is
   **not verified in CI**.
4. **Migration on PostgreSQL.** The new table, the nullable columns, and the `RESTRICT` foreign key are not tested on PostgreSQL here.
   Tests run on SQLite. A migration rehearsal needs a disposable database and a restore check before any production run (AGENTS section 5).
5. **Save-to-version rule for a removed document.** Section 9.4 needs one rule for a saved document whose only version is deleted:
   the proposal is to remove the saved document in the same transaction, so the counter falls by one.
6. **Storage and cost.** Not measured. The formula is in section 5.4.
7. **Retention.** Unsaved legacy rows keep accumulating. The 30-day retention decision remains on **founder HOLD**.

### 5.4 Cost and size measurement (not run)

Storage ≈ users × (resume rows × average `resume_data` JSON bytes + scan rows × average `result_data` JSON bytes). Measure at
100 / 1,000 / 10,000 synthetic users. No real member data is read for this measurement.

## 6. Options

- **Option A (no code change now).** Keep current behavior. Record that the cap is unimplemented.
- **Option B (recommended for a later review branch).** Add `resume_documents`, `resume_versions.document_id`, and
  `scan_histories.saved_at` through a new migration. Enforce the cap at save time only. Add paged list, per-document controls,
  and the approved-link block. Synthetic tests must cover the 10/10 boundary, refusal of approved rows, skill-scan exclusion,
  in-place edit preservation, and account-deletion cascades.
- **Option C (larger scope).** Build the stored LinkedIn-draft table with explicit save. This is a feature and should be
  scheduled separately from Option B.

## 7. Tests

No code was changed in this pass, so no new tests were added or run. The existing backend and frontend suites were not re-run here.

## 8. Recommended next step

Jo's section 5.2 decisions are recorded (PR #293 comment 7468711266). A separate, narrowly scoped assignment implements Option B on a review branch with
synthetic data, starting with the migration and the counted Save path. The live approved-link Delete fix remains a separate
review-branch assignment (PR #305, draft, not merged). Option C is scheduled separately. Nothing here authorizes a migration,
live data change, or merge.

## 9. Design update: document identity, legacy rows, and per-document controls

Status: **design for review only.** Founder approval 7467550944 covers the proposal and review. The decisions in PR #293 comments
7467981687 and 7468711266 are incorporated below. Neither covers implementation, migration, deletion of existing member data, merge, or
deployment. Facts are from reading `33b6e97` and `d89497d`; no code was run against data.

### 9.1 Verified current behavior

- Every build inserts a new `resume_versions` row with no parent or group field (`backend/career/routes.py:1224`, `:1268`).
  `ResumeVersion` (`backend/models.py:216`) has no document field, so no current data shows which versions belong together.
- Suggestion apply and undo change the row's `resume_data` in place (`routes.py:1694`, `:1711`). A row's identity is its
  primary key, and its content can change after it is built.
- `DELETE /resume-versions/{id}` (`routes.py:1629`) refuses only when a recorded application uses the version
  (`_version_used_by_recorded_application`). It does **not** check `Opportunity.approved_resume_version_id` (`models.py:315`) or
  `OpportunityDocument.resume_version_id` (`models.py:333`). Both are `ON DELETE SET NULL`, so a delete silently severs the approved link.
  **This does not match founder decision 7467115159.** A fix is on draft PR #305 (review only, not merged). It is not part of this design.
- The signed-in history screen has a Delete button on every resume row (`frontend/career/js/history.js:426`). The handler sends
  DELETE, reloads the list, and does not check the response status. `authedFetch` (`frontend/career/login.js:81`) returns a
  non-401 response unchanged, so a 409 would show no message and the row would simply remain. A refusal must be surfaced.
- The list shows at most `MAX_HISTORY_LIST = 50` rows (`routes.py:1564`). Rows beyond 50 exist but cannot be reached from the
  list. Founder decision 7465146867 says legacy content must not lose access, so paging is required before per-row controls ship.
- `OpportunityDocument` stores its own DOCX bytes and `resume_snapshot` at approval (`models.py:322`). The approved record keeps
  its document even when the version row is removed. The block therefore protects the link and the version row, not the bytes.
- Approval staleness already exists. `Opportunity.approved_resume_hash` (`models.py:316`) is compared with the current version's
  fingerprint (`backend/career/opportunities.py:243-244`), which returns `changed_since_approval`. In-place edits therefore already
  produce the indicator that decision 7467981687 requires. **To verify in implementation tests.**
- Account deletion (`routes.py:2457`) removes children before parents. `resume_versions` is removed before `scan_histories`.
  Any new table must be added to that order.

### 9.2 Stable document identity (proposal, founder-decided where marked)

- New table `resume_documents`: `id`, `career_profile_id` (FK, indexed), `title` (a label the member sees, defaulted from the
  version's name and role), `saved_at` (set only by an explicit Save), `created_at`.
- `resume_versions.document_id` (new, nullable, indexed) references `resume_documents.id`, with `ON DELETE RESTRICT`. A document is
  never removed by cascade. Its removal goes through the explicit route in 9.4.
- A document is created **only by a member's explicit Save**. Automatic builds never create or attach a document. New builds
  start with `document_id = NULL`.
- Saving a version whose `document_id` is NULL creates a document and attaches that version as its first version. Legacy rows
  and new rows use the same path.
- A document's identity (`id`) is never reassigned. Versions are never merged or split automatically.
- **One version per saved document in the first release** (decided, PR #293 7467981687). Later versions join a saved document
  only if a later decision adds that option.

### 9.3 Legacy rows (ungrouped, decided)

- Legacy rows (`document_id` NULL, not saved) are **not grouped by inference** (decided, PR #293 7467981687). The candidate keys were rejected:
  - `scan_history_id` is NULL for every general resume (`routes.py:1268`), and for tailored resumes it would group every rebuild made from the same scan, which may not be the same document.
  - `created_at` and the title are not identity.
  - `resume_data` is mutable (9.1), so a content hash would change when a member edits a row.
- Each legacy row is shown as its own document, labelled by its date and role, newest first.
- No backfill. No `resume_documents` rows are created for existing data. Existing rows keep `document_id` NULL and an unsaved
  state, so they remain uncounted and downloadable.
- Saving a legacy row makes it a one-version document (9.2). That is a user action on one row, not a bulk operation.

### 9.4 Per-document controls

| Control | Route (proposed) | Rules |
|---|---|---|
| **Download** (every row, saved or not, legacy or new) | `GET /resume-versions/{id}/download`, unchanged | Never checks or changes the saved count. Owner-scoped. |
| **Save** | `POST /resume-versions/{id}/save` | Owner-scoped. Refused with HTTP 409 and the current count when the category is at 10/10. Idempotent: a second Save returns 200 and changes nothing. Does not change `resume_data`. Counted under a row lock (5.3, item 2). |
| **Delete** (a version, saved or not) | `DELETE /resume-versions/{id}`, extended | 409 when a recorded application uses the version (existing rule), **or** when `approved_resume_version_id` or `opportunity_documents.resume_version_id` references it (decision 7467115159). A dismissed job that still holds an approval counts as linked (7468711266). If that leaves its saved document with no versions, the document is removed in the same transaction (5.3, item 5). A 409 returns a message that says what happened and what to do next. |
| **Remove a saved document** (keeps its versions) | `DELETE /resume-documents/{id}` (new) | Requires confirmation in the UI. 409 when any of its versions is linked, as above. Otherwise, in one transaction: set `resume_versions.document_id = NULL` for its versions, then delete the `resume_documents` row. The versions remain as unsaved rows and downloadable (decided, PR #293 7467981687). The route never deletes a version. |

**"Replace"** has no UI path in this release (one version per document; decided in 5.2, item 2, PR #293 7468711266). The
block applies to any later Replace workflow, which needs its own review and gives no implied permission to replace a linked
approved document.

Member-facing messages are proposed copy and need approval under `docs/COPY-DECISIONS.md` before use. Example wording for the
approved-link refusal: "This resume is linked to an approved job, so it can’t be deleted yet. Clear the approval on that job first."
Any 409 must be shown on screen, not dropped (9.1).

**Counting (one query per category, never a list length):**

- **Resumes:** `COUNT(*) FROM resume_documents WHERE career_profile_id = :p AND saved_at IS NOT NULL`. A document counts once, no
  matter how many versions it has.
- **Job scans:** `COUNT(*) FROM scan_histories WHERE career_profile_id = :p AND scan_type = 'job_comparison' AND saved_at IS NOT NULL`.
  `skill_scan` rows never count.
- **LinkedIn drafts:** no table exists yet. Out of scope here (Option C).

**Permissions and privacy:**

- Every route resolves through `get_career_profile_or_404` and the owner-scoped lookup (`routes.py:1602`). Another member's id
  returns **404**, matching the existing convention, not 403. `backend/tests/test_ownership.py` is extended to cover Save, Delete,
  Remove, and Download.
- None of these routes calls an AI service, so no consent check applies. No member text is logged.

**Paging (decided, PR #293 7467981687; page size decided in 7468711266):** the list is paged before the per-row Save and Delete
controls ship. Page size is 20 rows, with accessible pagination (5.2, item 3). Each page is a stable, owner-scoped query ordered
newest first.

**In-place edits (decided, PR #293 7467981687):** suggestion apply and undo on a linked version are **allowed**. The approved
snapshot (`OpportunityDocument` bytes and `resume_snapshot`) is not changed, and the approval reads `changed_since_approval`
through the existing hash comparison (9.1). The link is not cleared.

### 9.5 Schema and migration (a later assignment; not authorized now)

- New table `resume_documents`. New nullable column `resume_versions.document_id`. New nullable column `scan_histories.saved_at`.
- The saved state for resumes lives on `resume_documents.saved_at`, not on `resume_versions` (this supersedes section 3, item 1).
  The scan side is unchanged.
- The migration is additive and nullable, with no backfill. Rollback is dropping the new column and table, which is safe because
  nothing writes them until Save is used. Before any production run, the backup must be restored and shown to work (AGENTS section 5).
- Account deletion order: `resume_versions` first, then `resume_documents`, with a cascade test. Because of the `RESTRICT` key, the
  document row cannot be removed while a version still points to it.

### 9.6 Synthetic acceptance criteria

Synthetic profile with 12 legacy rows, one approved-linked row, one row used by a recorded application, two `job_comparison`
scans, and two `skill_scan` rows. Synthetic data only.

1. The list shows all 12 legacy rows, paged at 20 per page, not capped at 50. Each has Download, Save, and Delete. The resume counter reads 0/10.
2. Download any legacy row returns the DOCX. The counter is unchanged, and the row's `resume_data` is byte-identical before and after.
3. Save a legacy row: the counter reads 1/10, and `resume_data` is unchanged. A second Save leaves the counter at 1/10.
4. With 10 documents saved, an 11th Save returns 409 with "10/10". No document or version row is created or changed.
5. Delete an unsaved legacy row with no links: 200, the row is gone, and the other 11 rows are untouched.
6. Delete a row referenced by `approved_resume_version_id`: 409. The row exists, the opportunity still points to it, and
   `approved_resume_hash` is unchanged.
7. Delete a row used by a recorded application: 409 (regression for the existing rule).
8. Remove a saved document with one linked version: 409. The document and its version remain.
9. Remove a saved document with no links: 200. The document row is gone, its version remains as an unsaved row, the version downloads, and the counter falls by 1.
10. Edit a linked version in place (suggestion apply): 200. The approval reads `changed_since_approval`, the approved snapshot bytes are
    byte-identical, and the link is still set.
11. Saving or deleting a `skill_scan` leaves the job-scan counter unchanged. A `job_comparison` Save raises it by 1.
12. Member B's Save, Delete, Remove, and Download on member A's row each return 404. Both members' counters are unchanged.
13. Account deletion removes that member's documents, versions, and scans, and leaves another member's rows untouched.
14. On a database with existing rows, every row has `document_id` NULL, no `resume_documents` rows exist, and both counters read 0.
15. Two concurrent Saves at 9/10 produce exactly one success and one 409. **Not verified: needs a PostgreSQL disposable database.**
16. In the browser, a 409 from Delete shows its message in the history screen at 375 px and 1280 px, and the 20-per-page pagination works at both widths. **Not checked in a browser in this pass.**

Tests 1–15 are synthetic backend and frontend-contract tests. They have not been written or run.

### 9.7 Decisions (recorded) and open points

Founder decisions recorded in PR #293 comments 7467981687 and 7468711266, incorporated in this document:

1. **Legacy grouping:** ungrouped for the first release. No inferred grouping. (decided)
2. **Revisions after the first save:** one version per saved document in the first release. (decided)
3. **Removing a saved document:** the saved item is removed and its versions stay as unsaved rows. (decided)
4. **Approved-link block:** stays as decided in 7467115159. A version an approved job uses cannot be deleted until the approval is cleared. (decided)
5. **In-place edits to a linked version:** allowed; approved snapshot preserved; changed-since-approval indicator. (decided)
6. **List paging:** paging ships before the per-row controls, at 20 rows per page with accessible pagination. (decided, 7468711266)
7. **Live Delete gap:** a separate narrow review-branch fix (PR #305), not a saved-item feature. (decided; authorization separate from this design)
8. **Dismissed jobs holding an approval:** still protect the linked document; dismissal does not remove the approval. (decided, 7468711266)
9. **Replace:** no Replace UI in this release; no implied permission to replace a linked approved document. (decided, 7468711266)

No founder decision in this section is open. Section 5.2 records the same decisions.

### 9.8 Not verified in this pass

- No code changed. No test run. No browser check. No data read or changed.
- Engineering unknowns in section 5.3 are unchanged: account-deletion cascades, count race, PostgreSQL row-lock ordering and migration, and the storage measurement in 5.4.
- The retention and unsaved-row accumulation questions remain under founder HOLD.
