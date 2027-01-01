"""After "Delete my data and account" (#635): which sign-in may still act for an erased person.

A sign-in token issued before the erasure must not be accepted again. It must not re-create the account row, read, consent,
write or erase again, even after a fresh sign-in has created a new account for the same person. Only a token whose authenticated
time (the signed `auth_time` claim, checked by the signature in auth/dependencies.py before this module sees it) is later than
the erasure may act.

Rules
- The erasure time is kept per person in account_erasure_markers, under a SHA-256 digest of the Cognito subject. The subject
  itself is not stored there. A marker applies for ERASURE_MARKER_WINDOW after the erasure. The window must not be shorter than
  the user pool's refresh-token validity, because a refresh token from before the erasure can still produce access tokens that
  carry an older auth_time. This code does not read the pool setting (no provider call). Cognito's documented default is 30 days.
  Confirm the pool setting before production.
- A sign-in is fresh only when its auth_time, in whole seconds, is later than the erasure time in whole seconds (rounded down).
  This refuses a sign-in made in the same second as the erasure. A missing, non-numeric or boolean auth_time is refused.
- An erasure time never moves backwards. The next erasure prunes markers that have passed the window. Nothing else deletes them.
- If the marker table does not exist yet (migration 0025 not applied), no marker exists and sign-in works as before. The erasure
  route refuses to run in that state and deletes nothing, so an erasure never happens without its marker.
- Serialization (#636). Sign-in (the marker check and the account lookup) and erasure take the same per-person lock, lock_identity,
  before they read or write anything for that person. The lock is a PostgreSQL transaction-scoped advisory lock keyed by the
  identity, so it also covers a person who has no account row yet. Without it, an erasure could commit between a sign-in's marker
  check and its account lookup, and the sign-in would re-create the account. The lock is held until the sign-in's transaction
  ends. Creating a brand-new account commits in the middle of that transaction, which releases the lock; see _resolve_account in
  auth/dependencies.py.
"""
import hashlib
import math
from datetime import datetime, timedelta, timezone

from sqlalchemy import inspect, text
from sqlalchemy.exc import OperationalError

from models import AccountErasureMarker, User

# At least Cognito's documented default refresh-token validity (30 days), plus a day of margin. Confirm before production.
ERASURE_MARKER_WINDOW = timedelta(days=31)

# #638: how long one request waits for a person's lock before it gives up and fails closed. The wait is bounded for the whole server:
# the erasure route runs in the thread pool, and sign-in runs there too, so a waiter never holds the event loop. Five seconds is far
# longer than any sign-in or erasure transaction needs.
IDENTITY_LOCK_TIMEOUT_MS = 5000
_LOCK_NOT_AVAILABLE = "55P03"  # PostgreSQL: lock_not_available (raised when lock_timeout runs out)

_marker_table_seen = False


class IdentityLockTimeout(Exception):
    """The lock for this person was not granted within IDENTITY_LOCK_TIMEOUT_MS (#638). The caller rolls back and fails closed."""


class StaleSignIn(Exception):
    """The sign-in that asked for an erasure is no longer valid for this person (#638). Nothing may be deleted or recorded."""


def utc_now() -> datetime:
    return datetime.now(timezone.utc)


def subject_digest(cognito_sub: str) -> str:
    return hashlib.sha256(cognito_sub.encode("utf-8")).hexdigest()


# #636: the lock key is derived from a namespaced SHA-256 of the subject, so it is unrelated to the marker digest.
_IDENTITY_LOCK_NAMESPACE = b"creating-tomorrow:account-identity:v1:"


def identity_lock_key(cognito_sub: str) -> int:
    """A signed 64-bit key for PostgreSQL's advisory lock for this person (#636)."""
    digest = hashlib.sha256(_IDENTITY_LOCK_NAMESPACE + cognito_sub.encode("utf-8")).digest()
    return int.from_bytes(digest[:8], "big", signed=True)


