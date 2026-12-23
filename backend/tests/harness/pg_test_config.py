"""Secure configuration for the disposable self-hosted PostgreSQL test database used by C-52.

Source (first match wins):
1. Environment variables (current shell only).
2. A local file outside the repository: CT_TEST_POSTGRES_ENV_FILE, or by default
   %USERPROFILE%\\.creating-tomorrow\\c52-test.env. Never read by git; never printed.

Required settings (names only; values are never printed):
  CT_TEST_HOST_MODE=selfhosted       explicit opt-in; any other value (or none) is refused
  CT_TEST_POSTGRES_URL               connection string for the test database (TLS required)
  CT_TEST_SELFHOSTED_HOST            the exact host name or private IP of the test instance
  CT_TEST_POSTGRES_DB                the test database name (must be marked as the C-52 test database, for example ct_c52_test)
  One of two authorizations, never both (fail closed):
  - founder-local (outside CI): CT_TEST_DISPOSABLE_CONFIRMED=yes, the founder confirms this database is disposable and holds no real member data.
  - ephemeral runner (inside a GitHub-hosted CI run, GITHUB_ACTIONS=true and RUNNER_ENVIRONMENT=github-hosted): CT_TEST_CI_EPHEMERAL=yes, set
    by the C-52 workflow for its own throwaway PostgreSQL container on loopback. A founder confirmation is not accepted in CI, and the runner
    authorization is not accepted outside CI.
Optional:
  CT_TEST_PG_MAJOR                   default 16 (the server major version the run must report)

Checks before any test or migration runs
- The mode must be selfhosted.
- The process environment must not set a libpq variable that can change the target, the database, or the TLS mode
  (PGHOST, PGHOSTADDR, PGPORT, PGDATABASE, PGSERVICE, PGSERVICEFILE, PGSYSCONFDIR, PGSSLMODE). Any one of them is refused.
- The URL is parsed by SQLAlchemy, the same parser the connection uses. The only query option allowed is sslmode, appearing
  exactly once, with require, verify-full, or verify-ca. Any other option, a repeated option, or an encoded or fragment trick is refused.
- The effective libpq parameters, computed offline with the same SQLAlchemy and psycopg code (no connection is made), must have:
  host equal to CT_TEST_SELFHOSTED_HOST exactly (no suffix or wildcard matching), no hostaddr, and the configured database name.
- Inside CI the effective host must be loopback (localhost, 127.0.0.1, or ::1).
- The host and database name must not contain "prod", "production", or a hosting-platform name (render).
- The database name must be the configured one, and must be marked as the C-52 test database (contains "c52" and "test").
- A local settings file that repeats a setting with conflicting values is refused.
- A live connection, as libpq reports it, used the configured host name and a TCP address. Inside CI that address is loopback.
- A live connection reports the same database name, TLS in use, and the expected server major version.

Output contains only check results and the reported version. The URL, host, user, and password are never printed.
"""
import ipaddress
import os
import pathlib

DEFAULT_FILE = pathlib.Path(os.path.expanduser("~")) / ".creating-tomorrow" / "c52-test.env"
FORBIDDEN_FRAGMENTS = ("render", "onrender", "prod", "production")
ALLOWED_QUERY_OPTIONS = ("sslmode",)
ALLOWED_SSLMODES = ("require", "verify-full", "verify-ca")
# libpq reads these when the URL does not set the same option. Setting any of them would change the
# target or TLS mode from the one validated here, so the guard refuses to run. Only the names are reported.
AMBIENT_TARGET_VARS = (
    "PGHOST", "PGHOSTADDR", "PGPORT", "PGDATABASE", "PGSERVICE", "PGSERVICEFILE", "PGSYSCONFDIR", "PGSSLMODE",
)
LOOPBACK_HOSTS = ("localhost", "127.0.0.1", "::1")


class ConfigError(Exception):
    pass


def _read_env_file(path: pathlib.Path) -> dict:
    values = {}
    if not path.exists():
        return values
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key in values and values[key] != value:
            raise ConfigError(f"REFUSED: the local test file repeats {key} with conflicting values.")
        values[key] = value
    return values


def _setting(name: str, file_values: dict, default: str = "") -> str:
    return os.environ.get(name) or file_values.get(name, "") or default


