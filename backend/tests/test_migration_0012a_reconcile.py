"""Migration 0012a: the revision graph, and which schema states it reconciles or refuses. No database is needed.

The historical structure below is written out again from the historical revision 0012 (job discovery pilot), separately from the
migration's own constants, so the two encodings must agree. tests/harness/rehearse_0012a.py checks the same decisions on real
PostgreSQL tables, with synthetic rows.

Run from the backend folder:  python -m unittest tests.test_migration_0012a_reconcile -v
"""
import copy
import importlib.util
import os
import unittest
from types import SimpleNamespace

import sqlalchemy as sa
from alembic.config import Config
from alembic.script import ScriptDirectory

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
VERSIONS = os.path.join(BACKEND, "alembic", "versions")
TZ = sa.DateTime(timezone=True)


def _load(filename: str):
    spec = importlib.util.spec_from_file_location("migration_under_test", os.path.join(VERSIONS, filename))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RECONCILE = _load("0012a_reconcile_historical_job_discovery.py")


def col(name, type_, nullable, default=None):
    return {"name": name, "type": type_, "nullable": nullable, "default": default}


def canonical_resume_versions(with_downloaded_at: bool) -> dict:
    columns = [
        col("id", sa.Integer(), False),
        col("career_profile_id", sa.Integer(), False),
        col("scan_history_id", sa.Integer(), True),
        col("resume_data", sa.JSON(), False),
        col("created_at", TZ, False, "now()"),
    ]
    if with_downloaded_at:
        columns.append(col("downloaded_at", TZ, True))
    return {"columns": columns, "pk": ["id"], "unique": {}, "checks": {}, "indexes": {}, "fks": []}


def historical_job_tables() -> dict:
    job_postings = {
        "columns": [
            col("id", sa.Integer(), False),
            col("source", sa.String(20), False),
            col("board_token", sa.String(100), False),
            col("source_job_id", sa.String(200), False),
            col("title", sa.String(300), False),
            col("company", sa.String(200), False),
            col("location_text", sa.String(300), True),
            col("work_arrangement", sa.String(20), True),
            col("employment_type", sa.String(30), True),
            col("job_url", sa.String(2000), False),
            col("url_hash", sa.String(64), False),
            col("first_seen_on", sa.Date(), False),
            col("last_seen_on", sa.Date(), False),
            col("closed_on", sa.Date(), True),
            col("missing_since", TZ, True),
            col("created_at", TZ, False, "now()"),
        ],
        "pk": ["id"],
        "unique": {"uq_job_postings_board_job": ["source", "board_token", "source_job_id"], "uq_job_postings_url_hash": ["url_hash"]},
        # Written out again from the historical revision 0012 (name -> expression), separately from the migration's CHECKS.
        "checks": {
            "ck_job_postings_source": "source IN ('greenhouse', 'ashby')",
            "ck_job_postings_work_arrangement": "work_arrangement IS NULL OR work_arrangement IN ('remote', 'hybrid', 'on_site')",
            "ck_job_postings_seen_order": "last_seen_on >= first_seen_on",
        },
        "indexes": {
            "uq_job_postings_board_job": ["source", "board_token", "source_job_id"],
            "uq_job_postings_url_hash": ["url_hash"],
            "ix_job_postings_open": ["closed_on"],
        },
        "fks": [],
    }
    job_preferences = {
        "columns": [
            col("id", sa.Integer(), False),
            col("career_profile_id", sa.Integer(), False),
            col("target_titles", sa.JSON(), False),
            col("locations", sa.JSON(), False),
            col("remote_ok", sa.Boolean(), False, "true"),
            col("onsite_ok", sa.Boolean(), False, "true"),
            col("employment_types", sa.JSON(), False),
            col("min_base", sa.Integer(), True),
            col("exclude_words", sa.JSON(), False),
            col("followed_boards", sa.JSON(), False),
            col("updated_at", TZ, False, "now()"),
        ],
        "pk": ["id"],
        "unique": {"uq_job_preferences_profile": ["career_profile_id"]},
        "checks": {"ck_job_preferences_min_base": "min_base IS NULL OR min_base >= 0"},
        "indexes": {"uq_job_preferences_profile": ["career_profile_id"]},
        "fks": [
            {
                "name": "job_preferences_career_profile_id_fkey",
                "constrained_columns": ["career_profile_id"],
                "referred_schema": None,
                "referred_table": "career_profiles",
                "referred_columns": ["id"],
                "options": {"ondelete": "CASCADE"},
            }
        ],
    }
    return {"job_postings": job_postings, "job_preferences": job_preferences}


