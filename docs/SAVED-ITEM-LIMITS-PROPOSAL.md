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
   document. **Engineering proposal in section 9.2 and 9.3 (#303). Needs Jo's decision on 9.7 items 2 and 3 before a schema change.**
2. **Legacy-row choice UI:** when and where the save-or-delete choice appears for existing automatically generated rows.
   **Engineering proposal in section 9.4 (#303). Needs Jo's decision on 9.7 items 1 and 6.**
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

Jo decides the items in section 9.7 (grouping, saved-document delete, in-place edits, list paging). Approved-document links are
settled by 7467115159. Then a separate, narrowly scoped assignment implements Option B on a review branch with synthetic data.
Option C is scheduled separately. Nothing here authorizes a migration, live data change, or merge.

## 9. Design update: document identity, legacy rows, and per-document controls (issue #303)

Status: **design proposal for review only.** Founder approval 7467550944 covers the proposal and review, not implementation,
migration, deletion of existing member data, merge, or deployment. Facts are from reading `33b6e97`; no code was run against data.

### 9.1 Verified current behavior

- Every build inserts a new `resume_versions` row with no parent or group field (`backend/career/routes.py:1224`, `:1268`).
  `ResumeVersion` (`backend/models.py:216`) has no document field, so no current data shows which versions belong together.
- Suggestion apply and undo change the row's `resume_data` in place (`routes.py:1694`, `:1711`). A row's identity is its
  primary key, and its content can change after it is built.
- `DELETE /resume-versions/{id}` (`routes.py:1629`) refuses only when a recorded application uses the version. It does **not**
  check `Opportunity.approved_resume_version_id` (`models.py:315`) or `OpportunityDocument.resume_version_id` (`models.py:333`).
  Both are `ON DELETE SET NULL`, so a delete silently severs the approved link. **This does not match founder decision
  7467115159**, which blocks the delete while the link exists.
- The signed-in history screen has a Delete button on every resume row (`frontend/career/js/history.js:426`). The handler sends
  DELETE, reloads the list, and does not check the response status. `authedFetch` (`frontend/career/login.js:81`) returns a
  non-401 response unchanged, so a 409 would show no message and the row would simply remain. A refusal must be surfaced.
- The list shows at most `MAX_HISTORY_LIST = 50` rows (`routes.py:1564`). Rows beyond 50 exist but cannot be reached from the
  list. Founder decision 7465146867 says legacy content must not lose access, so paging is required before per-row controls ship.
- `OpportunityDocument` stores its own DOCX bytes and `resume_snapshot` at approval (`models.py:322`). The approved record keeps
  its document even when the version row is removed. The block therefore protects the link and the version row, not the bytes.
- Account deletion (`routes.py:2457`) removes children before parents. `resume_versions` is removed before `scan_histories`.
  Any new table must be added to that order.

### 9.2 Stable document identity (proposal)

- New table `resume_documents`: `id`, `career_profile_id` (FK, indexed), `title` (a label the member sees, defaulted from the
  version's name and role), `saved_at` (set only by an explicit Save), `created_at`.
- `resume_versions.document_id` (new, nullable, indexed) references `resume_documents.id`, with `ON DELETE RESTRICT`. A document is
  never removed by cascade. Its removal goes through the explicit route in 9.4.
- A document is created **only by a member's explicit Save**. Automatic builds never create or attach a document. New builds
  start with `document_id = NULL`.
- Saving a version whose `document_id` is NULL creates a document and attaches that version as its first version. Legacy rows
  and new rows use the same path.
- A document's identity (`id`) is never reassigned. Versions are never merged or split automatically.
- Whether later versions can join a saved document is an open product choice (9.7, item 2). The proposal below assumes **one
  version per saved document** for the first release, which is the smallest change that matches "one item is one document."

### 9.3 Legacy rows when grouping cannot be determined

- Legacy rows (`document_id` NULL, not saved) are **not grouped by inference.** The candidate keys were rejected:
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
| **Save** | `POST /resume-versions/{id}/save` | Owner-scoped. Refused with HTTP 409 and the current count when the category is at 10/10. Idempotent: a second Save returns 200 and changes nothing. Does not change `resume_data`. |
| **Delete** (a version, saved or not) | `DELETE /resume-versions/{id}`, extended | 409 when a recorded application uses the version (existing rule), **or** when `approved_resume_version_id` or `opportunity_documents.resume_version_id` references it (new rule, decision 7467115159). A 409 returns a message that says what happened and what to do next. |
| **Delete** a saved document | `DELETE /resume-documents/{id}` (new) | Requires confirmation in the UI. 409 when any of its versions is linked, as above. What happens to its versions is decision 9.7, item 3. |

Member-facing messages are proposed copy and need approval under `docs/COPY-DECISIONS.md` before use. Example wording for the
approved-link refusal: "This résumé is linked to an approved job, so it can’t be deleted yet. Clear the approval on that job first."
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
  and Download.
- None of these routes calls an AI service, so no consent check applies. No member text is logged.

### 9.5 Schema and migration (a later assignment; not authorized now)

- New table `resume_documents`. New nullable column `resume_versions.document_id`. New nullable column `scan_histories.saved_at`.
- This **replaces** section 3, item 1 for resumes: the saved state lives on `resume_documents.saved_at`, not on `resume_versions`.
  The scan side is unchanged.
- The migration is additive and nullable, with no backfill. Rollback is dropping the new column and table, which is safe because
  nothing writes them until Save is used. Before any production run, the backup must be restored and shown to work (AGENTS §5).
- Account deletion order: `resume_versions` first, then `resume_documents`, with a cascade test.

### 9.6 Synthetic acceptance criteria

Synthetic profile with 12 legacy rows, one approved-linked row, one row used by a recorded application, two `job_comparison`
scans, and two `skill_scan` rows. Synthetic data only.

1. The list shows all 12 legacy rows (paged, not capped at 50). Each has Download, Save, and Delete. The resume counter reads 0/10.
2. Download any legacy row returns the DOCX. The counter is unchanged, and the row's `resume_data` is byte-identical before and after.
3. Save a legacy row: the counter reads 1/10, and `resume_data` is unchanged. A second Save leaves the counter at 1/10.
4. With 10 documents saved, an 11th Save returns 409 with "10/10". No document or version row is created or changed.
5. Delete an unsaved legacy row with no links: 200, the row is gone, and the other 11 rows are untouched.
6. Delete a row referenced by `approved_resume_version_id`: 409. The row exists, the opportunity still points to it, and
   `approved_resume_hash` is unchanged.
7. Delete a row used by a recorded application: 409 (regression for the existing rule).
8. Delete a saved document with one linked version: 409.
9. Saving or deleting a `skill_scan` leaves the job-scan counter unchanged. A `job_comparison` Save raises it by 1.
10. Member B's Save, Delete, and Download on member A's row each return 404. Both members' counters are unchanged.
11. Account deletion removes that member's documents, versions, and scans, and leaves another member's rows untouched.
12. On a database with existing rows, every row has `document_id` NULL, no `resume_documents` rows exist, and both counters read 0.
13. In the browser, a 409 from Delete shows its message in the history screen at 375 px and 1280 px. **Not checked in a browser in
   this pass.**

Tests 1–12 are synthetic backend and frontend-contract tests. They have not been written or run.

### 9.7 Decisions and tradeoffs for Jo

1. **Legacy grouping.** Show legacy rows ungrouped: accurate, but a long list. Or add a user-driven "combine these" action, which is new UI not in the founder decisions. **Recommended: ungrouped for the first release.**
2. **Revisions after the first save.** One version per saved document (simple; each new build needs its own Save), or "Save as a new version of this document" (keeps one identity across revisions, adds a UI step and a rule for which versions join). **Recommended: one version per document first.**
3. **Deleting a saved document.** Delete the document and its versions after confirmation, or remove only the saved item and keep its versions as unsaved rows. The second removes nothing a member did not explicitly ask to remove. **Recommended: keep the versions.**
4. **The approved-link block and the stored DOCX.** The approved record keeps its own bytes (9.1), so the block protects the link and the version row, not the document itself. Keeping the block follows 7467115159. The cost is that a member cannot delete a version an approved job uses until they clear that approval. **Decision: confirm the block stays as decided.**
5. **In-place edits to a linked version.** Suggestion apply and undo (`routes.py:1694`, `:1711`) change a version's content and are not "replace" under 7467115159. Today they are allowed, and the approval then reads "changed since approval." **Decision: allow, or block while linked.**
6. **List paging.** Size of each page, and whether legacy rows beyond 50 must be reachable before Save and Delete ship. **Recommended: yes, page the list before these controls ship.**
7. **Live gap, separate from this design.** The current Delete on the history screen can sever an approved link today (9.1). That needs a narrow fix on a review branch: block in the backend and show the 409. It is not a saved-item feature. **Recommended: a separate assignment, sooner than the saved-item work.**

### 9.8 Not verified in this pass

- No code changed. No test run. No browser check. No data read or changed.
- Open questions 3, 4, and 5 in section 5 are unchanged.