def _driver_url(url: str):
    """Parse the URL with SQLAlchemy, the parser the connection itself uses. Refuse anything that is not PostgreSQL."""
    try:
        import sqlalchemy as sa
    except ImportError as exc:
        raise ConfigError("NOT VALIDATED: SQLAlchemy is not installed, so the connection target cannot be checked.") from exc
    raw = url
    if raw.startswith("postgresql://"):
        raw = "postgresql+psycopg://" + raw[len("postgresql://"):]
    try:
        parsed = sa.engine.make_url(raw)
    except Exception as exc:
        raise ConfigError("REFUSED: the connection string could not be parsed.") from exc
    if parsed.drivername != "postgresql+psycopg":
        raise ConfigError("REFUSED: the connection is not a PostgreSQL URL.")
    return raw, parsed


def effective_target(raw: str) -> dict:
    """The connection parameters libpq would receive from this URL, computed offline. No connection is made.

    Uses the same SQLAlchemy dialect and psycopg conninfo code that the connection uses, so it reflects query
    options as well as the URL's own host and database. Raises ConfigError if they cannot be resolved.
    """
    try:
        import sqlalchemy as sa
        from psycopg.conninfo import conninfo_to_dict, make_conninfo
        parsed = sa.engine.make_url(raw)
        eng = sa.create_engine(parsed)
        try:
            _args, kwargs = eng.dialect.create_connect_args(parsed)
        finally:
            eng.dispose()
        params = {k: str(v) for k, v in kwargs.items() if k != "context"}
        libpq = conninfo_to_dict(make_conninfo(**params))
    except Exception as exc:
        raise ConfigError("REFUSED: the connection parameters could not be resolved offline.") from exc
    return {
        "host": (libpq.get("host") or "").lower(),
        "hostaddr": libpq.get("hostaddr", ""),
        "dbname": libpq.get("dbname", ""),
        "sslmode": libpq.get("sslmode", ""),
    }


def load() -> dict:
    """Returns the validated settings. Raises ConfigError with a message that never contains a secret."""
    path = pathlib.Path(os.environ.get("CT_TEST_POSTGRES_ENV_FILE") or DEFAULT_FILE)
    fv = _read_env_file(path)
    if _setting("CT_TEST_HOST_MODE", fv).lower() != "selfhosted":
        raise ConfigError("REFUSED: CT_TEST_HOST_MODE=selfhosted is required (explicit opt-in for the C-52 test database).")
    url = _setting("CT_TEST_POSTGRES_URL", fv)
    expected_host = _setting("CT_TEST_SELFHOSTED_HOST", fv).lower()
    expected_db = _setting("CT_TEST_POSTGRES_DB", fv)
    confirmed = _setting("CT_TEST_DISPOSABLE_CONFIRMED", fv).lower()
    try:
        major = int(_setting("CT_TEST_PG_MAJOR", fv, "16"))
    except ValueError as exc:
        raise ConfigError("REFUSED: CT_TEST_PG_MAJOR must be a whole number.") from exc
    if not (url and expected_host and expected_db):
        raise ConfigError("NOT CONFIGURED: missing CT_TEST_POSTGRES_URL, CT_TEST_SELFHOSTED_HOST or CT_TEST_POSTGRES_DB (in the environment or the local test file).")
    ambient = [name for name in AMBIENT_TARGET_VARS if name in os.environ]
    if ambient:
        raise ConfigError("REFUSED: libpq variables that can change the connection target are set ("
                          + ", ".join(ambient) + "). Unset them so the validated target is the one used.")
    in_ci = os.environ.get("GITHUB_ACTIONS") == "true"
    ci_auth = _setting("CT_TEST_CI_EPHEMERAL", fv).lower()
    if in_ci:
        if os.environ.get("RUNNER_ENVIRONMENT") != "github-hosted":
            raise ConfigError("REFUSED: CI authorization is accepted only on a GitHub-hosted runner.")
        if ci_auth != "yes":
            raise ConfigError("REFUSED: this CI run has no ephemeral runner authorization (CT_TEST_CI_EPHEMERAL=yes).")
        if confirmed == "yes":
            raise ConfigError("REFUSED: a founder confirmation is not accepted in CI; the ephemeral runner authorization is used instead.")
        authorization = "ci-ephemeral"
    else:
        if ci_auth == "yes":
            raise ConfigError("REFUSED: the ephemeral runner authorization is valid only inside a GitHub-hosted CI run.")
        if confirmed != "yes":
            raise ConfigError("REFUSED: CT_TEST_DISPOSABLE_CONFIRMED=yes is required (the founder confirms the database is disposable).")
        authorization = "founder-local"

    raw, parsed = _driver_url(url)
    # Only sslmode may appear in the query, once, with a value that requires TLS. A repeated option arrives as a tuple.
    extra = [k for k in parsed.query.keys() if k not in ALLOWED_QUERY_OPTIONS]
    if extra:
        raise ConfigError("REFUSED: the connection string carries an option that is not allowed (only sslmode is).")
    if "sslmode" not in parsed.query:
        raise ConfigError("REFUSED: the connection must require TLS (sslmode=require, verify-ca or verify-full).")
    sslmode = parsed.query["sslmode"]
    if isinstance(sslmode, (tuple, list)) or sslmode not in ALLOWED_SSLMODES:
        raise ConfigError("REFUSED: sslmode must appear once, with require, verify-ca or verify-full.")

    # The target libpq will use, after the driver's own resolution, not the text of the URL.
    eff = effective_target(raw)
    if eff["hostaddr"]:
        raise ConfigError("REFUSED: a hostaddr is set, which would connect to an address other than the configured host.")
    if eff["sslmode"] != sslmode:
        raise ConfigError("REFUSED: the effective TLS mode does not match the one validated.")
    host = eff["host"]
    if host != expected_host:
        raise ConfigError("REFUSED: the host is not the configured self-hosted test host.")
    if authorization == "ci-ephemeral" and host not in LOOPBACK_HOSTS:
        raise ConfigError("REFUSED: the ephemeral runner authorization covers only a loopback test database.")
    if any(f in host for f in FORBIDDEN_FRAGMENTS):
        raise ConfigError("REFUSED: the host contains a name that belongs to production or to a hosting platform.")
    db_name = eff["dbname"]
    if db_name != expected_db:
        raise ConfigError("REFUSED: the database in the URL is not the expected database.")
    if any(f in db_name.lower() for f in FORBIDDEN_FRAGMENTS):
        raise ConfigError("REFUSED: the database name looks like production.")
    if not ("c52" in db_name.lower() and "test" in db_name.lower()):
        raise ConfigError("REFUSED: the database name must mark it as the C-52 test database.")
    return {
        "url": url,
        "database": expected_db,
        "endpoint": host,
        "major": major,
        "authorization": authorization,
        "effective": {"host": host, "dbname": db_name, "sslmode": sslmode},
    }


