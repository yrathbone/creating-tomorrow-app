"""
Cognito access-token verification - the "internal interface" from
docs/CAREER_PROFILE_ARCHITECTURE_AUDIT.md Decision 1 / Deliverable C.

Every protected route depends on get_current_user() and only ever sees the
returned internal User object - never a raw Cognito token or claim. If the
auth provider ever changes, only this module needs to change.

Verifies the Cognito ACCESS token, not the ID token (Decision 12) - the
access token authorizes calls to a resource server (this API); the ID
token is for the frontend's own display use and is never sent here. The
access token carries `sub` and `client_id` but no `aud` claim (that's an
ID-token-only field), so audience verification is disabled and client_id
is checked explicitly instead - both per Deliverable C's verified design.
"""
import json
import os
import time
import urllib.request

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
import jwt
from jwt import PyJWTError as JWTError
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from auth import erasure
from auth.erasure import active_erasure_time, is_fresh_sign_in
from db import get_db_session
from models import User

COGNITO_REGION = os.environ.get("COGNITO_REGION")
COGNITO_USER_POOL_ID = os.environ.get("COGNITO_USER_POOL_ID")
COGNITO_APP_CLIENT_ID = os.environ.get("COGNITO_APP_CLIENT_ID")

_bearer = HTTPBearer(auto_error=True)

_jwks_cache: dict | None = None
_jwks_fetched_at: float | None = None      # when the key list was last fetched (None: planted by hand, never expires)
_jwks_last_attempt: float | None = None    # when we last tried to fetch (success or not)
_unknown_kids: dict[str, float] = {}       # key ids we looked for and did not find, and when

JWKS_MAX_AGE_SECONDS = 6 * 3600     # re-read Cognito's key list at least this often
JWKS_MIN_REFETCH_SECONDS = 60       # never ask Cognito again sooner than this because of an unknown key id
UNKNOWN_KID_SECONDS = 300           # remember "not found" for a key id this long
MAX_REMEMBERED_UNKNOWN_KIDS = 1000


def _issuer() -> str:
    return f"https://cognito-idp.{COGNITO_REGION}.amazonaws.com/{COGNITO_USER_POOL_ID}"


def _fetch_jwks() -> dict:
    url = f"{_issuer()}/.well-known/jwks.json"
    with urllib.request.urlopen(url, timeout=5) as response:
        return json.loads(response.read())


def _refresh_jwks() -> None:
    """Fetch Cognito's published keys. If that fails and we already have keys, keep using them (a short outage must not sign everyone out)."""
    global _jwks_cache, _jwks_fetched_at, _jwks_last_attempt
    _jwks_last_attempt = time.monotonic()
    try:
        _jwks_cache = _fetch_jwks()
        _jwks_fetched_at = _jwks_last_attempt
    except Exception:
        if _jwks_cache is None:
            raise HTTPException(status_code=503, detail="Couldn’t reach the sign-in service. Please try again in a moment.")


def _find_key(kid: str) -> dict | None:
    for key in (_jwks_cache or {}).get("keys", []):
        if key.get("kid") == kid:
            return key
    return None


def _get_signing_key(kid: str) -> dict:
    """The public key for a token's key id. Cached; an unknown id triggers at most one refetch a minute, and is remembered
    as unknown for a few minutes, so forged tokens cannot make this server hammer Cognito (risk-audit finding F-06)."""
    now = time.monotonic()
    if _jwks_cache is None or (_jwks_fetched_at is not None and now - _jwks_fetched_at > JWKS_MAX_AGE_SECONDS):
        _refresh_jwks()
    key = _find_key(kid)
    if key:
        return key
    if now - _unknown_kids.get(kid, -1e9) < UNKNOWN_KID_SECONDS:
        raise JWTError("Signing key not found in Cognito’s published JWKS.")
    # could be genuine key rotation: refetch, but not more than once a minute
    if _jwks_last_attempt is None or now - _jwks_last_attempt >= JWKS_MIN_REFETCH_SECONDS:
        _refresh_jwks()
        key = _find_key(kid)
        if key:
            return key
    if len(_unknown_kids) >= MAX_REMEMBERED_UNKNOWN_KIDS:
        _unknown_kids.clear()
    _unknown_kids[kid] = now
    raise JWTError("Signing key not found in Cognito’s published JWKS.")


