# S5 interview revision: migration chain and reconciliation (PR #74, assignment #498)

This note records the migration sequencing for the S5 review candidate. It does not change any existing branch.

## Candidate chain (single head)

Verified with Alembic's `ScriptDirectory` on the candidate tree: `heads: ['0021']`.

```
0001 -> 0002 -> ... -> 0015          main (ends at 0015)
0015 -> 0016 -> 0017 -> 0018 -> 0019 PR #415 (profile migrations; the merge brings these in)
0019 -> 0021                         S5: resume_ingestion_drafts.revision (this candidate)
```

- `0021` has `down_revision = "0019"`. It is the only head.
- The deferred `0020` (PR #448, draft expiry lifecycle) is **not** part of this chain. Its revision id is reserved for it, so the S5 revision uses `0021`.
- The candidate code does not reference `expired_at` or `notice_pending`, the columns that `0020` adds. The candidate runs without `0020`.

## Columns on `resume_ingestion_drafts`

| Migration | Adds | Parent | Status in this candidate |
|---|---|---|---|
| 0021 (this candidate) | `revision` VARCHAR(64) NOT NULL, random per draft, backfilled per row | 0019 | Included |
| 0020 (PR #448, deferred) | `expired_at`, `notice_pending` | 0019 | Not included; unapplied |

The two sets of columns do not overlap, so the table definitions can be combined.

## Reconciliation required before 0020 is activated

Both `0020` and `0021` declare `down_revision = "0019"`. Once both files are present, Alembic sees two heads and refuses `upgrade head`. Before `0020` is activated, its owner must do all of the following in a new, reviewed change:

1. Set `0020`'s `down_revision` to `"0021"`, so the chain reads `0019 -> 0021 -> 0020`. Do not renumber `0021`: it may already be applied on a database.
2. Confirm that `alembic heads` reports exactly one head (`0020`).
3. Re-check the `0020` backfill against the post-`0021` table. `0020` must not assume that `revision` is absent.
4. Test upgrade and downgrade in order on a disposable database, with synthetic data only: `0019 -> 0021 -> 0020`, then `0020 -> 0021 -> 0019`.
5. Re-verify the retention activation separately. Activating `0020` is a founder-gated step under the existing retention hold; this note does not authorize it.

Until those steps are complete, `0020` must stay unapplied and its branch must not be merged.

## What this candidate does not change

- It does not edit `0016` through `0019`, `0020`, or any applied migration.
- It does not add a PostgreSQL test run. The PostgreSQL-gated suites are skipped unless a disposable database is configured (AGENTS.md section 8).
