# S5 interview revision: migration chain and reconciliation (PR #74, assignment #498)

This note records the migration sequencing for the S5 review candidate. It does not change any existing branch.

## Candidate chain (single head)

Verified with Alembic's `ScriptDirectory` on the candidate tree: `heads: ['0023']` (tests/test_interview_revision_guard.py checks this).

```
0001 -> 0002 -> ... -> 0015          main (ends at 0015)
0015 -> 0016 -> 0017 -> 0018 -> 0019 PR #415 (profile migrations; the merge brings these in)
0019 -> 0021                         S5: resume_ingestion_drafts.revision (this candidate)
0021 -> 0022                         #536: database default for revision (compatibility with the previous model)
0022 -> 0023                         #538: revision rotation trigger for legacy writes (isolated candidate; not approved for release)
```

- `0021` has `down_revision = "0019"`. `0022` has `down_revision = "0021"`. `0023` has `down_revision = "0022"`. `0023` is the only head.
- The deferred `0020` (PR #448, draft expiry lifecycle) is **not** part of this chain. Its revision id is reserved for it, so the S5 revision uses `0021`.
- The candidate code does not reference `expired_at` or `notice_pending`, the columns that `0020` adds. The candidate runs without `0020`.

## Columns on `resume_ingestion_drafts`

| Migration | Adds | Parent | Status in this candidate |
|---|---|---|---|
| 0021 (this candidate) | `revision` VARCHAR(64) NOT NULL, random per draft, backfilled per row | 0019 | Included |
| 0022 (#536) | Database default for `revision` (random UUID on PostgreSQL). No row, column or constraint change | 0021 | Included |
| 0023 (#538, isolated candidate) | Trigger `resume_ingestion_drafts_rotate_revision` and function `ct_resume_draft_rotate_revision`. No column, row or default change | 0022 | Candidate only; not approved for release |
| 0020 (PR #448, deferred) | `expired_at`, `notice_pending` | 0019 | Not included; unapplied |

The two sets of columns do not overlap, so the table definitions can be combined.

## Reconciliation required before 0020 is activated

Both `0020` and `0021` declare `down_revision = "0019"`. Once both files are present, Alembic sees two heads and refuses `upgrade head`. Before `0020` is activated, its owner must do all of the following in a new, reviewed change:

1. Set `0020`'s `down_revision` to `"0023"` (the current head), so the chain reads `0019 -> 0021 -> 0022 -> 0023 -> 0020`. Do not renumber `0021`, `0022` or `0023`: any of them may already be applied on a database.
2. Confirm that `alembic heads` reports exactly one head (`0020`).
3. Re-check the `0020` backfill against the post-`0023` table. `0020` must not assume that `revision` is absent or that it has no default. Its `expired_at` and `notice_pending` updates are metadata-only writes: under the trigger column list in 0023 they do not rotate the revision, so they do not invalidate open pages. Keep it that way.
4. Test upgrade and downgrade in order on a disposable database, with synthetic data only: `0019 -> 0021 -> 0022 -> 0023 -> 0020`, then `0020 -> 0023 -> 0022 -> 0021 -> 0019`.
5. Re-verify the retention activation separately. Activating `0020` is a founder-gated step under the existing retention hold; this note does not authorize it.

Until those steps are complete, `0020` must stay unapplied and its branch must not be merged.

## Rollout and rollback order (#536, Codex P1 on PR #529)

Migration 0021 made `revision` NOT NULL with no database default. The previous application model (origin/main `a719129`) names no `revision` on INSERT, so a database at 0021 refused its inserts. Migration 0022 gives the column a database default, a random UUID on PostgreSQL. It changes no row and keeps the column NOT NULL. The current model still sets `revision` itself.

Checked on a disposable local PostgreSQL 16.16 with synthetic data only (the C-52 PostgreSQL 18 gate is separate and runs in CI):

| Scenario | Result |
|---|---|
| Head at 0021, previous-model INSERT | Refused: `null value in column "revision"` (NOT NULL). Reproduced on the base commit. |
| Upgrade 0021 to 0022 on a database that already has 0021, then previous-model INSERT | Succeeds, with a UUID revision. Existing rows keep their revisions. |
| Six concurrent previous-model INSERTs | 6 of 6 succeed, 6 distinct revisions. |
| Previous-model UPDATE of a row it created | Succeeds. On 0022 the revision does **not** change for every such UPDATE (see the overlap section below; 0023 rotates it for the writes that matter). |
| `pg_dump` and `pg_restore` of the upgraded database, then a previous-model INSERT | Revisions identical after restore; the next id is not reused; the INSERT succeeds. |
| Downgrade 0022 to 0021, then previous-model INSERT | Refused again. The downgrade removes the default. |

Rules that follow from these results:

- **Forward-only.** Apply 0021 and then 0022 before the current code serves interviews. The current code reads `revision`, so it cannot serve interviews on a database at 0019.
- **Do not downgrade 0022 while any previous-model instance is running.** The downgrade brings back the refusal above.
- **Overlap gap, not fixed by 0022.** Corrected by #538 (see the next section). A previous-model write that changes content already invalidates the token, because the token hashes the content and the revision. The narrower cases that still matched on 0022 are an identical replacement written as an UPDATE, an ABA restore, a history-only UPDATE, and a no-op UPDATE statement. A stale page open during a deploy could save over those. Closing them is a schema decision and needs founder approval. The options are: (a) the trigger in migration 0023, a candidate for isolated testing; or (b) a written freeze of previous-model writes during the deploy, with a check that no previous-model instance serves drafts before the current code does. This note does not authorize either.
- **Schema-first versus code-first.** A code-first rollout (current code before 0021 and 0022) cannot serve interviews. That was already true before #536. Operators must apply migrations before deploying.

## Overlap gap: corrected evidence and the 0023 candidate (#538, Codex P2 on PR #537)

The earlier wording said that a previous-model UPDATE which leaves `revision` unchanged leaves the token matching. That was too broad. The token hashes the saved content and the revision together (`backend/career/draft_state.py`), so a changed field already refuses the token. The surviving cases are narrower.

Reproduction on base `046680b`, on a disposable local PostgreSQL 16.16 with synthetic rows. The checks call the production `interview_state_token`, `token_matches` and `live_draft` under the row lock. Legacy writes use the previous model's `ResumeIngestionDraft` class, from origin/main `a719129`, mapped on its own declarative base:

| Write | Token still matches under the lock, base `046680b` | With migration 0023 (candidate) |
|---|---|---|
| Changed content, previous model (control) | Refused | Refused |
| Changed content and a new revision, current model (control) | Refused | Refused; the explicit revision is kept |
| Identical replacement written as an UPDATE (`roles`, `pending_questions`) | **Matches** | Refused |
| ABA restore (summary changed, then restored, two UPDATEs) | **Matches** | Refused |
| History-only UPDATE (`history` is not hashed) | **Matches** | Refused |
| No-op UPDATE statement of a listed column | **Matches** | Refused |
| Previous-model ORM write that changes no column | Matches; SQLAlchemy sends no statement | Matches; no statement is sent |

The last row is the residual limit. SQLAlchemy sends no UPDATE when no column changes, so the stored row and its token are both unchanged, and the token still describes the saved interview. A database trigger cannot see a write that never reaches the database. Closing that case needs the write freeze (option b) or a change to the previous code. This note does not authorize either.

Design of migration 0023 (candidate):

- A row trigger, `BEFORE UPDATE OF`, on the token's content fields plus `history`: `analysis_summary`, `roles`, `education`, `certifications`, `categories`, `history`, `pending_questions`, `discovered_facts`, `round_number`. When such a statement leaves the revision equal to its old value, the trigger assigns a new random UUID. When the statement assigns a different revision, the trigger leaves it alone. Every current-model start, replacement and successful round assigns one, so the current model's revision is never overwritten.
- The list is the token's content fields plus `history`. It leaves out `updated_at` and the columns that the deferred `0020` would add. A statement that writes only those columns does not rotate the revision and does not invalidate an open page. Those are the metadata-only paths the review asked about. `tests/test_interview_revision_trigger_scope.py` checks the list against the token's fields, so a new hashed field cannot be added without the trigger covering it.
- Forward-only and additive: no row changes, no change to `0021` or `0022`, and the downgrade removes only the trigger and its function. The SQLite test database gets no trigger.
- Verified on a disposable local PostgreSQL 16.16, synthetic rows only: the rows above; a commit that fails after the flush leaves the stored revision and token unchanged for both writers; a legacy UPDATE that waits for the row lock rotates again after the current commit; an upgrade from 0022 keeps every existing revision; a downgrade removes the rotation but keeps the 0022 default; a `pg_dump` and `pg_restore` keep the trigger and the rotation.
- The committed PostgreSQL tests (`tests/test_postgres_revision_trigger.py`) run only against the configured disposable C-52 test database. They are skipped locally. They run in the whole-suite step of the C-52 job on PostgreSQL 18, which is the only place they execute.

## Written rollout order, for founder review (not approved)

1. Before any deploy, confirm the chain has one head (`0023`) and that `0020` is unapplied.
2. Apply the migrations in one `alembic upgrade head` step: `0021`, `0022`, `0023`. On PostgreSQL each revision runs in its own transaction. Between the `0021` and `0022` commits, previous-model INSERTs are refused. Keep previous-model instances stopped for the whole step, or accept refused interview starts during it.
3. After `0023` is applied, previous-model UPDATEs rotate the revision. Pages open on the previous code then receive the "changed in another tab" message and must re-read the interview. Previous-model INSERTs keep working through the 0022 default.
4. Deploy the current code. It sets the revision itself and does not rely on the trigger.
5. Rollback is forward-only. Do not downgrade `0023` or `0022` while a previous-model instance is running. The `0023` downgrade reopens the overlap gap above. The `0022` downgrade reopens the INSERT refusal.
6. Locks: `CREATE TRIGGER` takes a SHARE ROW EXCLUSIVE lock on `resume_ingestion_drafts`, and the `0022` default change takes an ACCESS EXCLUSIVE lock, both briefly. These are catalog changes on a table that holds drafts only. Their duration at production size has not been measured.
7. Privileges: creating a function and a trigger needs the migration role to own the table, or to hold the TRIGGER privilege on it, and CREATE on the schema. No production role has been checked. An operator must confirm this before any run.

Founder decisions required before 0023 is used beyond an isolated candidate:

- (a) Accept the trigger approach (option a), or choose the write freeze (option b).
- (b) Accept the residual case above (a previous-model write that changes no column), or require the freeze for it.
- (c) The `0020` reconciliation is a separate, founder-gated step, as described above.

## What this candidate does not change

- It does not edit `0016` through `0022`, `0020`, or any applied migration. `0023` is a new, forward-only revision.
- It does not activate `0020`, retention, a cron job or any production database operation.
- The PostgreSQL-gated suites are skipped unless a disposable database is configured (AGENTS.md section 8). The C-52 PostgreSQL 18 gate in CI is the only run that exercises them.
