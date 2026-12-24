# Pilot save integrity: durable recovery proposal (for founder decision)

Status: **proposal only. Nothing in this document is implemented, and no migration is authorized.** It answers item 2 of #576. Client-side containment for the four current Codex findings (#566, head bcf2bca) is implemented in the same change; see "What the containment does and does not do".

## The four findings and where they stand

| Finding | Defect | Containment now (no schema) | Durable fix needs |
|---|---|---|---|
| Skill save, absent list | A list read that does not show a lost save released its name for a second send. | The name stays held until the list shows it. An absent list is not proof of failure. | Server-side idempotency key (A below). |
| Skill save, 500 after commit | A 500 was read as a refusal, so the row was retried. | Any 5xx and 408 are held and the batch stops. The skills route has no verified pre-write 503, so a 503 is held too. | Server-side idempotency key (A below). |
| Layout, lost reply | The next default save was sent before the lost one was answered, so an older commit could land after a newer intent. | Later default saves are held until a definite answer arrives. A read of the saved default never releases them. | Server-enforced revision ordering (B below). |
| Layout, stalled reply | A stalled save blocked every later save with no bound and no status. | The wait is bounded at 20 seconds. The tap reports "not confirmed yet" and nothing else is sent. A late answer is applied and reported. | Server-enforced revision ordering (B below). |

## Route facts used here (checked in the code at bcf2bca)

- `POST /api/career/skills` (`backend/career/routes.py`, `create_skill`) writes and commits in one request. It has no client operation key.
- `PUT /api/career/resume-layout` (`update_resume_layout`) writes `CareerProfile.preferred_resume_layout` and commits. It has no revision and no operation key. Its 503 comes from `schema_upgrade_guard`, which rolls back before refusing, so a 503 from that route means nothing was committed. A generic 500 is re-raised untouched and can come from a failed commit.
- Migration chain: 0019 → 0021 → 0022 → 0023 (head). There is no 0020 in this repository. Any new migration would be **0024, with down_revision "0023"**. That requires separate, explicit approval. 0020 stays held, and the production scope stays 0019.

## Proposal A: owner-scoped operation receipts for skill saves

1. **Client.** Each row gets a random operation id (UUID, generated once per row and kept with its held name). The POST carries it as `Idempotency-Key`. A row that is retried sends the same id.
2. **Server table** `career_operation_receipts`: `owner_user_id` (FK to the owner, `ON DELETE CASCADE`), `op_key` (text, length-bounded), `route`, `payload_digest` (SHA-256 of the canonical request body), `result_ref` (for example the new skill id, or null), `status`, `created_at`. Unique on `(owner_user_id, op_key)`. It stores **no skill text**.
3. **Atomicity.** The skill row and its receipt are inserted in the same transaction. Either both exist or neither does.
4. **Retry semantics.** Same key and same digest: return the stored outcome, with no second insert. Same key and different digest: refuse with 409 and write nothing (payload mismatch). Concurrent duplicates: the unique constraint serializes them; the loser reads the winner's receipt.
5. **Uncertain outcomes stay on the client.** The client still holds a name until the server confirms it. A server receipt lets a retry resolve the question instead of guessing from the list.
6. **Compatibility.** The header is optional. Old clients that send no key keep today's behavior until a sunset date is set by the founder.
7. **Retention.** Receipts are kept for a bounded time only (proposal: 24 hours, then purged). The purge job is new scheduled automation and needs separate approval; without it, receipts would be kept indefinitely, so this is a blocking decision.
8. **Deletion cascade.** Deleting a skill does not need to delete its receipt; deleting the owner's account cascades to every receipt.
9. **Rollback.** Revert the code. The header is ignored by old code, and the table can be dropped only after a separate approval.

## Proposal B: server-enforced revision for the preferred layout

1. **Column** `career_profiles.preferred_resume_layout_revision` (integer, default 0, never reused). Every successful write increments it. Reads return it.
2. **Write.** `PUT` requires `expected_revision` and `op_key`. The server performs compare-and-set (`UPDATE ... WHERE revision = expected`). A mismatch returns 409 with the current value and revision, and writes nothing.
3. **ABA.** Because the revision only increases, returning to the same layout still changes the revision, so a late write cannot pass as current.
4. **Lost replies.** The same `op_key` plus `expected_revision` is recorded in the same transaction. A retry of a write that did commit gets its recorded result, not a 409, so the client can tell "my write landed" from "someone else wrote".
5. **Cross-tab and reload.** The server revision is the source of truth. A second tab that holds an old revision gets a 409 and shows the saved default instead of overwriting it. Client holds are cleared on reload, but the server then refuses an out-of-date write, which closes the gap that containment alone cannot.
6. **Compatibility.** Requests without `expected_revision` keep today's last-writer behavior until a sunset date is chosen. This is a known residual risk for those clients.
7. **Deletion cascade.** The revision lives on the profile, so it is deleted with it. Receipts follow Proposal A.
8. **Rollout and rollback.** Deploy the server first (accepts both forms). Then ship the client that sends revisions. Roll back by reverting the client first; the server stays compatible.

## Shared requirements

- **Privacy.** Receipts and revisions hold no member text. The only member-linked values are the owner foreign key and a digest.
- **Retention.** Receipts expire (see A7). This needs the founder's retention decision; no cleanup is activated by this proposal.
- **Migrations.** One migration (0024, down_revision "0023") could cover both A and B. Approval must name it explicitly. It must not depend on 0020, and it must not broaden the 0019 production scope.
- **Tests that would prove it (not run here).** Concurrent duplicate inserts; same key with a different payload; a 500 after commit followed by a retry; layout stale-revision refusal; a lost reply followed by a retry; account deletion cascade. These need the PostgreSQL test database, which was not configured for this change.

## What the containment does and does not do

- It prevents the specific unsafe retries and the released-by-timer or released-by-read sends found by Codex, in the page that made the save.
- It does **not** stop a request that is still in flight on the server from committing later. It does not coordinate two tabs. A reload clears the held state, so a reloaded page can send a second save while the first is still in flight. Those risks remain until Proposals A and B are approved and built.
- It does not change the database, the API, or any stored data.

## Decisions for the founder

1. Approve or reject the operation-receipt table (A) and the revision column (B), and whether they ship as one migration 0024.
2. Choose the receipt retention period and approve the purge job as separate, explicitly authorized automation.
3. Choose a sunset date for clients that send no key or revision.
4. Confirm the status rules: on the layout route a 503 is a refusal (the schema guard rolls back before it answers), and a 500, 502, 504 or 408 is uncertain. On the skills route every 5xx and 408 is uncertain, because no pre-write 503 has been verified there. A verified pre-write answer on the skills route would let its 503 be treated as a refusal too.
