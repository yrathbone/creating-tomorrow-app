"""Authorization tests for the self-hosted PostgreSQL test gate (C-52, #520). Offline: no database is contacted.

Two authorizations exist and never mix:
- founder-local (outside CI): CT_TEST_DISPOSABLE_CONFIRMED=yes from the founder's own environment.
- ephemeral runner (inside a GitHub-hosted CI run): CT_TEST_CI_EPHEMERAL=yes, set by the C-52 workflow for its own loopback container.
Every test clears the environment and points CT_TEST_POSTGRES_ENV_FILE at a missing file, so no local file is read and no secret is used.
"""
import contextlib
import os
import pathlib
import sys
import tempfile
import unittest
from unittest import mock

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, os.path.join(BACKEND, "tests", "harness"))
import pg_test_config as cfgmod  # noqa: E402

LOOPBACK = "localhost"
CI_ENV = {"GITHUB_ACTIONS": "true", "RUNNER_ENVIRONMENT": "github-hosted"}
CI_GOOD = {
    "CT_TEST_HOST_MODE": "selfhosted",
    "CT_TEST_SELFHOSTED_HOST": LOOPBACK,
    "CT_TEST_POSTGRES_DB": "ct_c52_test",
    "CT_TEST_POSTGRES_URL": f"postgresql+psycopg://ct_test:synthetic-only@{LOOPBACK}:5432/ct_c52_test?sslmode=require",
    "CT_TEST_CI_EPHEMERAL": "yes",
    "CT_TEST_PG_MAJOR": "18",
}
LOCAL_GOOD = {
    "CT_TEST_HOST_MODE": "selfhosted",
    "CT_TEST_SELFHOSTED_HOST": "ct-c52-test.internal.example",
    "CT_TEST_POSTGRES_DB": "ct_c52_test",
    "CT_TEST_POSTGRES_URL": "postgresql://ct_c52_runner:synthetic-only@ct-c52-test.internal.example:5432/ct_c52_test?sslmode=require",
    "CT_TEST_DISPOSABLE_CONFIRMED": "yes",
    "CT_TEST_PG_MAJOR": "16",
}


def _load(env, drop=()):
    env = dict(env)
    for k in drop:
        env.pop(k, None)
    missing_file = str(pathlib.Path(tempfile.gettempdir()) / "c52-authorization-test-does-not-exist.env")
    with mock.patch.dict(os.environ, dict(env, CT_TEST_POSTGRES_ENV_FILE=missing_file), clear=True):
        return cfgmod.load()


class CiEphemeralAuthorization(unittest.TestCase):
    def test_accepted_on_a_github_hosted_runner_with_the_loopback_test_database(self):
        cfg = _load(dict(CI_GOOD, **CI_ENV))
        self.assertEqual(cfg["authorization"], "ci-ephemeral")
        self.assertEqual(cfg["endpoint"], LOOPBACK)
        self.assertEqual(cfg["major"], 18)

    def test_refused_without_the_runner_authorization_even_with_everything_else_set(self):
        env = dict(CI_GOOD, **CI_ENV)
        with self.assertRaises(cfgmod.ConfigError):
            _load(env, drop=("CT_TEST_CI_EPHEMERAL",))

    def test_refused_when_the_founder_confirmation_is_used_inside_ci(self):
        env = dict(CI_GOOD, **CI_ENV, CT_TEST_DISPOSABLE_CONFIRMED="yes")
        with self.assertRaises(cfgmod.ConfigError) as ctx:
            _load(env)
        self.assertIn("founder confirmation is not accepted in CI", str(ctx.exception))

    def test_refused_on_a_self_hosted_runner(self):
        env = dict(CI_GOOD, GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="self-hosted")
        with self.assertRaises(cfgmod.ConfigError):
            _load(env)

    def test_refused_when_the_runner_environment_is_not_declared(self):
        env = dict(CI_GOOD, GITHUB_ACTIONS="true")
        with self.assertRaises(cfgmod.ConfigError):
            _load(env)

    def test_refused_for_a_non_loopback_host_even_if_it_is_the_configured_host(self):
        host = "ct-c52-test.internal.example"
        env = dict(CI_GOOD, **CI_ENV, CT_TEST_SELFHOSTED_HOST=host,
                   CT_TEST_POSTGRES_URL=f"postgresql+psycopg://ct_test:synthetic-only@{host}:5432/ct_c52_test?sslmode=require")
        with self.assertRaises(cfgmod.ConfigError) as ctx:
            _load(env)
        self.assertIn("only a loopback", str(ctx.exception))

    def test_refused_for_a_production_looking_database_or_host_inside_ci(self):
        env = dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_DB="ct_c52_production",
                   CT_TEST_POSTGRES_URL=f"postgresql+psycopg://ct_test:synthetic-only@{LOOPBACK}:5432/ct_c52_production?sslmode=require")
        with self.assertRaises(cfgmod.ConfigError):
            _load(env)

    def test_refused_without_tls_inside_ci(self):
        env = dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=f"postgresql+psycopg://ct_test:synthetic-only@{LOOPBACK}:5432/ct_c52_test")
        with self.assertRaises(cfgmod.ConfigError):
            _load(env)