def lock_identity(db, cognito_sub: str) -> None:
    """Wait for, then hold, the lock for this person until the database transaction ends (#636).

    Sign-in and erasure both call this before they read or write anything for the person. A commit or rollback releases the lock.
    Taking it again in the same transaction does nothing. On SQLite (in-memory tests and local development) no lock is taken:
    SQLite cannot exercise this race, which is why the PostgreSQL tests in tests/test_erasure_serialization_636.py exist.

    #638: the wait is bounded. lock_timeout is set for this transaction only, just for the wait, and the previous value is put back
    once the lock is held. A wait that runs out raises IdentityLockTimeout, and the caller must roll back. Nothing else in the
    transaction is affected.
    """
    if db.get_bind().dialect.name != "postgresql":
        return
    previous = db.execute(text("SELECT current_setting('lock_timeout')")).scalar()
    db.execute(text("SELECT set_config('lock_timeout', :bound, true)"), {"bound": f"{IDENTITY_LOCK_TIMEOUT_MS}ms"})
    try:
        db.execute(text("SELECT pg_advisory_xact_lock(:key)"), {"key": identity_lock_key(cognito_sub)})
    except OperationalError as exc:
        if _LOCK_NOT_AVAILABLE in (getattr(exc.orig, "sqlstate", None), getattr(exc.orig, "pgcode", None)):
            raise IdentityLockTimeout("the lock for this person was not granted in time") from exc
        raise
    db.execute(text("SELECT set_config('lock_timeout', :previous, true)"), {"previous": previous})


def _as_utc(value: datetime) -> datetime:
    # SQLite returns naive datetimes. Every value this module writes is UTC.
    return value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)


def marker_table_present(db) -> bool:
    """True once the marker table has been seen. Until then it is looked for again on each call, so a database that is
    migrated later starts enforcing the rule without a restart. A table that has been seen is not looked for again."""
    global _marker_table_seen
    if not _marker_table_seen:
        _marker_table_seen = inspect(db.connection()).has_table(AccountErasureMarker.__tablename__)
    return _marker_table_seen


def active_erasure_time(db, cognito_sub: str, now: datetime | None = None) -> datetime | None:
    """The erasure time that still applies to this person, or None when there is no marker or its window has passed.

    Reads the committed row now (populate_existing), not an object this session may already hold (#636)."""
    if not marker_table_present(db):
        return None
    row = (
        db.query(AccountErasureMarker)
        .filter_by(subject_digest=subject_digest(cognito_sub))
        .populate_existing()
        .one_or_none()
    )
    if row is None:
        return None
    erased_at = _as_utc(row.erased_at)
    if (now or utc_now()) - erased_at >= ERASURE_MARKER_WINDOW:
        return None
    return erased_at


def is_fresh_sign_in(claims: dict, erased_at: datetime) -> bool:
    """True only for a signed auth_time later, in whole seconds, than the erasure. Anything else is not fresh."""
    auth_time = claims.get("auth_time")
    if isinstance(auth_time, bool) or not isinstance(auth_time, (int, float)):
        return False
    if isinstance(auth_time, float) and not math.isfinite(auth_time):
        return False
    return int(auth_time) > int(erased_at.timestamp())


def record_erasure(db, cognito_sub: str, when: datetime) -> None:
    """Record an erasure inside the erasure transaction, before commit. Never moves a person's erasure time backwards.

    The prune uses synchronize_session="fetch" so that a row this request has already loaded (an expired marker for the same
    person) is removed from the session too. Otherwise a stale object could be updated later and fail."""
    db.query(AccountErasureMarker).filter(AccountErasureMarker.erased_at < when - ERASURE_MARKER_WINDOW).delete(synchronize_session="fetch")
    digest = subject_digest(cognito_sub)
    row = db.get(AccountErasureMarker, digest)
    if row is None:
        db.add(AccountErasureMarker(subject_digest=digest, erased_at=when))
    elif _as_utc(row.erased_at) < when:
        row.erased_at = when


def revalidate_erasure_request(db, cognito_sub: str, claims: dict | None, account_id: int) -> User:
    """#638: run by the erasure route after it holds the identity lock and before anything is deleted or recorded.

    The sign-in was checked earlier in the request, and that check took the lock only for its own transaction. A provisioning
    commit in that check releases the lock, so an erasure and a fresh re-entry for this person can commit before the route gets
    it again. So this re-checks, under the lock and on committed rows:
    - the verified token is still fresh for the current marker (the same rule as sign-in), and
    - the live account row is still the one this request was authenticated as: same id, not deleted.
    Anything else raises StaleSignIn, so the caller refuses and neither deletes nor moves the marker. Returns the live account row.
    """
    if claims is None:
        raise StaleSignIn("no verified sign-in for this request")
    erased_at = active_erasure_time(db, cognito_sub)
    if erased_at is not None and not is_fresh_sign_in(claims, erased_at):
        raise StaleSignIn("the sign-in is not later than the current erasure")
    live = db.query(User).filter_by(cognito_sub=cognito_sub).populate_existing().one_or_none()
    if live is None or live.id != account_id or live.deleted_at is not None:
        raise StaleSignIn("the account this sign-in was checked against is no longer the live account")
    return live