def state(*, downloaded_at: bool, jobs: bool) -> dict:
    tables = {"resume_versions": canonical_resume_versions(with_downloaded_at=downloaded_at)}
    if jobs:
        tables.update(copy.deepcopy(historical_job_tables()))
    return tables


class FakeInspector:
    """Stands in for a SQLAlchemy inspector. It reports the schema it was given, the way the named database would report it."""

    def __init__(self, tables: dict, dialect: str = "postgresql"):
        self.tables = tables
        self.dialect = SimpleNamespace(name=dialect)

    def get_table_names(self):
        return list(self.tables)

    def get_columns(self, table):
        return [dict(c) for c in self.tables[table]["columns"]]

    def get_pk_constraint(self, table):
        return {"constrained_columns": list(self.tables[table]["pk"])}

    def get_unique_constraints(self, table):
        return [{"name": n, "column_names": list(c)} for n, c in self.tables[table]["unique"].items()]

    def get_check_constraints(self, table):
        return [{"name": n, "sqltext": sql} for n, sql in self.tables[table]["checks"].items()]

    def get_indexes(self, table):
        return [{"name": n, "column_names": list(c)} for n, c in self.tables[table]["indexes"].items()]

    def get_foreign_keys(self, table):
        return [copy.deepcopy(f) for f in self.tables[table]["fks"]]


def plan(tables: dict, dialect: str = "postgresql") -> str:
    return RECONCILE._plan(FakeInspector(tables, dialect))


class RevisionGraph(unittest.TestCase):
    def setUp(self):
        config = Config(os.path.join(BACKEND, "alembic.ini"))
        config.set_main_option("script_location", os.path.join(BACKEND, "alembic"))
        config.set_main_option("path_separator", "os")
        self.script = ScriptDirectory.from_config(config)

    def test_one_head_at_0028(self):
        self.assertEqual(self.script.get_heads(), ["0028"])

    def test_0012a_sits_between_0012_and_0013(self):
        self.assertEqual(self.script.get_revision("0012a").down_revision, "0012")
        self.assertEqual(self.script.get_revision("0013").down_revision, "0012a")

    def test_no_revision_has_two_children(self):
        # A second child of any revision would be a second branch, which alembic rejects at upgrade time.
        children = {}
        for rev in self.script.walk_revisions():
            down = rev.down_revision
            for parent in () if down is None else ((down,) if isinstance(down, str) else down):
                children.setdefault(parent, []).append(rev.revision)
        self.assertEqual({p: c for p, c in children.items() if len(c) > 1}, {})


