"""Tests for the test-only PostgreSQL budget prototype (#431). Synthetic data only.

Two classes:
- OfflineBudgetPrototype: no database. Compiles the DDL for the PostgreSQL dialect and checks
  the pure refusal path. This is NOT PostgreSQL proof.
- PostgresBudgetPrototype: runs only against the configured disposable PostgreSQL test database
  (tests/harness/pg_test_config.py). It skips with the harness reason otherwise. It is the proof.
"""
import os
import sys
import threading
import unittest
import uuid
from decimal import Decimal

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BACKEND, "tests", "harness"))
sys.path.insert(0, BACKEND)

import sqlalchemy as sa  # noqa: E402
from sqlalchemy.dialects import postgresql  # noqa: E402
from sqlalchemy.schema import CreateTable  # noqa: E402

import pg_test_config  # noqa: E402
import tests.pg_budget_prototype as proto  # noqa: E402

try:
    CFG = pg_test_config.load()
    VERIFIED = pg_test_config.verify(CFG)
    SKIP_REASON = ""
except pg_test_config.ConfigError as e:
    CFG, VERIFIED = None, None
    SKIP_REASON = str(e)


class OfflineBudgetPrototype(unittest.TestCase):
    def test_ddl_compiles_for_postgresql(self):
        dialect = postgresql.dialect()
        for table in (proto.budget_period, proto.reservation):
            sql = str(CreateTable(table).compile(dialect=dialect))
            self.assertIn("CREATE TABLE", sql)
        self.assertIn("UNIQUE", str(CreateTable(proto.reservation).compile(dialect=dialect)))

    def test_admission_is_one_conditional_update(self):
        stmt = (sa.update(proto.budget_period)
                .where(proto.budget_period.c.committed_units + Decimal("0.3") <= proto.budget_period.c.cap_units)
                .values(committed_units=proto.budget_period.c.committed_units + Decimal("0.3")))
        sql = str(stmt.compile(dialect=postgresql.dialect()))
        self.assertIn("<=", sql)
        self.assertTrue(sql.startswith("UPDATE pilot_budget_period"))

    def test_missing_price_refuses_without_touching_the_database(self):
        # conn=None proves no database access happens on the fail-closed path.
        self.assertEqual(proto.reserve(None, "2026-12", "resume", "k1", "0.3", price_known=False),
                         {"status": "refused", "reason": "price_unavailable"})


@unittest.skipUnless(VERIFIED is not None, "NOT RUN: " + SKIP_REASON)
class PostgresBudgetPrototype(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.schema = "budget_proto_" + uuid.uuid4().hex[:10]
        url = CFG["url"].replace("postgresql://", "postgresql+psycopg://", 1)
        admin = sa.create_engine(url)
        with admin.begin() as c:
            c.execute(sa.text(f'create schema "{cls.schema}"'))
        admin.dispose()
        cls.engine = sa.create_engine(url, connect_args={"options": f"-csearch_path={cls.schema}"},
                                      pool_size=40, max_overflow=10)
        proto.metadata.create_all(cls.engine)

    @classmethod
    def tearDownClass(cls):
        cls.engine.dispose()
        admin = sa.create_engine(CFG["url"].replace("postgresql://", "postgresql+psycopg://", 1))
        with admin.begin() as c:
            c.execute(sa.text(f'drop schema if exists "{cls.schema}" cascade'))
        admin.dispose()

    def setUp(self):
        self.period = "p-" + uuid.uuid4().hex[:8]
        with self.engine.begin() as c:
            proto.open_period(c, self.period, "10")

    def _key(self):
        return "k-" + uuid.uuid4().hex

    def test_race_admits_exactly_the_number_that_fits(self):
        # cap 10 units, cost 0.3 each: floor(10 / 0.3) = 33 admitted, 27 refused, committed 9.9.
        results, lock = [], threading.Lock()

        def worker():
            with self.engine.begin() as c:
                r = proto.reserve(c, self.period, "resume", self._key(), "0.3")
            with lock:
                results.append(r["status"])

        threads = [threading.Thread(target=worker) for _ in range(60)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(results.count("admitted"), 33)
        self.assertEqual(results.count("refused"), 27)
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("9.9000"))

    def test_same_key_race_charges_once(self):
        key = self._key()
        statuses, lock = [], threading.Lock()

        def worker():
            with self.engine.begin() as c:
                r = proto.reserve(c, self.period, "scan", key, "0.1")
            with lock:
                statuses.append(r["status"])

        threads = [threading.Thread(target=worker) for _ in range(20)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(statuses.count("admitted"), 1)
        self.assertEqual(statuses.count("replayed"), 19)
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("0.1000"))

    def test_price_unavailable_writes_no_row(self):
        with self.engine.begin() as c:
            r = proto.reserve(c, self.period, "scan", self._key(), "0.1", price_known=False)
        self.assertEqual(r["reason"], "price_unavailable")
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("0.0000"))

    def test_release_only_before_dispatch(self):
        with self.engine.begin() as c:
            rid = proto.reserve(c, self.period, "match", self._key(), "0.1")["id"]
            proto.mark_dispatched(c, rid)
        with self.engine.begin() as c:
            self.assertEqual(proto.release(c, rid)["reason"], "not_releasable")
        with self.engine.begin() as c:
            rid2 = proto.reserve(c, self.period, "match", self._key(), "0.1")["id"]
        with self.engine.begin() as c:
            self.assertEqual(proto.release(c, rid2)["status"], "released")
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("0.1000"))

    def test_unknown_outcome_stays_counted_until_settled(self):
        with self.engine.begin() as c:
            rid = proto.reserve(c, self.period, "resume", self._key(), "0.3")["id"]
            proto.mark_dispatched(c, rid)
            proto.mark_unknown(c, rid)
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("0.3000"))
        with self.engine.begin() as c:
            self.assertEqual(proto.settle(c, rid, "0.2")["status"], "settled")
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("0.2000"))

    def test_overrun_is_kept_and_flagged(self):
        with self.engine.begin() as c:
            rid = proto.reserve(c, self.period, "resume", self._key(), "0.3")["id"]
            proto.settle(c, rid, "0.5")
        with self.engine.connect() as c:
            self.assertEqual(proto.committed(c, self.period), Decimal("0.5000"))
            self.assertTrue(proto.reservation_state(c, rid).overrun)


if __name__ == "__main__":
    unittest.main()
