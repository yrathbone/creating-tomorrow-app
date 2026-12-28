"""What an old, still-valid sign-in token can do AFTER "Delete my data and account" has erased the person (#514, corrected by #635).

Before #635 this file recorded the defect: such a token silently re-created an empty account row, and consent with it started a
new profile. The expectations below are now the corrected behavior. They were changed on purpose under the founder-approved #635
correction, and the full rules and their red/green tests are in tests/test_erasure_lifecycle_635.py.

Fictional signed test tokens and the disposable in-memory SQLite database from OwnershipTestCase only. No real account, no real
data, no network. When a founder decision changes the sign-in or retention rule again, update these expectations on purpose.
Run from backend/:  python -m unittest tests.test_delete_account_old_token_characterization
"""
import unittest

from models import CareerProfile, Experience, User
from tests.test_ownership import OwnershipTestCase, SUB_A, SUB_B

NEW_ROLE = {"title": "Role A after erase", "organization": "Org A after erase"}


class OldTokenAfterErase(OwnershipTestCase):
    def erase_a(self):
        self.build_world()
        res = self.call("POST", "/account/delete", self.a, json={"confirm": "DELETE"})
        self.assertEqual(res.status_code, 200)
        with self.Session() as s:
            self.assertEqual(s.query(User).filter(User.cognito_sub == SUB_A).count(), 0, "the erase removed the User row")
            self.assertEqual(s.query(Experience).filter(Experience.title == "Role A").count(), 0, "the erase removed A's old role")

    def user_rows(self):
        with self.Session() as s:
            return s.query(User).filter(User.cognito_sub == SUB_A).count()

    def test_a_read_with_the_old_token_is_refused_and_does_not_re_create_the_account_row(self):
        self.erase_a()
        with self.Session() as s:
            profiles_before = s.query(CareerProfile).count()
        res = self.call("GET", "/experiences", self.a)
        self.assertEqual(res.status_code, 401, "a sign-in from before the erase is no longer accepted (#635)")
        self.assertEqual(self.user_rows(), 0, "the refused read creates no User row")
        with self.Session() as s:
            self.assertEqual(s.query(CareerProfile).count(), profiles_before, "a refused read creates no Career Profile")

    def test_a_write_with_the_old_token_is_refused_and_stores_nothing(self):
        self.erase_a()
        res = self.call("POST", "/experiences", self.a, json=NEW_ROLE)
        self.assertEqual(res.status_code, 401)
        with self.Session() as s:
            self.assertEqual(s.query(Experience).filter(Experience.title == NEW_ROLE["title"]).count(), 0)
        self.assertEqual(self.user_rows(), 0)

    def test_consent_with_the_old_token_is_refused_and_creates_no_profile(self):
        self.erase_a()
        self.assertEqual(self.call("POST", "/consent", self.a).status_code, 401)
        self.assertEqual(self.user_rows(), 0)
        with self.Session() as s:
            self.assertEqual(s.query(CareerProfile).join(User).filter(User.cognito_sub == SUB_A).count(), 0)

    def test_the_other_person_is_untouched_by_the_old_token_path(self):
        self.erase_a()
        self.assertEqual(self.call("GET", "/experiences", self.a).status_code, 401)
        self.assertEqual(len(self.call("GET", "/experiences", self.b).json()), 1)
        self.assertEqual(self.call("GET", "/experiences", self.b).json()[0]["title"], "Role B")
        with self.Session() as s:
            self.assertEqual(s.query(User).filter(User.cognito_sub == SUB_B).count(), 1)


if __name__ == "__main__":
    unittest.main()
