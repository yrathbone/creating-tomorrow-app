"""Synthetic PostgreSQL rehearsal for migration 0012a (local, disposable databases, fictional rows only).

Run from the repository root:

  CT_REHEARSAL_ADMIN_URL=postgresql+psycopg://postgres@127.0.0.1:55432/postgres \\
  python backend/tests/harness/rehearse_0012a.py --historical-0012 PATH/TO/0012_add_job_discovery.py

The historical file is the job discovery revision 0012 from the historical branch. It is read from its path and never copied
into this repository. Each database is created by this run, has a name containing "rehearsal", and is dropped at the end unless
--keep is given. The admin URL must point at a loopback host, and neither the URL nor any database name may contain "prod" or
"render". Output lists check names and results only: no URL, host, password or row value is printed.

Scenarios: canonical 0012 to head, a fresh database to head, the historical 0012 to head with populated fictional rows, repeat
runs, account deletion through the profile foreign key, refused states, rollback to 0012 and back, and lineage equality.
"""
import argparse
import hashlib
import importlib.util
import json
import os
import shutil
import sys
import tempfile
import traceback
import uuid
from datetime import date, datetime
from urllib.parse import urlparse, urlunparse

HERE = os.path.dirname(os.path.abspath(__file__))
BACKEND = os.path.abspath(os.path.join(HERE, "..", ".."))
VERSIONS = os.path.join(BACKEND, "alembic", "versions")
sys.path.insert(0, BACKEND)

from alembic import command  # noqa: E402
from alembic.config import Config  # noqa: E402
from sqlalchemy import create_engine, inspect, text  # noqa: E402
from sqlalchemy.pool import NullPool  # noqa: E402

RESULTS = []


