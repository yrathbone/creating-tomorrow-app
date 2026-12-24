"""The readable Word copy of a saved Career Profile: formats what is saved, adds and invents nothing."""
import io
import unittest

from docx import Document

from profile_copy import build_profile_copy_bytes, pretty_date
from tests.test_ownership import OwnershipTestCase

SAMPLE = {
    "exported_at": "2026-10-09T01:19:44.808945+00:00",
    "experiences": [
        {"title": "Treasury Management Officer", "organization": "JPMorgan Chase", "location": None, "start_date": "06/26", "end_date": "Present",
         "description": "Cultivate client relationships.\nLead executive discovery sessions.\n\nNegotiated contract terms", "verified": True},
        {"title": "Analyst", "organization": "Acme", "location": "Chicago, IL", "start_date": "01/20", "end_date": "12/21", "description": "", "verified": False},
    ],
    "education": [
        {"institution": "Illinois Institute of Technology", "degree": "M.S.", "field_of_study": "Applied Information Technology", "graduation_date": "In Progress, 2028"},
        {"institution": "University of Maryland Global Campus", "degree": "Accounting Foundation Certificate", "field_of_study": None, "graduation_date": "2023"},
    ],
    "certifications": [
        {"name": "Certified Treasury Professional (CTP)", "issuer": None, "date": "In Progress"},
        {"name": "Google Data Analytics", "issuer": "Google", "date": None},
    ],
    "skills": [{"name": "Treasury"}, {"name": "api design"}, {"name": "Treasury"}, {"name": "Analytics"}],
    "languages": [{"name": "Spanish", "proficiency": "Fluent"}],
    "applications": [{"job_title": "Product Lead", "company": "Contoso", "applied_on": "2026-10-01", "status": "Applied", "notes": "Referred by a friend"}],
    "scan_history": [{"id": 7, "scan_type": "job_comparison", "job_title": "Product Lead", "summary_text": "Strong fit.\nTwo gaps.", "created_at": "2026-10-02T15:00:00+00:00"}],
    "resume_versions": [{"id": 3, "scan_history_id": 7, "resume_data": {"name": "Yovana Rathbone"}, "created_at": "2026-10-03T15:00:00+00:00"}],
}


def text_of(docx_bytes):
    doc = Document(io.BytesIO(docx_bytes))
    cells = [c.text for t in doc.tables for row in t.rows for c in row.cells]
    return [p.text for p in doc.paragraphs], cells


