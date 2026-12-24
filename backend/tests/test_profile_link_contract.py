"""The resume-header link rules (#564). The server's clean_profile_links must store each accepted case in
backend/tests/frontend/fixtures/profile_links_contract.json exactly, and refuse each refused case with its message.
The frontend confirmation reads the same file (backend/tests/frontend/profile_links_contract.test.js), so a change to
either side that is not matched on the other fails a test. Synthetic data only; no database.

Run from the backend folder:  python -m unittest discover -s tests -t .
"""
import json
import os
import unittest

from fastapi import HTTPException

from career.routes import LinkIn, clean_profile_links

FIXTURE = os.path.join(os.path.dirname(__file__), "frontend", "fixtures", "profile_links_contract.json")


def load_cases():
    with open(FIXTURE, encoding="utf-8") as f:
        return json.load(f)["cases"]


class ProfileLinkContract(unittest.TestCase):
    def test_the_server_stores_each_accepted_case_exactly(self):
        accepted = [case for case in load_cases() if "stored" in case]
        self.assertTrue(accepted, "the fixture has accepted cases")
        for case in accepted:
            with self.subTest(case=case["name"]):
                self.assertEqual(clean_profile_links([LinkIn(**row) for row in case["sent"]]), case["stored"])

    def test_the_server_refuses_each_refused_case_with_its_message(self):
        refused = [case for case in load_cases() if "refused" in case]
        self.assertTrue(refused, "the fixture has refused cases")
        for case in refused:
            with self.subTest(case=case["name"]):
                with self.assertRaises(HTTPException) as ctx:
                    clean_profile_links([LinkIn(**row) for row in case["sent"]])
                self.assertEqual(ctx.exception.status_code, 400)
                self.assertEqual(ctx.exception.detail, case["refused"])


if __name__ == "__main__":
    unittest.main()
