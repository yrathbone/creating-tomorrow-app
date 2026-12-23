"""Authorization tests for the self-hosted PostgreSQL test gate (C-52, #520). Offline: no database is contacted.

Two authorizations exist and never mix:
- founder-local (outside CI): CT_TEST_DISPOSABLE_CONFIRMED=yes from the founder's own environment.
- ephemeral runner (inside a GitHub-hosted CI run): CT_TEST_CI_EPHEMERAL=yes, set by the C-52 workflow for its own loopback container.
Every test clears the environment and points CT_TEST_POSTGRES_ENV_FILE at a missing file, so no local file is read and no secret is used.
"""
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


if __name__ == "__main__":
    unittest.main()
