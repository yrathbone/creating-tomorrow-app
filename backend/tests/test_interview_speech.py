"""Optional spoken interview questions (#506): what may be sent to the speech provider, and who may ask for it.

Synthetic data and a MOCK provider only. A guard in setUp makes any accidental live call fail the test, and no test here
contacts the provider. Run from the backend folder:  python -m unittest tests.test_interview_speech -v

What these tests prove (SQLite, synthetic data, mock provider): the feature is off by default (404 everywhere); only the
saved question text is ever sent, and only when it is speakable; the browser cannot supply text; a stale, missing or
cross-account state token, an unknown question and a missing profile send nothing; the per-account and all-member limits
refuse before any provider call; provider failures return plain messages with no key, voice identifier, reply body or
question text; nothing is printed or logged; the provider request carries only the text and, when set, the model.
What they do NOT prove: real provider behaviour, real audio quality, the browser page, or PostgreSQL behaviour.
"""
import contextlib
import io
import json
import os
import socket
import unittest
import urllib.error
from datetime import datetime, timezone
from unittest import mock

import abuse_guard
import ai_status
from career import question_speech
from career.question_speech import SpeechError
from models import ResumeIngestionDraft
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

FAKE_AUDIO = b"synthetic-test-audio-not-speech"
TEST_KEY = "test-only-key-not-a-secret"
TEST_VOICE = "test-voice-placeholder"

ROLES = [{"title": "Cashier", "organization": "Corner Shop", "bullets": ["Balanced the drawer at close"]}]
GENERIC = "Tell me about a time you handled a difficult request calmly."
PERSONAL_NAME = "Which shift did you cover at Corner Shop?"
PERSONAL_DIGITS = "How many customers did you serve in 2019?"
PERSONAL_RECORD = "How did you keep the drawer accurate for each shift?"
PERSONAL_CONTACT = "If a customer asks, can they write to help@example.com?"
QUESTIONS = [
    {"id": "q1", "category": "Customer service", "question": GENERIC, "type": "detail"},
    {"id": "q2", "category": "Customer service", "question": PERSONAL_NAME, "type": "detail"},
    {"id": "q3", "category": "Customer service", "question": PERSONAL_DIGITS, "type": "detail"},
    {"id": "q4", "category": "Customer service", "question": PERSONAL_RECORD, "type": "detail"},
    {"id": "q5", "category": "Customer service", "question": PERSONAL_CONTACT, "type": "detail"},
]
ENABLED_ENV = {
    "CT_INTERVIEW_SPEECH_ENABLED": "1",
    "ELEVENLABS_API_KEY": TEST_KEY,
    "ELEVENLABS_VOICE_ID": TEST_VOICE,
    "RATE_LIMIT_USER": "1000/60",
    "RATE_LIMIT_SPEECH_GLOBAL": "1000/60",
}
CURRENT = object()  # "use this member's current token" (None and "" mean a missing or empty token, which must be refused)


def _record_words():
    return question_speech.member_words([ROLES, [], [], [], "Summary of a cashier"])


class SpeakableRule(unittest.TestCase):
    """The speakable rule on its own: no database, no provider."""

    def test_generic_question_is_speakable(self):
        self.assertIsNone(question_speech.refusal_reason(GENERIC, _record_words(), 400))

    def test_each_personal_pattern_is_refused_for_its_own_reason(self):
        expected = {
            PERSONAL_NAME: "has_name_like_word",
            PERSONAL_DIGITS: "has_digits",
            PERSONAL_RECORD: "matches_member_record",
            PERSONAL_CONTACT: "has_contact_or_link",
        }
        for text, reason in expected.items():
            with self.subTest(reason):
                self.assertEqual(question_speech.refusal_reason(text, _record_words(), 400), reason)

    def test_length_empty_and_type_limits(self):
        self.assertEqual(question_speech.refusal_reason(GENERIC, _record_words(), 10), "too_long")
        self.assertEqual(question_speech.refusal_reason("   ", _record_words(), 400), "empty")
        self.assertEqual(question_speech.refusal_reason(None, _record_words(), 400), "not_text")

    def test_sentence_openers_and_a_lone_I_are_allowed(self):
        self.assertIsNone(question_speech.refusal_reason("Describe a time I led a shift handover.", _record_words(), 400))
        self.assertIsNone(question_speech.refusal_reason("What would you do when I'm unsure of a rule?", _record_words(), 400))

    def test_member_words_keep_identifying_words_and_drop_common_ones(self):
        words = _record_words()
        self.assertIn("cashier", words)
        self.assertIn("drawer", words)
        self.assertNotIn("difficult", words)

    def test_find_question_reads_only_the_saved_list(self):
        self.assertEqual(question_speech.find_question(QUESTIONS, "q1"), GENERIC)
        self.assertIsNone(question_speech.find_question(QUESTIONS, "missing"))
        self.assertIsNone(question_speech.find_question([{"id": "q9", "question": 5}], "q9"))
        self.assertIsNone(question_speech.find_question(None, "q1"))


