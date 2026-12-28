"""Reconcile databases that ran a historical revision 0012 (additive; fails closed on any other schema state)

Revision ID: 0012a
Revises: 0012
Create Date: 2026-12-28

Why: on some databases, revision 0012 was a job discovery pilot that created two tables (job_postings and job_preferences)
instead of adding resume_versions.downloaded_at. Such a database carries revision 0012 but not the column, and the application
expects the column. This revision brings such a database to the same column state as canonical 0012. It adds no job
discovery feature: it checks the two historical tables and leaves them as they are.

What (additive only):
- Historical state (both job tables exist with the exact historical structure, and downloaded_at is missing): add
  resume_versions.downloaded_at as a nullable timestamp with time zone. Existing versions get NULL, which means "not
  downloaded yet", as in canonical 0012. No timestamp is invented.
- Canonical state (downloaded_at exists and no job table exists): nothing changes.
- Reconciled state (downloaded_at exists and both job tables have the exact historical structure): nothing changes, so
  running the migration again is safe.
- Any other state raises before anything changes, so the transaction rolls back. That covers one job table only, a job
  table, a check expression or a foreign key that differs, an extra column, a missing resume_versions column, and a
  downloaded_at of the wrong type or nullability. A check is compared by its expression as well as its name (see
  _canonical_sql), so a changed expression that keeps its original name is refused too.

Kept as they are: every row, table, index, constraint and default. The job_preferences foreign key must stay ON DELETE
CASCADE. Account deletion removes a person's career profile, and that cascade is the only thing that removes their job
preferences, because the application has no model for that table.

Downgrade: a no-op. The nullable column is kept, so reverting this revision never destroys data.
"""
import re

from alembic import op
import sqlalchemy as sa

revision = "0012a"
down_revision = "0012"
branch_labels = None
depends_on = None

JOB_TABLES = ("job_postings", "job_preferences")

# resume_versions at canonical 0012, not counting downloaded_at.
RESUME_VERSION_COLUMNS = {"id", "career_profile_id", "scan_history_id", "resume_data", "created_at"}

# (kind, length, nullable) for each column of the historical tables, as the historical revision 0012 creates them.
JOB_COLUMNS = {
    "job_postings": {
        "id": ("integer", None, False),
        "source": ("string", 20, False),
        "board_token": ("string", 100, False),
        "source_job_id": ("string", 200, False),
        "title": ("string", 300, False),
        "company": ("string", 200, False),
        "location_text": ("string", 300, True),
        "work_arrangement": ("string", 20, True),
        "employment_type": ("string", 30, True),
        "job_url": ("string", 2000, False),
        "url_hash": ("string", 64, False),
        "first_seen_on": ("date", None, False),
        "last_seen_on": ("date", None, False),
        "closed_on": ("date", None, True),
        "missing_since": ("timestamptz", None, True),
        "created_at": ("timestamptz", None, False),
    },
    "job_preferences": {
        "id": ("integer", None, False),
        "career_profile_id": ("integer", None, False),
        "target_titles": ("json", None, False),
        "locations": ("json", None, False),
        "remote_ok": ("boolean", None, False),
        "onsite_ok": ("boolean", None, False),
        "employment_types": ("json", None, False),
        "min_base": ("integer", None, True),
        "exclude_words": ("json", None, False),
        "followed_boards": ("json", None, False),
        "updated_at": ("timestamptz", None, False),
    },
}
# Columns that must have a server default; the two booleans must default to true.
DEFAULTED = {"job_postings": {"created_at": None}, "job_preferences": {"remote_ok": "true", "onsite_ok": "true", "updated_at": None}}
PRIMARY_KEY = {"job_postings": ["id"], "job_preferences": ["id"]}
UNIQUE = {
    "job_postings": {"uq_job_postings_board_job": ["source", "board_token", "source_job_id"], "uq_job_postings_url_hash": ["url_hash"]},
    "job_preferences": {"uq_job_preferences_profile": ["career_profile_id"]},
}
# The check constraints of the historical revision 0012, as that revision wrote them: name -> expression.
CHECKS = {
    "job_postings": {
        "ck_job_postings_source": "source IN ('greenhouse', 'ashby')",
        "ck_job_postings_work_arrangement": "work_arrangement IS NULL OR work_arrangement IN ('remote', 'hybrid', 'on_site')",
        "ck_job_postings_seen_order": "last_seen_on >= first_seen_on",
    },
    "job_preferences": {"ck_job_preferences_min_base": "min_base IS NULL OR min_base >= 0"},
}
# PostgreSQL writes an expression back in its own form: extra parentheses, casts such as ::character varying, and IN as
# = ANY (ARRAY[...]). _canonical_sql reduces both forms to one token list. Parentheses are dropped because PostgreSQL adds them,
# and for these expressions a regrouping either fails to type-check or means the same thing. Every name, literal, operator and
# other keyword is kept, so a changed expression is still refused. Other characters are kept too, so none is silently ignored.
_CAST = re.compile(
    r"::\s*(?:character\s+varying|varchar|text|integer|int|boolean|date|timestamp(?:\s+with(?:out)?\s+time\s+zone)?)(?:\s*\[\s*\])?",
    re.IGNORECASE,
)
_SQL_TOKEN = re.compile(r"'(?:[^']|'')*'|\"[^\"]*\"|[A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?|<>|!=|>=|<=|\S")
# Indexes that are not backing a unique constraint.
INDEXES = {"job_postings": {"ix_job_postings_open": ["closed_on"]}, "job_preferences": {}}
# (constrained columns, referred table, referred columns, ON DELETE action)
FOREIGN_KEYS = {
    "job_postings": [],
    "job_preferences": [(["career_profile_id"], "career_profiles", ["id"], "CASCADE")],
}


