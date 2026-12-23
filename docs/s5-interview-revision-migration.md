# S5 interview revision: migration chain and reconciliation (PR #74, assignment #498)

This note records the migration sequencing for the S5 review candidate. It does not change any existing branch.

## Candidate chain (single head)

Verified with Alembic's `ScriptDirectory` on the candidate tree: `heads: ['0022']`.

```
0001 -> 0002 -> ... -> 0015          main (ends at 0015)
0015 -> 0016 -> 0017 -> 0018 -> 0019 PR #415 (profile migrations; the merge brings these in)
0019 -> 0021                         S5: resume_ingestion_drafts.revision (this candidate)
0021 -> 0022                         #536: database default for revision (compatibility with the previous model)
```

- `0021` has `down_revision = "0019"`. `0022` has `down_revision = "0021"`. `0022` is the only head.
- The deferred `0020` (PR #448, draft expiry lifecycle) is **not** part of this chain. Its revision id is reserved for it, so the S5 revision uses `0021`.
- The candidate code does not reference `expired_at` or `notice_pending`, the columns that `0020` adds. The candidate runs without `0020`.

## Columns on `resume_ingestion_drafts`

| Migration | Adds | Parent | Status in this candidate |
|---|---|---|---|
| 0021 (this candidate) | `revision` VARCHAR(64) NOT NULL, random per draft, backfilled per row | 0019 | Included |
| 0022 (#536) | Database default for `revision` (random UUID on PostgreSQL). No row, column or constraint change | 0021 | Included |
| 0020 (PR #448, deferred) | `expired_at`, `notice_pending` | 0019 | Not included; unapplied |

The two sets of columns do not overlap, so the table definitions can be combined.

## Reconciliation required before 0020 is activated

Both `0020` and `0021` declare `down_revision = "0019"`. Once both files are present, Alembic sees two heads and refuses `upgrade head`. Before `0020` is activated, its owner must do all of the following in a new, reviewed change:

1. Set `0020`'s `down_revision` to `"0022"` (the current head), so the chain reads `0019 -> 0021 -> 0022 -> 0020`. Do not renumber `0021` or `0022`: either may already be applied on a database.
2. Confirm that `alembic heads` reports exactly one head (`0020`).
3. Re-check the `0020` backfill against the post-`0022` table. `0020` must not assume that `revision` is absent or that it has no default.
4. Test upgrade and downgrade in order on a disposable database, with synthetic data only: `0019 -> 0021 -> 0022 -> 0020`, then `0020 -> 0022 -> 0021 -> 0019`.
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
| Previous-model UPDATE of a row it created | Succeeds. The revision does **not** change (see the overlap gap below). |
| `pg_dump` and `pg_restore` of the upgraded database, then a previous-model INSERT | Revisions identical after restore; the next id is not reused; the INSERT succeeds. |
| Downgrade 0022 to 0021, then previous-model INSERT | Refused again. The downgrade removes the default. |

Rules that follow from these results:

- **Forward-only.** Apply 0021 and then 0022 before the current code serves interviews. The current code reads `revision`, so it cannot serve interviews on a database at 0019.
- **Do not downgrade 0022 while any previous-model instance is running.** The downgrade brings back the refusal above.
- **Overlap gap, not fixed by 0022.** A previous-model UPDATE leaves `revision` unchanged. A token issued before that write therefore still matches, and a stale page open during a deploy could save over content a previous-model instance wrote. Closing this is a schema decision and needs founder approval. The options are: (a) a database trigger that rotates `revision` on any UPDATE that does not change it, which also covers writes from any future code path; or (b) a written freeze of previous-model writes during the deploy, with a check that no previous-model instance serves drafts before the current code does. This note does not authorize either.
- **Schema-first versus code-first.** A code-first rollout (current code before 0021 and 0022) cannot serve interviews. That was already true before #536. Operators must apply migrations before deploying.

## What this candidate does not change

- It does not edit `0016` through `0019`, `0020`, or any applied migration.
- It does not add a PostgreSQL test run. The PostgreSQL-gated suites are skipped unless a disposable database is configured (AGENTS.md section 8).
