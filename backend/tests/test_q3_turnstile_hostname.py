"""Q3 (review only): a Turnstile success with no hostname is refused.
The Cloudflare siteverify call is replaced by a stub; nothing is sent anywhere."""
import json
import os
import unittest
from unittest import mock

import turnstile


class TurnstileHostname(unittest.TestCase):
    def verify_with(self, payload):
        class R:
            def read(self_inner): return json.dumps(payload).encode()
            def __enter__(self_inner): return self_inner
            def __exit__(self_inner, *a): return False
        with mock.patch.dict(os.environ, {"TURNSTILE_SECRET_KEY": "synthetic", "TURNSTILE_SITE_KEY": "synthetic"}), \
                mock.patch.object(turnstile.urllib.request, "urlopen", lambda *a, **k: R()):
            return turnstile.verify("a-token")

    def test_a_success_without_a_hostname_is_refused(self):
        self.assertEqual(self.verify_with({"success": True}), (False, "invalid"))
        self.assertEqual(self.verify_with({"success": True, "hostname": ""}), (False, "invalid"))

    def test_another_websites_hostname_is_still_refused(self):
        self.assertEqual(self.verify_with({"success": True, "hostname": "example.org"}), (False, "invalid"))

    def test_our_hostname_still_passes(self):
        self.assertEqual(self.verify_with({"success": True, "hostname": "creatingtomorrow.net"}), (True, "ok"))


if __name__ == "__main__":
    unittest.main()
