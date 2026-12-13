"""Offline Cloudflare and ingress readiness preflight (assignment #388, part 2).

Checks a set of edge, rate-limit and Turnstile settings against the application's own logic, using synthetic requests only.
It never opens a network connection, never calls Cloudflare, Turnstile, Anthropic or any host, and never reads a database.

What it checks:
  * settings: every explicit edge, rate-limit and aggregate setting parses (the same rules as startup refusal);
  * edge mode and verification: shadow or strict, and the secret present only as a valid value;
  * Turnstile: both keys set or neither (a single key is a fault), and the hostname allowlist explicitly set and well formed;
  * ingress contract: custom-domain requests (edge header present, wrong or missing) and platform requests (no edge headers),
    run through the same client-key function the middleware uses, with synthetic addresses only (RFC 5737).

Output names settings and check results only. It never prints a setting value, a secret, a hostname, a header value, an
address or a visitor key, so its output is safe to paste into a staging record. Exit status 0 means no check failed.

Run from the backend folder:  python3 cloudflare_preflight.py
"""
import contextlib
import io
import os
import re
import sys
from dataclasses import dataclass

import abuse_guard
from abuse_guard import EDGE_HEADER, UNVERIFIED_EDGE_KEY

VISITOR_ADDRESS = "198.51.100.23"     # RFC 5737 documentation range: a synthetic visitor
PLATFORM_PEER = ("203.0.113.9", 443)  # RFC 5737: the socket peer seen on a direct (platform) request
FORGED_ADDRESS = "192.0.2.77"         # RFC 5737: a forged value a client might send
SYNTHETIC_RAY = "preflight-ray-0001"

_HOSTNAME = re.compile(r"(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}")


@dataclass(frozen=True)
class Check:
    name: str
    status: str    # pass | warn | fail | info
    message: str   # fixed wording only: never a value, hostname, identifier, header or address


@contextlib.contextmanager
def _scoped_env(values):
    """Run the check with exactly these settings, then restore the process environment."""
    saved = dict(os.environ)
    os.environ.clear()
    os.environ.update(values)
    try:
        yield
    finally:
        os.environ.clear()
        os.environ.update(saved)


def run_preflight(env) -> list[Check]:
    """All checks for one settings set. env is a mapping of setting name to text, such as a synthetic fixture or os.environ."""
    counts_before = abuse_guard.EDGE_COUNTS.snapshot()
    try:
        with _scoped_env(dict(env)), contextlib.redirect_stdout(io.StringIO()):
            return _checks(dict(env))
    finally:
        abuse_guard.EDGE_COUNTS.restore(counts_before)


def _checks(env) -> list[Check]:
    checks = []
    checks.extend(_settings_checks())
    checks.extend(_turnstile_checks(env))
    checks.extend(_ingress_checks(env))
    return checks


def _settings_checks() -> list[Check]:
    problems = abuse_guard.edge_config_problems()
    if problems:
        message = "; ".join(problems)  # each problem names a setting only, never its value
        return [Check("settings.valid", "fail", message)]
    return [Check("settings.valid", "pass", "every explicit edge, rate-limit and aggregate setting parses")]


def _turnstile_checks(env) -> list[Check]:
    site = bool((env.get("TURNSTILE_SITE_KEY") or "").strip())
    secret = bool((env.get("TURNSTILE_SECRET_KEY") or "").strip())
    if site != secret:
        return [Check("turnstile.pairing", "fail",
                      "only one of the two Turnstile keys is set; the check stays off until both are set")]
    if not site:
        return [Check("turnstile.pairing", "warn", "Turnstile is off: neither key is set, so the bot check is not active")]
    out = [Check("turnstile.pairing", "pass", "both Turnstile keys are set (values not shown)")]
    raw = env.get("TURNSTILE_ALLOWED_HOSTNAMES")
    if raw is None:
        out.append(Check("turnstile.hostnames", "warn",
                         "the built-in default list is in use; set TURNSTILE_ALLOWED_HOSTNAMES explicitly to the intended hostnames"))
        return out
    entries = [h.strip().lower() for h in raw.split(",") if h.strip()]
    malformed = [h for h in entries if not _HOSTNAME.fullmatch(h)]
    if not entries:
        out.append(Check("turnstile.hostnames", "fail", "the allowlist is empty, so every Turnstile token would be refused"))
    elif malformed:
        out.append(Check("turnstile.hostnames", "fail",
                         f"{len(malformed)} of {len(entries)} entries are not plain hostnames (values not shown)"))
    else:
        out.append(Check("turnstile.hostnames", "pass",
                         f"{len(entries)} explicit hostname(s), all plain hostnames (names not shown)"))
    return out