class LocalFounderAuthorization(unittest.TestCase):
    def test_accepted_with_the_founder_confirmation_outside_ci(self):
        cfg = _load(LOCAL_GOOD)
        self.assertEqual(cfg["authorization"], "founder-local")

    def test_refused_without_the_founder_confirmation_outside_ci(self):
        with self.assertRaises(cfgmod.ConfigError):
            _load(LOCAL_GOOD, drop=("CT_TEST_DISPOSABLE_CONFIRMED",))

    def test_refused_when_the_runner_authorization_is_set_outside_ci(self):
        env = dict(LOCAL_GOOD, CT_TEST_CI_EPHEMERAL="yes")
        with self.assertRaises(cfgmod.ConfigError) as ctx:
            _load(env)
        self.assertIn("valid only inside a GitHub-hosted CI run", str(ctx.exception))

    def test_refused_when_only_the_github_actions_flag_is_set_and_no_runner_authorization(self):
        env = dict(LOCAL_GOOD, GITHUB_ACTIONS="true", RUNNER_ENVIRONMENT="github-hosted")
        with self.assertRaises(cfgmod.ConfigError):
            _load(env)


CI_URL = f"postgresql+psycopg://ct_test:synthetic-only@{LOOPBACK}:5432/ct_c52_test?sslmode=require"
LOCAL_URL = LOCAL_GOOD["CT_TEST_POSTGRES_URL"]
# Values that must never appear in a refusal message (URL secrets and the override targets used below).
LEAKS = ("synthetic-only", "not-loopback", "192.0.2.10", "unapproved_db", "ct-c52-test.internal.example")


def _no_connect(*_args, **_kwargs):
    raise AssertionError("a network or driver connection was attempted during the offline check")


@contextlib.contextmanager
def _offline():
    """Every socket, driver and engine connection entry point fails, so any attempt to connect fails the test."""
    with contextlib.ExitStack() as stack:
        for target in ("socket.socket.connect", "socket.getaddrinfo", "psycopg.connect",
                       "psycopg.Connection.connect", "sqlalchemy.engine.base.Engine.connect"):
            stack.enter_context(mock.patch(target, side_effect=_no_connect))
        yield


def _load_offline(env, drop=()):
    with _offline():
        return _load(env, drop=drop)


def _load_file(text):
    with tempfile.TemporaryDirectory() as folder:
        path = pathlib.Path(folder) / "c52-test.env"
        path.write_text(text, encoding="utf-8")
        with _offline(), mock.patch.dict(os.environ, {"CT_TEST_POSTGRES_ENV_FILE": str(path)}, clear=True):
            return cfgmod.load()


