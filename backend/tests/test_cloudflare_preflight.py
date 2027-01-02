"""Offline Cloudflare readiness preflight (assignment #388, part 2). Synthetic fixtures only.

Covers: edge mode and configuration, Turnstile key pairing, the explicitly intended hostname allowlist, the ingress contract
for custom-domain and platform requests (both policies), missing and malformed inputs, and output privacy. Nothing here
opens a connection, calls Cloudflare or Turnstile, or touches a live host. RFC 2606 and RFC 5737 names and addresses only.
"""
import contextlib
import io
import os
import unittest
from unittest import mock

import abuse_guard
import cloudflare_preflight as pf

SECRET = "preflight-secret-synthetic-388"
STAGING_HOSTS = "staging.example.test,www.example.test"
TURNSTILE_SITE = "synthetic-site-key-388"
TURNSTILE_SECRET = "synthetic-turnstile-secret-388"
SENSITIVE_TOKENS = (
    SECRET, TURNSTILE_SITE, TURNSTILE_SECRET, "staging.example.test", "www.example.test",
    pf.VISITOR_ADDRESS, pf.PLATFORM_PEER[0], pf.FORGED_ADDRESS, pf.SYNTHETIC_RAY,
    "x-ct-edge", "cf-connecting-ip", "cf-ray", "x-turnstile-token",
)


def by_name(checks):
    return {c.name: c for c in checks}


def run(env):
    return by_name(pf.run_preflight(env))


GOOD_STRICT = {
    "CT_EDGE_SECRET": SECRET,
    "CT_EDGE_MODE": "strict",
    "TURNSTILE_SITE_KEY": TURNSTILE_SITE,
    "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET,
    "TURNSTILE_ALLOWED_HOSTNAMES": STAGING_HOSTS,
}
GOOD_SHADOW = {
    "CT_EDGE_SECRET": SECRET,
    "TURNSTILE_SITE_KEY": TURNSTILE_SITE,
    "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET,
    "TURNSTILE_ALLOWED_HOSTNAMES": STAGING_HOSTS,
}


class SettingsTests(unittest.TestCase):
    def test_a_good_strict_configuration_passes_every_check(self):
        checks = run(GOOD_STRICT)
        self.assertEqual(checks["settings.valid"].status, "pass")
        self.assertEqual(checks["turnstile.pairing"].status, "pass")
        self.assertEqual(checks["turnstile.hostnames"].status, "pass")
        for name in ("ingress.custom_verified", "ingress.custom_unverified", "ingress.platform_direct",
                     "ingress.forged_address_ignored", "ingress.direct_both_headers"):
            self.assertEqual(checks[name].status, "pass", name)
        self.assertFalse([c for c in checks.values() if c.status == "fail"])

    def test_strict_without_a_secret_is_refused_and_names_the_settings(self):
        checks = run({"CT_EDGE_MODE": "strict"})
        self.assertEqual(checks["settings.valid"].status, "fail")
        self.assertIn("CT_EDGE_MODE", checks["settings.valid"].message)
        self.assertIn("CT_EDGE_SECRET", checks["settings.valid"].message)

    def test_a_mode_typo_is_refused(self):
        checks = run({"CT_EDGE_MODE": "strcit"})
        self.assertEqual(checks["settings.valid"].status, "fail")
        self.assertIn("CT_EDGE_MODE", checks["settings.valid"].message)

    def test_a_secret_with_spaces_is_refused_and_the_value_is_not_printed(self):
        bad = "has space " + SECRET
        checks = run({"CT_EDGE_SECRET": bad})
        self.assertEqual(checks["settings.valid"].status, "fail")
        self.assertNotIn(SECRET, checks["settings.valid"].message)

    def test_each_malformed_rate_setting_is_refused_by_name(self):
        for name in ("RATE_LIMIT_USER_GLOBAL", "RATE_LIMIT_USER", "RATE_LIMIT_PUBLIC_IP", "RATE_LIMIT_PUBLIC_GLOBAL",
                     "RATE_LIMIT_UNVERIFIED_EDGE"):
            with self.subTest(setting=name):
                checks = run({name: "10/0"})
                self.assertEqual(checks["settings.valid"].status, "fail")
                self.assertIn(name, checks["settings.valid"].message)
                self.assertNotIn("10/0", checks["settings.valid"].message)

    def test_a_valid_aggregate_ceiling_is_accepted(self):
        self.assertEqual(run({"RATE_LIMIT_USER_GLOBAL": "50/60,400/86400"})["settings.valid"].status, "pass")

    def test_no_settings_at_all_is_valid_and_shows_the_intentional_defaults(self):
        checks = run({})
        self.assertEqual(checks["settings.valid"].status, "pass")
        self.assertEqual(checks["turnstile.pairing"].status, "warn")  # off, as the default
        self.assertEqual(checks["ingress.direct_both_headers"].status, "warn")  # shadow weakness, reported not hidden