class Decisions(unittest.TestCase):
    def test_canonical_0012_has_nothing_to_do(self):
        self.assertEqual(plan(state(downloaded_at=True, jobs=False)), "no change")

    def test_canonical_0012_on_sqlite_has_nothing_to_do(self):
        # SQLite, the offline test database, has no time zone type: its reflected timestamp carries no flag and is accepted.
        tables = state(downloaded_at=True, jobs=False)
        tables["resume_versions"]["columns"][-1] = col("downloaded_at", sa.DateTime(), True)
        self.assertEqual(plan(tables, dialect="sqlite"), "no change")

    def test_a_timestamp_without_time_zone_is_refused_on_postgresql(self):
        tables = state(downloaded_at=True, jobs=False)
        tables["resume_versions"]["columns"][-1] = col("downloaded_at", sa.DateTime(), True)
        with self.assertRaises(RuntimeError):
            plan(tables, dialect="postgresql")

    def test_historical_0012_gets_downloaded_at(self):
        self.assertEqual(plan(state(downloaded_at=False, jobs=True)), "add downloaded_at")

    def test_already_reconciled_is_left_alone(self):
        self.assertEqual(plan(state(downloaded_at=True, jobs=True)), "no change")

    def test_neither_canonical_nor_historical_is_refused(self):
        with self.assertRaises(RuntimeError) as ctx:
            plan(state(downloaded_at=False, jobs=False))
        self.assertIn("Nothing was changed", str(ctx.exception))

    def test_one_job_table_alone_is_refused(self):
        for keep in ("job_postings", "job_preferences"):
            for downloaded_at in (False, True):
                tables = state(downloaded_at=downloaded_at, jobs=False)
                tables[keep] = copy.deepcopy(historical_job_tables()[keep])
                with self.subTest(keep=keep, downloaded_at=downloaded_at), self.assertRaises(RuntimeError):
                    plan(tables)

    def test_resume_versions_missing_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        del tables["resume_versions"]
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_unexpected_resume_versions_column_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        tables["resume_versions"]["columns"].append(col("saved_at", TZ, True))
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_downloaded_at_of_the_wrong_type_is_refused(self):
        tables = state(downloaded_at=True, jobs=False)
        tables["resume_versions"]["columns"][-1] = col("downloaded_at", sa.String(), True)
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_downloaded_at_that_must_not_be_null_is_refused(self):
        tables = state(downloaded_at=True, jobs=False)
        tables["resume_versions"]["columns"][-1] = col("downloaded_at", TZ, False)
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_a_job_column_that_differs_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        cols = tables["job_postings"]["columns"]
        cols[cols.index(next(c for c in cols if c["name"] == "source"))] = col("source", sa.String(21), False)
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_an_extra_job_column_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        tables["job_postings"]["columns"].append(col("notes", sa.String(), True))
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_a_missing_index_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        del tables["job_postings"]["indexes"]["ix_job_postings_open"]
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_a_missing_unique_constraint_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        del tables["job_preferences"]["unique"]["uq_job_preferences_profile"]
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_a_missing_check_constraint_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        tables["job_postings"]["checks"].pop("ck_job_postings_seen_order")
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_a_profile_foreign_key_without_cascade_is_refused(self):
        # Account deletion relies on this cascade to remove job preferences; any other action must stop the migration.
        for action in (None, "NO ACTION", "SET NULL", "RESTRICT"):
            tables = state(downloaded_at=False, jobs=True)
            options = {} if action is None else {"ondelete": action}
            tables["job_preferences"]["fks"][0]["options"] = options
            with self.subTest(action=action), self.assertRaises(RuntimeError):
                plan(tables)

    def test_a_missing_default_on_a_boolean_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        cols = tables["job_preferences"]["columns"]
        cols[cols.index(next(c for c in cols if c["name"] == "remote_ok"))] = col("remote_ok", sa.Boolean(), False, "false")
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_a_primary_key_that_differs_is_refused(self):
        tables = state(downloaded_at=False, jobs=True)
        tables["job_postings"]["pk"] = ["id", "source"]
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_the_decision_is_the_same_on_a_second_look(self):
        # Re-running on the reconciled state is a no-op, so a repeat run is safe.
        tables = state(downloaded_at=False, jobs=True)
        self.assertEqual(plan(tables), "add downloaded_at")
        tables["resume_versions"]["columns"].append(col("downloaded_at", TZ, True))
        self.assertEqual(plan(tables), "no change")


# PostgreSQL 16's own deparse of the four historical checks (pg_get_constraintdef, captured on a synthetic database), so the
# accepted form is the real one and not only the one written by hand.
PG16_DEPARSED = {
    "ck_job_postings_source": "CHECK (((source)::text = ANY ((ARRAY['greenhouse'::character varying, 'ashby'::character varying])::text[])))",
    "ck_job_postings_work_arrangement": "CHECK (((work_arrangement IS NULL) OR ((work_arrangement)::text = ANY ((ARRAY['remote'::character varying, 'hybrid'::character varying, 'on_site'::character varying])::text[]))))",
    "ck_job_postings_seen_order": "CHECK ((last_seen_on >= first_seen_on))",
    "ck_job_preferences_min_base": "CHECK (((min_base IS NULL) OR (min_base >= 0)))",
}


# The same four expressions as SQLAlchemy's PostgreSQL reflection returned them on PostgreSQL 16 (get_check_constraints, sqltext).
PG16_REFLECTED = {
    "ck_job_postings_source": "source::text = ANY (ARRAY['greenhouse'::character varying, 'ashby'::character varying]::text[])",
    "ck_job_postings_work_arrangement": "work_arrangement IS NULL OR (work_arrangement::text = ANY (ARRAY['remote'::character varying, 'hybrid'::character varying, 'on_site'::character varying]::text[]))",
    "ck_job_postings_seen_order": "last_seen_on >= first_seen_on",
    "ck_job_preferences_min_base": "min_base IS NULL OR min_base >= 0",
}


def _reflected(check_definition: str) -> str:
    """The expression as SQLAlchemy reflects it: the definition without its "CHECK (" prefix and closing parenthesis."""
    return check_definition[len("CHECK ("):-1]


