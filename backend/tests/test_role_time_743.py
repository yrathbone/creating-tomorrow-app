"""(#743) The job comparison gets the time in each role worked out from the saved dates, so the AI never has to guess it.

Before this, the comparison was sent the saved date strings and no current date, so a role saved as "04/25 – Present" could be
described as under a year old long after that. All people, roles and dates here are made up; no network and no real AI call.

Run from the backend folder:  python -m unittest tests.test_role_time_743 -v
"""
import datetime
import os
import types
import unittest
from unittest import mock

from career import job_match, routes
from career.role_time import describe_role_time
from models import CareerProfile, Experience
from tests.test_ownership import SUB_A, OwnershipTestCase

TODAY = datetime.date(2027, 1, 2)


def span(start, end, today=TODAY):
    return describe_role_time(start, end, today)


class TimeFromSavedDates(unittest.TestCase):
    def test_current_role_is_counted_to_the_last_full_month(self):
        self.assertEqual(span("04/25", "Present"), "about 21 months (1 year and 9 months), April 2025 to now")

    def test_the_same_month_is_read_from_every_saved_form(self):
        for start in ("04/25", "4/25", "04/2025", "04-2025", "2025-04", "2025-04-15", "04/15/2025", "April 2025", "Apr 2025",
                      "Apr. 2025", "april, 2025", "April 15, 2025", "Apr '25", "04 / 25"):
            with self.subTest(start=start):
                self.assertEqual(span(start, "Present"), "about 21 months (1 year and 9 months), April 2025 to now")

    def test_every_saved_word_for_a_current_role(self):
        for end in ("Present", "present", "Current", "currently", "Now", "Ongoing", "to date", "Present."):
            with self.subTest(end=end):
                self.assertEqual(span("04/25", end), "about 21 months (1 year and 9 months), April 2025 to now")

    def test_finished_role_counts_its_first_and_last_month(self):
        self.assertEqual(span("01/24", "12/24"), "about 12 months (1 year), January 2024 to December 2024")
        self.assertEqual(span("03/24", "03/24"), "about 1 month, March 2024 to March 2024")
        self.assertEqual(span("06/98", "05/00"), "about 24 months (2 years), June 1998 to May 2000")

    def test_role_started_this_month(self):
        self.assertEqual(span("01/27", "Present"), "less than 1 month, it started in January 2027")

    def test_end_date_that_has_not_arrived_is_counted_only_to_now(self):
        self.assertEqual(span("08/26", "06/27"), "about 5 months, August 2026 to now (the saved end date, June 2027, is still ahead)")

    def test_missing_end_date_is_reported_not_filled_in(self):
        for end in (None, "", "   "):
            with self.subTest(end=end):
                self.assertEqual(span("04/25", end), "not known: no end date is saved, so do not treat this role as current or finished")

    def test_missing_start_date_and_no_dates(self):
        self.assertEqual(span(None, "Present"), "not known: no start date is saved")
        self.assertEqual(span("", "12/24"), "not known: no start date is saved")
        self.assertEqual(span(None, None), "not known: no dates are saved")

    def test_unreadable_impossible_and_out_of_order_dates_are_reported(self):
        for start, end, expected in (
            ("spring 2024", "Present", "not known: the saved start date cannot be read as a month or year"),
            ("13/25", "Present", "not known: the saved start date cannot be read as a month or year"),
            ("Present", "Present", "not known: the saved start date cannot be read as a month or year"),
            ("04/25", "a while ago", "not known: the saved end date cannot be read as a month or year"),
            ("05/25", "01/25", "not known: the saved end date is before the start date"),
            ("03/27", "Present", "not known: the saved start date is after today"),
        ):
            with self.subTest(start=start, end=end):
                self.assertEqual(span(start, end), expected)

    def test_years_without_months_give_only_the_certain_minimum(self):
        self.assertEqual(span("2021", "2023"), "at least 14 months; only the year is saved for a date, so the exact length is not known")
        self.assertEqual(span("2025", "Present"), "at least 13 months; only the year is saved for a date, so the exact length is not known")
        self.assertEqual(span("04/21", "2023"), "at least 22 months; only the year is saved for a date, so the exact length is not known")
        self.assertEqual(span("2021", "06/23"), "at least 19 months; only the year is saved for a date, so the exact length is not known")
        # An end year that is this year may not have arrived, so only the months already finished are certain.
        self.assertEqual(span("04/25", "2027"), "at least 21 months; only the year is saved for a date, so the exact length is not known")
        for start, end in (("2023", "2023"), ("2026", "Present"), ("2027", "Present")):
            with self.subTest(start=start, end=end):
                self.assertEqual(span(start, end), "not known: only the year is saved for a date")


class FixedDate(datetime.date):
    @classmethod
    def today(cls):
        return cls(TODAY.year, TODAY.month, TODAY.day)


REPORT = {
    "job_title": "Teller",
    "match_report": {"match_level": "Average", "match_rationale": "Synthetic.", "strengths": [],
                     "required_qualification_gaps": [], "requirements_met": []},
    "categories": [],
    "questions": [{"id": f"q{i}", "category": "c", "question": "Synthetic question?"} for i in range(3)],
}
POSTING = "Teller wanted. Two years of cash handling experience and customer service are required for this synthetic role."


class JobComparisonIsGivenTheTime(OwnershipTestCase):
    def setUp(self):
        super().setUp()
        self.onboard(self.a)
        profile_id = self.profile_id_for(SUB_A)
        with self.Session() as s:
            s.add_all([
                Experience(career_profile_id=profile_id, title="Synthetic Teller", organization="Example Bank",
                           start_date="04/25", end_date="Present"),
                Experience(career_profile_id=profile_id, title="Synthetic Clerk", organization="Example Shop", start_date="04/25"),
            ])
            s.commit()

    def compare(self):
        client = mock.MagicMock()
        client.messages.create.return_value = types.SimpleNamespace(
            stop_reason="tool_use", usage=None,
            content=[types.SimpleNamespace(type="tool_use", name="submit_job_comparison", input=REPORT)])
        with mock.patch("anthropic.Anthropic", return_value=client), mock.patch.object(job_match, "log_usage"), \
                mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "synthetic-test-key"}), mock.patch.object(routes, "date", FixedDate):
            response = self.call("POST", "/job-compare", self.a, json={"job_description": POSTING})
        self.assertEqual(response.status_code, 200, response.text)
        kwargs = client.messages.create.call_args.kwargs
        return kwargs["system"], kwargs["messages"][0]["content"]

    def test_the_request_carries_the_worked_out_time_under_each_role(self):
        system, user = self.compare()
        self.assertIn("Dates are counted as of January 2027.", user)
        self.assertIn("- Synthetic Teller at Example Bank (04/25 – Present)\n"
                      "  * Time in this role: about 21 months (1 year and 9 months), April 2025 to now\n", user)
        self.assertIn("- Synthetic Clerk at Example Shop (04/25)\n"
                      "  * Time in this role: not known: no end date is saved, so do not treat this role as current or finished\n", user)
        self.assertIn('"Time in this role"', system)  # the instruction names the line the profile uses

    def test_other_features_are_sent_the_same_profile_text_as_before(self):
        # The resume tools check figures against this text, so worked-out numbers must not become "evidence" there.
        with self.Session() as s:
            profile = s.get(CareerProfile, self.profile_id_for(SUB_A))
            text = routes._build_profile_text(s, profile)
        self.assertNotIn("Time in this role", text)
        self.assertNotIn("counted as of", text)
        self.assertTrue(text.startswith("EXPERIENCE:\n"))


if __name__ == "__main__":
    unittest.main()
