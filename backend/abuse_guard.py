"""Protection against runaway use of the paid AI tools, and against oversized requests.

Why this exists: nine public endpoints call the paid AI service for anyone, with no sign-in. Before this, nothing limited
how often one visitor (or one script) could call them. The risk-audit findings F-01, F-03 and F-04 are addressed here:

  * Per-visitor limits (per minute, hour and day) on the public AI tools, by the visitor's real address.
  * A global ceiling per hour and per day across all visitors, so even if someone hides their address, the AI bill
    has a limit.
  * A cap on how many AI calls can run at the same time, so a burst cannot tie up the server.
  * Per-account limits on the signed-in AI routes.
  * A size limit on every upload or form (and a small one on JSON bodies), checked while the request streams in,
    before the whole body is read into memory.

Limits are kept in memory. The site runs one worker, so they are exact; if it ever runs several workers, each keeps its
own count (so the real limit is a multiple). Every number can be changed with an environment setting, with no code change.
The visitor's address comes from Cloudflare's CF-Connecting-IP header (Render's edge is Cloudflare, so a visitor
cannot forge it). X-Forwarded-For is ignored on purpose: Render appends to it instead of replacing it, so it can be forged.
"""
import hmac
import ipaddress
import os
import re
import threading
import time
from collections import deque

from fastapi import Depends, HTTPException
from starlette.responses import JSONResponse

import ai_status
import turnstile
from auth.dependencies import get_current_user

PUBLIC_AI_PATHS = frozenset({
    "/api/analyze", "/api/refine", "/api/elevate-start", "/api/elevate-discover", "/api/elevate-finalize",
    "/api/profile-review", "/api/prepare", "/api/scratch-entry", "/api/scratch-finalize",
})
BODY_METHODS = frozenset({"POST", "PUT", "PATCH"})

DEFAULTS = {
    # Per visitor address: per minute, hour, day. Generous on purpose: a classroom or a library shares ONE address.
    "RATE_LIMIT_PUBLIC_IP": "10/60,100/3600,300/86400",
    "RATE_LIMIT_PUBLIC_GLOBAL": "300/3600,1500/86400",       # all visitors together: the ceiling on the AI bill
    "RATE_LIMIT_USER": "10/60,60/3600,300/86400",            # per signed-in account
}
DEFAULT_MAX_CONCURRENT_AI = 8
DEFAULT_MAX_JSON_BYTES = 2 * 1024 * 1024            # 2 MB: JSON bodies here are small
DEFAULT_MAX_UPLOAD_BYTES = 60 * 1024 * 1024         # 60 MB: the largest legitimate form (screenshots + PDF + resume)

RATE_MESSAGE = "You’ve used the free tools a lot in a short time. Please wait a few minutes and try again."
BUSY_MESSAGE = "Our tools are busy right now. Please try again in a minute."
TOO_LARGE_MESSAGE = "That upload is too large."


def _int_env(name: str, default: int) -> int:
    try:
        value = int(os.environ.get(name, "") or default)
        return value if value > 0 else default
    except ValueError:
        return default


def parse_rules(text: str) -> list[tuple[int, int]]:
    """'6/60,40/3600' -> [(6, 60), (40, 3600)]. Raises ValueError on any bad part (used by deployment validation)."""
    out = []
    for part in text.split(","):
        limit, window = part.strip().split("/")
        limit, window = int(limit), int(window)
        if limit < 1 or window < 1:
            raise ValueError
        out.append((limit, window))
    return out


def rules_from_env(name: str) -> list[tuple[int, int]]:
    """'6/60,40/3600' -> [(6, 60), (40, 3600)] meaning at most 6 per 60 seconds and 40 per 3600. Bad text falls back to the default."""
    try:
        return parse_rules(os.environ.get(name) or DEFAULTS[name])
    except (ValueError, AttributeError):
        return parse_rules(DEFAULTS[name])


UNVERIFIED_RULE_NAME = "RATE_LIMIT_UNVERIFIED_EDGE"   # strict mode only: the one allowance shared by all unverified traffic
AGGREGATE_USER_RULE_NAME = "RATE_LIMIT_USER_GLOBAL"  # one ceiling shared by every signed-in AI call, every account and route
AGGREGATE_USER_KEY = "global:signed-in-ai"
PUBLIC_GLOBAL_KEY = "global:public-ai"
RATE_RULE_NAMES = ("RATE_LIMIT_PUBLIC_IP", "RATE_LIMIT_PUBLIC_GLOBAL", "RATE_LIMIT_USER", UNVERIFIED_RULE_NAME,
                   AGGREGATE_USER_RULE_NAME)


