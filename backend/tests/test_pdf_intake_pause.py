"""Pilot pause on PDF intake.

While the pause is in effect, an uploaded PDF is refused before any PDF reader, parser worker, or document fallback to the AI
provider is reached. Word (.docx), plain text (.txt) and manual entry keep working. With the switch on, ordinary synthetic PDFs
take the same path they always did, which shows the pause can be reversed.

Synthetic files only: fictional names and blank or generated PDFs. The AI calls are replaced, so these tests check the gate, not
the model. Each test sets the switch itself, so the suite-wide default in tests/__init__.py does not decide the outcome.
"""
import asyncio
import base64
import io
import os
import unittest
from unittest import mock

from docx import Document
from fastapi.testclient import TestClient
from pypdf import PdfWriter

import abuse_guard
import extractor
import main
import pdf_intake
from career import routes as career_routes
from tests.test_ownership import OwnershipTestCase

PAUSED_MESSAGE = pdf_intake.PDF_PAUSED_MESSAGE
SWITCH = pdf_intake.PDF_INTAKE_ENV
EMPTY_RESULT = {"roles": [], "education": [], "certifications": [], "categories": [], "questions": [], "analysis_summary": ""}
LONG_JOB = "Customer service associate. Greet guests, solve problems, and keep the store clean and stocked. " * 3


def pdf_bytes() -> bytes:
    writer = PdfWriter()
    writer.add_blank_page(width=200, height=200)
    buf = io.BytesIO()
    writer.write(buf)
    return buf.getvalue()


def docx_bytes(*lines: str) -> bytes:
    doc = Document()
    for line in lines or ("Jane Doe", "Cashier"):
        doc.add_paragraph(line)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


def set_switch(testcase, value):
    """Sets the PDF intake switch for one test (None = not given, the production default) and restores the environment afterwards."""
    patcher = mock.patch.dict(os.environ)
    patcher.start()
    testcase.addCleanup(patcher.stop)
    if value is None:
        os.environ.pop(SWITCH, None)
    else:
        os.environ[SWITCH] = value


def patch(testcase, target, name, **kwargs):
    patcher = mock.patch.object(target, name, **kwargs)
    mocked = patcher.start()
    testcase.addCleanup(patcher.stop)
    return mocked


class TheSwitch(unittest.TestCase):
    def test_the_pause_is_in_effect_when_the_setting_is_not_given(self):
        set_switch(self, None)
        self.assertFalse(pdf_intake.pdf_intake_enabled())

    def test_only_a_clear_yes_turns_pdf_intake_on(self):
        for value in ("1", "true", "TRUE", " yes ", "on"):
            with self.subTest(value=value), mock.patch.dict(os.environ, {SWITCH: value}):
                self.assertTrue(pdf_intake.pdf_intake_enabled())
        for value in ("", "0", "false", "no", "off", "maybe"):
            with self.subTest(value=value), mock.patch.dict(os.environ, {SWITCH: value}):
                self.assertFalse(pdf_intake.pdf_intake_enabled())


class TheRefusal(unittest.TestCase):
    def test_it_offers_only_what_every_upload_page_has(self):
        # Some pages need a file and have no box to type or paste in, so the shared message offers a Word or text file only.
        self.assertEqual(PAUSED_MESSAGE, "PDF uploads are temporarily unavailable. Choose a Word (.docx) or text (.txt) file instead.")


class WhatCountsAsAPdf(unittest.TestCase):
    def test_the_name_the_declared_type_or_the_header_is_enough(self):
        word = docx_bytes()
        cases = [
            ("resume.pdf", None, b"anything", True),
            ("RESUME.PDF", None, b"anything", True),
            ("resume.docx", "application/pdf", word, True),
            ("resume.txt", "application/pdf; charset=binary", b"x", True),
            ("resume.txt", None, b"%PDF-1.7\n%synthetic", True),
            ("resume.docx", None, word, False),
            ("resume.txt", "text/plain", "Plain résumé".encode("utf-8"), False),
            ("resume.txt", None, b"x" * 2000 + b"%PDF-1.7", False),  # the header is looked for in the first 1,024 bytes only
            ("photo.png", "image/png", b"\x89PNG\r\n\x1a\n", False),
            (None, None, b"", False),
        ]
        for name, declared, content, expected in cases:
            with self.subTest(name=name, declared=declared):
                self.assertEqual(pdf_intake.looks_like_pdf(name, declared, content), expected)


