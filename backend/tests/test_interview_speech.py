"""Optional spoken interview questions (#506), corrected under #511: what may be sent to the speech provider, and who may ask.

Synthetic data and a MOCK provider only. A guard in setUp makes any accidental live call fail the test. The redirect tests use
a loopback server on 127.0.0.1 that this file starts and stops; no test contacts the provider or any other host.
Run from the backend folder:  python -m unittest tests.test_interview_speech -v

What these tests prove (SQLite, synthetic data, mock provider or loopback server): the feature is off by default (404 everywhere);
the spoken text is an approved generic prompt, matched on its ID and exact text, and never the browser's, the member's or the
AI's wording; personalized questions are refused and marked not speakable; the browser cannot supply text; a stale, missing or
cross-account state token, an unknown question and a missing profile send nothing; the per-account and all-member limits refuse
before any provider call; a provider redirect is never followed, so the API key never reaches a second address; provider failures
return plain messages with no key, voice identifier, reply body or question text; nothing is printed or logged.
What they do NOT prove: real provider behaviour, real audio quality, the browser page, the signed-in page, or PostgreSQL behaviour.
"""
import contextlib
import http.server
import io
import json
import os
import socket
import threading
import unittest
import urllib.error
import urllib.request
from datetime import datetime, timezone
from unittest import mock

import abuse_guard
import ai_status
from career import question_speech
from career.question_speech import SpeechError
from models import ResumeIngestionDraft
from tests.test_ownership import SUB_A, OwnershipTestCase

FAKE_AUDIO = b"synthetic-test-audio-not-speech"
TEST_KEY = "test-only-key-not-a-secret"
TEST_VOICE = "test-voice-placeholder"

ROLES = [{"title": "Cashier", "organization": "Corner Shop", "bullets": ["Balanced the drawer at close"]}]
GENERIC = "Tell me about a time you handled a difficult request calmly."
GENERIC_SPACED = "Tell me about  a time you handled a difficult request calmly."  # same text after whitespace is normalized
OTHER_APPROVED = "Describe a time you handled a hard question calmly."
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
    # The approved text under an ID that is not approved: must be refused.
    {"id": "q6", "category": "Customer service", "question": GENERIC, "type": "detail"},
]
BANK = (("q1", GENERIC),)  # the approved bank used by these tests (synthetic; production ships empty)
ENABLED_ENV = {
    "CT_INTERVIEW_SPEECH_ENABLED": "1",
    "ELEVENLABS_API_KEY": TEST_KEY,
    "ELEVENLABS_VOICE_ID": TEST_VOICE,
    "RATE_LIMIT_USER": "1000/60",
    "RATE_LIMIT_SPEECH_GLOBAL": "1000/60",
}
CURRENT = object()  # "use this member's current token" (None and "" mean a missing or empty token, which must be refused)


