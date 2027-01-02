"""POST /consent says whether this request recorded the account's FIRST consent. The dashboard shows its one-time welcome only then.

Fictional accounts, in-memory database. The per-account lock that keeps two requests at once from both being "first" exists only on
PostgreSQL (see auth/erasure.lock_identity); it is not exercised here.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
from tests.test_ownership import OwnershipTestCase


class FirstConsent(OwnershipTestCase):
    def consent(self, person):
        res = self.call("POST", "/consent", person)
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()

    def test_only_the_first_consent_of_an_account_says_so(self):
        first = self.consent(self.a)
        self.assertIs(first["first_consent"], True)
        again = self.consent(self.a)  # a second tab, another device, a repeated press
        self.assertIs(again["first_consent"], False)
        self.assertIs(again["consent_given"], True)
        self.assertEqual(again["career_profile_id"], first["career_profile_id"], "no second profile")

    def test_each_account_has_its_own_first_consent(self):
        self.assertIs(self.consent(self.a)["first_consent"], True)
        self.assertIs(self.consent(self.b)["first_consent"], True)
        self.assertIs(self.consent(self.a)["first_consent"], False)

    def test_signing_in_before_consenting_does_not_use_up_the_first_consent(self):
        # An invited person who sets a password and leaves: the account exists, with no consent yet.
        self.assertIs(self.call("GET", "/me", self.a).json()["consent_given"], False)
        self.assertIs(self.consent(self.a)["first_consent"], True)
        self.assertIs(self.call("GET", "/me", self.a).json()["consent_given"], True)