def _ingress_checks(env) -> list[Check]:
    """Each check runs the middleware's own client-key function on a synthetic request and compares the result with the contract."""
    secret = (env.get("CT_EDGE_SECRET") or "")
    strict = abuse_guard.edge_mode() == "strict"
    shadow_or_strict = "strict" if strict else "shadow"
    out = []

    # 1. Custom domain, correct edge header (only meaningful when verification is configured and valid).
    custom_ok = {"cf-ray": SYNTHETIC_RAY, "cf-connecting-ip": VISITOR_ADDRESS}
    if secret:
        custom_ok[EDGE_HEADER] = secret
    got = abuse_guard.client_key(custom_ok, PLATFORM_PEER)
    expected = VISITOR_ADDRESS
    out.append(_contract("ingress.custom_verified", got == expected,
                         "custom-domain request with the Cloudflare headers (and the edge header, when configured) is keyed by the visitor address",
                         "custom-domain request with the Cloudflare headers is NOT keyed by the visitor address"))

    # 2. Custom domain, edge header missing or wrong.
    custom_bad = {"cf-ray": SYNTHETIC_RAY, "cf-connecting-ip": VISITOR_ADDRESS}
    if secret:
        custom_bad[EDGE_HEADER] = secret + "-wrong"
    got = abuse_guard.client_key(custom_bad, PLATFORM_PEER)
    expected = UNVERIFIED_EDGE_KEY if strict and secret else VISITOR_ADDRESS
    out.append(_contract("ingress.custom_unverified", got == expected,
                         f"custom-domain request without a valid edge header is keyed as {shadow_or_strict} mode requires",
                         f"custom-domain request without a valid edge header does not match {shadow_or_strict} mode"))

    # 3. Platform ingress: no Cloudflare headers, so the socket peer is the only address.
    got = abuse_guard.client_key({}, PLATFORM_PEER)
    expected = UNVERIFIED_EDGE_KEY if strict and secret else PLATFORM_PEER[0]
    out.append(_contract("ingress.platform_direct", got == expected,
                         f"platform request is keyed as {shadow_or_strict} mode requires",
                         f"platform request does not match {shadow_or_strict} mode"))

    # 4. A forged address header without Cloudflare's ray header cannot choose the key.
    got = abuse_guard.client_key({"cf-connecting-ip": FORGED_ADDRESS}, PLATFORM_PEER)
    expected = UNVERIFIED_EDGE_KEY if strict and secret else PLATFORM_PEER[0]
    out.append(_contract("ingress.forged_address_ignored", got == expected,
                         "a forged address header without the Cloudflare ray header never chooses the key",
                         "a forged address header without the Cloudflare ray header chose the key"))

    # 5. Both Cloudflare headers sent directly, with no valid edge header.
    got = abuse_guard.client_key({"cf-ray": SYNTHETIC_RAY, "cf-connecting-ip": FORGED_ADDRESS}, PLATFORM_PEER)
    if strict and secret:
        out.append(_contract("ingress.direct_both_headers", got == UNVERIFIED_EDGE_KEY,
                             "a direct request carrying both Cloudflare headers shares the unverified allowance in strict mode",
                             "a direct request carrying both Cloudflare headers did not share the unverified allowance"))
    elif got == FORGED_ADDRESS:
        out.append(Check("ingress.direct_both_headers", "warn",
                         "a direct request carrying both Cloudflare headers chooses its own visitor key in shadow mode. "
                         "Known and not yet mitigated in code (see the staging checklist). Verify the platform path before a pilot."))
    else:
        out.append(Check("ingress.direct_both_headers", "fail",
                         "a direct request carrying both Cloudflare headers was keyed in an unexpected way"))
    return out


def _contract(name: str, ok: bool, pass_text: str, fail_text: str) -> Check:
    return Check(name, "pass" if ok else "fail", pass_text if ok else fail_text)


def main(env=None) -> int:
    checks = run_preflight(os.environ if env is None else env)
    for check in checks:
        print(f"{check.status.upper():<4} {check.name}: {check.message}")
    failed = sum(1 for c in checks if c.status == "fail")
    warned = sum(1 for c in checks if c.status == "warn")
    print(f"Result: {failed} failed, {warned} warning(s), {len(checks) - failed - warned} passed or information. "
          "Offline only: no network, no live host, no values shown.")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