class ApprovedPromptRule(unittest.TestCase):
    """The approved-prompt rule on its own: no database, no provider."""

    def test_default_bank_is_empty_until_the_founder_approves_the_wording(self):
        self.assertEqual(question_speech.APPROVED_PROMPTS, ())

    def test_exact_id_and_text_is_approved(self):
        self.assertEqual(question_speech.approved_text_for(QUESTIONS[0], BANK), GENERIC)

    def test_whitespace_is_normalized_and_nothing_else_is(self):
        self.assertEqual(question_speech.approved_text_for({"id": "q1", "question": GENERIC_SPACED}, BANK), GENERIC)
        self.assertEqual(question_speech.approved_text_for({"id": "q1", "question": f"  {GENERIC}  "}, BANK), GENERIC)
        self.assertIsNone(question_speech.approved_text_for({"id": "q1", "question": GENERIC[:-1]}, BANK))

    def test_any_change_to_the_approved_text_is_refused(self):
        variants = (GENERIC_SPACED.replace("  ", " ") + " Alex", GENERIC.replace("calmly", "quietly"), PERSONAL_NAME, "")
        for text in variants:
            with self.subTest(text=text):
                self.assertIsNone(question_speech.approved_text_for({"id": "q1", "question": text}, BANK))

    def test_the_approved_text_under_another_id_is_refused(self):
        self.assertIsNone(question_speech.approved_text_for({"id": "q6", "question": GENERIC}, BANK))

    def test_the_approved_id_with_other_text_is_refused(self):
        self.assertIsNone(question_speech.approved_text_for({"id": "q1", "question": PERSONAL_RECORD}, BANK))

    def test_malformed_questions_are_refused(self):
        for question in (None, "q1", {"id": "q1"}, {"id": "q1", "question": 5}, {"id": "q1", "question": None}, []):
            with self.subTest(question=question):
                self.assertIsNone(question_speech.approved_text_for(question, BANK))

    def test_an_empty_bank_approves_nothing(self):
        self.assertIsNone(question_speech.approved_text_for({"id": "q1", "question": GENERIC}, ()))

    def test_speech_is_ready_only_with_the_flag_on_and_an_approved_prompt(self):
        with mock.patch.dict(os.environ, {"CT_INTERVIEW_SPEECH_ENABLED": "1"}), mock.patch.object(question_speech, "APPROVED_PROMPTS", ()):
            self.assertFalse(question_speech.speech_ready())
        with mock.patch.dict(os.environ, {"CT_INTERVIEW_SPEECH_ENABLED": "1"}), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK):
            self.assertTrue(question_speech.speech_ready())
        with mock.patch.dict(os.environ, {"CT_INTERVIEW_SPEECH_ENABLED": ""}), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK):
            self.assertFalse(question_speech.speech_ready())

    def test_find_question_reads_only_the_saved_list(self):
        self.assertEqual(question_speech.find_question(QUESTIONS, "q1"), QUESTIONS[0])
        self.assertIsNone(question_speech.find_question(QUESTIONS, "missing"))
        self.assertIsNone(question_speech.find_question(None, "q1"))

    def test_mark_speakable_marks_only_approved_questions_and_leaves_the_saved_list_alone(self):
        with mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK):
            marked = question_speech.mark_speakable(QUESTIONS)
        self.assertEqual({q["id"]: q["speakable"] for q in marked},
                         {"q1": True, "q2": False, "q3": False, "q4": False, "q5": False, "q6": False})
        self.assertNotIn("speakable", QUESTIONS[0])

    def test_with_speakable_keeps_every_other_key_of_the_result(self):
        with mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK):
            result = question_speech.with_speakable({"questions": QUESTIONS, "stage": "ask", "round": 2})
        self.assertEqual((result["stage"], result["round"]), ("ask", 2))
        self.assertTrue(result["questions"][0]["speakable"])
        self.assertEqual(question_speech.with_speakable({"stage": "confirm"}), {"stage": "confirm"})


class ProviderRequestShape(unittest.TestCase):
    """The provider call, built and parsed with no network: the opener is replaced by a recorder."""

    @staticmethod
    def reply(body=FAKE_AUDIO):
        context = mock.MagicMock()
        context.__enter__.return_value.read.return_value = body
        context.__exit__.return_value = False
        return context

    def test_provider_address_is_the_fixed_https_origin(self):
        self.assertEqual(question_speech.PROVIDER_URL, "https://api.elevenlabs.io/v1/text-to-speech/")

    def test_payload_is_only_the_approved_text_plus_an_optional_model(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE, "ELEVENLABS_MODEL_ID": "test-model-placeholder"}
        with mock.patch.dict(os.environ, env), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK), \
                mock.patch.object(question_speech, "_OPENER") as opener:
            opener.open.return_value = self.reply()
            self.assertEqual(question_speech.synthesize_speech(GENERIC), FAKE_AUDIO)
        request = opener.open.call_args.args[0]
        self.assertEqual(request.full_url, question_speech.PROVIDER_URL + TEST_VOICE)
        self.assertEqual(json.loads(request.data.decode("utf-8")), {"text": GENERIC, "model_id": "test-model-placeholder"})
        self.assertEqual(request.get_header("Xi-api-key"), TEST_KEY)
        self.assertEqual(opener.open.call_args.kwargs["timeout"], 10.0)

    def test_model_is_left_out_when_unset(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}
        with mock.patch.dict(os.environ, env), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK), \
                mock.patch.object(question_speech, "_OPENER") as opener:
            os.environ.pop("ELEVENLABS_MODEL_ID", None)
            opener.open.return_value = self.reply()
            question_speech.synthesize_speech(GENERIC)
        self.assertEqual(json.loads(opener.open.call_args.args[0].data.decode("utf-8")), {"text": GENERIC})

    def test_text_outside_the_approved_prompts_never_reaches_the_provider(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}
        for bank, text in (((), GENERIC), (BANK, PERSONAL_NAME), (BANK, GENERIC + " Alex")):
            with self.subTest(text=text), mock.patch.dict(os.environ, env), mock.patch.object(question_speech, "APPROVED_PROMPTS", bank), \
                    mock.patch.object(question_speech, "_OPENER") as opener:
                with self.assertRaises(SpeechError) as caught:
                    question_speech.synthesize_speech(text)
                self.assertEqual(caught.exception.kind, "not_approved")
                opener.open.assert_not_called()

    def test_missing_configuration_fails_before_any_request(self):
        with mock.patch.dict(os.environ, {"ELEVENLABS_API_KEY": "", "ELEVENLABS_VOICE_ID": TEST_VOICE}), \
                mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK), mock.patch.object(question_speech, "_OPENER") as opener:
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "not_configured")
        opener.open.assert_not_called()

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
            with self.subTest(label), mock.patch.dict(os.environ, env), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK), \
                    mock.patch.object(question_speech, "_OPENER") as opener:
                opener.open.side_effect = raised
                with self.assertRaises(SpeechError) as caught:
                    question_speech.synthesize_speech(GENERIC)
            self.assertEqual(caught.exception.kind, kind)
            rendered = f"{caught.exception} {caught.exception.kind}"
            for secret in (TEST_KEY, TEST_VOICE, GENERIC, "reply"):
                self.assertNotIn(secret, rendered)

    def test_oversized_and_empty_replies_are_refused(self):
        env = {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}
        too_big = b"x" * (question_speech.MAX_AUDIO_BYTES + 1)
        with mock.patch.dict(os.environ, env), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK), \
                mock.patch.object(question_speech, "_OPENER") as opener:
            opener.open.return_value = self.reply(too_big)
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "too_large")
        with mock.patch.dict(os.environ, env), mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK), \
                mock.patch.object(question_speech, "_OPENER") as opener:
            opener.open.return_value = self.reply(b"")
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "provider")


