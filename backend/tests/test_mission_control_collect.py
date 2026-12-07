"""Offline checks for the read-only Mission Control evidence collector (.github/scripts/mission_control_collect.py).

Synthetic fixtures and an in-memory fake GET transport only. No network, no GitHub token, no Projects call.
"""
import importlib.util
import json
import re
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / ".github" / "scripts" / "mission_control_collect.py"

_spec = importlib.util.spec_from_file_location("mission_control_collect", SCRIPT)
collect_mod = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(collect_mod)
sync = collect_mod.sync

REPO = sync.EXPECTED_REPO
HEAD = "b" * 40
CODEX = "chatgpt-codex-connector[bot]"
FOUNDER = "yrathbone"
STARTED = "[CLAUDE STARTED] Assignment picked up."
COMPLETED = "[CLAUDE COMPLETED] Assignment done."


class FakeGitHub:
    """Maps an endpoint path (no query) to one object, an exception to raise, or ("pages", [page, page, ...])."""

    def __init__(self, routes):
        self.routes = routes
        self.calls = []

    def __call__(self, path):
        self.calls.append(path)
        base, _, query = path.partition("?")
        if base not in self.routes:
            raise collect_mod.ApiError(404)
        value = self.routes[base]
        if isinstance(value, BaseException):
            raise value
        if isinstance(value, tuple) and value and value[0] == "pages":
            match = re.search(r"(?:^|&)page=(\d+)", query)
            page = int(match.group(1)) if match else 1
            pages = value[1]
            return list(pages[page - 1]) if page <= len(pages) else []
        return value


def comment(cid, author, when, body):
    user = None if author is None else {"login": author}
    return {"id": cid, "user": user, "created_at": when, "body": body}


def label_event(eid, event, when, name=sync.CLAIM_LABEL):
    return {"id": eid, "event": event, "label": {"name": name}, "created_at": when}


def issue_record(number=351, labels=("claude-ready",)):
    return {"number": number, "labels": [{"name": name} for name in labels]}


def pr_record(number=297, state="open", merged_at=None, sha=HEAD):
    return {"number": number, "state": state, "merged_at": merged_at, "closed_at": None, "head": {"sha": sha}}


def codex_receipt(sha):
    return (
        "<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues. Delightful!\n\n"
        f"**Reviewed commit:** `{sha[:10]}`\n"
    )


def base_routes(issue=None, comments=None, events=None, pr=None, pr_comments=None):
    routes = {
        f"repos/{REPO}/issues/351": issue if issue is not None else issue_record(),
        f"repos/{REPO}/issues/351/comments": ("pages", [comments or []]),
        f"repos/{REPO}/issues/351/events": ("pages", [events or []]),
    }
    if pr is not None:
        routes[f"repos/{REPO}/pulls/297"] = pr
        routes[f"repos/{REPO}/issues/297/comments"] = ("pages", [pr_comments or []])
    return routes


def board_file(agent_stage=None):
    return {
        "owner": "yrathbone",
        "id": "PVT_synthetic",
        "field_id": "PVTSSF_synthetic",
        "field_name": "Agent Stage",
        "options": [{"name": label, "id": f"opt_{i}"} for i, label in enumerate(sync.DISPLAY_LABELS.values())],
        "items": {"351": {"repo": REPO, "item_id": "PVTI_351", "agent_stage": agent_stage}},
    }