def _verify_access_token(credentials: HTTPAuthorizationCredentials) -> dict:
    """The verified claims of a Cognito access token: signature, issuer, token use, application and subject (#638).

    Every check that decides who the caller is lives here, so the account lookup and the routes that re-check the sign-in see
    the same rules."""
    if not COGNITO_REGION or not COGNITO_USER_POOL_ID or not COGNITO_APP_CLIENT_ID:
        raise HTTPException(status_code=503, detail="Authentication is not configured on this server.")

    token = credentials.credentials
    try:
        header = jwt.get_unverified_header(token)
        signing_key = jwt.PyJWK(_get_signing_key(header["kid"])).key
        # RS256 only, never the token's own say-so: this is what stops "algorithm confusion" forgeries (see tests/test_token_algorithm.py)
        claims = jwt.decode(
            token,
            signing_key,
            algorithms=["RS256"],
            issuer=_issuer(),
            options={"verify_aud": False, "require": ["exp", "iss", "sub"]},
        )
    except (JWTError, KeyError) as e:
        raise HTTPException(status_code=401, detail="Invalid or expired token.") from e

    if claims.get("token_use") != "access":
        raise HTTPException(status_code=401, detail="An access token is required, not an ID token.")
    if claims.get("client_id") != COGNITO_APP_CLIENT_ID:
        raise HTTPException(status_code=401, detail="Token was not issued for this application.")

    if not claims.get("sub"):
        raise HTTPException(status_code=401, detail="Token is missing a subject claim.")
    return claims


def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(_bearer),
    db: Session = Depends(get_db_session),
) -> User:
    claims = _verify_access_token(credentials)
    return _resolve_account(db, claims["sub"], claims)


def get_verified_claims(credentials: HTTPAuthorizationCredentials = Depends(_bearer)) -> dict:
    """The verified claims of the request's access token, for a route that must check the sign-in itself (#638).

    The same checks as get_current_user, without reading the account. FastAPI caches the bearer credentials per request."""
    return _verify_access_token(credentials)


def _take_identity_lock(db: Session, cognito_sub: str) -> None:
    """#638: the per-person lock with a bounded wait. A wait that runs out fails closed: roll back, provision nothing, answer 503."""
    try:
        erasure.lock_identity(db, cognito_sub)
    except erasure.IdentityLockTimeout as e:
        db.rollback()
        raise HTTPException(status_code=503, detail="Couldn’t finish signing you in. Please try again in a moment.") from e


def _resolve_account(db: Session, cognito_sub: str, claims: dict) -> User:
    """The internal account for this person, created on first sign-in.

    #635: after an erasure, only a sign-in authenticated later than that erasure may act for this person. This runs on every
    request, before any account row is read or created, so an old token cannot re-create or write to an account even after a
    fresh sign-in has created a new one. A database error here raises (fail closed); nothing is provisioned.

    #636: the per-person lock is taken before the marker is read and held through the account lookup and any provisioning, so
    an erasure of the same person cannot commit in between, including when there is no account row yet. Provisioning commits, and
    a commit releases the lock. A first request that loses the insert race rolls back, takes the lock again and checks the marker
    again, so it never proceeds on a check made before a concurrent erasure.

    #638: the wait for that lock is bounded. If it runs out, this request rolls back and answers 503; nothing is provisioned.
    """
    for _attempt in range(2):
        _take_identity_lock(db, cognito_sub)
        erased_at = active_erasure_time(db, cognito_sub)
        if erased_at is not None and not is_fresh_sign_in(claims, erased_at):
            raise HTTPException(status_code=401, detail="This sign-in is no longer valid. Sign in again to continue.")
        user = db.query(User).filter_by(cognito_sub=cognito_sub).one_or_none()
        if user is not None:
            break
        user = User(cognito_sub=cognito_sub)
        db.add(user)
        try:
            db.commit()
        except IntegrityError:
            # Two first requests from the same new person raced and the other one created the row first (cognito_sub is unique).
            # Roll back, then look again under a new lock and check the marker again instead of trusting the earlier check.
            db.rollback()
            continue
        db.refresh(user)
        break
    else:
        raise HTTPException(status_code=503, detail="Couldn’t finish signing you in. Please try again in a moment.")
    if user.deleted_at is not None:
        raise HTTPException(status_code=403, detail="This account is no longer active.")
    return user