class TurnstileTests(unittest.TestCase):
    def test_only_one_key_is_a_pairing_failure(self):
        self.assertEqual(run({"TURNSTILE_SITE_KEY": TURNSTILE_SITE})["turnstile.pairing"].status, "fail")
        self.assertEqual(run({"TURNSTILE_SECRET_KEY": TURNSTILE_SECRET})["turnstile.pairing"].status, "fail")

    def test_blank_keys_count_as_not_set(self):
        self.assertEqual(run({"TURNSTILE_SITE_KEY": "  ", "TURNSTILE_SECRET_KEY": ""})["turnstile.pairing"].status, "warn")

    def test_both_keys_set_is_a_pass_and_never_shows_the_values(self):
        check = run({"TURNSTILE_SITE_KEY": TURNSTILE_SITE, "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET})["turnstile.pairing"]
        self.assertEqual(check.status, "pass")
        self.assertNotIn(TURNSTILE_SECRET, check.message)

    def test_an_implicit_hostname_list_is_a_warning_until_it_is_set_explicitly(self):
        checks = run({"TURNSTILE_SITE_KEY": TURNSTILE_SITE, "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET})
        self.assertEqual(checks["turnstile.hostnames"].status, "warn")

    def test_an_empty_allowlist_fails_because_every_token_would_be_refused(self):
        checks = run({"TURNSTILE_SITE_KEY": TURNSTILE_SITE, "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET,
                      "TURNSTILE_ALLOWED_HOSTNAMES": " , "})
        self.assertEqual(checks["turnstile.hostnames"].status, "fail")

    def test_malformed_hostnames_fail_and_are_counted_not_named(self):
        raw = "staging.example.test,https://bad.example.test/path,*.example.test"
        checks = run({"TURNSTILE_SITE_KEY": TURNSTILE_SITE, "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET,
                      "TURNSTILE_ALLOWED_HOSTNAMES": raw})
        self.assertEqual(checks["turnstile.hostnames"].status, "fail")
        self.assertIn("2 of 3", checks["turnstile.hostnames"].message)
        self.assertNotIn("bad.example.test", checks["turnstile.hostnames"].message)

    def test_explicit_hostnames_are_counted_not_named(self):
        checks = run({"TURNSTILE_SITE_KEY": TURNSTILE_SITE, "TURNSTILE_SECRET_KEY": TURNSTILE_SECRET,
                      "TURNSTILE_ALLOWED_HOSTNAMES": STAGING_HOSTS})
        self.assertEqual(checks["turnstile.hostnames"].status, "pass")
        self.assertIn("2 explicit hostname(s)", checks["turnstile.hostnames"].message)
        self.assertNotIn("staging.example.test", checks["turnstile.hostnames"].message)


class IngressContractTests(unittest.TestCase):
    def test_strict_custom_domain_without_a_valid_edge_header_shares_the_unverified_allowance(self):
        checks = run(GOOD_STRICT)
        self.assertEqual(checks["ingress.custom_unverified"].status, "pass")
        self.assertIn("strict", checks["ingress.custom_unverified"].message)

    def test_shadow_custom_domain_without_a_valid_edge_header_keeps_the_visitor_address(self):
        checks = run(GOOD_SHADOW)
        self.assertEqual(checks["ingress.custom_unverified"].status, "pass")
        self.assertEqual(checks["ingress.platform_direct"].status, "pass")

    def test_platform_requests_are_keyed_by_the_socket_peer_in_shadow_and_unverified_in_strict(self):
        self.assertEqual(run(GOOD_SHADOW)["ingress.platform_direct"].status, "pass")
        self.assertEqual(run(GOOD_STRICT)["ingress.platform_direct"].status, "pass")

    def test_a_forged_address_header_without_the_ray_header_is_ignored(self):
        self.assertEqual(run(GOOD_SHADOW)["ingress.forged_address_ignored"].status, "pass")
        self.assertEqual(run({})["ingress.forged_address_ignored"].status, "pass")

    def test_shadow_mode_direct_requests_with_both_headers_are_reported_as_a_known_weakness(self):
        check = run(GOOD_SHADOW)["ingress.direct_both_headers"]
        self.assertEqual(check.status, "warn")
        self.assertIn("shadow", check.message)

    def test_strict_mode_direct_requests_with_both_headers_are_unverified(self):
        self.assertEqual(run(GOOD_STRICT)["ingress.direct_both_headers"].status, "pass")

    def test_the_contract_runs_on_the_middlewares_own_key_function(self):
        with mock.patch.object(abuse_guard, "client_key", wraps=abuse_guard.client_key) as spy:
            pf.run_preflight(GOOD_STRICT)
        self.assertGreaterEqual(spy.call_count, 5)


class SafetyTests(unittest.TestCase):
    def test_output_never_contains_a_secret_hostname_header_address_or_identifier(self):
        for env in (GOOD_STRICT, GOOD_SHADOW, {"CT_EDGE_SECRET": "x y " + SECRET,
                                                "TURNSTILE_SITE_KEY": TURNSTILE_SITE,
                                                "TURNSTILE_ALLOWED_HOSTNAMES": "https://www.example.test/x,*.example.test"}):
            buffer = io.StringIO()
            with contextlib.redirect_stdout(buffer):
                pf.main(env)
            text = buffer.getvalue().lower()
            for token in SENSITIVE_TOKENS:
                self.assertNotIn(token.lower(), text, "output leaked a restricted value")

    def test_the_process_environment_and_the_live_counts_are_unchanged(self):
        before_env = dict(os.environ)
        abuse_guard.EDGE_COUNTS.reset()
        abuse_guard.EDGE_COUNTS.add("verified")
        before_counts = abuse_guard.EDGE_COUNTS.snapshot()
        pf.run_preflight(GOOD_STRICT)
        self.assertEqual(dict(os.environ), before_env)
        self.assertEqual(abuse_guard.EDGE_COUNTS.snapshot(), before_counts)
        abuse_guard.EDGE_COUNTS.reset()

    def test_the_run_is_offline_and_opens_no_connection(self):
        import socket
        with mock.patch.object(socket.socket, "connect", side_effect=AssertionError("no network in preflight")):
            with mock.patch("urllib.request.urlopen", side_effect=AssertionError("no network in preflight")):
                pf.run_preflight(GOOD_STRICT)


class ExitStatusTests(unittest.TestCase):
    def test_a_good_configuration_exits_zero_and_a_failing_one_exits_one(self):
        with contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(pf.main(GOOD_STRICT), 0)
            self.assertEqual(pf.main({"CT_EDGE_MODE": "strict"}), 1)

    def test_the_summary_line_is_printed(self):
        buffer = io.StringIO()
        with contextlib.redirect_stdout(buffer):
            pf.main(GOOD_SHADOW)
        self.assertIn("Result:", buffer.getvalue())
        self.assertIn("Offline only", buffer.getvalue())


class HostnameShapeTests(unittest.TestCase):
    def test_plain_hostnames_match_and_decorated_ones_do_not(self):
        for good in ("staging.example.test", "a.b.example.test", "www.example.test"):
            self.assertIsNotNone(pf._HOSTNAME.fullmatch(good), good)
        for bad in ("example", "*.example.test", "https://example.test", "exa mple.test", "example.test/path", "-x.example.test"):
            self.assertIsNone(pf._HOSTNAME.fullmatch(bad), bad)


if __name__ == "__main__":
    unittest.main()