class _LoopbackProvider:
    """A test server on 127.0.0.1 only. It records each request (its path and the key header) and answers as configured."""

    def __init__(self, status=200, location=None):
        self.requests = []
        self._status = status
        self._location = location
        recorder = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers.get("Content-Length") or 0)
                self.rfile.read(length)
                recorder.requests.append({"path": self.path, "key": self.headers.get("xi-api-key")})
                self.send_response(recorder._status)
                if recorder._location:
                    self.send_header("Location", recorder._location)
                if recorder._status == 200:
                    self.send_header("Content-Type", "audio/mpeg")
                    self.send_header("Content-Length", str(len(FAKE_AUDIO)))
                    self.end_headers()
                    self.wfile.write(FAKE_AUDIO)
                else:
                    self.send_header("Content-Length", "0")
                    self.end_headers()

            def log_message(self, *args):  # keep test output quiet
                pass

        self._server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self._server.server_address[1]}/"
        threading.Thread(target=self._server.serve_forever, daemon=True).start()

    def close(self):
        self._server.shutdown()
        self._server.server_close()


class RedirectPolicy(unittest.TestCase):
    """A provider redirect is never followed. Real sockets on 127.0.0.1; the redirect target must record zero requests."""

    def setUp(self):
        # Keep loopback traffic off any sandbox proxy. Nothing here leaves the machine.
        for patcher in (
            mock.patch.dict(os.environ, {"no_proxy": "127.0.0.1,localhost", "NO_PROXY": "127.0.0.1,localhost"}),
            mock.patch.dict(os.environ, {"ELEVENLABS_API_KEY": TEST_KEY, "ELEVENLABS_VOICE_ID": TEST_VOICE}),
            mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def server(self, status=200, location=None):
        provider = _LoopbackProvider(status, location)
        self.addCleanup(provider.close)
        return provider

    def test_a_cross_origin_redirect_is_not_followed_and_the_key_is_not_forwarded(self):
        target = self.server(200)
        origin = self.server(302, location=target.url + "speech")
        request = urllib.request.Request(
            origin.url + TEST_VOICE, data=b"{}", method="POST",
            headers={"xi-api-key": TEST_KEY, "Content-Type": "application/json"},
        )
        with self.assertRaises(urllib.error.HTTPError) as caught:
            question_speech._OPENER.open(request, timeout=5)
        self.assertEqual(caught.exception.code, 302)
        self.assertEqual(target.requests, [])  # zero onward requests
        self.assertEqual(len(origin.requests), 1)
        self.assertEqual(origin.requests[0]["key"], TEST_KEY)  # the key went only to the address the request named

    def test_a_redirect_to_another_scheme_or_host_is_not_followed(self):
        origin = self.server(302, location="https://example.invalid/speech")
        request = urllib.request.Request(origin.url, data=b"{}", method="POST", headers={"xi-api-key": TEST_KEY})
        # Following it would try to reach example.invalid and fail with URLError. A refusal gives HTTPError 302 instead.
        with self.assertRaises(urllib.error.HTTPError) as caught:
            question_speech._OPENER.open(request, timeout=5)
        self.assertEqual(caught.exception.code, 302)
        self.assertEqual(len(origin.requests), 1)

    def test_a_same_origin_redirect_is_not_followed_either(self):
        provider = self.server(302)
        provider._location = provider.url + "elsewhere"  # a redirect that stays on the same origin
        with mock.patch.object(question_speech, "PROVIDER_URL", provider.url):
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "provider")
        self.assertEqual(len(provider.requests), 1)  # the 302 was the only request; nothing was followed

    def test_synthesize_reports_a_refused_redirect_as_a_provider_failure_and_sends_the_key_once(self):
        target = self.server(200)
        origin = self.server(302, location=target.url + "speech")
        with mock.patch.object(question_speech, "PROVIDER_URL", origin.url):
            with self.assertRaises(SpeechError) as caught:
                question_speech.synthesize_speech(GENERIC)
        self.assertEqual(caught.exception.kind, "provider")
        self.assertEqual(target.requests, [])
        self.assertEqual(len(origin.requests), 1)
        self.assertEqual(origin.requests[0]["key"], TEST_KEY)
        self.assertTrue(origin.requests[0]["path"].startswith("/" + TEST_VOICE))

    def test_a_normal_reply_still_returns_audio(self):
        provider = self.server(200)
        with mock.patch.object(question_speech, "PROVIDER_URL", provider.url):
            self.assertEqual(question_speech.synthesize_speech(GENERIC), FAKE_AUDIO)
        self.assertEqual(len(provider.requests), 1)
        self.assertEqual(provider.requests[0]["key"], TEST_KEY)