class PausedAtTheReaders(unittest.TestCase):
    """The gate sits in front of the readers: while paused, no PDF reader and no child process runs for a PDF."""

    def setUp(self):
        set_switch(self, None)
        self.pdf_reader = patch(self, extractor, "extract_pdf_text")
        self.child = patch(self, extractor, "_read_in_child")

    def test_extract_text_refuses_an_ordinary_pdf_before_any_reader_runs(self):
        with self.assertRaisesRegex(ValueError, "PDF uploads are temporarily unavailable"):
            extractor.extract_text("resume.pdf", pdf_bytes())
        self.pdf_reader.assert_not_called()

    def test_the_isolated_path_refuses_before_a_child_process_is_started(self):
        with mock.patch.dict(os.environ, {"CT_ISOLATE_PARSING": "1"}):
            with self.assertRaises(pdf_intake.PdfIntakePaused):
                asyncio.run(extractor.extract_text_async("resume.pdf", pdf_bytes()))
        self.child.assert_not_called()
        self.pdf_reader.assert_not_called()

    def test_a_pdf_renamed_to_word_text_or_no_extension_is_refused_too(self):
        for name in ("resume.docx", "resume.txt", "resume"):
            with self.subTest(name=name):
                with self.assertRaises(pdf_intake.PdfIntakePaused):
                    asyncio.run(extractor.extract_text_async(name, pdf_bytes()))
        self.pdf_reader.assert_not_called()
        self.child.assert_not_called()

    def test_word_and_plain_text_are_still_read_while_paused(self):
        self.assertEqual(asyncio.run(extractor.extract_text_async("resume.docx", docx_bytes())), "Jane Doe\nCashier")
        self.assertEqual(asyncio.run(extractor.extract_text_async("resume.txt", "Plain résumé".encode("utf-8"))), "Plain résumé")
        self.pdf_reader.assert_not_called()