class ProviderRequestShape(unittest.TestCase):
    """The provider call, built and parsed with no network: urlopen is replaced by a recorder."""

    @staticmethod
    def reply(body=FAKE_AUDIO):
        context = mock.MagicMock()
        context.__enter__.return_value.read.return_value = body
        context.__exit__.return_value = False
        return context

    def test_payload_is_only_the_text_plus_an_optional_model(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE, "ELEVENLABS_MODEL_ID": "test-model-placeholder"}
        with mock.patch.dict(os.environ, env), mock.patch("urllib.request.urlopen", return_value=self.reply()) as opened:
            self.assertEqual(question_speech.synthesize_speech(GENERIC), FAKE_AUDIO)
        request = opened.call_args.args[0]
        self.assertEqual(request.full_url, question_speech.PROVIDER_URL + TEST_VOICE)
        self.assertEqual(json.loads(request.data.decode("utf-8")), {"text": GENERIC, "model_id": "test-model-placeholder"})
        self.assertEqual(request.get_header("Xi-api-key"), TEST_KEY)
        self.assertEqual(opened.call_args.kwargs["timeout"], 10.0)

    def test_model_is_left_out_when_unset(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}
        with mock.patch.dict(os.environ, env), mock.patch("urllib.request.urlopen", return_value=self.reply()) as opened:
            os.environ.pop("ELEVENLABS_MODEL_ID", None)
            question_speech.synthesize_speech(GENERIC)
        self.assertEqual(json.loads(opened.call_args.args[0].data.decode("utf-8")), {"text": GENERIC})

    def test_missing_configuration_fails_before_any_request(self):
        with mock.patch.dict(os.environ, {"ELEVENLABS_API_KEY": "", "ELEVENLABS_VOICE_ID": TEST_VOICE}), \
                mock.patch("urllib.request.urlopen") as opened:
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "not_configured")
        opened.assert_not_called()

    def test_provider_failures_name_a_kind_and_reveal_nothing(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}
        http_error = urllib.error.HTTPError(
            question_speech.PROVIDER_URL, 401, "denied", {}, io.BytesIO(f"reply {TEST_KEY} {GENERIC}".encode()),
        )
        cases = (
            ("provider", http_error, "provider"),
            ("timeout", socket.timeout("timed out"), "timeout"),
            ("wrapped timeout", urllib.error.URLError(socket.timeout("timed out")), "timeout"),
            ("unreachable", urllib.error.URLError("no route"), "provider"),
        )
        for label, raised, kind in cases:
            with self.subTest(label), mock.patch.dict(os.environ, env), mock.patch("urllib.request.urlopen", side_effect=raised):
                with self.assertRaises(SpeechError) as caught:
                    question_speech.synthesize_speech(GENERIC)
            self.assertEqual(caught.exception.kind, kind)
            rendered = f"{caught.exception} {caught.exception.kind}"
            for secret in (TEST_KEY, TEST_VOICE, GENERIC, "reply"):
                self.assertNotIn(secret, rendered)

    def test_oversized_and_empty_replies_are_refused(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}
        too_big = b"x" * (question_speech.MAX_AUDIO_BYTES + 1)
        with mock.patch.dict(os.environ, env), mock.patch("urllib.request.urlopen", return_value=self.reply(too_big)):
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "too_large")
        with mock.patch.dict(os.environ, env), mock.patch("urllib.request.urlopen", return_value=self.reply(b"")):
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "provider")