class OfflineTargetOverrides(unittest.TestCase):
    """Each case changed the effective connection target before the fix (#521). All must be refused, with no connection attempt and no secret or override value in the message."""

    def assertRefused(self, env, drop=()):
        with self.assertRaises(cfgmod.ConfigError) as ctx:
            _load_offline(env, drop=drop)
        message = str(ctx.exception)
        for leak in LEAKS:
            self.assertNotIn(leak, message)
        return message

    def test_host_override_in_the_query_is_refused_in_ci(self):
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&host=not-loopback.example.invalid"))

    def test_host_override_in_the_query_is_refused_locally(self):
        self.assertRefused(dict(LOCAL_GOOD, CT_TEST_POSTGRES_URL=LOCAL_URL + "&host=not-loopback.example.invalid"))

    def test_hostaddr_override_is_refused_in_ci_and_locally(self):
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&hostaddr=192.0.2.10"))
        self.assertRefused(dict(LOCAL_GOOD, CT_TEST_POSTGRES_URL=LOCAL_URL + "&hostaddr=192.0.2.10"))

    def test_database_override_in_the_query_is_refused_in_ci_and_locally(self):
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&dbname=unapproved_db"))
        self.assertRefused(dict(LOCAL_GOOD, CT_TEST_POSTGRES_URL=LOCAL_URL + "&dbname=unapproved_db"))

    def test_duplicate_sslmode_is_refused_in_ci_and_locally(self):
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&sslmode=disable"))
        self.assertRefused(dict(LOCAL_GOOD, CT_TEST_POSTGRES_URL=LOCAL_URL + "&sslmode=disable"))

    def test_duplicate_host_with_a_second_target_is_refused(self):
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&host=localhost&host=not-loopback.example.invalid"))

    def test_any_other_query_option_is_refused(self):
        for option in ("service=ct-c52-other", "passfile=/tmp/x", "options=-c%20x%3Dy", "connect_timeout=5"):
            with self.subTest(option=option.split("=")[0]):
                self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&" + option))

    def test_encoded_and_fragment_tricks_are_refused(self):
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "%26host%3Dnot-loopback.example.invalid"))
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "#host=not-loopback.example.invalid"))
        self.assertRefused(dict(CI_GOOD, **CI_ENV, CT_TEST_POSTGRES_URL=CI_URL + "&%68ost=not-loopback.example.invalid"))

    def test_libpq_target_variables_in_the_environment_are_refused(self):
        for name in cfgmod.AMBIENT_TARGET_VARS:
            with self.subTest(variable=name):
                message = self.assertRefused(dict(CI_GOOD, **CI_ENV, **{name: "192.0.2.10"}))
                self.assertIn(name, message)
                message = self.assertRefused(dict(LOCAL_GOOD, **{name: "not-loopback.example.invalid"}))
                self.assertIn(name, message)

    def test_conflicting_duplicate_lines_in_the_local_file_are_refused(self):
        lines = (
            "CT_TEST_HOST_MODE=selfhosted\nCT_TEST_SELFHOSTED_HOST=ct-c52-test.internal.example\n"
            "CT_TEST_POSTGRES_DB=ct_c52_test\nCT_TEST_DISPOSABLE_CONFIRMED=yes\nCT_TEST_PG_MAJOR=16\n"
        )
        with self.assertRaises(cfgmod.ConfigError) as ctx:
            _load_file(lines + f"CT_TEST_POSTGRES_URL={LOCAL_URL}\nCT_TEST_POSTGRES_URL={LOCAL_URL}&host=not-loopback.example.invalid\n")
        self.assertIn("conflicting values", str(ctx.exception))
        for leak in LEAKS:
            self.assertNotIn(leak, str(ctx.exception))

    def test_identical_duplicate_lines_in_the_local_file_are_accepted(self):
        lines = (
            "CT_TEST_HOST_MODE=selfhosted\nCT_TEST_SELFHOSTED_HOST=ct-c52-test.internal.example\n"
            "CT_TEST_POSTGRES_DB=ct_c52_test\nCT_TEST_DISPOSABLE_CONFIRMED=yes\nCT_TEST_PG_MAJOR=16\n"
        )
        cfg = _load_file(lines + f"CT_TEST_POSTGRES_URL={LOCAL_URL}\nCT_TEST_POSTGRES_URL={LOCAL_URL}\n")
        self.assertEqual(cfg["effective"]["host"], "ct-c52-test.internal.example")


