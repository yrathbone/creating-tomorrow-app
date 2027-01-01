"""Localhost-only signed-in test harness for the browser workflow (C-52 F08).

What it does
- Starts the REAL application (main.app) on 127.0.0.1 against a fresh SQLite database in a scratch folder.
- Verifies tokens with the REAL code path (auth/dependencies.py): RS256 signature, issuer, expiry, token_use, client_id.
  The only substitution is the public key list: a key generated when the harness starts, held in memory, never written to disk.
- Creates two SYNTHETIC members with profiles and one synthetic résumé each. No real data.
- Serves a sign-in helper page (/__harness/signin) that stores a freshly minted test session in the browser tab, the way the
  Cognito SDK would, then opens the sign-in page. Token lifetime is configurable so expired-session behaviour can be tested.
- Replaces only the two Cognito identifiers in the served js/auth.js with the harness identifiers, and adds this harness's own
  loopback origins (127.0.0.1 and localhost on the harness port) to the origin table. The file on disk is unchanged.
- Serves the approved local copy of the Cognito SDK (amazon-cognito-identity-js 6.3.20) to the browser from
  /__harness/vendor/ on 127.0.0.1 only, and points the sign-in page's one SDK tag at that copy. The SHA-384 integrity value
  stays the pinned one in login.html. The copy is read once at start and checked against that value.
  The production page and the file on disk are unchanged.
- Answers its own routes only when the connecting address and the Host header are both loopback (see is_loopback).

What it refuses to do
- Run unless CT_LOCAL_HARNESS=1 is set in the environment.
- Run on any host other than 127.0.0.1.
- Run when any hosting-platform marker is present (RENDER, RENDER_SERVICE_ID, RENDER_EXTERNAL_URL) or when CT_ENV is production.
- Start without an SDK copy at --sdk-path whose SHA-384 matches the pinned value. A missing or different file stops it
  before the database is touched.
- Use or contact Amazon Cognito. Production identifiers never leave the file on disk.

Usage (from the backend folder; never in production):
  set CT_LOCAL_HARNESS=1
  python tests/harness/local_signed_in.py --port 8765 --workdir <scratch folder> --sdk-path <approved amazon-cognito-identity.min.js>
"""
import argparse
import base64
import hashlib
import hmac
import json
import os
import pathlib
import re
import sqlite3
import stat
import sys
import time

from starlette.responses import HTMLResponse, PlainTextResponse, Response
from starlette.routing import Route

BACKEND = pathlib.Path(__file__).resolve().parents[2]
REGION = "us-east-2"
POOL = "us-east-2_LOCALHARNESS"
CLIENT = "localharnessclient000000000000"
ISSUER = f"https://cognito-idp.{REGION}.amazonaws.com/{POOL}"
KID = "local-harness-kid"
PROD_POOL = "us-east-2_uLhNvjpep"       # the identifiers in frontend/career/js/auth.js (replaced in the served copy only)
PROD_CLIENT = "5rfhr0o7799aa41a5odrt9i9hd"
MEMBERS = {"a": "synthetic-member-a", "b": "synthetic-member-b"}

SDK_LOCAL_PATH = "/__harness/vendor/amazon-cognito-identity.min.js"   # same origin as the page; answers on loopback only
LOGIN_PATH = "/career/login.html"
LOOPBACK_ADDRESSES = ("127.0.0.1", "::1")
LOOPBACK_NAMES = ("127.0.0.1", "localhost")
# The one Cognito SDK tag in login.html, the production source of truth for the pinned fingerprint. Exactly one must match.
SDK_TAG = re.compile(
    r'<script src="(https://cdn\.jsdelivr\.net/npm/amazon-cognito-identity-js@6\.3\.20/dist/amazon-cognito-identity\.min\.js)"'
    r' integrity="(sha384-[A-Za-z0-9+/=]+)" crossorigin="anonymous"></script>'
)


class SdkError(Exception):
    """The approved SDK copy is missing, unreadable or different from the pinned fingerprint. The harness does not start."""


