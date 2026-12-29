"""Account erasure markers: one row per erased person, so an older sign-in cannot act for them again (#635)

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-26

REVIEW ONLY. Not applied to any database. Production policy is a separate founder approval.

Why: "Delete my data and account" removed the account row. A sign-in token issued before that erasure is still signed and
unexpired, so its next request re-created an empty account row and, after consent, a new profile. See auth/erasure.py.

What (additive only; no existing row or column is changed):
- a new table account_erasure_markers with two columns:
  - subject_digest: SHA-256 hex digest of the identity provider's subject (primary key). The subject itself is not stored.
  - erased_at: server UTC time of the latest erasure for that person, not null.
- No index beyond the primary key, no trigger, no foreign key (the person's account row is gone by design).

Retention, stated plainly:
- A marker applies for auth/erasure.py ERASURE_MARKER_WINDOW (31 days). After that it is ignored.
- Markers are removed only when a later erasure runs (inside that erasure's transaction). No scheduled job is created here.
  Without a founder-approved cleanup, a row for a person who never erases again stays in the table. Decide the cleanup before
  production.

Deployment order: the erasure route refuses (HTTP 503, nothing deleted) until this table exists. Sign-in continues to work
without it. Apply this migration before the erasure change is served anywhere that real people use it.

Rollback: forward-only in production. The downgrade drops the table and every marker in it. Dropping a marker reopens the
pre-erasure sign-in path for any token that is still unexpired, so downgrade only with the erasure code also reverted, and never on
a production database without a separate approval.
"""
from alembic import op
import sqlalchemy as sa

revision = "0025"
down_revision = "0024"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "account_erasure_markers",
        sa.Column("subject_digest", sa.String(64), primary_key=True),
        sa.Column("erased_at", sa.DateTime(timezone=True), nullable=False),
    )


def downgrade() -> None:
    op.drop_table("account_erasure_markers")
