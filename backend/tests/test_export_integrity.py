"""Export integrity for the Career Profile (#530): a data file or readable copy never looks complete when it is not.

A table the database verifies is missing (its migration is not applied yet) still exports, and the export says so in plain words.
Any other database failure (a dropped connection, an unknown error) refuses the whole export with a retry-safe 503: nothing is
written, no partial file is returned, and nothing that could not be read is shown as empty. Failures are injected at the SQL layer
with synthetic data only, so the real queries, ownership checks and Word builder all run. Same real-token harness as the ownership suite.

Run from the backend folder:  py -3.12 -m unittest discover -s tests -t .
"""
import base64
import io
import re
import sqlite3
import unittest
from contextlib import contextmanager

import docx
from sqlalchemy import event

from models import Application, CareerProfile, Opportunity, OpportunityDocument
from tests.test_ownership import SUB_A, SUB_B, OwnershipTestCase

DROPPED = "server closed the connection unexpectedly"
RETRY = "try again"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
UPGRADE_NOTE = "database upgrade has not been applied"

# Statements that read each part, matched against the SQL the real query sends.
APPLICATIONS = r"\bFROM applications\b"
OPPORTUNITIES = r"\bFROM opportunities\b"
DOCUMENTS = r"\bFROM opportunity_documents\b"
NAME_AND_CONTACT = r"career_profiles\.display_name"
SAVED_LINKS = r"career_profiles\.profile_links"


def docx_text(content: bytes) -> str:
    """Every paragraph and table cell of a Word file, as plain text."""
    document = docx.Document(io.BytesIO(content))
    parts = [p.text for p in document.paragraphs]
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                parts.append(cell.text)
    return "\n".join(parts)