class PausedAtTheRoutes(unittest.TestCase):
    """Each existing upload route in main.py answers a PDF with the same plain refusal, before the reader and the AI are reached."""

    def setUp(self):
        set_switch(self, None)
        abuse_guard.reset()
        self.addCleanup(abuse_guard.reset)
        turnstile = mock.patch("turnstile.enabled", return_value=False)
        turnstile.start()
        self.addCleanup(turnstile.stop)
        self.client = TestClient(main.app, raise_server_exceptions=False)
        self.pdf_reader = patch(self, extractor, "extract_pdf_text")
        self.analyze = patch(self, main, "analyze")
        self.upgrade = patch(self, main, "upgrade")
        self.discovery = patch(self, main, "analyze_for_discovery")
        self.prepare = patch(self, main, "prepare")
        self.review = patch(self, main, "review_profile")
        for ai in (self.analyze, self.upgrade, self.discovery, self.prepare, self.review):
            ai.return_value = {"ok": True}

    def assert_refused(self, res):
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], PAUSED_MESSAGE)

    def assert_no_reader_or_ai(self):
        self.pdf_reader.assert_not_called()
        for ai in (self.analyze, self.upgrade, self.discovery, self.prepare, self.review):
            ai.assert_not_called()

    def test_analyze_refuses_a_pdf(self):
        res = self.client.post("/api/analyze", files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")}, data={"job_posting": LONG_JOB})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_refine_refuses_a_pdf(self):
        res = self.client.post("/api/refine", files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_elevate_start_refuses_a_pdf(self):
        res = self.client.post("/api/elevate-start", files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_prepare_refuses_a_pdf(self):
        res = self.client.post("/api/prepare", data={"job_description": LONG_JOB},
                               files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_profile_review_refuses_a_pdf_profile(self):
        res = self.client.post("/api/profile-review", data={"headline": "Cashier"},
                               files={"profile_pdf": ("profile.pdf", pdf_bytes(), "application/pdf")})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_profile_review_refuses_a_pdf_resume(self):
        res = self.client.post("/api/profile-review", data={"headline": "Cashier"},
                               files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_profile_review_refuses_a_pdf_sent_as_a_screenshot(self):
        res = self.client.post("/api/profile-review", data={"headline": "Cashier"},
                               files={"screenshots": ("shot.png", pdf_bytes(), "image/png")})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_a_pdf_renamed_to_word_is_refused_on_the_route_too(self):
        res = self.client.post("/api/analyze", files={"resume_file": ("resume.docx", pdf_bytes(), "application/octet-stream")},
                               data={"job_posting": LONG_JOB})
        self.assert_refused(res)
        self.assert_no_reader_or_ai()

    def test_word_text_and_manual_entry_still_work_while_paused(self):
        word = self.client.post("/api/analyze", files={"resume_file": ("resume.docx", docx_bytes(), "application/vnd.openxmlformats-officedocument.wordprocessingml.document")},
                                data={"job_posting": LONG_JOB})
        self.assertEqual(word.status_code, 200, word.text)
        text = self.client.post("/api/analyze", files={"resume_file": ("resume.txt", b"Jane Doe\nCashier", "text/plain")},
                                data={"job_posting": LONG_JOB})
        self.assertEqual(text.status_code, 200, text.text)
        manual = self.client.post("/api/profile-review", data={"headline": "Cashier", "about": "Friendly and quick."})
        self.assertEqual(manual.status_code, 200, manual.text)
        self.assertEqual(self.analyze.call_count, 2)
        self.review.assert_called_once()
        self.pdf_reader.assert_not_called()

    def test_word_upload_with_manual_entry_still_works_in_profile_review(self):
        res = self.client.post("/api/profile-review", data={"headline": "Cashier"},
                               files={"resume_file": ("resume.docx", docx_bytes(), "application/octet-stream")})
        self.assertEqual(res.status_code, 200, res.text)
        self.review.assert_called_once()

    def test_the_status_endpoint_tells_the_pages_the_pause_is_on(self):
        res = self.client.get("/api/pdf-intake-config")
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.json(), {"pdf_intake_enabled": False})
        self.assertEqual(res.headers.get("cache-control"), "no-store")


class MessagesDoNotOfferAPdfWhilePaused(unittest.TestCase):
    """Other refusals must not send a member to a file type that is refused. With the switch on, each message reads as it did."""

    def setUp(self):
        set_switch(self, None)
        abuse_guard.reset()
        self.addCleanup(abuse_guard.reset)
        turnstile = mock.patch("turnstile.enabled", return_value=False)
        turnstile.start()
        self.addCleanup(turnstile.stop)
        self.client = TestClient(main.app, raise_server_exceptions=False)
        self.review = patch(self, main, "review_profile")

    def test_an_unsupported_file_type_names_only_the_types_that_are_accepted(self):
        res = self.client.post("/api/refine", files={"resume_file": ("resume.doc", b"synthetic", "application/msword")})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], "Unsupported file type: .doc (expected .docx or .txt)")

    def test_an_empty_profile_review_does_not_ask_for_a_profile_pdf(self):
        res = self.client.post("/api/profile-review", data={"headline": " "})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], "I need at least one screenshot or some pasted profile text before I can give you a useful review.")
        self.review.assert_not_called()

    def test_with_the_switch_on_both_messages_are_unchanged(self):
        with mock.patch.dict(os.environ, {SWITCH: "1"}):
            unsupported = self.client.post("/api/refine", files={"resume_file": ("resume.doc", b"synthetic", "application/msword")})
            empty = self.client.post("/api/profile-review", data={"headline": " "})
        self.assertEqual(unsupported.json()["detail"], "Unsupported file type: .doc (expected .docx, .pdf, or .txt)")
        self.assertEqual(empty.json()["detail"], "I need at least one screenshot, some pasted profile text, or a profile PDF before I can give you a useful review.")