class EffectiveTargetIsResolvedOffline(unittest.TestCase):
    def test_intended_ci_target_is_resolved_without_a_connection(self):
        with _offline():
            cfg = _load(dict(CI_GOOD, **CI_ENV))
            target = cfgmod.effective_target(CI_URL)
        self.assertEqual(cfg["effective"], {"host": LOOPBACK, "dbname": "ct_c52_test", "sslmode": "require"})
        self.assertEqual(target["host"], LOOPBACK)
        self.assertEqual(target["hostaddr"], "")
        self.assertEqual(target["dbname"], "ct_c52_test")

    def test_intended_local_target_is_resolved_without_a_connection(self):
        with _offline():
            cfg = _load(LOCAL_GOOD)
        self.assertEqual(cfg["effective"], {"host": "ct-c52-test.internal.example", "dbname": "ct_c52_test", "sslmode": "require"})

    def test_the_driver_view_shows_the_override_that_load_refuses(self):
        # Shows the mechanism directly: without the check, these query options would win over the URL's own host.
        with _offline():
            target = cfgmod.effective_target(CI_URL + "&host=not-loopback.example.invalid")
        self.assertEqual(target["host"], "not-loopback.example.invalid")
        with _offline():
            target = cfgmod.effective_target(CI_URL + "&hostaddr=192.0.2.10")
        self.assertEqual(target["hostaddr"], "192.0.2.10")


class LiveConnectionRules(unittest.TestCase):
    """What verify() checks about the connection that was made (#522). Offline: the rules take plain values, no socket is opened."""

    def _problems(self, **kw):
        values = dict(expected_host=LOOPBACK, authorization="ci-ephemeral", connected_host=LOOPBACK, connected_address="127.0.0.1")
        values.update(kw)
        return cfgmod.live_connection_problems(**values)

    def test_ci_connection_through_the_configured_host_on_loopback_is_accepted(self):
        self.assertEqual(self._problems(), [])
        self.assertEqual(self._problems(connected_address="::1"), [])

    def test_ci_connection_to_a_non_loopback_address_is_refused(self):
        self.assertTrue(self._problems(connected_address="10.20.30.40"))
        self.assertTrue(self._problems(connected_address="172.17.0.2"))

    def test_ci_connection_with_no_tcp_address_is_refused(self):
        self.assertTrue(self._problems(connected_address=""))

    def test_connection_through_another_host_name_is_refused_in_ci_and_locally(self):
        self.assertTrue(self._problems(connected_host="other.example.invalid"))
        self.assertTrue(self._problems(authorization="founder-local", connected_host="other.example.invalid",
                                       expected_host="ct-c52-test.internal.example", connected_address="10.0.0.5"))

    def test_host_name_comparison_ignores_case_but_not_suffixes(self):
        self.assertEqual(self._problems(connected_host="LOCALHOST"), [])
        self.assertTrue(self._problems(connected_host="localhost.example.invalid"))

    def test_founder_local_connection_is_accepted_at_any_address_once_the_host_name_matches(self):
        values = dict(expected_host="ct-c52-test.internal.example", authorization="founder-local",
                      connected_host="ct-c52-test.internal.example", connected_address="10.0.0.5")
        self.assertEqual(cfgmod.live_connection_problems(**values), [])

    def test_founder_local_connection_with_no_tcp_address_is_refused(self):
        values = dict(expected_host="ct-c52-test.internal.example", authorization="founder-local",
                      connected_host="ct-c52-test.internal.example", connected_address="")
        self.assertTrue(cfgmod.live_connection_problems(**values))

    def test_refusal_messages_do_not_repeat_the_addresses_or_host_names(self):
        problems = self._problems(connected_host="secret-host.example.invalid", connected_address="10.20.30.40")
        joined = " | ".join(problems)
        self.assertNotIn("secret-host", joined)
        self.assertNotIn("10.20.30.40", joined)


if __name__ == "__main__":
    unittest.main()