class ExportTestBase(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        self.onboard(self.b)
        res = self.call("PUT", "/profile/summary", self.a, json={"headline": "Synthetic headline A", "summary": "Synthetic summary A."})
        self.assertEqual(res.status_code, 200, res.text)
        self.seed(SUB_A, "A")
        self.seed(SUB_B, "B")

    def seed(self, sub, label):
        """One synthetic person's saved parts: a profile name, contact line and link, an application, a saved job and its approved document."""
        pid = self.profile_id_for(sub)
        with self.Session() as s:
            profile = s.get(CareerProfile, pid)
            profile.display_name = f"Synthetic {label} Example"
            profile.contact_line = f"synthetic-{label.lower()}@example.com"
            profile.profile_links = [{"kind": "linkedin", "label": "", "url": f"https://example.com/in/synthetic-{label.lower()}"}]
            application = Application(career_profile_id=pid, job_title=f"Synthetic {label} analyst role", company=f"Example {label} Co",
                                      applied_on="2026-12-01", status="applied")
            opportunity = Opportunity(career_profile_id=pid, title=f"Synthetic {label} saved job", employer=f"Example {label} Employer",
                                      job_url=f"https://example.com/jobs/{label.lower()}", dedupe_key=label.lower() * 64, state="saved")
            s.add_all([application, opportunity])
            s.flush()
            s.add(OpportunityDocument(opportunity_id=opportunity.id, career_profile_id=pid, resume_snapshot={"name": "Synthetic"},
                                      layout="classic", template="classic", ats_mode=False, renderer="test",
                                      content_sha256="c" * 64, docx=f"synthetic-{label}-docx".encode()))
            s.commit()

    @contextmanager
    def failing(self, pattern, error):
        """While the block runs, every SQL statement matching `pattern` raises `error`, as the database would. Everything else runs for real."""
        engine = self.Session.kw["bind"]
        rx = re.compile(pattern)

        def hook(conn, cursor, statement, parameters, context, executemany):
            if rx.search(statement):
                raise error

        event.listen(engine, "before_cursor_execute", hook)
        try:
            yield
        finally:
            event.remove(engine, "before_cursor_execute", hook)

    def export(self, who=None):
        return self.call("GET", "/export", who or self.a)

    def word(self, who=None):
        return self.call("GET", "/export/readable", who or self.a)


class ExportDataFileIntegrity(ExportTestBase):
    def test_the_data_file_contains_every_saved_part_for_the_owner_and_nobody_else(self):
        res = self.export()
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual([a["job_title"] for a in data["applications"]], ["Synthetic A analyst role"])
        self.assertEqual([o["title"] for o in data["opportunities"]], ["Synthetic A saved job"])
        self.assertEqual([d["job_title"] for d in data["approved_documents"]], ["Synthetic A saved job"])
        self.assertEqual(base64.b64decode(data["approved_documents"][0]["docx_base64"]), b"synthetic-A-docx")
        self.assertEqual(data["professional_profile"], {"headline": "Synthetic headline A", "summary": "Synthetic summary A."})
        for key in ("applications_unavailable", "opportunities_unavailable", "approved_documents_unavailable", "professional_profile_unavailable"):
            self.assertNotIn(key, data)
        self.assertNotIn("Synthetic B", res.text)

        other = self.export(self.b)
        self.assertEqual(other.status_code, 200, other.text)
        self.assertNotIn("Synthetic A", other.text)

    def test_a_verified_missing_applications_table_is_labeled_and_never_shown_as_an_empty_list(self):
        with self.failing(APPLICATIONS, sqlite3.OperationalError("no such table: applications")):
            res = self.export()
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["applications"], [])
        self.assertIn("could not be included", data["applications_unavailable"])
        self.assertIn(UPGRADE_NOTE, data["applications_unavailable"])
        self.assertEqual([o["title"] for o in data["opportunities"]], ["Synthetic A saved job"], "the rest of the export is still complete")

    def test_a_verified_missing_saved_job_table_is_labeled(self):
        with self.failing(OPPORTUNITIES, sqlite3.OperationalError("no such table: opportunities")):
            res = self.export()
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["opportunities"], [])
        self.assertIn(UPGRADE_NOTE, data["opportunities_unavailable"])

    def test_a_verified_missing_approved_document_table_is_labeled(self):
        with self.failing(DOCUMENTS, sqlite3.OperationalError("no such table: opportunity_documents")):
            res = self.export()
        self.assertEqual(res.status_code, 200, res.text)
        data = res.json()
        self.assertEqual(data["approved_documents"], [])
        self.assertIn(UPGRADE_NOTE, data["approved_documents_unavailable"])

    def test_a_dropped_connection_refuses_the_whole_export_for_every_saved_part(self):
        for pattern in (APPLICATIONS, OPPORTUNITIES, DOCUMENTS):
            with self.subTest(pattern=pattern), self.failing(pattern, sqlite3.OperationalError(DROPPED)):
                res = self.export()
                self.assertEqual(res.status_code, 503, res.text)
                self.assertIn(RETRY, res.json()["detail"])
                self.assertNotIn("exported_at", res.text, "no partial export is returned")
                self.assertNotIn(DROPPED, res.text)
                self.assertNotIn("sqlite", res.text.lower())

    def test_an_unrecognised_database_error_is_never_taken_for_a_missing_table(self):
        with self.failing(APPLICATIONS, sqlite3.DatabaseError("database disk image is malformed")):
            res = self.export()
        self.assertEqual(res.status_code, 503, res.text)
        self.assertNotIn("exported_at", res.text)

    def test_the_log_names_the_error_class_but_never_the_database_text(self):
        with self.failing(APPLICATIONS, sqlite3.OperationalError(DROPPED)):
            with self.assertLogs("career.routes", level="ERROR") as logs:
                res = self.export()
        self.assertEqual(res.status_code, 503, res.text)
        joined = "\n".join(logs.output)
        self.assertIn("OperationalError", joined)
        self.assertNotIn(DROPPED, joined)