class EdgeConfigRejected(RuntimeError):
    """Deployment validation refused an explicit setting. The message names settings only, never their values."""


def aggregate_user_rules() -> list[tuple[int, int]] | None:
    """The signed-in aggregate ceiling, or None when RATE_LIMIT_USER_GLOBAL is unset or blank (no ceiling: current behaviour).
    An explicit value that does not parse is refused at startup (edge_config_problems), so a running process never reads one.
    If one ever did, no ceiling is applied; the per-account limit still applies."""
    raw = os.environ.get(AGGREGATE_USER_RULE_NAME)
    if not raw:  # empty means unset, as for the other limits; whitespace is an explicit value and is refused at startup
        return None
    try:
        return parse_rules(raw)
    except ValueError:
        return None


def unverified_rules() -> list[tuple[int, int]]:
    """Strict mode: the allowance for ALL unverified traffic together. Unset, it equals the per-address rule (the behaviour
    before this change). Setting RATE_LIMIT_UNVERIFIED_EDGE gives it its own bounded allowance. The global ceiling still applies on top.
    An invalid value is refused at deployment validation; if one ever reaches a request, the tighter per-address rule is used."""
    raw = os.environ.get(UNVERIFIED_RULE_NAME)
    if raw:
        try:
            return parse_rules(raw)
        except ValueError:
            pass
    return rules_from_env("RATE_LIMIT_PUBLIC_IP")