def _is_loopback(address: str) -> bool:
    try:
        return ipaddress.ip_address(address).is_loopback
    except ValueError:
        return False


def live_connection_problems(*, expected_host: str, authorization: str, connected_host: str, connected_address: str) -> list:
    """Checks the connection that was actually made, from libpq's own report of it (psycopg's ConnectionInfo). No network here.

    - libpq must have connected through the configured host name, and must report the TCP address it reached.
    - Inside CI that address must be loopback: the throwaway container is published on 127.0.0.1 only. The server's and the
      client's own addresses are not checked; a published container sees Docker-bridge addresses there.
    """
    problems = []
    if (connected_host or "").lower() != expected_host.lower():
        problems.append("libpq connected through a host name other than the configured one")
    if not connected_address:
        problems.append("libpq reported no TCP address for the connection")
    elif authorization == "ci-ephemeral" and not _is_loopback(connected_address):
        problems.append("inside CI the connection did not reach a loopback address")
    return problems


def verify(cfg: dict) -> dict:
    """Connects with TLS and checks the host, database name, TLS state, and server major version. Prints no secrets."""
    import sqlalchemy as sa
    eng = sa.create_engine(cfg["url"].replace("postgresql://", "postgresql+psycopg://", 1), connect_args={"connect_timeout": 15})
    try:
        with eng.connect() as c:
            driver = c.connection.driver_connection
            # Client-side TLS state and the host and address libpq used, from the driver (authoritative for this connection).
            client_tls = bool(driver.pgconn.ssl_in_use)
            # Read now: the driver's view is only valid while this connection is open.
            connected_host, connected_address = driver.info.host, driver.info.hostaddr
            row = c.execute(sa.text(
                "select current_database(), current_setting('server_version_num')::int, "
                "(select ssl from pg_stat_ssl where pid = pg_backend_pid())"
            )).one()
    finally:
        eng.dispose()
    db_name, version_num, server_ssl = row
    ssl_on = client_tls
    problems = live_connection_problems(
        expected_host=cfg["endpoint"], authorization=cfg["authorization"],
        connected_host=connected_host, connected_address=connected_address,
    )
    if problems:
        raise ConfigError("REFUSED: " + "; ".join(problems) + ".")
    if db_name != cfg["database"]:
        raise ConfigError("REFUSED: the live database name does not match the expected database.")
    if not ssl_on:
        raise ConfigError("REFUSED: the live connection is not using TLS.")
    major = version_num // 10000
    if major != cfg["major"]:
        raise ConfigError(f"REFUSED: the server reports PostgreSQL {major}, expected {cfg['major']}.")
    return {"database": db_name, "tls": True, "server_major_version": major}
