"""Dry-run checks for the Founder Mission Control Agent Stage classifier (.github/scripts/mission_control_sync.py).

Synthetic fixtures only. No network, no GitHub token, no Projects write.
"""
import importlib.util
import json
import tempfile
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT = REPO_ROOT / ".github" / "scripts" / "mission_control_sync.py"

_spec = importlib.util.spec_from_file_location("mission_control_sync", SCRIPT)
sync = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(sync)

OLD = "a" * 40
HEAD = "b" * 40
FOUNDER = "yrathbone"
CODEX = "chatgpt-codex-connector[bot]"
STRANGER = "some-other-user"
REPO = "yrathbone/creating-tomorrow-app"


def comment(cid, author, when, body):
    return {"id": cid, "author": author, "created_at": when, "body": body}


STARTED = "[CLAUDE STARTED] Assignment picked up."
COMPLETED = "[CLAUDE COMPLETED] Assignment done."
BLOCKED = "[CLAUDE BLOCKED] Cannot proceed."


def codex_receipt(cid, sha, when, body=None):
    text = body if body is not None else f"Codex review of {sha}: no major issues."
    return comment(cid, CODEX, when, text)


def pr(head, *comments):
    return {"number": 300, "head_sha": head, "comments": list(comments)}


def assignment(number, comments=(), labels=(), linked=None):
    return {"number": number, "labels": list(labels), "comments": list(comments), "pr": linked}


def stage_of(item):
    return sync.classify(item)[0]


class ClassifyTests(unittest.TestCase):
    def test_started_then_completed_with_current_head_codex_receipt_is_review_complete(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED),
             comment(2, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
            linked=pr(HEAD, codex_receipt(3, HEAD, "2026-12-06T11:00:00Z")),
        )
        self.assertEqual(stage_of(a), "REVIEW COMPLETE")

    def test_completed_without_codex_receipt_is_awaiting_codex(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED),
             comment(2, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
            linked=pr(HEAD),
        )
        self.assertEqual(stage_of(a), "AWAITING CODEX")

    def test_completed_with_no_linked_pr_is_engineering_complete(self):
        a = assignment(1, [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)])
        self.assertEqual(stage_of(a), "ENGINEERING COMPLETE")

    def test_started_alone_is_working(self):
        a = assignment(1, [comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED)])
        self.assertEqual(stage_of(a), "WORKING")

    def test_blocked_then_started_is_working_again(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:00:00Z", BLOCKED),
             comment(2, FOUNDER, "2026-12-06T12:00:00Z", STARTED)],
        )
        self.assertEqual(stage_of(a), "WORKING")

    def test_started_then_blocked_is_blocked(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED),
             comment(2, FOUNDER, "2026-12-06T10:05:00Z", BLOCKED)],
        )
        self.assertEqual(stage_of(a), "BLOCKED")

    def test_label_without_pickup_is_triggered(self):
        self.assertEqual(stage_of(assignment(1, labels=["claude-ready"])), "TRIGGERED")

    def test_no_label_and_no_markers_is_queued(self):
        self.assertEqual(stage_of(assignment(1)), "QUEUED")

    def test_duplicate_event_deliveries_do_not_change_the_stage(self):
        started = comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED)
        once = assignment(1, [started])
        twice = assignment(1, [started, dict(started)])
        self.assertEqual(stage_of(once), stage_of(twice))
        self.assertEqual(stage_of(twice), "WORKING")

    def test_out_of_order_delivery_is_ordered_by_timestamp_not_position(self):
        a = assignment(
            1,
            # COMPLETED is delivered first, but STARTED happened later.
            [comment(2, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED),
             comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED),
             comment(3, FOUNDER, "2026-12-06T11:00:00Z", STARTED)],
        )
        self.assertEqual(stage_of(a), "WORKING")

    def test_pr_head_update_invalidates_a_receipt_for_the_old_sha(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
            linked=pr(HEAD, codex_receipt(2, OLD, "2026-12-06T11:00:00Z")),
        )
        self.assertEqual(stage_of(a), "AWAITING CODEX")

    def test_pending_codex_receipt_for_current_head_does_not_count(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
            linked=pr(HEAD, codex_receipt(2, HEAD, "2026-12-06T11:00:00Z",
                                          f"Codex review of {HEAD} is in progress.")),
        )
        self.assertEqual(stage_of(a), "AWAITING CODEX")

    def test_untrusted_author_cannot_forge_a_started_marker(self):
        a = assignment(1, [comment(1, STRANGER, "2026-12-06T10:00:00Z", STARTED)], labels=["claude-ready"])
        self.assertEqual(stage_of(a), "TRIGGERED")

    def test_untrusted_author_cannot_forge_a_codex_receipt(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
            linked=pr(HEAD, codex_receipt(2, HEAD, "2026-12-06T11:00:00Z").copy() | {"author": STRANGER}),
        )
        self.assertEqual(stage_of(a), "AWAITING CODEX")

    def test_same_timestamp_different_markers_is_ambiguous(self):
        a = assignment(
            1,
            [comment(1, FOUNDER, "2026-12-06T10:00:00Z", STARTED),
             comment(2, FOUNDER, "2026-12-06T10:00:00Z", COMPLETED)],
        )
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_malformed_head_sha_is_ambiguous(self):
        a = assignment(1, [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
                       linked=pr("not-a-sha"))
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)