class ExportReadableCopyIntegrity(ExportTestBase):
    def test_the_readable_copy_shows_the_saved_parts_for_the_owner_only(self):
        res = self.word()
        self.assertEqual(res.status_code, 200, res.text)
        self.assertEqual(res.headers["content-type"], DOCX)
        text = docx_text(res.content)
        for expected in ("Synthetic A Example", "synthetic-a@example.com", "example.com/in/synthetic-a", "Synthetic headline A",
                         "Synthetic summary A.", "Synthetic A analyst role", "Synthetic A saved job"):
            self.assertIn(expected, text)
        self.assertNotIn("could not be included", text)
        self.assertNotIn("Synthetic B", text)

    def test_a_verified_missing_applications_table_is_said_plainly_and_not_shown_as_none(self):
        with self.failing(APPLICATIONS, sqlite3.OperationalError("no such table: applications")):
            res = self.word()
        self.assertEqual(res.status_code, 200, res.text)
        text = docx_text(res.content)
        self.assertIn("Applications you are tracking could not be included", text)
        self.assertNotIn("No applications saved yet.", text)

    def test_a_verified_missing_approved_document_table_is_said_plainly_and_not_shown_as_none(self):
        with self.failing(DOCUMENTS, sqlite3.OperationalError("no such table: opportunity_documents")):
            res = self.word()
        self.assertEqual(res.status_code, 200, res.text)
        text = docx_text(res.content)
        self.assertIn("Approved resume documents for saved jobs could not be included", text)
        self.assertNotIn("No approved documents saved yet.", text)

    def test_a_dropped_connection_returns_no_copy_for_the_saved_parts(self):
        for pattern in (APPLICATIONS, DOCUMENTS):
            with self.subTest(pattern=pattern), self.failing(pattern, sqlite3.OperationalError(DROPPED)):
                res = self.word()
                self.assertEqual(res.status_code, 503, res.text)
                self.assertNotIn(DOCX, res.headers.get("content-type", ""))
                self.assertIn(RETRY, res.json()["detail"])

    def test_a_dropped_connection_while_reading_the_name_and_contact_returns_no_copy(self):
        with self.failing(NAME_AND_CONTACT, sqlite3.OperationalError(DROPPED)):
            res = self.word()
        self.assertEqual(res.status_code, 503, res.text)
        self.assertNotIn(DOCX, res.headers.get("content-type", ""))
        self.assertIn(RETRY, res.json()["detail"])

    def test_a_verified_missing_name_and_contact_columns_are_labeled_in_the_copy(self):
        with self.failing(NAME_AND_CONTACT, sqlite3.OperationalError("no such column: career_profiles.display_name")):
            res = self.word()
        self.assertEqual(res.status_code, 200, res.text)
        text = docx_text(res.content)
        self.assertIn("Your name and contact line could not be included", text)
        self.assertNotIn("Synthetic A Example", text)
        self.assertNotIn("synthetic-a@example.com", text)
        self.assertIn("Synthetic A analyst role", text, "the rest of the copy is still complete")

    def test_a_verified_missing_saved_links_column_is_labeled_and_the_links_are_not_shown(self):
        with self.failing(SAVED_LINKS, sqlite3.OperationalError("no such column: career_profiles.profile_links")):
            res = self.word()
        self.assertEqual(res.status_code, 200, res.text)
        text = docx_text(res.content)
        self.assertIn("Your saved links could not be included", text)
        self.assertNotIn("example.com/in/synthetic-a", text)
        self.assertIn("synthetic-a@example.com", text)

    def test_a_dropped_connection_while_reading_saved_links_returns_no_copy(self):
        with self.failing(SAVED_LINKS, sqlite3.OperationalError(DROPPED)):
            res = self.word()
        self.assertEqual(res.status_code, 503, res.text)
        self.assertNotIn(DOCX, res.headers.get("content-type", ""))
        self.assertIn(RETRY, res.json()["detail"])


if __name__ == "__main__":
    unittest.main()