class PaginationTests(unittest.TestCase):
    def test_all_pages_collected_in_order(self):
        first = [comment(i, FOUNDER, f"2026-12-07T10:{i % 60:02d}:00Z", "note") for i in range(1, 101)]
        second = [comment(i, FOUNDER, "2026-12-07T11:00:00Z", "note") for i in range(101, 201)]
        third = [comment(i, FOUNDER, "2026-12-07T12:00:00Z", "note") for i in range(201, 251)]
        gh = FakeGitHub(base_routes())
        gh.routes[f"repos/{REPO}/issues/351/comments"] = ("pages", [first, second, third])
        snap = collect_mod.collect(gh, issue_number=351, collected_at="2026-12-07T23:00:00Z")
        ids = [c["id"] for c in snap["assignments"][0]["comments"]]
        self.assertEqual(len(ids), 250)
        self.assertEqual(len(set(ids)), 250)
        self.assertEqual(ids[0], 1)
        self.assertEqual(ids[-1], 250)
        comment_calls = [c for c in gh.calls if "/issues/351/comments" in c]
        self.assertEqual(len(comment_calls), 3)
        self.assertIn("page=3", comment_calls[-1])

    def test_pagination_that_never_ends_fails_closed(self):
        full_page = [comment(i, FOUNDER, "2026-12-07T10:00:00Z", "x") for i in range(1, 101)]
        gh = FakeGitHub(base_routes())
        gh.routes[f"repos/{REPO}/issues/351/comments"] = ("pages", [full_page] * 50)
        with self.assertRaisesRegex(collect_mod.CollectionError, "evidence incomplete"):
            collect_mod.collect(gh, issue_number=351, max_pages=3)

    def test_non_list_page_fails_closed(self):
        gh = FakeGitHub(base_routes())
        gh.routes[f"repos/{REPO}/issues/351/comments"] = {"message": "not a list"}
        with self.assertRaisesRegex(collect_mod.CollectionError, "did not return a list"):
            collect_mod.collect(gh, issue_number=351)


class TargetValidationTests(unittest.TestCase):
    def test_wrong_repo_is_refused_before_any_read(self):
        gh = FakeGitHub(base_routes())
        with self.assertRaisesRegex(collect_mod.CollectionError, "refusing"):
            collect_mod.collect(gh, issue_number=351, repo="someone/else")
        self.assertEqual(gh.calls, [])

    def test_pull_request_cannot_be_the_assignment(self):
        issue = issue_record()
        issue["pull_request"] = {"url": "x"}
        with self.assertRaisesRegex(collect_mod.CollectionError, "is a pull request"):
            collect_mod.collect(FakeGitHub(base_routes(issue=issue)), issue_number=351)

    def test_issue_record_for_another_number_is_refused(self):
        with self.assertRaisesRegex(collect_mod.CollectionError, "does not match"):
            collect_mod.collect(FakeGitHub(base_routes(issue=issue_record(number=352))), issue_number=351)

    def test_pr_number_mismatch_is_refused(self):
        gh = FakeGitHub(base_routes(pr=pr_record(number=298)))
        with self.assertRaisesRegex(collect_mod.CollectionError, "does not match #297"):
            collect_mod.collect(gh, issue_number=351, pr_number=297)

    def test_short_or_missing_head_sha_is_refused(self):
        for bad in ("b" * 12, None, "Z" * 40):
            with self.subTest(sha=bad):
                gh = FakeGitHub(base_routes(pr=pr_record(sha=bad)))
                with self.assertRaisesRegex(collect_mod.CollectionError, "head SHA"):
                    collect_mod.collect(gh, issue_number=351, pr_number=297)

    def test_bad_numbers_are_refused(self):
        for bad in (0, -3, True, "351"):
            with self.subTest(number=bad):
                with self.assertRaises(collect_mod.CollectionError):
                    collect_mod.collect(FakeGitHub(base_routes()), issue_number=bad)

    def test_board_must_be_an_object_with_items(self):
        with self.assertRaisesRegex(collect_mod.CollectionError, "board snapshot"):
            collect_mod.collect(FakeGitHub(base_routes()), issue_number=351, board=["nope"])