class PausedAtTheCareerRoutes(OwnershipTestCase):
    """The signed-in résumé and LinkedIn routes refuse a PDF before extraction, the reader or the AI."""

    def setUp(self):
        super().setUp()
        set_switch(self, None)
        env = mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"})
        env.start()
        self.addCleanup(env.stop)
        guard = abuse_guard
        limiter = mock.patch.object(guard, "LIMITER", guard.SlidingWindowLimiter())
        limiter.start()
        self.addCleanup(limiter.stop)
        guard.IN_FLIGHT.reset()
        self.onboard(self.a)
        self.reader = patch(self, career_routes, "extract_text_async", new_callable=mock.AsyncMock)
        self.reader.return_value = "Jane Doe, cashier."
        self.start_review = patch(self, career_routes, "start_resume_review")
        self.start_review.return_value = dict(EMPTY_RESULT)

    def test_resume_start_refuses_a_pdf_before_extraction_or_the_ai(self):
        res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], PAUSED_MESSAGE)
        self.reader.assert_not_called()
        self.start_review.assert_not_called()

    def test_resume_start_refuses_a_pdf_renamed_to_word(self):
        res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.docx", pdf_bytes(), "application/octet-stream")})
        self.assertEqual(res.status_code, 400, res.text)
        self.reader.assert_not_called()
        self.start_review.assert_not_called()

    def test_linkedin_build_refuses_a_pdf_resume_before_extraction_or_the_ai(self):
        build = patch(self, career_routes, "build_linkedin_draft")
        patch(self, career_routes, "_has_saved_facts").return_value = True
        patch(self, career_routes, "_build_profile_text").return_value = "Profile text"
        res = self.call("POST", "/linkedin-build", self.a, data={"use_resume": "true"},
                        files={"resume_file": ("resume.pdf", pdf_bytes(), "application/pdf")})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], PAUSED_MESSAGE)
        self.reader.assert_not_called()
        build.assert_not_called()

    def test_an_oversized_word_file_is_not_told_about_the_pdf_limit(self):
        too_big = b"x" * (career_routes.MAX_UPLOAD_BYTES + 1)
        res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.docx", too_big, "application/octet-stream")})
        self.assertEqual(res.status_code, 413, res.text)
        self.assertEqual(res.json()["detail"], "File too large (5 MB max).")
        self.reader.assert_not_called()

    def test_resume_start_still_reads_a_word_file_while_paused(self):
        self.reader.side_effect = extractor.extract_text_async  # the real reader, so the Word file is actually read
        res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.docx", docx_bytes(), "application/octet-stream")})
        self.assertEqual(res.status_code, 200, res.text)
        self.reader.assert_called_once()
        self.start_review.assert_called_once()
        self.assertIsNone(self.start_review.call_args.args[1])  # a Word file goes to the AI as text, never as a document


class WhenThePauseIsLifted(OwnershipTestCase):
    """With the switch on, ordinary synthetic PDFs take the existing paths: the reader runs, and a PDF with no text goes to the AI as pages."""

    def setUp(self):
        super().setUp()
        set_switch(self, "1")
        env = mock.patch.dict(os.environ, {"RATE_LIMIT_USER": "1000/60"})
        env.start()
        self.addCleanup(env.stop)
        guard = abuse_guard
        limiter = mock.patch.object(guard, "LIMITER", guard.SlidingWindowLimiter())
        limiter.start()
        self.addCleanup(limiter.stop)
        guard.IN_FLIGHT.reset()
        self.onboard(self.a)
        self.start_review = patch(self, career_routes, "start_resume_review")
        self.start_review.return_value = dict(EMPTY_RESULT)

    def test_an_ordinary_pdf_reaches_the_reader_and_the_pages_go_to_the_ai(self):
        data = pdf_bytes()
        res = self.call("POST", "/resume-start", self.a, files={"resume_file": ("resume.pdf", data, "application/pdf")})
        self.assertEqual(res.status_code, 200, res.text)
        self.start_review.assert_called_once()
        self.assertEqual(self.start_review.call_args.args[1], base64.b64encode(data).decode("ascii"))


class WhenThePauseIsLiftedOnThePublicRoutes(unittest.TestCase):
    def setUp(self):
        set_switch(self, "1")
        abuse_guard.reset()
        self.addCleanup(abuse_guard.reset)
        turnstile = mock.patch("turnstile.enabled", return_value=False)
        turnstile.start()
        self.addCleanup(turnstile.stop)
        self.client = TestClient(main.app, raise_server_exceptions=False)
        self.review = patch(self, main, "review_profile")
        self.review.return_value = {"ok": True}

    def test_a_profile_pdf_with_no_text_is_sent_to_the_review_as_pages(self):
        data = pdf_bytes()
        res = self.client.post("/api/profile-review", files={"profile_pdf": ("profile.pdf", data, "application/pdf")})
        self.assertEqual(res.status_code, 200, res.text)
        args = self.review.call_args.args
        self.assertEqual(args[4], base64.b64encode(data).decode("ascii"))

    def test_the_status_endpoint_reports_the_switch(self):
        self.assertEqual(self.client.get("/api/pdf-intake-config").json(), {"pdf_intake_enabled": True})

    def test_a_profile_file_that_is_not_a_pdf_is_never_sent_to_the_review_as_a_document(self):
        # The document path is taken only for real PDF content: a blank-text file under another name is not labelled as a PDF for the AI.
        res = self.client.post("/api/profile-review", files={"profile_pdf": ("profile.txt", b" " * 400, "text/plain")})
        self.assertEqual(res.status_code, 400, res.text)
        self.review.assert_not_called()


if __name__ == "__main__":
    unittest.main()
