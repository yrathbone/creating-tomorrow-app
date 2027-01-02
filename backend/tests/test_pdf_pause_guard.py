"""Guard: PDF uploads stay paused until the founder approves reopening them.

The PDF reader has a known, unfixed problem, so the live site refuses PDFs. Other drafts overlap this code. These tests fail if a
later change turns PDF uploads back on, drops the pause, or adds an upload route that nobody has checked for the pause.

If one fails, do not edit it to make it pass. Keep the pause. Remove this guard only with a patched PDF reader and the founder's
yes to reopening PDF uploads.
"""
import io
import json
import os
import unittest
from pathlib import Path
from unittest import mock

from fastapi.testclient import TestClient
from pypdf import PdfWriter

import abuse_guard
import main
import pdf_intake

REPO_ROOT = Path(__file__).resolve().parents[2]

# Every route that takes a file. Before adding one here, make it call pdf_intake.check_upload before it reads or forwards the
# file, and add a refusal test for it in test_pdf_intake_pause.py (or the career tests).
UPLOAD_ROUTES = {
    "/api/analyze",
    "/api/career/linkedin-build",
    "/api/career/resume-start",
    "/api/elevate-start",
    "/api/prepare",
    "/api/profile-review",
    "/api/refine",
}


def routes_that_take_a_file() -> set[str]:
    schema = main.app.openapi()
    components = schema.get("components", {}).get("schemas", {})

    def takes_a_file(node) -> bool:
        if isinstance(node, dict):
            if node.get("format") == "binary" or "contentMediaType" in node:
                return True
            if "$ref" in node:
                return takes_a_file(components.get(node["$ref"].rsplit("/", 1)[-1], {}))
            return any(takes_a_file(child) for child in node.values())
        if isinstance(node, list):
            return any(takes_a_file(child) for child in node)
        return False

    return {
        path
        for path, operations in schema["paths"].items()
        for operation in operations.values()
        if takes_a_file(operation.get("requestBody", {}))
    }


class PdfUploadsStayPaused(unittest.TestCase):
    def setUp(self):
        # The production default: the setting is not given.
        patcher = mock.patch.dict(os.environ)
        patcher.start()
        self.addCleanup(patcher.stop)
        os.environ.pop("CT_PDF_INTAKE_ENABLED", None)
        abuse_guard.reset()
        self.addCleanup(abuse_guard.reset)
        self.client = TestClient(main.app, raise_server_exceptions=False)

    def test_the_site_reports_pdf_uploads_as_off(self):
        res = self.client.get("/api/pdf-intake-config")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(json.loads(res.content), {"pdf_intake_enabled": False})

    def test_a_pdf_upload_is_refused(self):
        writer = PdfWriter()
        writer.add_blank_page(width=200, height=200)
        pdf = io.BytesIO()
        writer.write(pdf)
        with mock.patch("turnstile.enabled", return_value=False):
            res = self.client.post("/api/refine", files={"resume_file": ("resume.pdf", pdf.getvalue(), "application/pdf")})
        self.assertEqual(res.status_code, 400, res.text)
        self.assertEqual(res.json()["detail"], pdf_intake.PDF_PAUSED_MESSAGE)

    def test_the_hosting_file_does_not_turn_pdf_uploads_on(self):
        self.assertNotIn("CT_PDF_INTAKE_ENABLED", (REPO_ROOT / "render.yaml").read_text(encoding="utf-8"))

    def test_no_upload_route_has_appeared_without_being_checked(self):
        self.assertEqual(routes_that_take_a_file(), UPLOAD_ROUTES)


if __name__ == "__main__":
    unittest.main()