def read_pinned_sdk(login_html: str):
    """Return (CDN URL, sha384 fingerprint) from login.html. Fails closed unless exactly one tag matches."""
    matches = list(SDK_TAG.finditer(login_html))
    if len(matches) != 1:
        raise SdkError(f"login.html must contain exactly one pinned Cognito SDK tag; found {len(matches)}.")
    return matches[0].group(1), matches[0].group(2)


def load_local_sdk(path: str, pinned_sha384: str) -> bytes:
    """Read the approved copy once and check its SHA-384 against the pinned value. The bytes stay in memory."""
    if not path or not os.path.isfile(path):
        raise SdkError("the approved SDK file was not found at --sdk-path.")
    with open(path, "rb") as fh:
        data = fh.read()
    actual = "sha384-" + base64.b64encode(hashlib.sha384(data).digest()).decode("ascii")
    if not hmac.compare_digest(actual, pinned_sha384):
        raise SdkError("the SDK file does not match the pinned fingerprint in login.html.")
    return data


def serve_login_html(login_html: str) -> str:
    """The sign-in page as this harness serves it: the one SDK tag points at the loopback copy, with the same pinned hash.
    Only the served text changes. The file on disk is not modified."""
    _, pinned = read_pinned_sdk(login_html)
    local_tag = f'<script src="{SDK_LOCAL_PATH}" integrity="{pinned}" crossorigin="anonymous"></script>'
    return SDK_TAG.sub(lambda _match: local_tag, login_html, count=1)


def _host_name(host_header: str) -> str:
    return host_header.rsplit(":", 1)[0] if host_header.count(":") == 1 else host_header


def is_loopback(client_host, host_header: str) -> bool:
    """Both the connecting address and the Host header must be loopback. Refuses remote clients and DNS-rebinding requests."""
    return client_host in LOOPBACK_ADDRESSES and _host_name(host_header or "") in LOOPBACK_NAMES


def loopback_only(handler):
    """Wrap a harness route so that any request that is not loopback gets 403."""
    async def guarded(request):
        client = request.client.host if request.client else ""
        if not is_loopback(client, request.headers.get("host", "")):
            return PlainTextResponse("Harness routes answer only on loopback.", status_code=403)
        return await handler(request)
    return guarded


def sdk_routes(login_html: str, sdk_bytes: bytes):
    """The sign-in page (its SDK tag rewritten) and the verified SDK bytes. Both are loopback-only and not cached."""
    page = serve_login_html(login_html)

    async def login(request):
        return HTMLResponse(page, headers={"Cache-Control": "no-store"})

    async def sdk(request):
        return Response(sdk_bytes, media_type="application/javascript", headers={"Cache-Control": "no-store"})

    return [Route(LOGIN_PATH, loopback_only(login)), Route(SDK_LOCAL_PATH, loopback_only(sdk))]


def guard(host: str) -> None:
    if os.environ.get("CT_LOCAL_HARNESS") != "1":
        raise SystemExit("Refused: set CT_LOCAL_HARNESS=1 to run the local test harness.")
    if host != "127.0.0.1":
        raise SystemExit("Refused: the harness only listens on 127.0.0.1.")
    for marker in ("RENDER", "RENDER_SERVICE_ID", "RENDER_EXTERNAL_URL"):
        if os.environ.get(marker):
            raise SystemExit("Refused: a hosting-platform marker is present; the harness never runs there.")
    if os.environ.get("CT_ENV", "").lower() == "production":
        raise SystemExit("Refused: CT_ENV is production.")


def make_key():
    from cryptography.hazmat.primitives.asymmetric import rsa
    return rsa.generate_private_key(public_exponent=65537, key_size=2048)


def public_jwk(key):
    from jwt.algorithms import RSAAlgorithm
    jwk = json.loads(RSAAlgorithm.to_jwk(key.public_key()))
    jwk.update({"kid": KID, "use": "sig", "alg": "RS256"})
    return jwk