class ReadableCopyTests(unittest.TestCase):
    def setUp(self):
        self.paragraphs, self.cells = text_of(build_profile_copy_bytes(SAMPLE, "Yovana Rathbone", "Chicago, IL | 555-0100 | me@example.com"))
        self.text = "\n".join(self.paragraphs)

    def test_it_is_a_word_document_not_data(self):
        raw = build_profile_copy_bytes(SAMPLE, "Yovana Rathbone", None)
        self.assertEqual(raw[:2], b"PK")  # a .docx is a zip
        self.assertNotIn('"exported_at"', self.text)
        self.assertNotIn("created_at", self.text)

    def test_name_contact_and_date_are_at_the_top(self):
        self.assertEqual(self.paragraphs[0], "Yovana Rathbone")
        self.assertIn("Chicago, IL | 555-0100 | me@example.com", self.text)
        self.assertIn("as of Oct 9, 2026", self.text)

    def test_sections_are_there_in_plain_words(self):
        for heading in ("WORK EXPERIENCE", "EDUCATION", "CERTIFICATIONS", "SKILLS (3)", "LANGUAGES", "APPLICATIONS YOU ARE TRACKING", "SCANS YOU HAVE RUN", "RESUMES YOU HAVE BUILT"):
            self.assertIn(heading, self.paragraphs)

    def test_each_line_of_a_role_description_becomes_its_own_bullet(self):
        self.assertIn("Treasury Management Officer at JPMorgan Chase", self.text)
        self.assertIn("06/26 to Present", self.text)
        for line in ("Cultivate client relationships.", "Lead executive discovery sessions.", "Negotiated contract terms"):
            self.assertIn(line, self.paragraphs)
        self.assertEqual(self.paragraphs.count("Lead executive discovery sessions."), 1)

    def test_unconfirmed_roles_are_marked_and_confirmed_ones_are_not(self):
        self.assertIn("Chicago, IL · 01/20 to 12/21 · not yet confirmed by you", self.paragraphs)
        self.assertNotIn("not yet confirmed by you", [p for p in self.paragraphs if "06/26" in p][0])

    def test_education_and_certifications_skip_empty_parts(self):
        self.assertIn("M.S., Applied Information Technology · Illinois Institute of Technology · In Progress, 2028", self.paragraphs)
        self.assertIn("Accounting Foundation Certificate · University of Maryland Global Campus · 2023", self.paragraphs)
        self.assertIn("Certified Treasury Professional (CTP) · In Progress", self.paragraphs)
        self.assertIn("Google Data Analytics · Google", self.paragraphs)

    def test_skills_are_one_sorted_list_without_repeats(self):
        self.assertIn("Analytics, api design, Treasury", self.paragraphs)

    def test_applications_table_and_history_are_readable(self):
        self.assertIn("Contoso", self.cells)
        self.assertIn("Referred by a friend", self.cells)
        self.assertIn("Job comparison: Product Lead", self.paragraphs)
        self.assertIn("Oct 2, 2026", self.paragraphs)
        self.assertIn("Strong fit.", self.paragraphs)
        self.assertIn("Oct 3, 2026 · for Product Lead · Yovana Rathbone", self.paragraphs)

    def test_an_empty_profile_says_so_and_never_crashes(self):
        paragraphs, cells = text_of(build_profile_copy_bytes({"exported_at": "2026-10-09T00:00:00+00:00"}, None, None))
        self.assertEqual(paragraphs[0], "My Career Profile")
        for what in ("roles", "education", "certifications", "skills", "applications", "scans", "resumes"):
            self.assertIn(f"No {what} saved yet.", paragraphs)

    def test_a_missing_languages_table_is_stated_not_hidden(self):
        data = dict(SAMPLE, languages=[], languages_unavailable="Languages could not be included: the database upgrade has not been applied.")
        paragraphs, _ = text_of(build_profile_copy_bytes(data))
        self.assertIn("Languages could not be included: the database upgrade has not been applied.", paragraphs)

    def test_pretty_date(self):
        self.assertEqual(pretty_date("2026-10-09T01:19:44.808945+00:00"), "Oct 9, 2026")
        self.assertEqual(pretty_date(None), "")
        self.assertEqual(pretty_date("sometime"), "sometime")


if __name__ == "__main__":
    unittest.main()


class NoRestorePromise(unittest.TestCase):
    """The readable copy must not imply a complete export, or that anything can be restored or imported (there is no such feature)."""

    def test_the_closing_line_names_the_data_backup_without_promising_a_restore_or_a_complete_copy(self):
        paragraphs, cells = text_of(build_profile_copy_bytes(SAMPLE, "Yovana Rathbone", "Chicago, IL | 555-0100 | me@example.com"))
        text = "\n".join(paragraphs + cells)
        self.assertIn("Export data (.json)", text)
        for banned in ("restored", "restore", "moved", "complete copy", "full data backup", "import"):
            self.assertNotIn(banned, text.lower(), banned)


# -- #415 P2: the readable copy shows the headline and summary, volunteer service and military service as saved ----------------