class SlidingWindowLimiter:
    """Counts hits per key inside rolling time windows. A refused hit is not counted, so a blocked visitor is freed as soon as the oldest hit ages out.
    Pinned keys (the global ceilings) are never evicted, so churn in visitor or account keys cannot erase a ceiling's history."""
    MAX_KEYS = 20000

    def __init__(self):
        self._hits: dict[str, deque] = {}
        self._pinned: set[str] = set()
        self._lock = threading.Lock()

    def pin(self, key: str) -> None:
        """Mark a key as never evicted. Only for a fixed, small set of keys (one per global ceiling), never per visitor."""
        with self._lock:
            self._pinned.add(key)

    def check(self, key: str, rules: list[tuple[int, int]], now: float | None = None) -> tuple[bool, int]:
        """Records a hit and returns (allowed, retry_after_seconds)."""
        now = time.monotonic() if now is None else now
        longest = max(window for _, window in rules)
        with self._lock:
            # A check never stores a key: a refused hit leaves no empty entry behind (see admit).
            hits = self._hits.get(key)
            wait = self._trim_and_wait(hits if hits is not None else deque(), rules, longest, now)
            if wait:
                return False, wait
            self._hits.setdefault(key, deque()).append(now)
            if len(self._hits) > self.MAX_KEYS:
                self._prune(now, longest)
            return True, 0

    def admit(self, scopes: list[tuple[str, str, list[tuple[int, int]]]], slot=None, charge_on_busy: tuple[str, ...] = (),
              now: float | None = None) -> tuple[str, int]:
        """Atomic admission for one request across several scopes, under one lock.

        scopes: (label, key, rules) that must ALL allow the request. Returns (outcome, wait):
          ('ok', 0)            every scope allowed it and the slot (if given) was taken; every scope is charged once.
          (label, wait)        a scope refused it (label names the scope); NOTHING is charged, so a refused request
                               never uses up another scope's allowance.
          ('busy', 30)        the scopes allowed it but no concurrency slot was free; only the keys in charge_on_busy are
                               charged (the caller's own per-account allowance, as before), never the other scopes.
        Lock order is always this limiter, then the slot's own lock, so the two never deadlock.
        """
        now = time.monotonic() if now is None else now
        longest = max(max(window for _, window in rules) for _, _, rules in scopes)
        with self._lock:
            # Checks read existing keys only. A key is stored when it is charged, never when it is merely checked, so a
            # refused request (by any scope) cannot grow the table; a missing key is treated as an empty window.
            for label, key, rules in scopes:
                hits = self._hits.get(key)
                wait = self._trim_and_wait(hits if hits is not None else deque(), rules,
                                           max(w for _, w in rules), now)
                if wait:
                    return label, wait
            if slot is not None and not slot.acquire():
                for key in charge_on_busy:
                    self._hits.setdefault(key, deque()).append(now)
                if len(self._hits) > self.MAX_KEYS:
                    self._prune(now, longest)
                return "busy", 30
            for _, key, _ in scopes:
                self._hits.setdefault(key, deque()).append(now)
            if len(self._hits) > self.MAX_KEYS:
                self._prune(now, longest)
            return "ok", 0

    def _trim_and_wait(self, hits: deque, rules: list[tuple[int, int]], longest: float, now: float) -> int:
        """Drops hits older than the longest window and returns how long to wait (0 = allowed). Records nothing."""
        while hits and now - hits[0] >= longest:
            hits.popleft()
        wait = 0
        for limit, window in rules:
            recent = [t for t in hits if now - t < window]
            if len(recent) >= limit:
                wait = max(wait, int(window - (now - recent[-limit])) + 1)
        return wait

    def _prune(self, now: float, longest: float) -> None:
        for k in [k for k, h in self._hits.items() if k not in self._pinned and (not h or now - h[-1] >= longest)]:
            del self._hits[k]
        if len(self._hits) > self.MAX_KEYS:  # still too many live keys: drop the least recently active tenth, never a pinned key
            candidates = [k for k in self._hits if k not in self._pinned]
            oldest = sorted(candidates, key=lambda k: self._hits[k][-1] if self._hits[k] else 0)[: self.MAX_KEYS // 10]
            for k in oldest:
                del self._hits[k]

    def reset(self) -> None:
        with self._lock:
            self._hits.clear()


class InFlight:
    """How many AI calls are running right now."""
    def __init__(self):
        self._n = 0
        self._lock = threading.Lock()

    def acquire(self) -> bool:
        with self._lock:
            if self._n >= _int_env("MAX_CONCURRENT_AI", DEFAULT_MAX_CONCURRENT_AI):
                return False
            self._n += 1
            return True

    def release(self) -> None:
        with self._lock:
            self._n = max(0, self._n - 1)

    @property
    def count(self) -> int:
        return self._n

    def reset(self) -> None:
        with self._lock:
            self._n = 0


LIMITER = SlidingWindowLimiter()
IN_FLIGHT = InFlight()
LIMITER.pin(PUBLIC_GLOBAL_KEY)       # the AI-bill ceilings: a fixed key each, never evicted by visitor churn
LIMITER.pin(AGGREGATE_USER_KEY)


def reset() -> None:
    """For tests."""
    LIMITER.reset()
    IN_FLIGHT.reset()
    EDGE_COUNTS.reset()


EDGE_HEADER = "x-ct-edge"            # set by our own Cloudflare zone (Transform Rule), never by a browser
UNVERIFIED_EDGE_KEY = "unverified-edge"


_PRINTABLE_ASCII_SECRET = re.compile(r"[!-~]+")  # visible ASCII, no spaces: a header value is trimmed of surrounding whitespace
_invalid_secret_reported = False


def _edge_verified(headers: dict) -> bool | None:
    """None when no edge secret is configured (old behaviour). Otherwise whether the request carries our zone's secret.
    An invalid configured secret never matches, so every request counts as unverified (fails closed in strict mode)."""
    global _invalid_secret_reported
    secret = os.environ.get("CT_EDGE_SECRET", "")
    if not secret:
        return None
    if not _PRINTABLE_ASCII_SECRET.fullmatch(secret):
        if not _invalid_secret_reported:  # report once; never print the value or its length
            _invalid_secret_reported = True
            print("[abuse] CT_EDGE_SECRET is not printable ASCII; every request is treated as unverified")
        return False
    # Headers arrive decoded as latin-1, so encoding back recovers the exact bytes on the wire. Compare bytes on both
    # sides: a non-ASCII header is then a plain mismatch, never a TypeError or a match against a different encoding.
    try:
        supplied = headers.get(EDGE_HEADER, "").encode("latin-1")
    except UnicodeEncodeError:
        return False
    return hmac.compare_digest(supplied, secret.encode("ascii"))


def _ip_key(raw) -> str:
    try:
        ip = ipaddress.ip_address(raw)
    except (ValueError, TypeError):
        return "unknown"
    if ip.version == 6:
        return str(ipaddress.ip_network(f"{ip}/64", strict=False))
    return str(ip)


def edge_mode() -> str:
    """'strict' only when CT_EDGE_MODE says so (case and spaces ignored). Unset, blank or 'shadow' is shadow, the default.
    Any other text is refused at deployment validation (see edge_config_problems), so a typo can never be served silently."""
    return "strict" if os.environ.get("CT_EDGE_MODE", "shadow").strip().lower() == "strict" else "shadow"


def edge_config_problems() -> list[str]:
    """Plain reasons the edge and rate-limit settings are invalid. An empty list means valid.
    Intentionally disabled verification (CT_EDGE_SECRET empty or unset) is valid; an explicit value that cannot work is not."""
    problems = []
    secret = os.environ.get("CT_EDGE_SECRET", "")
    mode = os.environ.get("CT_EDGE_MODE", "").strip().lower()
    if mode not in ("", "shadow", "strict"):
        problems.append("CT_EDGE_MODE must be shadow or strict, or left unset")
    if secret and not _PRINTABLE_ASCII_SECRET.fullmatch(secret):
        problems.append("CT_EDGE_SECRET must be visible ASCII with no spaces, or left empty to turn edge verification off")
    if mode == "strict" and not secret:
        problems.append("CT_EDGE_MODE is strict but CT_EDGE_SECRET is empty, so strict mode cannot be enforced")
    for name in RATE_RULE_NAMES:
        raw = os.environ.get(name)
        if raw:
            try:
                parse_rules(raw)
            except ValueError:
                problems.append(f"{name} must be a list such as 10/60,100/3600: whole numbers of at least 1 (limit/seconds)")
    return problems


def validate_edge_config() -> None:
    """Deployment validation, run at startup: refuse to serve with an invalid explicit setting. Names settings, never values."""
    problems = edge_config_problems()
    if problems:
        raise EdgeConfigRejected("Edge configuration rejected at startup: " + "; ".join(problems) + ".")


class _EdgeCounts:
    """Aggregate counts for the public AI tools only. Keeps no address, header value, secret or visitor key."""
    SUMMARY_EVERY = 100

    def __init__(self):
        self._n = {"verified": 0, "unverified": 0, "unverified_refused": 0}
        self._lock = threading.Lock()

    def add(self, name: str) -> int:
        with self._lock:
            self._n[name] += 1
            return self._n[name]

    def snapshot(self) -> dict:
        with self._lock:
            return dict(self._n)

    def restore(self, saved: dict) -> None:
        """Put back a snapshot taken earlier, so an offline check leaves the live counts as it found them."""
        with self._lock:
            self._n.update(saved)

    def reset(self) -> None:
        with self._lock:
            for k in self._n:
                self._n[k] = 0


EDGE_COUNTS = _EdgeCounts()


def client_key(headers: dict, client) -> str:
    """The visitor's limiter key, grouping IPv6 addresses by /64. Without a verified edge header, strict mode uses one shared key."""
    if headers.get("cf-ray") and headers.get("cf-connecting-ip"):
        key = _ip_key(headers["cf-connecting-ip"].strip())
    elif client:
        key = _ip_key(client[0])
    else:
        key = "unknown"

    # No per-request logging here: an unverified request is not reported, so no visitor identifier, address or header value is written per request.
    verified = _edge_verified(headers)
    if verified is True:
        EDGE_COUNTS.add("verified")
    elif verified is False:
        EDGE_COUNTS.add("unverified")
        if edge_mode() == "strict":
            return UNVERIFIED_EDGE_KEY
    return key


def _json(status: int, detail: str, retry_after: int | None = None) -> JSONResponse:
    headers = {"Retry-After": str(retry_after)} if retry_after else None
    return JSONResponse({"detail": detail}, status_code=status, headers=headers)


class _TooLarge(BaseException):
    """Not an Exception subclass on purpose: FastAPI turns any Exception raised while reading a body into a generic 400; this must reach the middleware that sends the 413."""


class AbuseGuardMiddleware:
    """Pure ASGI middleware: size limits on every body-carrying request, and rate limits plus a concurrency cap on the public AI tools."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http":
            return await self.app(scope, receive, send)

        headers = {k.decode("latin-1").lower(): v.decode("latin-1") for k, v in scope["headers"]}
        method, path = scope["method"], scope["path"]

        # ---- size ----
        max_bytes = None
        if method in BODY_METHODS:
            multipart = headers.get("content-type", "").lower().startswith("multipart/form-data")
            max_bytes = _int_env("MAX_UPLOAD_REQUEST_BYTES", DEFAULT_MAX_UPLOAD_BYTES) if multipart else _int_env("MAX_JSON_REQUEST_BYTES", DEFAULT_MAX_JSON_BYTES)
            declared = headers.get("content-length")
            if declared and declared.isdigit() and int(declared) > max_bytes:
                return await _json(413, TOO_LARGE_MESSAGE)(scope, receive, send)

        # ---- rate limits and concurrency (public AI tools only) ----
        slot = False
        if method == "POST" and path in PUBLIC_AI_PATHS:
            paused = ai_status.pause_response_parts()
            if paused:  # the monthly AI allowance is spent: answer at once, without counting the visitor or calling the AI service
                status, message, extra = paused
                return await JSONResponse({"detail": message}, status_code=status, headers=extra)(scope, receive, send)
            key = client_key(headers, scope.get("client"))
            if key == UNVERIFIED_EDGE_KEY:
                ip_rules = unverified_rules()     # strict mode: the separate, shared allowance for unverified traffic
            else:
                ip_rules = rules_from_env("RATE_LIMIT_PUBLIC_IP")
            allowed, wait = LIMITER.check(f"ip:{key}", ip_rules)
            if allowed:
                allowed, wait = LIMITER.check(PUBLIC_GLOBAL_KEY, rules_from_env("RATE_LIMIT_PUBLIC_GLOBAL"))
            if not allowed:
                if key == UNVERIFIED_EDGE_KEY:
                    refused = EDGE_COUNTS.add("unverified_refused")
                    if refused % _EdgeCounts.SUMMARY_EVERY == 0:  # an aggregate heartbeat for monitoring: a count, never a visitor
                        print(f"[abuse] unverified public-AI requests refused so far: {refused} (aggregate count)")
                print(f"[abuse] rate limit on {path} retry_after={wait}s")
                return await _json(429, RATE_MESSAGE, wait)(scope, receive, send)
            if turnstile.enabled():
                # the invisible bot check: no genuine token, no AI call (after the cheap rate limit, so floods of bad tokens are capped)
                token = headers.get(turnstile.TOKEN_HEADER, "")
                if not token or len(token) > turnstile.MAX_TOKEN_LENGTH:
                    print(f"[abuse] bot check: no usable token on {path}")
                    return await _json(403, turnstile.FAILED_MESSAGE)(scope, receive, send)
                ok, reason = await turnstile.verify_async(token)
                if not ok:
                    print(f"[abuse] bot check {reason} on {path}")
                    if reason == "unreachable":
                        return await _json(503, turnstile.UNAVAILABLE_MESSAGE, 30)(scope, receive, send)
                    return await _json(403, turnstile.FAILED_MESSAGE)(scope, receive, send)
            if not IN_FLIGHT.acquire():
                print(f"[abuse] busy on {path}")
                return await _json(503, BUSY_MESSAGE, 30)(scope, receive, send)
            slot = True

        started = False
        total = 0

        async def counted_receive():
            nonlocal total
            message = await receive()
            if max_bytes is not None and message["type"] == "http.request":
                total += len(message.get("body", b""))
                if total > max_bytes:
                    raise _TooLarge()
            return message

        async def tracked_send(message):
            nonlocal started
            if message["type"] == "http.response.start":
                started = True
            await send(message)

        try:
            await self.app(scope, counted_receive if max_bytes is not None else receive, tracked_send)
        except _TooLarge:
            if not started:
                await _json(413, TOO_LARGE_MESSAGE)(scope, receive, send)
        finally:
            if slot:
                IN_FLIGHT.release()


AGGREGATE_RATE_MESSAGE = ("Our AI tools have reached their limit for a short time. "
                          "Please wait a few minutes and try again.")


def user_ai_guard(current_user=Depends(get_current_user)):
    """FastAPI dependency for every signed-in AI route. Three checks in one atomic step (see SlidingWindowLimiter.admit):
    the account's own limit, the optional signed-in aggregate ceiling (RATE_LIMIT_USER_GLOBAL, shared by all accounts and routes),
    and a place in the shared concurrency cap. A refusal by the account or the aggregate charges nothing; a busy refusal
    charges only the account, as before. With RATE_LIMIT_USER_GLOBAL unset, this is exactly the previous behaviour."""
    paused = ai_status.pause_response_parts()
    if paused:  # the monthly AI allowance is spent: say so at once instead of calling the AI service again
        status, message, extra = paused
        raise HTTPException(status_code=status, detail=message, headers=extra)
    account_key = f"user:{current_user.id}"
    scopes = [("account", account_key, rules_from_env("RATE_LIMIT_USER"))]
    aggregate = aggregate_user_rules()
    if aggregate:
        scopes.append(("aggregate", AGGREGATE_USER_KEY, aggregate))
    outcome, wait = LIMITER.admit(scopes, slot=IN_FLIGHT, charge_on_busy=(account_key,))
    if outcome == "account":
        print(f"[abuse] account rate limit retry_after={wait}s")
        raise HTTPException(status_code=429, detail=RATE_MESSAGE, headers={"Retry-After": str(wait)})
    if outcome == "aggregate":
        print(f"[abuse] signed-in aggregate ceiling retry_after={wait}s")  # no account, no count: a refusal, not a visitor
        raise HTTPException(status_code=429, detail=AGGREGATE_RATE_MESSAGE, headers={"Retry-After": str(wait)})
    if outcome == "busy":
        raise HTTPException(status_code=503, detail=BUSY_MESSAGE, headers={"Retry-After": "30"})
    try:
        yield current_user
    finally:
        IN_FLIGHT.release()