class LabelEventTests(unittest.TestCase):
    def test_only_claude_ready_applied_and_removed_are_kept(self):
        events = [
            label_event(1, "labeled", "2026-12-07T10:00:00Z"),
            label_event(2, "labeled", "2026-12-07T10:01:00Z", name="bug"),
            {"id": 3, "event": "closed", "label": None, "created_at": "2026-12-07T10:02:00Z"},
            label_event(4, "unlabeled", "2026-12-07T10:03:00Z"),
        ]
        snap = collect_mod.collect(FakeGitHub(base_routes(events=events)), issue_number=351)
        got = snap["assignments"][0]["label_events"]
        self.assertEqual(
            got,
            [
                {"id": 1, "label": "claude-ready", "action": "applied", "created_at": "2026-12-07T10:00:00Z"},
                {"id": 4, "label": "claude-ready", "action": "removed", "created_at": "2026-12-07T10:03:00Z"},
            ],
        )

    def test_unreadable_labeled_event_stops_the_run(self):
        events = [{"id": 9, "event": "labeled", "label": "claude-ready", "created_at": "2026-12-07T10:00:00Z"}]
        with self.assertRaisesRegex(collect_mod.CollectionError, "no readable label name"):
            collect_mod.collect(FakeGitHub(base_routes(events=events)), issue_number=351)

    def test_unavailable_event_feed_is_a_recorded_gap_not_a_guess(self):
        routes = base_routes()
        routes[f"repos/{REPO}/issues/351/events"] = collect_mod.ApiError(403)
        snap = collect_mod.collect(FakeGitHub(routes), issue_number=351)
        self.assertNotIn("label_events", snap["assignments"][0])
        self.assertTrue(any("label events unavailable" in gap for gap in snap["gaps"]))

    def test_unknown_label_history_fails_closed_in_the_planner(self):
        # Terminal marker, label still present, and no event feed: the planner must not guess an order.
        issue = issue_record(labels=("claude-ready",))
        routes = base_routes(issue=issue, comments=[comment(1, FOUNDER, "2026-12-07T10:00:00Z", COMPLETED)])
        routes[f"repos/{REPO}/issues/351/events"] = collect_mod.ApiError(403)
        snap = collect_mod.collect(FakeGitHub(routes), issue_number=351, board=board_file())
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["action"], "skip")
        self.assertIn("ambiguous evidence", plan[0]["reason"])


class MalformedRowTests(unittest.TestCase):
    def test_malformed_label_is_passed_through_and_the_row_fails_closed(self):
        issue = {"number": 351, "labels": [{"name": None}, "claude-ready"]}
        snap = collect_mod.collect(FakeGitHub(base_routes(issue=issue)), issue_number=351, board=board_file())
        self.assertEqual(snap["assignments"][0]["labels"], [None, "claude-ready"])
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["action"], "skip")
        self.assertIn("labels are missing or malformed", plan[0]["reason"])

    def test_comment_with_deleted_author_is_untrusted_not_an_error(self):
        comments = [comment(1, None, "2026-12-07T10:00:00Z", STARTED), comment(2, FOUNDER, "2026-12-07T10:05:00Z", STARTED)]
        events = [label_event(3, "labeled", "2026-12-07T09:00:00Z")]  # the label is present, so its event must be too
        snap = collect_mod.collect(FakeGitHub(base_routes(comments=comments, events=events)), issue_number=351, board=board_file())
        authors = [c["author"] for c in snap["assignments"][0]["comments"]]
        self.assertEqual(authors, [None, FOUNDER])
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["stage"], "WORKING")

    def test_non_object_comment_is_passed_through_for_row_level_ambiguity(self):
        routes = base_routes(comments=["not-an-object"])
        snap = collect_mod.collect(FakeGitHub(routes), issue_number=351, board=board_file())
        self.assertEqual(snap["assignments"][0]["comments"], ["not-an-object"])
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["action"], "skip")


