# Account deletion lifecycle: design review

**Status: review only.** Nothing in this document is implemented or approved. No code, schema, migration, retention rule, key, secret, or sign-in provider setting was changed. The open questions come from the #516 gap; the source packet is the Data comment on the queue issue (#280, comment 7995122983).

**What was checked:** the code, read at commit `681daa9` (the stale-session fix on this branch). Nothing here was run against a database or a live Cognito pool. Anything not verified is marked as such.

## 1. What the code does today

| Fact | Where |
|---|---|
| Any valid access token whose `sub` has no `User` row gets a new `User` row, committed before the route runs. | `backend/auth/dependencies.py:131-141` (`get_current_user`) |
| The erase route deletes the career rows and the `User` row in one transaction, then commits once. | `backend/career/routes.py`, `delete_my_account`: deletes at lines 3132, commit at 3133 |
| The `deleted_at` denial check exists, but nothing in the application sets `deleted_at`, so it cannot deny an erased account. | `dependencies.py:144`; `backend/models.py:36` (declared and read, never written) |
| `/api/career/me` and `/api/career/consent` use the same dependency. A still-valid token therefore recreates an empty `User`. Consent then sets `consent_given_at` and creates a `CareerProfile`. | `routes.py:111-136` |
| The browser removes the sign-in account only after the server confirms the erasure, and only the account the page owns. | `frontend/career/js/deleteAccount.js`; `deleteCurrentCognitoUser` in `auth.js` |
| A deletion POST is never replayed automatically. A lost response shows "we couldn’t confirm" and asks the person to reload and check. | `login.js` `authedFetch` (only GET and HEAD replay, #513); `deleteAccount.js` `deleteUnknownMessage` |
| Access tokens are checked for RS256, issuer, expiry, `token_use` and `client_id`. The code passes no clock-skew leeway. | `dependencies.py:100-125` |
| Migrations on this branch are `0019` and then `0021`. There is no `0020` file here. | `backend/alembic/versions/` |

**Consequence (by reading, not reproduced):** erasure removes the data, but not the identity path. Until the access token expires, a deleted person's old token can recreate an empty account and, after consent, a fresh profile. The erase route itself is safe to repeat: the row created for the request is deleted again in the same request.

## 2. Candidate designs

**A. Denial marker.** When an account is erased, store a keyed, pseudonymous fingerprint of the verified issuer and `sub`. Check it in `get_current_user` before any row is created, and refuse a match. An invited person with a new Cognito `sub` is unaffected.
- Needs a retained identifier after erasure, which is a founder decision under the retention hold.
- Needs a key with defined rotation and restore behavior, and a fail-closed rule when the store or key is unavailable.
- Smallest change to the sign-in path: one check before the insert.
- Its lifetime cannot be set until Cognito removal is verified and the token lifetime plus clock skew is confirmed.

**B. Single-use provisioning grant.** A row may be created for a `sub` only when an independently verified, unused invitation grant exists. The grant is consumed in the same transaction that creates the row. An erased `sub` has no unused grant, so it cannot be recreated, and nothing about a deleted person is kept beyond the invitation record.
- Changes first login for every invited member, and needs a new invitation store and migration.
- An authentication-flow change, so a founder gate under AGENTS §4.

**C. Remove the Cognito account first, then erase.** Not sufficient on its own. The Data packet cites AWS documentation that token revocation does not invalidate a JWT still valid by signature and expiry, so an issued access token stays usable until it expires. This ordering also adds a failure mode: if the erase then fails, the sign-in account is gone and the data is not. (The AWS statement was cited in the packet and was not re-read in this session.)

## 3. Erase, write and provisioning concurrency

- The erase is one transaction. A marker in the same database can be committed in that transaction, so both happen or neither does. A marker in a separate store cannot be atomic with the erase and would need an ordered outbox and a repair path, which is more design.
- Writes already in flight when the erase starts must be serialized against it on the same row, for example by locking the `User` row at the start of each protected write and of the erase. **Not verified:** PostgreSQL tests are skipped in this environment (26 skipped, no disposable database). No concurrency claim is made.
- Provisioning already tolerates a first-request race through the unique key and the `IntegrityError` handling (`dependencies.py:134-141`). Any marker check must run before that insert, under the same lock.
- Do not hold a database lock across the Cognito call. The erase commits first and Cognito runs afterward, as now.

## 4. Lost response: retry or quarantine

- **Retry is safe for the data.** A repeated erase finds nothing left to delete, and an erase that never ran is completed by the retry (by reading `delete_my_account`).
- **A marker would break that retry unless designed for it.** If the marker check runs in `get_current_user`, a repeated erase gets a 403 with "This account is no longer active." `deleteAccount.js` `deleteFailureMessage` then appends "Nothing was deleted." That is untrue after a successful first erase. A repeated erase must answer as already erased, and the marker must not block that one route in any other way.
- Remaining unknown after a lost response: whether the Cognito account was removed. The current "we couldn’t confirm" text already covers that.
- **Quarantine** would need a read-only verification route. Today every route that verifies a token also provisions a row, so no read-only check exists. Adding one is a code change and is not proposed here.

## 5. Restore consistency

- **Not verified:** no backup or restore was tested in this repository. AGENTS §5 requires a restore check before any risky change, and that has not been done.
- If the marker lives in the database, a restore to before an erasure brings the erased rows back. The marker and the key version must come back with them.
- A key rotated after a backup makes old fingerprints unmatchable, so a deleted identity could be admitted again. Rotation needs re-fingerprinting or a retained set of key versions, and a missing or unknown key must deny.

## 6. Founder decisions needed (no implementation until approved)

1. **Choose A or B.** A keeps the current invitation path and retains one purpose-limited pseudonymous marker. B removes the retained identifier and changes first login. **Recommendation:** A, if the founder accepts one minimal retained marker. Choose B if the founder rejects any retained identifier.
2. **Key ownership, storage, rotation, and loss policy** (fail closed is recommended).
3. **Marker lifetime:** not set until Cognito removal is verified and the access-token lifetime and clock skew are confirmed. The token lifetime is an app-client setting that is not in this repository.
4. **What a deleted person sees when Cognito removal is unknown:** the current wording, or a defined manual confirmation path.
5. **Migration number and order** against the retention hold. The `0020` reference in the packet does not exist on this branch.
6. **A restore drill** on a disposable copy, covering the marker, the key version and the Cognito state together.

## 7. Not verified or not done

- No PostgreSQL run, so the locking and concurrency points are unproven.
- No live Cognito call. The AWS revocation statement is cited, not re-read here.
- The access-token lifetime and any skew setting are not in this repository.
- No marker, key, migration, schema change, retention rule or provider setting was created.
- The deletion copy was not checked in a browser.

## 8. Acceptance outline for when a design is approved

Synthetic data only. Cover: a prior token cannot read, create, or consent; a valid invited first sign-in and a repeat sign-in succeed; a new invited identity succeeds; wrong, expired and ID tokens are refused; a repeated erase answers as already erased; a provider failure does not claim removal; a rollback leaves no partial erasure; racing writes and provisioning are safe; other accounts and exports are unchanged; the marker holds only the approved fields; errors and logs contain no secrets.