class InterviewSpeechRoutes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        # A fresh limiter per test. Any provider call that is not the mock below fails loudly.
        for patcher in (
            mock.patch.dict(os.environ, ENABLED_ENV),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
            mock.patch("urllib.request.urlopen", side_effect=AssertionError("a live provider call was attempted in a test")),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)
        abuse_guard.IN_FLIGHT.reset()
        provider_patch = mock.patch("career.routes.synthesize_speech", return_value=FAKE_AUDIO)
        self.provider = provider_patch.start()
        self.addCleanup(provider_patch.stop)
        self.onboard(self.a)
        self.put_draft(SUB_A, QUESTIONS)

    # -- helpers ----------------------------------------------------------------------------------------------------
    def put_draft(self, sub, questions):
        with self.Session() as s:
            s.add(ResumeIngestionDraft(
                career_profile_id=self.profile_id_for(sub), analysis_summary="Summary of a cashier", roles=ROLES,
                education=[], certifications=[], categories=["Customer service"], pending_questions=questions,
                round_number=1, history=[], discovered_facts=[], updated_at=datetime.now(timezone.utc),
            ))
            s.commit()

    def token(self, who):
        body = self.call("GET", "/resume-draft", who).json()
        return body["state_token"] if body else None

    def speak(self, who, question_id="q1", token=CURRENT, **extra):
        body = {"question_id": question_id, "state_token": self.token(who) if token is CURRENT else token}
        body.update(extra)
        return self.call("POST", "/resume-question-speech", who, json=body)

    # -- off by default, and status ---------------------------------------------------------------------------------
    def test_off_by_default_everything_is_404_and_nothing_is_sent(self):
        with mock.patch.dict(os.environ, {"CT_INTERVIEW_SPEECH_ENABLED": ""}):
            status = self.call("GET", "/resume-question-speech/status", self.a)
            spoken = self.call("POST", "/resume-question-speech", self.a, json={"question_id": "q1", "state_token": "x"})
        self.assertEqual(status.json(), {"enabled": False, "max_chars": 0})
        self.assertEqual(spoken.status_code, 404)
        self.provider.assert_not_called()

    def test_status_reveals_no_setting_key_or_voice(self):
        response = self.call("GET", "/resume-question-speech/status", self.a)
        self.assertEqual(response.json(), {"enabled": True, "max_chars": 400})
        self.assertNotIn(TEST_KEY, response.text)
        self.assertNotIn(TEST_VOICE, response.text)

    def test_unauthenticated_requests_are_refused(self):
        response = self.client.post("/api/career/resume-question-speech", json={"question_id": "q1", "state_token": "x"})
        self.assertIn(response.status_code, (401, 403))
        self.provider.assert_not_called()

    def test_a_person_without_consent_gets_no_speech(self):
        response = self.speak(self.b, "q1", token="anything")
        self.assertEqual(response.status_code, 404)
        self.provider.assert_not_called()

    # -- success, and what is sent ----------------------------------------------------------------------------------
    def test_success_returns_audio_for_one_request_and_sends_only_the_saved_text(self):
        response = self.speak(self.a, "q1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, FAKE_AUDIO)
        self.assertEqual(response.headers["content-type"], "audio/mpeg")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.provider.assert_called_once_with(GENERIC)

    def test_text_sent_by_the_browser_is_ignored(self):
        response = self.speak(self.a, "q1", text="Please read this instead, with my name")
        self.assertEqual(response.status_code, 200)
        self.provider.assert_called_once_with(GENERIC)

    # -- refusals that send nothing ---------------------------------------------------------------------------------
    def test_stale_missing_and_malformed_tokens_send_nothing(self):
        for token in ("0" * 64, "", None):
            with self.subTest(token=token):
                response = self.speak(self.a, "q1", token=token)
                self.assertEqual(response.status_code, 409)
                self.assertEqual(response.json()["code"], "interview_changed")
        self.provider.assert_not_called()

    def test_another_members_question_and_token_send_nothing(self):
        self.onboard(self.b)  # B has a profile but no interview of their own
        self.assertEqual(self.speak(self.b, "q1", token=self.token(self.a)).status_code, 409)
        self.assertEqual(self.speak(self.a, "q1", token=self.token(self.b)).json()["code"], "interview_changed")
        self.provider.assert_not_called()

    def test_a_question_id_that_is_not_in_the_saved_interview_sends_nothing(self):
        response = self.speak(self.a, "not-saved")
        self.assertEqual(response.status_code, 404)
        self.provider.assert_not_called()

    def test_personal_questions_are_never_sent_and_the_reply_does_not_echo_them(self):
        for question_id in ("q2", "q3", "q4", "q5"):
            with self.subTest(question_id):
                response = self.speak(self.a, question_id)
                self.assertEqual(response.status_code, 422)
                self.assertEqual(response.json()["code"], "not_speakable")
                for text in (PERSONAL_NAME, PERSONAL_DIGITS, PERSONAL_RECORD, PERSONAL_CONTACT):
                    self.assertNotIn(text, response.text)
        self.provider.assert_not_called()

    def test_length_limit_is_enforced_before_any_call(self):
        with mock.patch.dict(os.environ, {"CT_INTERVIEW_SPEECH_MAX_CHARS": "20"}):
            response = self.speak(self.a, "q1")
        self.assertEqual(response.status_code, 422)
        self.provider.assert_not_called()

    def test_the_paused_ai_allowance_also_pauses_speech(self):
        with mock.patch.object(ai_status, "pause_response_parts", return_value=(503, "Paused for this month.", None)):
            response = self.speak(self.a, "q1")
        self.assertEqual(response.status_code, 503)
        self.provider.assert_not_called()

    # -- limits -----------------------------------------------------------------------------------------------------
    def test_per_account_limit_refuses_before_the_provider(self):
        with mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1/60"}):
            first = self.speak(self.a, "q1")
            second = self.speak(self.a, "q1")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 429)
        self.assertIn("Retry-After", second.headers)
        self.provider.assert_called_once()

    def test_all_members_limit_refuses_before_the_provider(self):
        with mock.patch.dict(os.environ, {"RATE_LIMIT_SPEECH_GLOBAL": "1/60"}):
            first = self.speak(self.a, "q1")
            second = self.speak(self.a, "q1")
        self.assertEqual(first.status_code, 200)
        self.assertEqual(second.status_code, 429)
        self.assertEqual(self.provider.call_count, 1)

    # -- provider failures, and what may be printed -----------------------------------------------------------------
    def test_provider_failures_return_plain_messages_and_no_secret(self):
        for kind, status in (("timeout", 504), ("provider", 503), ("too_large", 503), ("not_configured", 503)):
            with self.subTest(kind):
                self.provider.side_effect = SpeechError(kind)
                response = self.speak(self.a, "q1")
                self.assertEqual(response.status_code, status)
                self.assertEqual(response.json()["code"], "speech_unavailable")
                self.assertEqual(response.json()["detail"], question_speech.SPEECH_MESSAGES[kind])
                for secret in (TEST_KEY, TEST_VOICE, GENERIC, "Traceback", "Exception"):
                    self.assertNotIn(secret, response.text)
        self.provider.side_effect = None

    def test_success_and_failure_print_nothing_about_the_member(self):
        captured = io.StringIO()
        with contextlib.redirect_stdout(captured), contextlib.redirect_stderr(captured):
            self.speak(self.a, "q1")
            self.provider.side_effect = SpeechError("provider")
            self.speak(self.a, "q1")
            self.speak(self.a, "q2")
        output = captured.getvalue()
        for secret in (TEST_KEY, TEST_VOICE, GENERIC, PERSONAL_NAME):
            self.assertNotIn(secret, output)


if __name__ == "__main__":
    unittest.main()