def check(name: str, ok: bool, detail: str = "") -> None:
    RESULTS.append((name, bool(ok), detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}" + (f": {detail}" if detail else ""), flush=True)


def load_reconcile():
    spec = importlib.util.spec_from_file_location("reconcile_0012a", os.path.join(VERSIONS, "0012a_reconcile_historical_job_discovery.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


# ---------- connections and alembic ----------

def with_database(url: str, name: str) -> str:
    return urlunparse(urlparse(url)._replace(path="/" + name))


def engine_for(url: str):
    return create_engine(url, poolclass=NullPool)


def config(versions_dir=None) -> Config:
    cfg = Config(os.path.join(BACKEND, "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(BACKEND, "alembic"))
    cfg.set_main_option("path_separator", "os")
    if versions_dir:
        cfg.set_main_option("version_locations", versions_dir)
    return cfg


def upgrade(url: str, target: str, versions_dir=None) -> None:
    os.environ["DATABASE_URL"] = url
    command.upgrade(config(versions_dir), target)


def downgrade(url: str, target: str) -> None:
    os.environ["DATABASE_URL"] = url
    command.downgrade(config(), target)


def revision(engine) -> str:
    with engine.connect() as c:
        return c.execute(text("SELECT version_num FROM alembic_version")).scalar_one()


def create_database(admin_engine, label: str, created: list) -> str:
    name = f"ct_rehearsal_{label}_{uuid.uuid4().hex[:8]}"
    with admin_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as c:
        c.execute(text(f'CREATE DATABASE "{name}"'))
    created.append(name)
    return name


def drop_database(admin_engine, name: str) -> None:
    with admin_engine.connect().execution_options(isolation_level="AUTOCOMMIT") as c:
        c.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))


# ---------- snapshots and fingerprints ----------

def _norm(value):
    if isinstance(value, (datetime, date)):
        return value.isoformat()
    if isinstance(value, (dict, list)):
        return json.dumps(value, sort_keys=True)
    return value


def snapshot(engine) -> dict:
    """Every table except alembic_version: its columns and every row, read as values."""
    insp = inspect(engine)
    out = {}
    with engine.connect() as c:
        for table in sorted(insp.get_table_names()):
            if table == "alembic_version":
                continue
            columns = [col["name"] for col in insp.get_columns(table)]
            rows = c.execute(text(f'SELECT {", ".join(chr(34) + x + chr(34) for x in columns)} FROM "{table}"')).fetchall()
            out[table] = {"columns": columns, "rows": sorted((tuple(_norm(v) for v in r) for r in rows), key=repr)}
    return out


def unchanged(engine, before: dict) -> list:
    """Tables or rows that differ from the earlier snapshot, read over the columns that existed then."""
    problems = []
    insp = inspect(engine)
    tables = set(insp.get_table_names())
    with engine.connect() as c:
        for table, data in before.items():
            if table not in tables:
                problems.append(f"{table} missing")
                continue
            cols = ", ".join(f'"{x}"' for x in data["columns"])
            rows = sorted((tuple(_norm(v) for v in r) for r in c.execute(text(f'SELECT {cols} FROM "{table}"')).fetchall()), key=repr)
            if rows != data["rows"]:
                problems.append(f"{table} rows differ")
    return problems


def schema(engine) -> dict:
    insp = inspect(engine)
    out = {}
    for t in sorted(insp.get_table_names()):
        if t == "alembic_version":
            continue
        out[t] = {
            "columns": [(c["name"], str(c["type"]), bool(c["nullable"]), str(c.get("default"))) for c in insp.get_columns(t)],
            "pk": insp.get_pk_constraint(t).get("constrained_columns"),
            "unique": sorted((u["name"], tuple(u["column_names"])) for u in insp.get_unique_constraints(t)),
            "checks": sorted((c["name"], str(c.get("sqltext"))) for c in insp.get_check_constraints(t)),  # expression, not only name (#677)
            "indexes": sorted((i["name"], tuple(i["column_names"]), bool(i.get("unique"))) for i in insp.get_indexes(t)),
            "fks": sorted(
                (tuple(f["constrained_columns"]), f["referred_table"], tuple(f["referred_columns"]), str((f.get("options") or {}).get("ondelete")))
                for f in insp.get_foreign_keys(t)
            ),
        }
    return out


def fingerprint(schema_dict: dict) -> str:
    return hashlib.sha256(json.dumps(schema_dict, sort_keys=True, default=str).encode()).hexdigest()


# ---------- fictional data ----------

def seed(engine, with_jobs: bool) -> None:
    """Fictional rows only: synthetic names, example.invalid addresses, example company and city."""
    resume = json.dumps({"synthetic": True, "headline": "Synthetic Person"})
    with engine.begin() as c:
        c.execute(text(
            "INSERT INTO users (id, cognito_sub, email) VALUES "
            "(1, 'synthetic-sub-1', 'synthetic-1@example.invalid'), (2, 'synthetic-sub-2', 'synthetic-2@example.invalid')"
        ))
        c.execute(text("INSERT INTO career_profiles (id, user_id) VALUES (1, 1), (2, 2)"))
        c.execute(text(
            "INSERT INTO scan_histories (id, career_profile_id, scan_type, job_title, summary_text, result_data) "
            "VALUES (1, 1, 'job_comparison', 'Synthetic Analyst', 'Synthetic summary', CAST('{}' AS JSON))"
        ))
        c.execute(text(
            "INSERT INTO resume_versions (id, career_profile_id, scan_history_id, resume_data) VALUES "
            "(1, 1, 1, CAST(:r AS JSON)), (2, 1, NULL, CAST(:r AS JSON)), (3, 2, NULL, CAST(:r AS JSON))"
        ), {"r": resume})
        if with_jobs:
            for i in (1, 2, 3):
                c.execute(text(
                    "INSERT INTO job_postings (id, source, board_token, source_job_id, title, company, location_text, work_arrangement, "
                    "employment_type, job_url, url_hash, first_seen_on, last_seen_on, closed_on) VALUES "
                    "(:i, 'greenhouse', 'synthetic-board', :sid, 'Synthetic Analyst', 'Example Co', 'Example City', 'remote', "
                    "'full_time', :url, :h, DATE '2026-12-01', DATE '2026-12-10', :closed)"
                ), {
                    "i": i,
                    "sid": f"SYN-{i}",
                    "url": f"https://example.invalid/jobs/{i}",
                    "h": hashlib.sha256(f"synthetic-{i}".encode()).hexdigest(),
                    "closed": date(2026, 12, 20) if i == 3 else None,
                })
            c.execute(text(
                "INSERT INTO job_preferences (id, career_profile_id, target_titles, locations, remote_ok, onsite_ok, employment_types, "
                "min_base, exclude_words, followed_boards) VALUES (1, 1, CAST(:tt AS JSON), CAST(:loc AS JSON), true, true, "
                "CAST(:et AS JSON), 50000, CAST('[]' AS JSON), CAST(:fb AS JSON))"
            ), {
                "tt": json.dumps(["Synthetic Analyst"]),
                "loc": json.dumps(["Example City"]),
                "et": json.dumps(["full_time"]),
                "fb": json.dumps(["synthetic-board"]),
            })


def build_historical_0012_chain(historical_file: str, workdir: str) -> str:
    """A versions folder with canonical 0001 to 0011 and the historical 0012, so 0012 means job discovery."""
    folder = os.path.join(workdir, "historical_versions")
    os.makedirs(folder, exist_ok=True)
    for name in sorted(os.listdir(VERSIONS)):
        prefix = name[:4]
        if name.endswith(".py") and prefix.isdigit() and int(prefix) <= 11:
            shutil.copy(os.path.join(VERSIONS, name), folder)
    shutil.copy(historical_file, os.path.join(folder, "0012_add_job_discovery.py"))
    return folder


def column_state(engine) -> dict:
    insp = inspect(engine)
    tables = set(insp.get_table_names())
    cols = {c["name"]: c for c in insp.get_columns("resume_versions")}
    return {
        "has_downloaded_at": "downloaded_at" in cols,
        "downloaded_at_timestamptz": bool("downloaded_at" in cols and getattr(cols["downloaded_at"]["type"], "timezone", False)),
        "downloaded_at_nullable": bool("downloaded_at" in cols and cols["downloaded_at"]["nullable"]),
        "job_postings": "job_postings" in tables,
        "job_preferences": "job_preferences" in tables,
    }


# ---------- scenarios ----------

def scenario_fresh(admin, created, url_for):
    name = create_database(admin, "fresh", created)
    url = with_database(url_for, name)
    engine = engine_for(url)
    upgrade(url, "head")
    state = column_state(engine)
    check("fresh database upgrades to head 0028", revision(engine) == "0028", revision(engine))
    check("fresh database has downloaded_at as nullable timestamptz", state["downloaded_at_timestamptz"] and state["downloaded_at_nullable"])
    check("fresh database has no historical job tables", not state["job_postings"] and not state["job_preferences"])
    engine.dispose()


def scenario_canonical(admin, created, url_for):
    name = create_database(admin, "canonical", created)
    url = with_database(url_for, name)
    engine = engine_for(url)
    upgrade(url, "0012")
    check("canonical 0012 reached", revision(engine) == "0012", revision(engine))
    seed(engine, with_jobs=False)
    check("canonical 0012: the reconciliation plans 'no change'", reconcile_plan(engine) == "no change", reconcile_plan(engine))
    before = snapshot(engine)
    upgrade(url, "head")
    check("canonical 0012 upgrades to head 0028", revision(engine) == "0028", revision(engine))
    problems = unchanged(engine, before)
    check("canonical 0012: every existing row unchanged", not problems, "; ".join(problems))
    with engine.connect() as c:
        nonnull = c.execute(text("SELECT count(*) FROM resume_versions WHERE downloaded_at IS NOT NULL")).scalar_one()
    check("canonical 0012: existing versions keep downloaded_at NULL", nonnull == 0, f"{nonnull} non-null")
    engine.dispose()
    return url


def reconcile_plan(engine) -> str:
    """The plan is defined for revision 0012 only; alembic never runs 0012a at any later revision."""
    return load_reconcile()._plan(inspect(engine))


def scenario_historical(admin, created, url_for, historical_file, workdir, reconcile):
    name = create_database(admin, "historical", created)
    url = with_database(url_for, name)
    engine = engine_for(url)
    alt = build_historical_0012_chain(historical_file, workdir)
    upgrade(url, "0012", versions_dir=alt)
    state = column_state(engine)
    check("historical 0012 reached on the historical chain", revision(engine) == "0012" and state["job_postings"] and state["job_preferences"]
          and not state["has_downloaded_at"], f"revision={revision(engine)}")
    seed(engine, with_jobs=True)
    before = snapshot(engine)
    jobs_before = {t: before[t] for t in ("job_postings", "job_preferences")}
    job_schema_before = {t: schema(engine)[t] for t in ("job_postings", "job_preferences")}
    check("historical plan before upgrade is 'add downloaded_at'", reconcile._plan(inspect(engine)) == "add downloaded_at")
    upgrade(url, "head")
    check("historical 0012 upgrades to head 0028", revision(engine) == "0028", revision(engine))
    state = column_state(engine)
    check("historical 0012: downloaded_at added as nullable timestamptz", state["downloaded_at_timestamptz"] and state["downloaded_at_nullable"])
    problems = unchanged(engine, before)
    check("historical 0012: every legacy row and both job tables unchanged", not problems, "; ".join(problems))
    with engine.connect() as c:
        total = c.execute(text("SELECT count(*) FROM resume_versions")).scalar_one()
        nonnull = c.execute(text("SELECT count(*) FROM resume_versions WHERE downloaded_at IS NOT NULL")).scalar_one()
    check("historical 0012: no timestamp invented for existing versions", nonnull == 0 and total == 3, f"versions={total} non-null={nonnull}")
    job_schema_after = {t: schema(engine)[t] for t in ("job_postings", "job_preferences")}
    check("historical 0012: job table structure unchanged", job_schema_after == job_schema_before)
    check("historical 0012: job rows unchanged", all(snapshot(engine)[t]["rows"] == jobs_before[t]["rows"] for t in jobs_before))
    schema_head = fingerprint(schema(engine))
    upgrade(url, "head")
    check("repeat upgrade to head changes nothing", revision(engine) == "0028" and fingerprint(schema(engine)) == schema_head)
    return url, engine, before


def scenario_account_deletion(url, engine):
    """Mirrors the erasure route's order: children first, then the profile. The job preferences go through the foreign key."""
    with engine.begin() as c:
        c.execute(text("DELETE FROM resume_versions WHERE career_profile_id = 1"))
        c.execute(text("DELETE FROM scan_histories WHERE career_profile_id = 1"))
        c.execute(text("DELETE FROM career_profiles WHERE id = 1"))
        c.execute(text("DELETE FROM users WHERE id = 1"))
    with engine.connect() as c:
        prefs = c.execute(text("SELECT count(*) FROM job_preferences WHERE career_profile_id = 1")).scalar_one()
        postings = c.execute(text("SELECT count(*) FROM job_postings")).scalar_one()
        other = c.execute(text("SELECT count(*) FROM career_profiles WHERE id = 2")).scalar_one()
    check("account deletion removes the person's job preferences through the cascade", prefs == 0, f"remaining={prefs}")
    check("account deletion leaves shared job postings and other people's profiles", postings == 3 and other == 1,
          f"postings={postings} other_profile={other}")


def scenario_refusals(admin, created, url_for, historical_file, workdir):
    """Each state below must be refused, with nothing changed: the revision and the schema stay as they were."""
    cases = [
        ("missing job index", "historical", "DROP INDEX ix_job_postings_open"),
        ("job check expression changed under its name", "historical", "ALTER TABLE job_preferences DROP CONSTRAINT ck_job_preferences_min_base, ADD CONSTRAINT ck_job_preferences_min_base CHECK (true)"),
        ("job foreign key without cascade", "historical", "ALTER TABLE job_preferences DROP CONSTRAINT {fk}, ADD CONSTRAINT {fk} FOREIGN KEY (career_profile_id) REFERENCES career_profiles(id)"),
        ("one job table missing", "historical", "DROP TABLE job_preferences"),
        ("extra job column", "historical", "ALTER TABLE job_postings ADD COLUMN notes text"),
        ("job default changed", "historical", "ALTER TABLE job_preferences ALTER COLUMN remote_ok SET DEFAULT false"),
        ("neither lineage", "historical", "DROP TABLE job_preferences; DROP TABLE job_postings"),
        ("extra resume column", "historical", "ALTER TABLE resume_versions ADD COLUMN saved_at timestamptz"),
        ("canonical downloaded_at of text type", "canonical", "ALTER TABLE resume_versions ALTER COLUMN downloaded_at TYPE text USING downloaded_at::text"),
        ("canonical downloaded_at not nullable", "canonical", "ALTER TABLE resume_versions ALTER COLUMN downloaded_at SET NOT NULL"),
    ]
    for label, lineage, breakage in cases:
        name = create_database(admin, "refuse", created)
        url = with_database(url_for, name)
        engine = engine_for(url)
        try:
            if lineage == "historical":
                upgrade(url, "0012", versions_dir=build_historical_0012_chain(historical_file, workdir))
                seed(engine, with_jobs=True)
            else:
                upgrade(url, "0012")
            fks = inspect(engine).get_foreign_keys("job_preferences") if inspect(engine).has_table("job_preferences") else []
            fk = fks[0]["name"] if fks else ""
            with engine.begin() as c:
                for stmt in breakage.format(fk=fk).split(";"):
                    if stmt.strip():
                        c.execute(text(stmt.strip()))
            before_rev = revision(engine)
            before_schema = fingerprint(schema(engine))
            refused, message = False, ""
            try:
                upgrade(url, "head")
            except Exception as exc:  # the expected refusal
                refused, message = True, str(exc)
            after_rev = revision(engine)
            ok = refused and "will not change this database" in message and after_rev == before_rev and fingerprint(schema(engine)) == before_schema
            reason = message[message.find("(") + 1: message.find("). Nothing")] if "). Nothing" in message else message[:120]
            check(f"refused and unchanged: {label}", ok, reason if ok else f"refused={refused} rev {before_rev}->{after_rev} {reason}")
        finally:
            engine.dispose()


def scenario_rollback(url, engine, before):
    """Downgrade to 0012 keeps the column and both job tables; upgrading again gives the same result."""
    try:
        downgrade(url, "0012")
        check("rollback to 0012 completes", revision(engine) == "0012", revision(engine))
        state = column_state(engine)
        check("rollback keeps downloaded_at and both job tables", state["has_downloaded_at"] and state["job_postings"] and state["job_preferences"])
        check("the reconciled 0012 state plans 'no change' (a repeat run is safe)", reconcile_plan(engine) == "no change", reconcile_plan(engine))
        problems = unchanged(engine, before)
        check("rollback leaves every legacy and job row that existed at 0012 unchanged", not problems, "; ".join(problems))
        upgrade(url, "head")
        check("upgrade after rollback reaches 0028 again", revision(engine) == "0028", revision(engine))
    except Exception as exc:
        check("rollback to 0012 and back", False, f"{exc.__class__.__name__}: {str(exc)[:200]}")


def scenario_lineage(admin, created, url_for, historical_file, workdir):
    canonical_name = create_database(admin, "lineage_canonical", created)
    historical_name = create_database(admin, "lineage_historical", created)
    cu, hu = with_database(url_for, canonical_name), with_database(url_for, historical_name)
    ce, he = engine_for(cu), engine_for(hu)
    try:
        upgrade(cu, "0012")
        upgrade(hu, "0012", versions_dir=build_historical_0012_chain(historical_file, workdir))
        cs, hs = schema(ce), schema(he)
        canonical_without_column = dict(cs)
        canonical_without_column["resume_versions"] = dict(cs["resume_versions"])
        canonical_without_column["resume_versions"]["columns"] = [c for c in cs["resume_versions"]["columns"] if c[0] != "downloaded_at"]
        historical_without_jobs = {k: v for k, v in hs.items() if k not in ("job_postings", "job_preferences")}
        check("lineage: canonical 0012 and historical 0012 differ only by the job tables and downloaded_at",
              canonical_without_column == historical_without_jobs)
    finally:
        ce.dispose()
        he.dispose()


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--historical-0012", required=True, help="path to the historical 0012 job discovery revision file")
    parser.add_argument("--workdir", default=None, help="scratch folder for the historical chain (default: a new temp folder)")
    parser.add_argument("--keep", action="store_true", help="keep the databases this run created")
    args = parser.parse_args()

    admin_url = os.environ.get("CT_REHEARSAL_ADMIN_URL", "")
    if not admin_url:
        print("NOT RUN: set CT_REHEARSAL_ADMIN_URL to a disposable loopback PostgreSQL server (its values are never printed).")
        return 2
    host = urlparse(admin_url).hostname or ""
    if host not in {"127.0.0.1", "localhost", "::1"}:
        print("REFUSED: the rehearsal runs only against a loopback PostgreSQL server.")
        return 2
    if any(word in admin_url.lower() for word in ("prod", "render")):
        print("REFUSED: the admin URL names a production or hosting target.")
        return 2
    historical_file = os.path.abspath(args.historical_0012)
    if not os.path.isfile(historical_file):
        print("REFUSED: the historical 0012 file was not found.")
        return 2

    workdir = args.workdir or tempfile.mkdtemp(prefix="ct_rehearsal_0012a_")
    os.makedirs(workdir, exist_ok=True)
    reconcile = load_reconcile()
    admin = engine_for(admin_url)
    with admin.connect() as c:
        version_num = c.execute(text("SHOW server_version_num")).scalar_one()
        version_text = c.execute(text("SHOW server_version")).scalar_one()
    print(f"server major {int(version_num) // 10000} (reported as {version_text.split()[0]}); loopback only; synthetic data only")
    created = []
    try:
        scenario_fresh(admin, created, admin_url)
        scenario_canonical(admin, created, admin_url)
        url, engine, before = scenario_historical(admin, created, admin_url, historical_file, workdir, reconcile)
        scenario_rollback(url, engine, before)
        scenario_account_deletion(url, engine)
        engine.dispose()
        scenario_refusals(admin, created, admin_url, historical_file, workdir)
        scenario_lineage(admin, created, admin_url, historical_file, workdir)
    except Exception:
        check("rehearsal ran to completion", False, traceback.format_exc(limit=3).strip().splitlines()[-1])
    finally:
        if not args.keep:
            for name in created:
                drop_database(admin, name)
            shutil.rmtree(workdir, ignore_errors=True) if not args.workdir else None
        admin.dispose()
    passed = sum(1 for _, ok, _ in RESULTS if ok)
    print(f"RESULT: {passed} passed, {len(RESULTS) - passed} failed, {len(RESULTS)} checks")
    return 0 if RESULTS and passed == len(RESULTS) else 1


if __name__ == "__main__":
    sys.exit(main())