def mint(key, sub: str, token_use: str, ttl: int):
    import jwt
    now = int(time.time())
    claims = {"iss": ISSUER, "sub": sub, "token_use": token_use, "iat": now, "exp": now + ttl, "username": sub}
    if token_use == "access":
        claims["client_id"] = CLIENT
        claims["scope"] = "openid"
    else:
        claims["aud"] = CLIENT
        claims["cognito:username"] = sub
    return jwt.encode(claims, key, algorithm="RS256", headers={"kid": KID})


def seed(db_path: pathlib.Path) -> None:
    """Migrations (real alembic chain) and two synthetic members, each with a profile and one résumé."""
    import subprocess
    env = dict(os.environ, DATABASE_URL="sqlite:///" + db_path.as_posix())
    subprocess.run([sys.executable, "-m", "alembic", "upgrade", "head"], cwd=BACKEND, env=env, check=True)
    con = sqlite3.connect(db_path)
    for i, sub in enumerate(MEMBERS.values(), start=1):
        con.execute("insert into users (cognito_sub, consent_given_at) values (?, datetime('now'))", (sub,))
        uid = con.execute("select id from users where cognito_sub=?", (sub,)).fetchone()[0]
        con.execute("insert into career_profiles (user_id) values (?)", (uid,))
        pid = con.execute("select id from career_profiles where user_id=?", (uid,)).fetchone()[0]
        data = json.dumps({"name": f"Synthetic Member {'AB'[i-1]}", "summary": "Synthetic test résumé.", "contact": "test@example.invalid"})
        con.execute("insert into resume_versions (career_profile_id, resume_data) values (?, ?)", (pid, data))
        if i == 1:   # member A: the synthetic profile the AI stub answers for (tests/harness/ai_stub.py)
            con.execute("insert into experiences (career_profile_id, title, organization, start_date, end_date, description, source, verified) "
                        "values (?, ?, ?, ?, ?, ?, ?, ?)",
                        (pid, "Customer Service Lead", "Sample Company", "2022", "2025",
                         "Led a team of 6 agents handling customer escalations\nReduced average response time by 25% through a new triage process",
                         "manual", 1))
            for name in ["Team leadership", "Zendesk", "Excel"]:
                con.execute("insert into skills (career_profile_id, name, source) values (?, ?, ?)", (pid, name, "manual"))
    con.commit()
    con.close()


PROD_ORIGIN_ANCHOR = '"https://creatingtomorrow.net"]'   # the last production origin in the origin table of js/auth.js (#601: www is no longer listed)


def served_auth_js(text: str, port: int) -> str:
    """The js/auth.js this harness serves on loopback. The file on disk is not changed.

    Only two kinds of substitution are made. The harness pool and app client replace the production identifiers. This harness's own
    loopback origins are added to the origin table, so the unchanged selection code chooses the harness pool for this harness and
    for no other origin. Each anchor must occur exactly once; otherwise this raises, so the harness refuses to start or to serve.
    """
    for needle in (f'"{PROD_POOL}"', f'"{PROD_CLIENT}"', PROD_ORIGIN_ANCHOR):
        if text.count(needle) != 1:
            raise RuntimeError(f"the js/auth.js to be served does not contain {needle} exactly once; refusing to serve it")
    text = text.replace(f'"{PROD_POOL}"', f'"{POOL}"').replace(f'"{PROD_CLIENT}"', f'"{CLIENT}"')
    loopback = f'"http://127.0.0.1:{port}", "http://localhost:{port}"]'
    return text.replace(PROD_ORIGIN_ANCHOR, PROD_ORIGIN_ANCHOR[:-1] + ", " + loopback)