class EndToEndPlanTests(unittest.TestCase):
    def test_review_complete_for_exact_head_is_a_noop_when_board_matches(self):
        comments = [comment(1, FOUNDER, "2026-12-07T10:00:00Z", STARTED), comment(2, FOUNDER, "2026-12-07T11:00:00Z", COMPLETED)]
        pr_comments = [comment(7, CODEX, "2026-12-07T12:00:00Z", codex_receipt(HEAD))]
        routes = base_routes(comments=comments, pr=pr_record(), pr_comments=pr_comments)
        routes[f"repos/{REPO}/issues/351/events"] = ("pages", [[label_event(3, "labeled", "2026-12-07T09:00:00Z")]])
        snap = collect_mod.collect(FakeGitHub(routes), issue_number=351, pr_number=297, board=board_file("Review complete"))
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["action"], "noop")
        self.assertEqual(plan[0]["stage"], "REVIEW COMPLETE")

    def test_receipt_for_an_older_head_is_not_current(self):
        comments = [comment(2, FOUNDER, "2026-12-07T11:00:00Z", COMPLETED)]
        pr_comments = [comment(7, CODEX, "2026-12-07T12:00:00Z", codex_receipt("c" * 40))]
        routes = base_routes(comments=comments, pr=pr_record(), pr_comments=pr_comments)
        routes[f"repos/{REPO}/issues/351/events"] = ("pages", [[label_event(3, "labeled", "2026-12-07T09:00:00Z")]])
        snap = collect_mod.collect(FakeGitHub(routes), issue_number=351, pr_number=297, board=board_file("Awaiting Codex"))
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["stage"], "AWAITING CODEX")

    def test_no_board_means_the_planner_refuses_to_plan(self):
        snap = collect_mod.collect(FakeGitHub(base_routes()), issue_number=351)
        self.assertIsNone(snap["project"])
        self.assertEqual(snap["project_source"], "none")
        self.assertTrue(any("Projects not read" in gap for gap in snap["gaps"]))
        with self.assertRaises(SystemExit):
            sync.build_plan(snap)

    def test_snapshot_records_no_pr_when_none_is_named(self):
        gh = FakeGitHub(base_routes())
        snap = collect_mod.collect(gh, issue_number=351)
        self.assertNotIn("pr", snap["assignments"][0])
        self.assertFalse(any("/pulls/" in call for call in gh.calls))


class ReadOnlyTests(unittest.TestCase):
    def test_every_command_is_a_plain_get_with_no_write_flags(self):
        for path in ("repos/x/y/issues/1", "repos/x/y/issues/1/comments?per_page=100&page=1"):
            args = collect_mod.gh_args(path)
            self.assertEqual(args[:2], ["gh", "api"])
            for flag in ("-X", "--method", "-f", "-F", "--field", "--raw-field", "--input"):
                self.assertNotIn(flag, args)

    def test_no_graphql_endpoint_is_ever_called(self):
        # The docstring may name GraphQL; the code must never build a GraphQL endpoint path.
        source = SCRIPT.read_text(encoding="utf-8")
        self.assertNotIn("api/graphql", source)
        self.assertNotIn('"graphql"', source)
        self.assertNotIn("'graphql'", source)

    def test_cli_writes_a_snapshot_file_from_a_fake_transport(self):
        original = collect_mod.gh_get
        collect_mod.gh_get = FakeGitHub(base_routes())
        try:
            with tempfile.TemporaryDirectory() as tmp:
                out = Path(tmp) / "snap.json"
                code = collect_mod.main(["--issue", "351", "--out", str(out)], get=collect_mod.gh_get)
                self.assertEqual(code, 0)
                data = json.loads(out.read_text(encoding="utf-8"))
                self.assertEqual(data["assignments"][0]["number"], 351)
        finally:
            collect_mod.gh_get = original

    def test_cli_refuses_with_exit_2_and_no_file_on_a_gap(self):
        with tempfile.TemporaryDirectory() as tmp:
            out = Path(tmp) / "snap.json"
            code = collect_mod.main(
                ["--issue", "351", "--out", str(out)],
                get=FakeGitHub(base_routes(issue=issue_record(number=999))),
            )
            self.assertEqual(code, 2)
            self.assertFalse(out.exists())


if __name__ == "__main__":
    unittest.main()
