"""The Privacy page says a resume build sends the member's name and contact line to the AI provider.
This keeps that sentence tied to what the code sends. No real API call: the request is captured and stopped.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import unittest
from unittest import mock

from career import job_match

NAME = "Synthetic Person"
CONTACT = "synthetic@example.com | example.com/synthetic"


class ResumeBuildsSendNameAndContact(unittest.TestCase):
    def sent(self, build):
        captured = {}

        def fake(label, system_prompt, user_prompt, tool, extract):
            captured["prompt"] = user_prompt
            return {}

        with mock.patch.object(job_match, "_call_with_retry", side_effect=fake):
            build()
        return captured["prompt"]

    def test_general_resume(self):
        prompt = self.sent(lambda: job_match.build_general_resume("SYNTHETIC PROFILE", NAME, CONTACT))
        self.assertIn(NAME, prompt)
        self.assertIn(CONTACT, prompt)

    def test_tailored_resume(self):
        prompt = self.sent(lambda: job_match.build_tailored_resume("SYNTHETIC PROFILE", "Synthetic job posting", [], NAME, CONTACT))
        self.assertIn(NAME, prompt)
        self.assertIn(CONTACT, prompt)


if __name__ == "__main__":
    unittest.main()