def build_app(db_path: pathlib.Path, key, login_html: str, sdk_bytes: bytes, port: int = 8765):
    os.environ["DATABASE_URL"] = "sqlite:///" + db_path.as_posix()
    os.environ["CT_OPPORTUNITIES_ENABLED"] = "1"
    os.environ["CT_OPPORTUNITIES_ALLOWED_SUBS"] = MEMBERS["a"]   # founder stand-in: only synthetic member A is allowed
    os.environ["COGNITO_REGION"] = REGION
    os.environ["COGNITO_USER_POOL_ID"] = POOL
    os.environ["COGNITO_APP_CLIENT_ID"] = CLIENT
    # The AI stub answers the model calls (see tests/harness/ai_stub.py). The key value is a placeholder: nothing is sent.
    os.environ["ANTHROPIC_API_KEY"] = "stub-not-a-real-key"
    sys.path.insert(0, str(BACKEND))
    from tests.harness import ai_stub
    ai_stub.install()
    import time as _t
    import auth.dependencies as deps
    deps._jwks_cache = {"keys": [public_jwk(key)]}          # the only substitution: the public key list
    deps._jwks_fetched_at = None
    deps._jwks_last_attempt = _t.monotonic()
    from fastapi.responses import HTMLResponse, Response
    from starlette.routing import Route
    import main

    frontend = BACKEND.parent / "frontend"

    async def signin(request):
        member = request.query_params.get("member", "a")
        ttl = int(request.query_params.get("ttl", "3600"))
        if member not in MEMBERS:
            return HTMLResponse("unknown synthetic member", status_code=404)
        sub = MEMBERS[member]
        access = mint(key, sub, "access", ttl)
        idt = mint(key, sub, "id", ttl)
        pre = f"CognitoIdentityServiceProvider.{CLIENT}."
        keys = {pre + "LastAuthUser": sub, pre + sub + ".idToken": idt, pre + sub + ".accessToken": access,
                pre + sub + ".refreshToken": "harness-refresh-not-real", pre + sub + ".clockDrift": "0"}
        page = ("<!doctype html><meta charset=utf-8><title>Test sign-in</title><p>Signing in a synthetic test member...</p>"
                "<script>var k=" + json.dumps(keys) + ";"
                "try{for(var i=sessionStorage.length-1;i>=0;i--){var n=sessionStorage.key(i);if(n.indexOf('CognitoIdentityServiceProvider.')===0)sessionStorage.removeItem(n);}"
                "for(var n in k){sessionStorage.setItem(n,k[n]);}}catch(e){document.body.append('storage unavailable');}"
                "location.replace('/career/login.html');</script>")
        return HTMLResponse(page, headers={"Cache-Control": "no-store"})

    async def auth_js(request):
        text = (frontend / "career" / "js" / "auth.js").read_text(encoding="utf-8")
        return Response(served_auth_js(text, port), media_type="application/javascript", headers={"Cache-Control": "no-store"})

    harness_routes = [
        Route("/__harness/signin", loopback_only(signin)),
        Route("/career/js/auth.js", loopback_only(auth_js)),
    ] + sdk_routes(login_html, sdk_bytes)
    main.app.router.routes[0:0] = harness_routes    # ahead of the static mount, so these paths are served by the harness
    return main.app


# Files this run creates in its work folder. A run never deletes or overwrites one that already exists; it refuses first (#600, #602).
OWNED_FILES = ("harness.sqlite",)
# SQLite keeps these beside a database. A leftover one is a hot journal or WAL that SQLite may replay, roll back or remove (#602).
SQLITE_SIDECARS = ("-journal", "-wal", "-shm")
# Written into the work folder by the Windows launcher before this process starts (its log redirection, then its pid file). They are
# accepted only when the launcher passes --launcher-owned. This process never reads, writes or removes them (#602).
LAUNCHER_FILES = ("harness.log", "harness.err.log", "harness.pid")


def _is_link_like(path: pathlib.Path) -> bool:
    """True for a symbolic link or, on Windows, a junction or other reparse point (Path.is_symlink does not report junctions)."""
    try:
        st = os.lstat(path)
    except FileNotFoundError:
        return False
    if stat.S_ISLNK(st.st_mode):
        return True
    return bool(getattr(st, "st_file_attributes", 0) & getattr(stat, "FILE_ATTRIBUTE_REPARSE_POINT", 0x400))