def _refuse(detail: str) -> RuntimeError:
    return RuntimeError(
        f"Migration 0012a will not change this database: its schema is not one it can reconcile ({detail}). "
        "Nothing was changed. Compare the schema with revision 0012 before continuing."
    )


def _kind(col_type, dialect: str) -> str | None:
    if isinstance(col_type, sa.Boolean):
        return "boolean"
    if isinstance(col_type, sa.JSON):
        return "json"
    if isinstance(col_type, sa.DateTime):
        if dialect != "postgresql":
            # SQLite (the offline test database) has no time zone type, so its reflected timestamp carries no flag.
            return "timestamptz"
        return "timestamptz" if col_type.timezone else "timestamp"
    if isinstance(col_type, sa.Date):
        return "date"
    if isinstance(col_type, sa.Integer):
        return "integer"
    if isinstance(col_type, sa.String):
        return "string"
    return None


def _canonical_sql(expression) -> tuple[str, ...] | None:
    """The token form of a check expression, so the historical text and PostgreSQL's rewrite of it compare equal."""
    if not isinstance(expression, str) or not expression.strip():
        return None
    tokens = []
    for token in _SQL_TOKEN.findall(_CAST.sub(" ", expression)):
        if token in ("(", ")", "[", "]"):
            continue
        tokens.append(token if token.startswith(("'", '"')) else token.lower())
    out = []
    i = 0
    while i < len(tokens):
        if tokens[i:i + 3] == ["=", "any", "array"]:  # PostgreSQL's rewrite of IN (...)
            out.append("in")
            i += 3
        else:
            out.append(tokens[i])
            i += 1
    return tuple(out)


def _check_column(table: str, name: str, col: dict, kind: str, length, nullable: bool, dialect: str) -> None:
    got_length = getattr(col["type"], "length", None) if kind == "string" else None
    if _kind(col["type"], dialect) != kind or got_length != length or bool(col["nullable"]) != nullable:
        raise _refuse(f"{table}.{name} differs")


def _check_job_tables(insp, dialect: str) -> None:
    for table, columns in JOB_COLUMNS.items():
        actual = {c["name"]: c for c in insp.get_columns(table)}
        if set(actual) != set(columns):
            raise _refuse(f"{table} columns differ")
        for name, (kind, length, nullable) in columns.items():
            _check_column(table, name, actual[name], kind, length, nullable, dialect)
        for name, must_be in DEFAULTED[table].items():
            default = actual[name].get("default")
            if default is None or (must_be is not None and must_be not in str(default).lower()):
                raise _refuse(f"{table}.{name} default differs")
        if insp.get_pk_constraint(table).get("constrained_columns") != PRIMARY_KEY[table]:
            raise _refuse(f"{table} primary key differs")
        unique = {u["name"]: list(u["column_names"]) for u in insp.get_unique_constraints(table)}
        if unique != UNIQUE[table]:
            raise _refuse(f"{table} unique constraints differ")
        reflected = {c["name"]: c.get("sqltext") for c in insp.get_check_constraints(table)}
        if set(reflected) != set(CHECKS[table]):
            raise _refuse(f"{table} check constraints differ")
        for name, expression in CHECKS[table].items():
            if _canonical_sql(reflected[name]) != _canonical_sql(expression):
                raise _refuse(f"{table} check {name} differs")
        plain_indexes = {i["name"]: list(i["column_names"]) for i in insp.get_indexes(table) if i["name"] not in unique}
        if plain_indexes != INDEXES[table]:
            raise _refuse(f"{table} indexes differ")
        foreign = [
            (
                list(fk["constrained_columns"]),
                fk["referred_table"],
                list(fk["referred_columns"]),
                ((fk.get("options") or {}).get("ondelete") or "NO ACTION").upper(),
            )
            for fk in insp.get_foreign_keys(table)
        ]
        if foreign != FOREIGN_KEYS[table]:
            raise _refuse(f"{table} foreign keys differ")


def _plan(insp) -> str:
    """Returns the one action this database needs, or raises before anything is changed."""
    dialect = insp.dialect.name
    tables = set(insp.get_table_names())
    if "resume_versions" not in tables:
        raise _refuse("resume_versions is missing")
    columns = {c["name"]: c for c in insp.get_columns("resume_versions")}
    if set(columns) - {"downloaded_at"} != RESUME_VERSION_COLUMNS:
        raise _refuse("resume_versions columns differ")
    present = [t for t in JOB_TABLES if t in tables]
    if present and len(present) != len(JOB_TABLES):
        raise _refuse("only one of the historical job tables exists")
    if present:
        _check_job_tables(insp, dialect)
    if "downloaded_at" in columns:
        _check_column("resume_versions", "downloaded_at", columns["downloaded_at"], "timestamptz", None, True, dialect)
        return "no change"
    if present:
        return "add downloaded_at"
    raise _refuse("neither canonical nor historical revision 0012")


def upgrade() -> None:
    if _plan(sa.inspect(op.get_bind())) == "add downloaded_at":
        op.add_column("resume_versions", sa.Column("downloaded_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    # Deliberately empty. The column may hold data, and reverting this revision must never destroy it.
    pass
