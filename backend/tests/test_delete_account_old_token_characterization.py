"""Characterization (#514): what an old, still-valid sign-in token can do AFTER "Delete my data and account" has erased the person.

This file records CURRENT behavior, so a founder review can see it in code. It does not endorse that behavior and it changes no policy.
Fictional signed test tokens and the disposable in-memory SQLite database from OwnershipTestCase only. No real account, no real data, no network.
When a founder decision changes the identity or retention rule (tombstone, token revocation, or a different erase), update these expectations on purpose.
Run from backend/:  python -m unittest tests.test_delete_account_old_token_characterization
"""
import unittest

from models import CareerProfile, Experience, User
from tests.test_ownership import OwnershipTestCase, SUB_A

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

    def test_a_read_with_the_old_token_re_creates_an_empty_user_row_for_the_same_subject(self):
        self.erase_a()
        with self.Session() as s:
            profiles_before = s.query(CareerProfile).count()
        res = self.call("GET", "/experiences", self.a)
        self.assertEqual(res.status_code, 404, "no Career Profile yet, so the read finds nothing")
        # CURRENT: the valid JWT dependency creates the User row when the subject is absent (backend/auth/dependencies.py).
        self.assertEqual(self.user_rows(), 1)
        with self.Session() as s:
            self.assertEqual(s.query(CareerProfile).count(), profiles_before, "a read creates no Career Profile")

    def test_a_write_with_the_old_token_before_consent_is_refused_and_stores_nothing(self):
        self.erase_a()
        res = self.call("POST", "/experiences", self.a, json=NEW_ROLE)
        self.assertEqual(res.status_code, 404, "a save needs a Career Profile, which needs consent first")
        with self.Session() as s:
            self.assertEqual(s.query(Experience).filter(Experience.title == NEW_ROLE["title"]).count(), 0)

    def test_consent_with_the_old_token_creates_a_new_profile_and_new_rows_can_then_be_saved(self):
        # CURRENT: the app lets the same subject start again after erase. The new rows hold only what this person enters after the erase.
        self.erase_a()
        self.assertEqual(self.call("POST", "/consent", self.a).status_code, 200)
        self.assertEqual(self.call("POST", "/experiences", self.a, json=NEW_ROLE).status_code, 200)
        roles = [row["title"] for row in self.call("GET", "/experiences", self.a).json()]
        self.assertEqual(roles, [NEW_ROLE["title"]], "only the new entry is there; none of the erased data comes back")
        with self.Session() as s:
            self.assertEqual(s.query(Experience).filter(Experience.title == "Role A").count(), 0, "the erased role is not restored")
        self.assertEqual(self.user_rows(), 1)

    def test_the_other_person_is_untouched_by_the_old_token_path(self):
        self.erase_a()
        self.call("GET", "/experiences", self.a)  # A's old token recreates an empty A row
        self.assertEqual(len(self.call("GET", "/experiences", self.b).json()), 1)
        self.assertEqual(self.call("GET", "/experiences", self.b).json()[0]["title"], "Role B")


if __name__ == "__main__":
    unittest.main()