def preflight_workdir(work: pathlib.Path, owned: tuple, launcher_owned: bool = False) -> bool:
    """Refuse before any write unless the work folder is new, or an existing real folder with no entries (apart from the launcher's
    own files when launcher_owned is set). Returns True when the folder already exists. Only names and link status are read here:
    nothing is deleted, created, opened or overwritten (#602)."""
    if _is_link_like(work):
        raise SystemExit(f"Refused: {work} is a link. Nothing was changed; use a real folder that is empty or does not exist yet.")
    if not os.path.lexists(work):
        return False
    if not work.is_dir():
        raise SystemExit(f"Refused: {work} is not a folder. Nothing was changed.")
    allowed = set(LAUNCHER_FILES) if launcher_owned else set()
    with os.scandir(work) as entries:
        unexpected = [e.name for e in entries
                      if not (e.name in allowed and e.is_file(follow_symlinks=False) and not _is_link_like(work / e.name))]
    if unexpected:
        raise SystemExit(f"Refused: {work} already exists and is not empty ({len(unexpected)} existing item(s)). "
                         "Nothing was deleted or overwritten; use a new, empty work folder.")
    for name in owned:
        for suffix in ("",) + SQLITE_SIDECARS:
            target = work / (name + suffix)
            if os.path.lexists(target):
                raise SystemExit(f"Refused: {target} already exists. Nothing was deleted or overwritten; use a new, empty work folder.")
    return True


def claim_workdir(work: pathlib.Path, existed: bool) -> None:
    """Create the work folder only when preflight found none. os.mkdir fails if another process created it in the meantime, so a new
    folder belongs to exactly one run. An existing empty folder (the launcher's case) is used as it is (#602)."""
    if existed:
        return
    work.parent.mkdir(parents=True, exist_ok=True)
    try:
        os.mkdir(work)
    except FileExistsError:
        raise SystemExit(f"Refused: {work} was created by another process after the check. Nothing was changed; "
                         "use a new, empty work folder.")


def create_new_file(path: pathlib.Path) -> None:
    """Create an empty file only if nothing is at that path. Exclusive create: an existing file is never truncated or replaced."""
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
    except FileExistsError:
        raise SystemExit(f"Refused: {path} already exists. Nothing was deleted or overwritten; use a new, empty work folder.")
    os.close(fd)


def main_cli() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8765)
    ap.add_argument("--workdir", required=True)
    ap.add_argument("--host", default="127.0.0.1")
    ap.add_argument("--sdk-path", required=True,
                    help="the approved local copy of amazon-cognito-identity.min.js; its SHA-384 must match login.html")
    ap.add_argument("--launcher-owned", action="store_true",
                    help="set only by the Windows launcher, which created the work folder and its harness.log, harness.err.log "
                         "and harness.pid before this process started")
    args = ap.parse_args()
    guard(args.host)
    # Check the SDK before anything else: a missing or different file stops the harness before the database is touched.
    login_html = (BACKEND.parent / "frontend" / "career" / "login.html").read_text(encoding="utf-8")
    try:
        _, pinned = read_pinned_sdk(login_html)
        sdk_bytes = load_local_sdk(args.sdk_path, pinned)
    except SdkError as exc:
        raise SystemExit(f"Refused: {exc} Nothing was started and the database was not touched.")
    # Check the served auth.js before the database is touched: a changed origin table stops the harness, it does not fall back.
    served_auth_js((BACKEND.parent / "frontend" / "career" / "js" / "auth.js").read_text(encoding="utf-8"), args.port)
    work = pathlib.Path(args.workdir)
    # Preflight before any write: a folder with entries, an owned file or a SQLite sidecar stops the run; nothing is deleted or
    # overwritten (#600, #602). Only then is a new folder claimed, and the database and call log are created exclusively.
    existed = preflight_workdir(work, OWNED_FILES, launcher_owned=args.launcher_owned)
    claim_workdir(work, existed)
    db_path = work / "harness.sqlite"
    create_new_file(db_path)
    seed(db_path)
    key = make_key()
    app = build_app(db_path, key, login_html, sdk_bytes, args.port)
    import uvicorn
    uvicorn.run(app, host=args.host, port=args.port, log_level="warning")


if __name__ == "__main__":
    main_cli()
