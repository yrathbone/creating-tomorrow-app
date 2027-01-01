"""Skills tied to a role that still needs confirmation stay out of the AI skill-shortening suggestions (PR #566, Codex P2).

POST /skills-tidy-suggest sends each long saved skill's name and sentence to the AI. A skill tied to a role that is still flagged as
needing confirmation is held back before any candidate is built, so its name and sentence never reach the provider. Confirmed-role
skills, unassigned skills, another person's skills and the verified-missing migration case keep their existing behavior. A failed
confirmation check is refused with a retry-safe 503 and makes no provider call. The real route and the real suggest_skill_keywords run;
only the provider call is replaced, and it records its prompt. All data is synthetic. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import os
import unittest
from unittest import mock

from sqlalchemy.exc import OperationalError

import abuse_guard
from career import job_match
from career import routes as career_routes
from tests.test_ownership import OwnershipTestCase
from tests.test_role_confirmation import CONFIRMED, DRAFT

ROUTE = "/skills-tidy-suggest"
TRANSIENT = "server closed the connection unexpectedly"

FLAGGED_NAME = "Volunteer Tutoring Schedule Coordination"
FLAGGED_SENTENCE = "Synthetic draft sentence about tutoring children."
CONFIRMED_NAME = "Workshop Facilitation For Job Seekers"
CONFIRMED_SENTENCE = "Ran synthetic workshops for job seekers."
UNASSIGNED_NAME = "Grant Reporting And Budget Tracking"
UNASSIGNED_SENTENCE = "Synthetic unassigned sentence about reporting."
OTHER_NAME = "Other Member Confirmed Skill Name"
OTHER_SENTENCE = "Synthetic sentence that belongs to member B."


def dropped_connection():
    return OperationalError("SELECT 1", {}, Exception(TRANSIENT))


class SkillTidyFlaggedRoles(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        for patcher in (
            mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"}),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        self.onboard(self.a)

    # helpers
    def add_role(self, body, who=None):
        res = self.call("POST", "/experiences", who or self.a, json=body)
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    def add_skill(self, name, sentence, experience_id=None, who=None):
        body = {"name": name, "source_text": sentence}
        if experience_id is not None:
            body["experience_id"] = experience_id
        res = self.call("POST", "/skills", who or self.a, json=body)
        self.assertEqual(res.status_code, 200, res.text)
        return res.json()["id"]

    def tidy(self, answer, who=None):
        """Calls the real route. Only the provider call is replaced: it records the prompt it was given and returns `answer`."""
        sent = []

        def provider(name, system, user_prompt, tool, extract=None):
            sent.append(user_prompt)
            return answer

        with mock.patch.object(job_match, "_call_with_retry", side_effect=provider), mock.patch("anthropic.Anthropic") as client:
            res = self.call("POST", ROUTE, who or self.a)
        return res, sent, client

    # a flagged skill never reaches the provider
    def test_a_flagged_long_skill_alone_makes_no_provider_call(self):
        draft_id = self.add_role(DRAFT)
        self.add_skill(FLAGGED_NAME, FLAGGED_SENTENCE, experience_id=draft_id)
        res, sent, client = self.tidy({"skills": []})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"suggestions": []})
        self.assertEqual(sent, [])
        client.assert_not_called()

    def test_only_eligible_names_and_sentences_reach_the_provider(self):
        confirmed_role = self.add_role(CONFIRMED)
        draft_role = self.add_role(DRAFT)
        confirmed_skill = self.add_skill(CONFIRMED_NAME, CONFIRMED_SENTENCE, experience_id=confirmed_role)
        flagged_skill = self.add_skill(FLAGGED_NAME, FLAGGED_SENTENCE, experience_id=draft_role)
        unassigned_skill = self.add_skill(UNASSIGNED_NAME, UNASSIGNED_SENTENCE)
        answer = {"skills": [
            {"id": confirmed_skill, "keyword": "Workshop Facilitation"},
            {"id": flagged_skill, "keyword": "Tutoring Coordination"},  # a reply for a held-back skill is dropped
            {"id": unassigned_skill, "keyword": "Grant Reporting"},
        ]}
        res, sent, _ = self.tidy(answer)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(sent), 1)
        prompt = sent[0]
        self.assertIn(CONFIRMED_NAME, prompt)
        self.assertIn(CONFIRMED_SENTENCE, prompt)
        self.assertIn(UNASSIGNED_NAME, prompt)
        self.assertIn(UNASSIGNED_SENTENCE, prompt)
        self.assertNotIn(FLAGGED_NAME, prompt)
        self.assertNotIn(FLAGGED_SENTENCE, prompt)
        suggested = {s["name"]: s["keyword"] for s in res.json()["suggestions"]}
        self.assertEqual(suggested, {CONFIRMED_NAME: "Workshop Facilitation", UNASSIGNED_NAME: "Grant Reporting"})
        self.assertNotIn(FLAGGED_NAME, res.text)
        self.assertNotIn(FLAGGED_SENTENCE, res.text)

    def test_another_members_skills_never_reach_the_provider(self):
        self.onboard(self.b)
        b_skill = self.add_skill(OTHER_NAME, OTHER_SENTENCE, who=self.b)
        a_skill = self.add_skill(CONFIRMED_NAME, CONFIRMED_SENTENCE)

        res, sent, _ = self.tidy({"skills": [{"id": a_skill, "keyword": "Workshop Facilitation"}]}, who=self.a)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(sent), 1)
        self.assertIn(CONFIRMED_NAME, sent[0])
        self.assertNotIn(OTHER_NAME, sent[0])
        self.assertNotIn(OTHER_SENTENCE, sent[0])

        res_b, sent_b, _ = self.tidy({"skills": [{"id": b_skill, "keyword": "Member Skill"}]}, who=self.b)
        self.assertEqual(res_b.status_code, 200, res_b.text)
        self.assertEqual(len(sent_b), 1)
        self.assertIn(OTHER_NAME, sent_b[0])
        self.assertNotIn(CONFIRMED_NAME, sent_b[0])

    # the member's own access and the way out of the hold
    def test_the_member_still_sees_the_held_back_skill_in_their_saved_list(self):
        draft_id = self.add_role(DRAFT)
        self.add_skill(FLAGGED_NAME, FLAGGED_SENTENCE, experience_id=draft_id)
        names = [s["name"] for s in self.call("GET", "/skills", self.a).json()]
        self.assertIn(FLAGGED_NAME, names)

    def test_confirming_the_role_makes_its_skill_eligible_again(self):
        draft_id = self.add_role(DRAFT)
        skill_id = self.add_skill(FLAGGED_NAME, FLAGGED_SENTENCE, experience_id=draft_id)
        answer = {"skills": [{"id": skill_id, "keyword": "Tutoring Coordination"}]}

        _, sent_before, _ = self.tidy(answer)
        self.assertEqual(sent_before, [])

        self.assertEqual(self.call("PUT", f"/experiences/{draft_id}", self.a, json=CONFIRMED).status_code, 200)

        res, sent_after, _ = self.tidy(answer)
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(sent_after), 1)
        self.assertIn(FLAGGED_NAME, sent_after[0])
        self.assertEqual([s["keyword"] for s in res.json()["suggestions"]], ["Tutoring Coordination"])

    # uncertain confirmation state: refused before any provider call, nothing named
    def test_a_failed_confirmation_check_refuses_the_request_before_any_provider_call(self):
        draft_id = self.add_role(DRAFT)
        self.add_skill(FLAGGED_NAME, FLAGGED_SENTENCE, experience_id=draft_id)
        self.add_skill(UNASSIGNED_NAME, UNASSIGNED_SENTENCE)
        with mock.patch.object(career_routes, "inspect", side_effect=dropped_connection()):
            res, sent, client = self.tidy({"skills": []})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertIn("try again", res.json()["detail"])
        self.assertEqual(sent, [])
        client.assert_not_called()
        self.assertNotIn(FLAGGED_NAME, res.text)
        self.assertNotIn(UNASSIGNED_NAME, res.text)
        self.assertEqual(abuse_guard.IN_FLIGHT.count, 0, "a refused request must give back its AI slot")

    def test_a_partly_present_confirmation_schema_also_refuses_before_any_provider_call(self):
        draft_id = self.add_role(DRAFT)
        self.add_skill(FLAGGED_NAME, FLAGGED_SENTENCE, experience_id=draft_id)
        inspector = mock.Mock()
        inspector.get_columns.return_value = [{"name": "needs_confirmation"}]
        with mock.patch.object(career_routes, "inspect", return_value=inspector):
            res, sent, _ = self.tidy({"skills": []})
        self.assertEqual(res.status_code, 503, res.text)
        self.assertEqual(sent, [])
        self.assertNotIn(FLAGGED_NAME, res.text)

    # existing behavior kept where migration 0017 is verified missing
    def test_before_migration_0017_nothing_is_held_back(self):
        """With neither confirmation column present, no role can be flagged, so the existing behavior is unchanged."""
        self.add_skill(CONFIRMED_NAME, CONFIRMED_SENTENCE)
        self.add_skill(UNASSIGNED_NAME, UNASSIGNED_SENTENCE)
        inspector = mock.Mock()
        inspector.get_columns.return_value = [{"name": "id"}, {"name": "title"}]
        with mock.patch.object(career_routes, "inspect", return_value=inspector):
            res, sent, _ = self.tidy({"skills": []})
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(len(sent), 1)
        self.assertIn(CONFIRMED_NAME, sent[0])
        self.assertIn(UNASSIGNED_NAME, sent[0])


if __name__ == "__main__":
    unittest.main()