def snapshot(assignments, items=None, options=None, field_name="Agent Stage"):
    return {
        "repo": REPO,
        "project": {
            "owner": FOUNDER,
            "id": "PVT_synthetic",
            "field_id": "PVTSSF_synthetic",
            "field_name": field_name,
            "options": options if options is not None else {s: f"opt-{i}" for i, s in enumerate(sync.STAGES)},
            "items": items if items is not None else {},
        },
        "assignments": assignments,
    }


def item(item_id, stage=None, repo=REPO):
    return {"item_id": item_id, "repo": repo, "agent_stage": stage}


class BuildPlanTests(unittest.TestCase):
    def test_absent_project_item_is_skipped(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])]))
        self.assertEqual(plan["plan"][0]["action"], "skip")
        self.assertEqual(plan["writes_performed"], 0)

    def test_cross_repo_item_is_skipped(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", repo="other/repo")}))
        self.assertEqual(plan["plan"][0]["action"], "skip")

    def test_update_is_proposed_when_stage_differs(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="QUEUED")}))
        entry = plan["plan"][0]
        self.assertEqual(entry["action"], "update")
        self.assertEqual((entry["from"], entry["to"]), ("QUEUED", "TRIGGERED"))

    def test_identical_stage_is_a_noop_so_reruns_are_idempotent(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="TRIGGERED")}))
        self.assertEqual(plan["plan"][0]["action"], "noop")

    def test_missing_exact_option_fails_closed(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="QUEUED")},
                                        options={"QUEUED": "opt-q"}))
        self.assertEqual(plan["plan"][0]["action"], "skip")

    def test_only_the_agent_stage_field_can_be_planned(self):
        with self.assertRaises(SystemExit):
            sync.build_plan(snapshot([], field_name="Founder Decision"))

    def test_founder_decision_is_never_in_a_plan(self):
        snap = snapshot([assignment(9, [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)])],
                        items={"9": item("i9", stage="QUEUED")})
        snap["project"]["founder_decision"] = "APPROVED"
        plan = sync.build_plan(snap)
        self.assertNotIn("Founder Decision", json.dumps(plan))
        self.assertEqual(plan["writes_performed"], 0)

    def test_missing_project_id_fails_closed(self):
        snap = snapshot([])
        snap["project"]["id"] = ""
        with self.assertRaises(SystemExit):
            sync.build_plan(snap)


class CliTests(unittest.TestCase):
    def test_write_mode_is_refused(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as handle:
            json.dump(snapshot([]), handle)
            path = handle.name
        self.assertEqual(sync.main(["--evidence", path, "--write"]), 2)

    def test_dry_run_reports_zero_writes(self):
        with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False, encoding="utf-8") as handle:
            json.dump(snapshot([assignment(9, labels=["claude-ready"])],
                               items={"9": item("i9", stage="QUEUED")}), handle)
            path = handle.name
        import io
        from contextlib import redirect_stdout
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            self.assertEqual(sync.main(["--evidence", path]), 0)
        report = json.loads(buffer.getvalue())
        self.assertEqual(report["mode"], "dry-run")
        self.assertEqual(report["writes_performed"], 0)


if __name__ == "__main__":
    unittest.main()