SERVICES = dict(
    SAMPLE,
    professional_profile={"headline": "Treasury operations lead", "summary": "Runs payment controls for regional banks.\nLeads cross-team reviews."},
    volunteer_services=[{
        "organization": "Riverside Food Pantry", "role": "Shift volunteer", "start_date": "06/22", "end_date": "09/23",
        "duties": "Packed food boxes.\nCoordinated 40 weekly shifts.", "achievements": "Trained 12 new volunteers.",
        "transferable_skills": [{"skill": "Scheduling", "evidence": "Coordinated 40 weekly shifts."}], "include_in_linkedin": True,
    }],
    military_services=[{
        "organization": "Example Signal Company", "role": "Communications specialist", "start_date": "06/15", "end_date": "06/19",
        "duties": "Maintained radio networks.", "achievements": "", "transferable_skills": [], "include_in_linkedin": False,
    }],
)


class ServiceSectionsAndHeadline(unittest.TestCase):
    def setUp(self):
        self.paragraphs, _ = text_of(build_profile_copy_bytes(SERVICES, "Yovana Rathbone", None))
        self.text = "\n".join(self.paragraphs)

    def test_the_saved_headline_and_summary_come_before_work_experience(self):
        self.assertIn("PROFESSIONAL HEADLINE AND SUMMARY", self.paragraphs)
        self.assertIn("Treasury operations lead", self.paragraphs)
        self.assertIn("Runs payment controls for regional banks.", self.paragraphs)
        self.assertIn("Leads cross-team reviews.", self.paragraphs)
        self.assertLess(self.paragraphs.index("PROFESSIONAL HEADLINE AND SUMMARY"), self.paragraphs.index("WORK EXPERIENCE"))

    def test_a_volunteer_record_is_shown_as_unpaid_service_with_its_linkedin_choice(self):
        self.assertIn("VOLUNTEER SERVICE", self.paragraphs)
        self.assertIn("Shift volunteer at Riverside Food Pantry", self.paragraphs)
        self.assertIn("06/22 to 09/23 · unpaid", self.paragraphs)
        self.assertIn("Included in the LinkedIn draft as volunteer service.", self.paragraphs)
        self.assertIn("Packed food boxes.", self.paragraphs)
        self.assertIn("Achievement: Trained 12 new volunteers.", self.paragraphs)
        self.assertIn("Transferable skill: Scheduling (evidence: \u201cCoordinated 40 weekly shifts.\u201d)", self.paragraphs)

    def test_a_military_record_has_its_own_heading_and_is_not_labelled_unpaid(self):
        self.assertIn("MILITARY SERVICE", self.paragraphs)
        self.assertIn("Communications specialist at Example Signal Company", self.paragraphs)
        self.assertIn("06/15 to 06/19", self.paragraphs)  # exact paragraph: no "unpaid" added to military service
        self.assertIn("Not in the LinkedIn draft.", self.paragraphs)
        self.assertIn("Maintained radio networks.", self.paragraphs)

    def test_the_new_wording_keeps_the_no_restore_promise_rule(self):
        for banned in ("restored", "restore", "moved", "complete copy", "full data backup", "import"):
            self.assertNotIn(banned, self.text.lower(), banned)

    def test_the_optional_sections_are_left_out_when_nothing_is_saved(self):
        paragraphs, _ = text_of(build_profile_copy_bytes(SAMPLE, "Yovana Rathbone", None))
        for heading in ("VOLUNTEER SERVICE", "MILITARY SERVICE", "PROFESSIONAL HEADLINE AND SUMMARY"):
            self.assertNotIn(heading, paragraphs)

    def test_an_unavailable_service_table_is_stated_not_hidden(self):
        note = "Volunteer service records could not be included: the database upgrade has not been applied."
        paragraphs, _ = text_of(build_profile_copy_bytes(dict(SAMPLE, volunteer_services_unavailable=note)))
        self.assertIn("VOLUNTEER SERVICE", paragraphs)
        self.assertIn(note, paragraphs)


