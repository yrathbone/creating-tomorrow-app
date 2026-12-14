"""Test-only PostgreSQL prototype of the persistent AI budget ledger (#431).

Test-only: nothing in the application imports this module. It uses synthetic units only.
Every admission is one conditional UPDATE on the period row, so the database serializes
competing reservations; no Python-side lock is relied upon. Idempotency is enforced by a
unique key inside a savepoint, so a lost race rolls back its own increment.

Ledger states: held -> settled | released | unknown (unknown is reconciled later by settle).
"""
from decimal import Decimal

import sqlalchemy as sa

metadata = sa.MetaData()

budget_period = sa.Table(
    "pilot_budget_period",
    metadata,
    sa.Column("period_key", sa.String(16), primary_key=True),
    sa.Column("cap_units", sa.Numeric(12, 4), nullable=False),
    sa.Column("committed_units", sa.Numeric(12, 4), nullable=False, server_default=sa.text("0")),
    sa.CheckConstraint("cap_units >= 0", name="ck_period_cap_nonneg"),
    sa.CheckConstraint("committed_units >= 0", name="ck_period_committed_nonneg"),
)

reservation = sa.Table(
    "pilot_budget_reservation",
    metadata,
    sa.Column("id", sa.Integer, primary_key=True, autoincrement=True),
    sa.Column("idempotency_key", sa.String(120), nullable=False, unique=True),
    sa.Column("period_key", sa.String(16), sa.ForeignKey("pilot_budget_period.period_key"), nullable=False),
    sa.Column("job", sa.String(40), nullable=False),
    sa.Column("max_units", sa.Numeric(12, 4), nullable=False),
    sa.Column("state", sa.String(16), nullable=False),
    sa.Column("dispatched", sa.Boolean, nullable=False, server_default=sa.text("false")),
    sa.Column("settled_units", sa.Numeric(12, 4)),
    sa.Column("overrun", sa.Boolean, nullable=False, server_default=sa.text("false")),
    sa.CheckConstraint("state IN ('held', 'settled', 'released', 'unknown')", name="ck_reservation_state"),
)


def open_period(conn, period_key, cap_units):
    conn.execute(sa.insert(budget_period).values(
        period_key=period_key, cap_units=Decimal(str(cap_units)), committed_units=Decimal(0)))


def _existing(conn, idem_key):
    return conn.execute(
        sa.select(reservation.c.id, reservation.c.state).where(reservation.c.idempotency_key == idem_key)
    ).first()


def reserve(conn, period_key, job, idem_key, max_units, price_known=True):
    """Admit one paid call at its conservative maximum, or refuse. Never calls a provider."""
    if not price_known:
        return {"status": "refused", "reason": "price_unavailable"}
    max_units = Decimal(str(max_units))
    replay = _existing(conn, idem_key)
    if replay is not None:
        return {"status": "replayed", "id": replay.id, "state": replay.state}
    try:
        with conn.begin_nested():
            admitted = conn.execute(
                sa.update(budget_period)
                .where(budget_period.c.period_key == period_key)
                .where(budget_period.c.committed_units + max_units <= budget_period.c.cap_units)
                .values(committed_units=budget_period.c.committed_units + max_units)
            ).rowcount
            if admitted != 1:
                return {"status": "refused", "reason": "budget_exhausted"}
            rid = conn.execute(
                sa.insert(reservation).values(
                    idempotency_key=idem_key, period_key=period_key, job=job,
                    max_units=max_units, state="held",
                ).returning(reservation.c.id)
            ).scalar_one()
    except sa.exc.IntegrityError:
        # A concurrent request with the same key won the unique index; our increment was rolled back.
        replay = _existing(conn, idem_key)
        if replay is None:
            raise
        return {"status": "replayed", "id": replay.id, "state": replay.state}
    return {"status": "admitted", "id": rid}


def mark_dispatched(conn, rid):
    conn.execute(sa.update(reservation).where(reservation.c.id == rid, reservation.c.state == "held")
                 .values(dispatched=True))


def mark_unknown(conn, rid):
    """A timeout, crash or lost response. The reservation stays counted at its full maximum."""
    conn.execute(sa.update(reservation).where(reservation.c.id == rid, reservation.c.state == "held")
                 .values(state="unknown"))


def release(conn, rid):
    """Return headroom only for a reservation whose call was never dispatched."""
    row = conn.execute(
        sa.select(reservation.c.period_key, reservation.c.max_units, reservation.c.state, reservation.c.dispatched)
        .where(reservation.c.id == rid).with_for_update()
    ).first()
    if row is None or row.state != "held" or row.dispatched:
        return {"status": "refused", "reason": "not_releasable"}
    conn.execute(sa.update(budget_period).where(budget_period.c.period_key == row.period_key)
                 .values(committed_units=budget_period.c.committed_units - row.max_units))
    conn.execute(sa.update(reservation).where(reservation.c.id == rid).values(state="released"))
    return {"status": "released", "id": rid}


def settle(conn, rid, actual_units):
    """Reconcile to provider-reported usage. An amount above the maximum is kept and flagged."""
    actual = Decimal(str(actual_units))
    row = conn.execute(
        sa.select(reservation.c.period_key, reservation.c.max_units, reservation.c.state)
        .where(reservation.c.id == rid).with_for_update()
    ).first()
    if row is None or row.state not in ("held", "unknown"):
        return {"status": "refused", "reason": "not_settleable"}
    conn.execute(sa.update(budget_period).where(budget_period.c.period_key == row.period_key)
                 .values(committed_units=budget_period.c.committed_units - row.max_units + actual))
    conn.execute(sa.update(reservation).where(reservation.c.id == rid).values(
        state="settled", settled_units=actual, overrun=actual > row.max_units))
    return {"status": "settled", "id": rid}


def committed(conn, period_key):
    return conn.execute(
        sa.select(budget_period.c.committed_units).where(budget_period.c.period_key == period_key)
    ).scalar_one()


def reservation_state(conn, rid):
    return conn.execute(sa.select(reservation.c.state, reservation.c.overrun)
                        .where(reservation.c.id == rid)).first()