class CheckExpressions(unittest.TestCase):
    """A check keeps its name and must keep its expression. Comparing names alone accepted a changed expression under the original
    name (CHECK (true) in place of min_base >= 0), so a historical database could be reconciled against a different rule."""

    def _tables(self, checks_by_table: dict):
        tables = state(downloaded_at=False, jobs=True)
        for table, checks in checks_by_table.items():
            tables[table]["checks"] = dict(checks)
        return tables

    def test_the_postgresql_16_form_of_the_historical_checks_is_accepted(self):
        jobs = {n: _reflected(d) for n, d in PG16_DEPARSED.items() if n != "ck_job_preferences_min_base"}
        prefs = {"ck_job_preferences_min_base": _reflected(PG16_DEPARSED["ck_job_preferences_min_base"])}
        self.assertEqual(plan(self._tables({"job_postings": jobs, "job_preferences": prefs})), "add downloaded_at")

    def test_the_reflected_form_on_postgresql_16_is_accepted(self):
        jobs = {n: e for n, e in PG16_REFLECTED.items() if n != "ck_job_preferences_min_base"}
        prefs = {"ck_job_preferences_min_base": PG16_REFLECTED["ck_job_preferences_min_base"]}
        self.assertEqual(plan(self._tables({"job_postings": jobs, "job_preferences": prefs})), "add downloaded_at")

    def test_the_same_expression_written_differently_is_accepted(self):
        layouts = {
            "job_postings": {
                "ck_job_postings_source": "source = ANY (ARRAY['greenhouse'::text, 'ashby'])",
                "ck_job_postings_work_arrangement": "((work_arrangement IS NULL) OR (work_arrangement IN ('remote','hybrid','on_site')))",
                "ck_job_postings_seen_order": "last_seen_on>=first_seen_on",
            },
            "job_preferences": {"ck_job_preferences_min_base": "min_base is null or min_base>=0"},
        }
        self.assertEqual(plan(self._tables(layouts)), "add downloaded_at")

    def test_a_changed_expression_under_its_original_name_is_refused(self):
        changes = [
            ("job_postings", "ck_job_postings_source", "source IN ('greenhouse', 'lever')"),  # a different literal
            ("job_postings", "ck_job_postings_work_arrangement", "work_arrangement IS NULL OR work_arrangement IN ('remote', 'hybrid')"),
            ("job_postings", "ck_job_postings_seen_order", "first_seen_on >= last_seen_on"),  # operands swapped
            ("job_postings", "ck_job_postings_seen_order", "last_seen_on > first_seen_on"),  # a different operator
            ("job_preferences", "ck_job_preferences_min_base", "min_base IS NULL OR min_base > 0"),
            ("job_preferences", "ck_job_preferences_min_base", "true"),  # the review's example: CHECK (true) under the original name
            ("job_preferences", "ck_job_preferences_min_base", None),  # reflected without an expression
        ]
        for table, name, sql in changes:
            with self.subTest(check=name, expression=sql):
                tables = state(downloaded_at=False, jobs=True)
                tables[table]["checks"][name] = sql
                with self.assertRaises(RuntimeError) as ctx:
                    plan(tables)
                self.assertIn("will not change this database", str(ctx.exception))

    def test_a_changed_expression_is_refused_on_a_database_already_reconciled(self):
        # The expression is checked whenever the job tables exist, so a reconciled database with a changed rule is also refused.
        tables = state(downloaded_at=True, jobs=True)
        tables["job_preferences"]["checks"]["ck_job_preferences_min_base"] = "true"
        with self.assertRaises(RuntimeError):
            plan(tables)

    def test_the_canonical_form_keeps_names_literals_and_operators(self):
        canonical = RECONCILE._canonical_sql
        self.assertEqual(canonical("min_base IS NULL OR min_base >= 0"), canonical("((min_base IS NULL) OR (min_base >= 0))"))
        for different in ("min_base IS NULL OR min_base > 0", "min_base IS NULL OR min_base >= 1", "min_base IS NULL OR min_base_x >= 0",
                          "'min_base' IS NULL OR min_base >= 0", "min_base IS NULL OR min_base >= 0 AND true"):
            with self.subTest(expression=different):
                self.assertNotEqual(canonical(different), canonical("min_base IS NULL OR min_base >= 0"))
        self.assertIsNone(canonical(None))
        self.assertIsNone(canonical("   "))


if __name__ == "__main__":
    unittest.main()