class ReadableCopyRoute(OwnershipTestCase):
    """GET /export/readable serves the saved records in the Word file, and only the caller's own."""

    def test_saved_records_and_the_headline_reach_the_word_download(self):
        self.onboard(self.a)
        self.assertEqual(self.call("PUT", "/profile/summary", self.a,
                                   json={"headline": "Treasury operations lead", "summary": "Runs payment controls."}).status_code, 200)
        self.assertEqual(self.call("POST", "/volunteer-services", self.a, json={
            "organization": "Riverside Food Pantry", "role": "Shift volunteer", "duties": "Packed food boxes.", "include_in_linkedin": True}).status_code, 200)
        self.assertEqual(self.call("POST", "/military-services", self.a, json={
            "organization": "Example Signal Company", "role": "Communications specialist"}).status_code, 200)
        res = self.call("GET", "/export/readable", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        paragraphs, _ = text_of(res.content)
        self.assertIn("Treasury operations lead", paragraphs)
        self.assertIn("Runs payment controls.", paragraphs)
        self.assertIn("Shift volunteer at Riverside Food Pantry", paragraphs)
        self.assertIn("Packed food boxes.", paragraphs)
        self.assertIn("Included in the LinkedIn draft as volunteer service.", paragraphs)
        self.assertIn("Communications specialist at Example Signal Company", paragraphs)

    def test_another_members_service_records_are_not_in_this_members_download(self):
        self.onboard(self.a)
        self.onboard(self.b)
        self.assertEqual(self.call("POST", "/volunteer-services", self.b, json={
            "organization": "Other Charity", "role": "Board member", "duties": "Reviews budgets."}).status_code, 200)
        res = self.call("GET", "/export/readable", self.a)
        self.assertEqual(res.status_code, 200, res.text)
        paragraphs, cells = text_of(res.content)
        self.assertNotIn("VOLUNTEER SERVICE", paragraphs)
        self.assertNotIn("Other Charity", "\n".join(paragraphs + cells))


# -- #528 item 3: the saved headline and summary section, its unavailable note, and partly filled text (synthetic data only) ----

class ProfessionalSectionCopy(unittest.TestCase):
    NOTE = "The headline and summary could not be included: the database upgrade has not been applied."

    def paragraphs_for(self, professional, unavailable=None):
        data = dict(SAMPLE, professional_profile=professional)
        if unavailable:
            data["professional_profile_unavailable"] = unavailable
        return text_of(build_profile_copy_bytes(data, "Yovana Rathbone", None))[0]

    def test_a_summary_without_a_headline_adds_no_empty_line_and_keeps_each_line(self):
        paragraphs = self.paragraphs_for({"headline": "", "summary": "Line one\n\n   Line   two  \n"})
        at = paragraphs.index("PROFESSIONAL HEADLINE AND SUMMARY")
        self.assertEqual(paragraphs[at + 1:at + 3], ["Line one", "Line two"])
        self.assertNotIn("", paragraphs[at + 1:paragraphs.index("WORK EXPERIENCE")])

    def test_a_headline_alone_is_shown_in_plain_words_with_no_summary_lines(self):
        paragraphs = self.paragraphs_for({"headline": "  Data   analyst  ", "summary": None})
        at = paragraphs.index("PROFESSIONAL HEADLINE AND SUMMARY")
        self.assertEqual(paragraphs[at + 1], "Data analyst")
        self.assertEqual(paragraphs[at + 2], "WORK EXPERIENCE")

    def test_an_unavailable_note_is_stated_under_the_heading_once_and_no_text_is_invented(self):
        paragraphs = self.paragraphs_for({"headline": None, "summary": None}, unavailable=self.NOTE)
        at = paragraphs.index("PROFESSIONAL HEADLINE AND SUMMARY")
        self.assertEqual(paragraphs[at + 1], self.NOTE)
        self.assertLess(at, paragraphs.index("WORK EXPERIENCE"))
        self.assertEqual(paragraphs.count(self.NOTE), 1)

    def test_nothing_saved_and_no_note_leaves_the_section_out(self):
        paragraphs = self.paragraphs_for({"headline": None, "summary": " \n "})
        self.assertNotIn("PROFESSIONAL HEADLINE AND SUMMARY", paragraphs)