class InterviewSpeechRoutes(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        # A fresh limiter per test. Any provider call that is not the mock below fails loudly.
        for patcher in (
            mock.patch.dict(os.environ, ENABLED_ENV),
            mock.patch.object(abuse_guard, "LIMITER", abuse_guard.SlidingWindowLimiter()),
            mock.patch.object(question_speech, "APPROVED_PROMPTS", BANK),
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

    def test_status_is_off_while_no_prompt_is_approved(self):
        with mock.patch.object(question_speech, "APPROVED_PROMPTS", ()):
            status = self.call("GET", "/resume-question-speech/status", self.a)
            response = self.speak(self.a, "q1")
        self.assertEqual(status.json(), {"enabled": False, "max_chars": 0})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["code"], "not_speakable")
        self.provider.assert_not_called()

    def test_unauthenticated_requests_are_refused(self):
        response = self.client.post("/api/career/resume-question-speech", json={"question_id": "q1", "state_token": "x"})
        self.assertIn(response.status_code, (401, 403))
        self.provider.assert_not_called()

    def test_a_person_without_consent_gets_no_speech(self):
        response = self.speak(self.b, "q1", token="anything")
        self.assertEqual(response.status_code, 404)
        self.provider.assert_not_called()

    # -- success, and what is sent ----------------------------------------------------------------------------------
    def test_success_returns_audio_for_one_request_and_sends_only_the_approved_text(self):
        response = self.speak(self.a, "q1")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.content, FAKE_AUDIO)
        self.assertEqual(response.headers["content-type"], "audio/mpeg")
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.provider.assert_called_once_with(GENERIC)

    def test_the_provider_gets_the_approved_text_not_the_saved_copy(self):
        with mock.patch.object(question_speech, "APPROVED_PROMPTS", (("q1", GENERIC_SPACED),)):
            response = self.speak(self.a, "q1")
        self.assertEqual(response.status_code, 200)
        self.provider.assert_called_once_with(GENERIC_SPACED)

    def test_text_sent_by_the_browser_is_ignored(self):
        response = self.speak(self.a, "q1", text="Please read this instead, with my name")
        self.assertEqual(response.status_code, 200)
        self.provider.assert_called_once_with(GENERIC)

    def test_the_saved_interview_marks_only_approved_questions_speakable(self):
        body = self.call("GET", "/resume-draft", self.a).json()
        flags = {question["id"]: question["speakable"] for question in body["pending_questions"]}
        self.assertEqual(flags, {"q1": True, "q2": False, "q3": False, "q4": False, "q5": False, "q6": False})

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

    def test_approved_text_under_an_unapproved_id_is_refused(self):
        response = self.speak(self.a, "q6")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["code"], "not_speakable")
        self.provider.assert_not_called()

    def test_an_approved_id_whose_saved_text_differs_from_the_approved_text_is_refused(self):
        with mock.patch.object(question_speech, "APPROVED_PROMPTS", (("q1", OTHER_APPROVED),)):
            response = self.speak(self.a, "q1")
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["code"], "not_speakable")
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
        for kind, status in (("timeout", 504), ("provider", 503), ("too_large", 503), ("not_configured", 503), ("not_approved", 503)):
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
