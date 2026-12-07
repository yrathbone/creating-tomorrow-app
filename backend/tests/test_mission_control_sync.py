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


def real_receipt(sha, short=10):
    """Synthetic copy of the native receipt shape seen on PRs #290 and #235."""
    return (
        "<!-- codex-review-receipt:v1 -->\n\n"
        "Codex Review: Didn't find any major issues. Delightful!\n\n"
        f"**Reviewed commit:** `{sha[:short]}`\n\n"
        "<details> <summary>About Codex in GitHub</summary> ... </details>"
    )


def state_block(sha, status="completed", unresolved=False):
    """Synthetic copy of the codex-review-state:v1 structured summary."""
    payload = {
        "code_review": {"commit_sha": sha, "has_any_findings": unresolved,
                        "has_unresolved_findings": unresolved, "status": status},
        "security_review": {"commit_sha": None, "has_any_findings": None,
                            "has_unresolved_findings": None, "status": None},
    }
    return "<!-- codex-review-state:v1 " + json.dumps(payload) + " -->"


def codex_receipt(cid, sha, when, body=None):
    text = body if body is not None else real_receipt(sha)
    return comment(cid, CODEX, when, text)


def pr(head, *comments, state="open"):
    return {"number": 300, "head_sha": head, "state": state, "comments": list(comments)}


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


REAL_LABELS = ["Queued", "Triggered", "Working", "Engineering complete",
               "Awaiting Codex", "Review complete", "Blocked"]


def snapshot(assignments, items=None, options=None, field_name="Agent Stage"):
    return {
        "repo": REPO,
        "project": {
            "owner": FOUNDER,
            "id": "PVT_synthetic",
            "field_id": "PVTSSF_synthetic",
            "field_name": field_name,
            "options": options if options is not None
            else [{"name": label, "id": f"opt-{i}"} for i, label in enumerate(REAL_LABELS)],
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
                                        items={"9": item("i9", stage="Queued")}))
        entry = plan["plan"][0]
        self.assertEqual(entry["action"], "update")
        self.assertEqual((entry["from"], entry["to"], entry["stage"]), ("Queued", "Triggered", "TRIGGERED"))

    def test_identical_stage_is_a_noop_so_reruns_are_idempotent(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="Triggered")}))
        self.assertEqual(plan["plan"][0]["action"], "noop")

    def test_missing_exact_option_fails_closed(self):
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="Queued")},
                                        options=[{"name": "Queued", "id": "opt-q"}]))
        self.assertEqual(plan["plan"][0]["action"], "skip")

    def test_dict_shaped_options_are_refused(self):
        with self.assertRaises(SystemExit):
            sync.build_plan(snapshot([], options={"Queued": "opt-q"}))

    def test_duplicated_option_name_refuses_the_whole_plan(self):
        opts = [{"name": "Queued", "id": "a"}, {"name": "Queued", "id": "b"}]
        with self.assertRaises(SystemExit):
            sync.build_plan(snapshot([], options=opts))

    def test_case_only_duplicate_option_refuses_the_whole_plan(self):
        opts = [{"name": "Queued", "id": "a"}, {"name": "queued", "id": "b"}]
        with self.assertRaises(SystemExit):
            sync.build_plan(snapshot([], options=opts))


class CodexParsingTests(unittest.TestCase):
    def completed_with(self, *codex_comments):
        return assignment(1, [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
                          linked=pr(HEAD, *codex_comments))

    def test_real_receipt_shape_with_ten_char_sha_is_review_complete(self):
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z"))),
                         "REVIEW COMPLETE")

    def test_twelve_char_short_sha_is_accepted(self):
        body = real_receipt(HEAD, short=12)
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "REVIEW COMPLETE")

    def test_running_words_in_boilerplate_do_not_block_a_clean_receipt(self):
        body = real_receipt(HEAD) + "\nCodex can keep running reviews; queued and pending items show elsewhere."
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "REVIEW COMPLETE")

    def test_receipt_with_findings_is_awaiting(self):
        body = real_receipt(HEAD).replace("Didn't find any major issues. Delightful!", "Found 2 issues.")
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "AWAITING CODEX")

    def test_state_block_completed_clean_full_sha_is_review_complete(self):
        body = state_block(HEAD)
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "REVIEW COMPLETE")

    def test_state_block_pending_is_awaiting(self):
        body = state_block(HEAD, status="in_progress")
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "AWAITING CODEX")

    def test_state_block_unresolved_findings_is_awaiting(self):
        body = state_block(HEAD, unresolved=True)
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "AWAITING CODEX")

    def test_state_block_with_null_unresolved_flag_fails_closed(self):
        body = state_block(HEAD).replace('"has_unresolved_findings": false', '"has_unresolved_findings": null')
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "AWAITING CODEX")

    def test_state_block_for_an_older_head_is_ignored(self):
        body = state_block(OLD)
        self.assertEqual(stage_of(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body))),
                         "AWAITING CODEX")

    def test_forged_state_block_from_a_stranger_is_ignored(self):
        forged = comment(2, STRANGER, "2026-12-06T11:00:00Z", state_block(HEAD))
        self.assertEqual(stage_of(self.completed_with(forged)), "AWAITING CODEX")

    def test_malformed_state_json_from_codex_is_ambiguous(self):
        with self.assertRaises(sync.Ambiguous):
            sync.classify(self.completed_with(
                codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", "<!-- codex-review-state:v1 {not json} -->")))

    def test_state_block_with_a_short_sha_is_ambiguous(self):
        body = state_block("b" * 10)
        with self.assertRaises(sync.Ambiguous):
            sync.classify(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body)))

    def test_receipt_without_a_reviewed_commit_line_is_ambiguous(self):
        body = "<!-- codex-review-receipt:v1 -->\n\nCodex Review: Didn't find any major issues."
        with self.assertRaises(sync.Ambiguous):
            sync.classify(self.completed_with(codex_receipt(2, HEAD, "2026-12-06T11:00:00Z", body)))

    def test_agreeing_duplicate_receipts_are_review_complete(self):
        self.assertEqual(stage_of(self.completed_with(
            codex_receipt(2, HEAD, "2026-12-06T11:00:00Z"),
            codex_receipt(3, HEAD, "2026-12-06T11:05:00Z", state_block(HEAD)))),
            "REVIEW COMPLETE")

    def test_disagreeing_evidence_for_the_current_head_is_ambiguous(self):
        with self.assertRaises(sync.Ambiguous):
            sync.classify(self.completed_with(
                codex_receipt(2, HEAD, "2026-12-06T11:00:00Z"),
                codex_receipt(3, HEAD, "2026-12-06T11:05:00Z", state_block(HEAD, unresolved=True))))


class RealLabelPlanTests(unittest.TestCase):
    def test_update_writes_the_exact_display_label_and_its_option_id(self):
        a = assignment(9, [comment(1, FOUNDER, "2026-12-06T10:30:00Z", COMPLETED)],
                       linked=pr(HEAD, codex_receipt(2, HEAD, "2026-12-06T11:00:00Z")))
        plan = sync.build_plan(snapshot([a], items={"9": item("i9", stage="Awaiting Codex")}))
        entry = plan["plan"][0]
        self.assertEqual((entry["action"], entry["to"], entry["option_id"]),
                         ("update", "Review complete", "opt-5"))
        self.assertEqual(entry["stage"], "REVIEW COMPLETE")
        self.assertEqual(plan["writes_performed"], 0)

    def test_every_internal_stage_maps_to_one_exact_real_label(self):
        self.assertEqual(set(sync.DISPLAY_LABELS), set(sync.STAGES))
        self.assertEqual(sorted(sync.DISPLAY_LABELS.values()), sorted(REAL_LABELS))

    def test_uppercase_only_option_names_fail_closed(self):
        upper = [{"name": s, "id": f"u-{i}"} for i, s in enumerate(sync.STAGES)]
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="Queued")}, options=upper))
        self.assertEqual(plan["plan"][0]["action"], "skip")

    def test_case_mismatch_option_fails_closed(self):
        # Only a lowercase "triggered" exists. The exact label "Triggered" is absent, so the plan must skip.
        opts = [{"name": n, "id": str(i)} for i, n in enumerate(REAL_LABELS) if n != "Triggered"]
        opts.append({"name": "triggered", "id": "x"})
        plan = sync.build_plan(snapshot([assignment(9, labels=["claude-ready"])],
                                        items={"9": item("i9", stage="Queued")}, options=opts))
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


class LifecycleFixtureTests(unittest.TestCase):
    """Representative assignment rows: queued, triggered, working, blocked, completed, re-triggered. Synthetic only."""

    T1, T2, T3, T4 = "2026-12-06T10:00:00Z", "2026-12-06T11:00:00Z", "2026-12-06T12:00:00Z", "2026-12-06T13:00:00Z"

    def test_queued_row_has_no_label_and_no_markers(self):
        self.assertEqual(sync.classify(assignment(1))[0], "QUEUED")

    def test_triggered_row_has_label_but_no_pickup_marker(self):
        self.assertEqual(sync.classify(assignment(2, labels=["claude-ready"]))[0], "TRIGGERED")

    def test_working_row_has_label_and_trusted_started(self):
        a = assignment(3, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
        self.assertEqual(sync.classify(a)[0], "WORKING")

    def test_blocked_row_is_blocked_after_started(self):
        a = assignment(4, [comment(1, FOUNDER, self.T1, STARTED), comment(2, FOUNDER, self.T2, BLOCKED)])
        self.assertEqual(sync.classify(a)[0], "BLOCKED")

    def test_completed_row_with_open_pr_and_no_receipt_is_awaiting_codex(self):
        a = assignment(5, [comment(1, FOUNDER, self.T1, STARTED), comment(2, FOUNDER, self.T2, COMPLETED)],
                       linked=pr(HEAD, state="open"))
        self.assertEqual(sync.classify(a)[0], "AWAITING CODEX")

    def test_merged_pr_exits_queue_even_with_completed_marker_and_no_receipt(self):
        a = assignment(6, [comment(1, FOUNDER, self.T1, COMPLETED)], linked=pr(HEAD, state="merged"))
        stage, reason = sync.classify(a)
        self.assertEqual(stage, "ENGINEERING COMPLETE")
        self.assertIn("linked PR is merged", reason)

    def test_merged_pr_exits_queue_even_with_obsolete_clean_receipt_for_old_head(self):
        a = assignment(7, [comment(1, FOUNDER, self.T1, COMPLETED)],
                       linked=pr(HEAD, codex_receipt(10, OLD, self.T2), state="merged"))
        self.assertEqual(sync.classify(a)[0], "ENGINEERING COMPLETE")

    def test_closed_unmerged_pr_leaves_queue_and_is_not_awaiting_codex(self):
        a = assignment(8, [comment(1, FOUNDER, self.T1, COMPLETED)], linked=pr(HEAD, state="closed"))
        self.assertEqual(sync.classify(a)[0], "ENGINEERING COMPLETE")

    def test_missing_pr_state_on_completed_row_fails_closed(self):
        linked = {"number": 300, "head_sha": HEAD, "comments": []}
        a = assignment(9, [comment(1, FOUNDER, self.T1, COMPLETED)], linked=linked)
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_retriggered_after_completion_with_started_is_working_again(self):
        a = assignment(10, [comment(1, FOUNDER, self.T1, STARTED),
                            comment(2, FOUNDER, self.T2, COMPLETED),
                            comment(3, FOUNDER, self.T3, STARTED)], labels=["claude-ready"])
        self.assertEqual(sync.classify(a)[0], "WORKING")

    def test_label_reapplied_after_completion_without_new_pickup_fails_closed(self):
        a = assignment(11, [comment(1, FOUNDER, self.T1, COMPLETED)], labels=["claude-ready"])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_label_still_present_after_block_fails_closed(self):
        a = assignment(12, [comment(1, FOUNDER, self.T1, BLOCKED)], labels=["claude-ready"])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_founder_decision_approved_is_not_a_dispatch(self):
        # An approval recorded in the Project's Founder Decision field starts nothing: no label, no marker.
        snap = snapshot([assignment(13)], items={"13": item("PVTI_13")})
        snap["assignments"][0]["founder_decision"] = "Approved"
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual(plan[0]["stage"], "QUEUED")
        self.assertNotIn("founder_decision", json.dumps(plan))

    def test_active_view_buckets_representative_rows_and_fails_closed(self):
        members = {str(n): item(f"PVTI_{n}") for n in range(21, 28)}
        rows = sync.active_view(snapshot([
            assignment(21),
            assignment(22, labels=["claude-ready"]),
            assignment(23, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"]),
            assignment(24, [comment(1, FOUNDER, self.T1, STARTED), comment(2, FOUNDER, self.T2, BLOCKED)]),
            assignment(25, [comment(1, FOUNDER, self.T1, STARTED), comment(2, FOUNDER, self.T2, COMPLETED)],
                       linked=pr(HEAD, state="open")),
            assignment(26, [comment(1, FOUNDER, self.T1, COMPLETED)], linked=pr(HEAD, state="merged")),
            assignment(27, [comment(1, FOUNDER, self.T1, COMPLETED)], labels=["claude-ready"]),
        ], items=members))
        by_issue = {r["issue"]: (r["stage"], r["bucket"]) for r in rows}
        self.assertEqual(by_issue, {
            21: ("QUEUED", "queued"),
            22: ("TRIGGERED", "in-flight"),
            23: ("WORKING", "in-flight"),
            24: ("BLOCKED", "needs-action"),
            25: ("AWAITING CODEX", "needs-action"),
            26: ("ENGINEERING COMPLETE", "done"),
            27: (None, "unknown"),
        })

    def test_active_view_excludes_assignment_with_no_project_item(self):
        # Same evidence that would be active (WORKING) must not appear as Project work without a Project item.
        a = assignment(41, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
        rows = sync.active_view(snapshot([a], items={}))
        self.assertEqual(rows[0]["bucket"], "excluded")
        self.assertIsNone(rows[0]["stage"])
        self.assertIn("no project item", rows[0]["reason"])

    def test_active_view_excludes_assignment_whose_project_item_is_another_repo(self):
        a = assignment(42, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
        rows = sync.active_view(snapshot([a], items={"42": item("PVTI_42", repo="other/repo")}))
        self.assertEqual(rows[0]["bucket"], "excluded")
        self.assertIn("another repo", rows[0]["reason"])

    def test_active_view_and_plan_agree_on_which_assignments_are_excluded(self):
        # Issue 51 has no Project item; issue 52 is in another repo; issue 53 is a valid member.
        snap = snapshot([
            assignment(51, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"]),
            assignment(52, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"]),
            assignment(53, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"]),
        ], items={"52": item("PVTI_52", repo="other/repo"), "53": item("PVTI_53")})
        view = {r["issue"]: r["bucket"] for r in sync.active_view(snap)}
        plan = {p["issue"]: p["action"] for p in sync.build_plan(snap)["plan"]}
        self.assertEqual(view, {51: "excluded", 52: "excluded", 53: "in-flight"})
        self.assertEqual(plan, {51: "skip", 52: "skip", 53: "update"})

    def test_unhashable_pr_state_is_row_level_ambiguity_not_a_crash(self):
        # Malformed PR state values (list, dict) must not raise TypeError from set membership.
        for bad_state in (["open"], {"state": "open"}, None, 7):
            with self.subTest(state=bad_state):
                a = assignment(61, [comment(1, FOUNDER, self.T1, COMPLETED)],
                               linked={"number": 300, "head_sha": HEAD, "state": bad_state, "comments": []})
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(a)

    def test_malformed_pr_state_does_not_hide_later_valid_rows_in_view_or_plan(self):
        bad = assignment(62, [comment(1, FOUNDER, self.T1, COMPLETED)],
                         linked={"number": 300, "head_sha": HEAD, "state": ["open"], "comments": []})
        good = assignment(63, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
        snap = snapshot([bad, good], items={"62": item("PVTI_62"), "63": item("PVTI_63")})
        view = {r["issue"]: (r["stage"], r["bucket"]) for r in sync.active_view(snap)}
        self.assertEqual(view[62], (None, "unknown"))
        self.assertEqual(view[63], ("WORKING", "in-flight"))
        plan = {p["issue"]: p for p in sync.build_plan(snap)["plan"]}
        self.assertEqual(plan[62]["action"], "skip")
        self.assertIn("ambiguous evidence", plan[62]["reason"])
        self.assertEqual((plan[63]["action"], plan[63]["stage"]), ("update", "WORKING"))

    def test_active_view_and_plan_never_write_or_read_other_fields(self):
        snap = snapshot([assignment(31, labels=["claude-ready"])], items={"31": item("PVTI_31")})
        snap["assignments"][0]["founder_decision"] = "Approved"
        view = json.dumps(sync.active_view(snap))
        plan = sync.build_plan(snap)
        self.assertEqual(plan["writes_performed"], 0)
        self.assertEqual({p["action"] for p in plan["plan"]}, {"update"})
        self.assertEqual({p["field"] for p in plan["plan"]}, {"Agent Stage"})
        self.assertNotIn("Approved", view)


class MalformedEvidenceRowTests(unittest.TestCase):
    """Malformed shapes must become row-level ambiguity (skip/unknown), never a TypeError that hides later rows."""

    T1 = "2026-12-06T10:00:00Z"

    def assert_pair_isolated(self, bad, good=None):
        good = good or assignment(72, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
        snap = snapshot([bad, good], items={str(bad["number"]): item("PVTI_bad"),
                                             str(good["number"]): item("PVTI_good")})
        view = {r["issue"]: r for r in sync.active_view(snap)}
        plan = {p["issue"]: p for p in sync.build_plan(snap)["plan"]}
        self.assertEqual(view[bad["number"]]["bucket"], "unknown")
        self.assertEqual(plan[bad["number"]]["action"], "skip")
        self.assertEqual(view[good["number"]]["bucket"], "in-flight")
        self.assertEqual((plan[good["number"]]["action"], plan[good["number"]]["stage"]), ("update", "WORKING"))

    def test_malformed_project_item_records_are_isolated_per_row(self):
        # A list, string, or item with no usable item_id must mark only its own row, never abort the report.
        for bad_record in (["PVTI_bad"], "PVTI_bad", {"item_id": "", "repo": REPO, "agent_stage": None},
                           {"repo": REPO, "agent_stage": None}):
            with self.subTest(record=bad_record):
                bad = assignment(81, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
                good = assignment(82, [comment(1, FOUNDER, self.T1, STARTED)], labels=["claude-ready"])
                snap = snapshot([bad, good], items={"81": bad_record, "82": item("PVTI_good", stage="Queued")})
                view = {r["issue"]: r for r in sync.active_view(snap)}
                plan = {p["issue"]: p for p in sync.build_plan(snap)["plan"]}
                self.assertEqual(view[81]["bucket"], "unknown")
                self.assertEqual(plan[81]["action"], "skip")
                self.assertIn("ambiguous evidence", plan[81]["reason"])
                self.assertEqual(view[82]["bucket"], "in-flight")
                self.assertEqual((plan[82]["action"], plan[82]["stage"]), ("update", "WORKING"))
                self.assertEqual(sync.build_plan(snap)["writes_performed"], 0)

    def test_malformed_project_items_container_skips_rows_without_crashing(self):
        snap = snapshot([assignment(83, labels=["claude-ready"])], items=["PVTI_83"])
        view = sync.active_view(snap)
        plan = sync.build_plan(snap)["plan"]
        self.assertEqual((view[0]["issue"], view[0]["bucket"]), (83, "unknown"))
        self.assertEqual((plan[0]["issue"], plan[0]["action"]), (83, "skip"))

    def test_malformed_labels_are_row_level_ambiguity_for_both_entry_points(self):
        for bad_labels in ([{"name": "claude-ready"}], [["claude-ready"]], [None], "claude-ready", None):
            with self.subTest(labels=bad_labels):
                bad = {"number": 70, "labels": bad_labels, "comments": [], "pr": None}
                self.assert_pair_isolated(bad)

    def test_malformed_comment_author_is_untrusted_not_a_crash(self):
        for bad_author in (["yrathbone"], {"login": "yrathbone"}, None, 7):
            with self.subTest(author=bad_author):
                # The STARTED marker is ignored (untrusted author), so the row is QUEUED, not WORKING.
                a = assignment(71, [{"id": 1, "author": bad_author, "created_at": self.T1, "body": STARTED}])
                self.assertEqual(sync.classify(a)[0], "QUEUED")
                snap = snapshot([a, assignment(73, [comment(1, FOUNDER, self.T1, STARTED)],
                                               labels=["claude-ready"])],
                                items={"71": item("PVTI_71"), "73": item("PVTI_73")})
                view = {r["issue"]: r for r in sync.active_view(snap)}
                plan = {p["issue"]: p for p in sync.build_plan(snap)["plan"]}
                self.assertEqual(view[71]["bucket"], "queued")
                self.assertEqual((plan[71]["action"], plan[71]["stage"]), ("update", "QUEUED"))
                self.assertEqual((view[73]["bucket"], plan[73]["stage"]), ("in-flight", "WORKING"))

    def test_trusted_author_with_non_string_body_is_row_level_ambiguity(self):
        bad = assignment(74, [{"id": 1, "author": FOUNDER, "created_at": self.T1, "body": ["[CLAUDE STARTED]"]}])
        self.assert_pair_isolated(bad)

    def test_malformed_comment_container_and_entries_are_row_level_ambiguity(self):
        bad_rows = [
            {"number": 75, "labels": [], "comments": "not-a-list", "pr": None},
            {"number": 76, "labels": [], "comments": ["plain string"], "pr": None},
            {"number": 77, "labels": [], "comments": [{"id": [1], "author": FOUNDER,
                                                        "created_at": self.T1, "body": STARTED}], "pr": None},
            {"number": 78, "labels": [], "comments": [{"id": 2, "author": FOUNDER,
                                                        "created_at": ["2026"], "body": STARTED}], "pr": None},
        ]
        for bad in bad_rows:
            with self.subTest(issue=bad["number"]):
                self.assert_pair_isolated(bad)

    def test_malformed_codex_author_and_head_are_ignored_or_ambiguous_not_crashes(self):
        # Non-string author on a Codex comment is untrusted: the receipt is ignored, so no clean verdict.
        forged = pr(HEAD, {"id": 1, "author": ["chatgpt-codex-connector[bot]"], "created_at": self.T1,
                           "body": real_receipt(HEAD)})
        self.assertFalse(sync.has_current_codex_receipt(forged))
        # A non-string head SHA is row-level ambiguity, not a TypeError from the regex.
        for bad_head in (["b" * 40], 12, None):
            with self.subTest(head=bad_head):
                with self.assertRaises(sync.Ambiguous):
                    sync.has_current_codex_receipt({"number": 300, "head_sha": bad_head, "state": "open",
                                                    "comments": []})
        bad = assignment(79, [comment(1, FOUNDER, self.T1, COMPLETED)],
                         linked={"number": 300, "head_sha": ["b" * 40], "state": "open", "comments": []})
        self.assert_pair_isolated(bad)


T0, T1, T2, T3 = "2026-12-06T09:00:00Z", "2026-12-06T10:00:00Z", "2026-12-06T11:00:00Z", "2026-12-06T12:00:00Z"


def ready_event(eid, action, when, label="claude-ready"):
    """Synthetic label event, shaped like the read-only issue events feed (id, label, action, created_at)."""
    return {"id": eid, "label": label, "action": action, "created_at": when}


def with_events(entry, events):
    entry["label_events"] = events
    return entry


def merged_pr(number=344, merged_at=T2, **extra):
    """A linked PR as the authoritative fields report a merge: state "closed" with merged_at set."""
    return {"number": number, "head_sha": HEAD, "state": "closed", "merged_at": merged_at,
            "closed_at": merged_at, "comments": [], **extra}


def closed_pr(number=344, closed_at=T2):
    return {"number": number, "head_sha": HEAD, "state": "closed", "merged_at": None,
            "closed_at": closed_at, "comments": []}


class LabelEventTests(unittest.TestCase):
    """A verified claude-ready history decides whether a label is a new dispatch, stale residue, or unknowable."""

    def test_label_applied_before_completed_does_not_hide_completed_work(self):
        a = with_events(assignment(101, [comment(1, FOUNDER, T1, STARTED), comment(2, FOUNDER, T2, COMPLETED)],
                                   labels=["claude-ready"], linked=pr(HEAD, state="open")),
                        [ready_event(1, "applied", T0)])
        self.assertEqual(sync.classify(a)[0], "AWAITING CODEX")

    def test_label_applied_before_completed_with_merged_pr_is_engineering_complete(self):
        a = with_events(assignment(102, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"],
                                   linked=merged_pr()),
                        [ready_event(1, "applied", T0)])
        stage, reason = sync.classify(a)
        self.assertEqual(stage, "ENGINEERING COMPLETE")
        self.assertIn("merged", reason)

    def test_label_applied_before_blocked_does_not_hide_the_block(self):
        a = with_events(assignment(103, [comment(1, FOUNDER, T1, STARTED), comment(2, FOUNDER, T2, BLOCKED)],
                                   labels=["claude-ready"]),
                        [ready_event(1, "applied", T0)])
        self.assertEqual(sync.classify(a)[0], "BLOCKED")

    def test_label_reapplied_after_completion_is_a_new_dispatch_pending_pickup(self):
        a = with_events(assignment(104, [comment(1, FOUNDER, T1, STARTED), comment(2, FOUNDER, T2, COMPLETED)],
                                   labels=["claude-ready"], linked=pr(HEAD, state="open")),
                        [ready_event(1, "applied", T0), ready_event(2, "removed", "2026-12-06T11:30:00Z"),
                         ready_event(3, "applied", T3)])
        stage, reason = sync.classify(a)
        self.assertEqual(stage, "TRIGGERED")
        self.assertIn("new dispatch", reason)

    def test_label_reapplied_after_block_is_a_new_dispatch_pending_pickup(self):
        a = with_events(assignment(105, [comment(1, FOUNDER, T1, BLOCKED)], labels=["claude-ready"]),
                        [ready_event(1, "applied", T0), ready_event(2, "removed", "2026-12-06T10:30:00Z"),
                         ready_event(3, "applied", T2)])
        self.assertEqual(sync.classify(a)[0], "TRIGGERED")

    def test_label_still_present_after_completion_without_event_history_fails_closed(self):
        a = assignment(106, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_label_event_without_a_time_is_ambiguous(self):
        a = with_events(assignment(107, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"]),
                        [{"id": 1, "label": "claude-ready", "action": "applied"}])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_label_event_sharing_the_marker_timestamp_is_ambiguous(self):
        a = with_events(assignment(108, [comment(1, FOUNDER, T2, COMPLETED)], labels=["claude-ready"]),
                        [ready_event(1, "applied", T2)])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_two_claude_ready_events_at_one_timestamp_are_ambiguous(self):
        a = with_events(assignment(109, labels=["claude-ready"]),
                        [ready_event(1, "applied", T0), ready_event(2, "removed", T0)])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_label_events_that_disagree_with_current_labels_are_ambiguous(self):
        # History says applied last, but the label list does not carry it.
        with self.assertRaises(sync.Ambiguous):
            sync.classify(with_events(assignment(110, labels=[]), [ready_event(1, "applied", T0)]))
        # History says removed last, but the label list still carries it.
        with self.assertRaises(sync.Ambiguous):
            sync.classify(with_events(assignment(111, labels=["claude-ready"]),
                                      [ready_event(1, "applied", T0), ready_event(2, "removed", T1)]))

    def test_unknown_label_action_is_ambiguous(self):
        with self.assertRaises(sync.Ambiguous):
            sync.classify(with_events(assignment(112, labels=["claude-ready"]), [ready_event(1, "renamed", T0)]))

    def test_event_without_usable_id_is_ambiguous(self):
        for bad_id in (None, True, ["1"], {"id": 1}):
            with self.subTest(id=bad_id):
                event = {"id": bad_id, "label": "claude-ready", "action": "applied", "created_at": T0}
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(with_events(assignment(113, labels=["claude-ready"]), [event]))

    def test_duplicate_delivery_of_one_event_is_collapsed_not_ambiguous(self):
        a = with_events(assignment(114, labels=["claude-ready"]),
                        [ready_event(1, "applied", T0), ready_event(1, "applied", T0)])
        self.assertEqual(sync.classify(a)[0], "TRIGGERED")

    def test_other_label_events_are_ignored(self):
        a = with_events(assignment(115, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"],
                                   linked=pr(HEAD, state="open")),
                        [ready_event(1, "applied", T0),
                         ready_event(2, "applied", T3, label="codex-ready")])
        self.assertEqual(sync.classify(a)[0], "AWAITING CODEX")

    def test_non_list_label_events_and_non_object_entries_are_ambiguous(self):
        with self.assertRaises(sync.Ambiguous):
            sync.classify(with_events(assignment(116, labels=[]), "not-a-list"))
        with self.assertRaises(sync.Ambiguous):
            sync.classify(with_events(assignment(117, labels=[]), ["claude-ready"]))

    def test_naive_timestamp_is_ambiguous_not_a_type_error(self):
        a = assignment(118, [comment(1, FOUNDER, "2026-12-06T10:00:00", STARTED)])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)
        b = with_events(assignment(119, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"]),
                        [ready_event(1, "applied", "2026-12-06T09:00:00")])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(b)

    def test_queued_row_with_empty_consistent_history_stays_queued(self):
        self.assertEqual(sync.classify(with_events(assignment(120), []))[0], "QUEUED")


class TerminalPrStateTests(unittest.TestCase):
    """The authoritative linked PR state exits finished work from the active queue, with the reason kept honest."""

    def test_codex_only_issue_with_merged_linked_pr_leaves_the_active_view(self):
        # Shape of the #347 case: no Claude markers, linked #344 merged.
        a = assignment(130, linked=merged_pr(344))
        stage, reason = sync.classify(a)
        self.assertIsNone(stage)
        self.assertIn("#344 is merged", reason)
        self.assertNotIn("without merge", reason)
        snap = snapshot([a], items={"130": item("PVTI_130")})
        view = sync.active_view(snap)[0]
        self.assertEqual((view["bucket"], view["stage"]), ("closed", None))
        plan = sync.build_plan(snap)
        self.assertEqual((plan["plan"][0]["action"], plan["writes_performed"]), ("skip", 0))
        self.assertIn("no Agent Stage written", plan["plan"][0]["reason"])

    def test_closed_without_merge_and_no_marker_exits_with_a_distinct_reason(self):
        a = assignment(131, linked=closed_pr(344))
        stage, reason = sync.classify(a)
        self.assertIsNone(stage)
        self.assertIn("closed without merge", reason)
        self.assertNotIn("is merged", reason)

    def test_merged_state_is_derived_from_merged_at_not_from_state_alone(self):
        completed = assignment(132, [comment(1, FOUNDER, T1, COMPLETED)], linked=merged_pr(344))
        self.assertEqual(sync.classify(completed)[0], "ENGINEERING COMPLETE")
        self.assertIn("is merged", sync.classify(completed)[1])
        closed_completed = assignment(133, [comment(1, FOUNDER, T1, COMPLETED)], linked=closed_pr(344))
        self.assertIn("closed without merge", sync.classify(closed_completed)[1])

    def test_open_pr_that_reports_a_merge_time_is_ambiguous(self):
        bad = {"number": 344, "head_sha": HEAD, "state": "open", "merged_at": T2, "comments": []}
        with self.assertRaises(sync.Ambiguous):
            sync.classify(assignment(134, linked=bad))

    def test_malformed_merge_time_or_unknown_state_is_ambiguous(self):
        for bad in (
            {"number": 344, "state": "closed", "merged_at": ["x"], "comments": []},
            {"number": 344, "state": "closed", "merged_at": "", "comments": []},
            {"number": 344, "state": "draft", "comments": []},
        ):
            with self.subTest(pr=bad):
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(assignment(135, linked=bad))

    def test_open_linked_pr_without_marker_or_label_stays_queued(self):
        self.assertEqual(sync.classify(assignment(136, linked=pr(HEAD, state="open")))[0], "QUEUED")

    def test_started_run_on_a_merged_pr_stays_working(self):
        # Documented #349 rule: only a terminal marker ends a run, so the planner never invents a completion.
        a = assignment(137, [comment(1, FOUNDER, T1, STARTED)], labels=["claude-ready"], linked=merged_pr(344))
        self.assertEqual(sync.classify(a)[0], "WORKING")

    def test_label_applied_after_the_pr_ended_is_a_new_dispatch_not_overridden(self):
        a = with_events(assignment(138, labels=["claude-ready"], linked=merged_pr(344, merged_at=T2)),
                        [ready_event(1, "applied", T0), ready_event(2, "removed", T1),
                         ready_event(3, "applied", T3)])
        stage, reason = sync.classify(a)
        self.assertEqual(stage, "TRIGGERED")
        self.assertIn("new dispatch", reason)

    def test_stale_label_applied_before_the_pr_ended_does_not_keep_the_row_active(self):
        a = with_events(assignment(139, labels=["claude-ready"], linked=merged_pr(344, merged_at=T2)),
                        [ready_event(1, "applied", T1)])
        stage, reason = sync.classify(a)
        self.assertIsNone(stage)
        self.assertIn("is merged", reason)

    def test_label_on_ended_pr_without_event_history_fails_closed(self):
        with self.assertRaises(sync.Ambiguous):
            sync.classify(assignment(140, labels=["claude-ready"], linked=merged_pr(344)))

    def test_label_applied_at_the_pr_end_time_is_ambiguous(self):
        a = with_events(assignment(141, labels=["claude-ready"], linked=merged_pr(344, merged_at=T2)),
                        [ready_event(1, "applied", T2)])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_ended_pr_without_any_end_time_is_ambiguous_when_a_label_is_present(self):
        no_time = {"number": 344, "head_sha": HEAD, "state": "merged", "comments": []}
        a = with_events(assignment(142, labels=["claude-ready"], linked=no_time), [ready_event(1, "applied", T1)])
        with self.assertRaises(sync.Ambiguous):
            sync.classify(a)

    def test_unknown_pr_state_on_a_row_without_markers_is_ambiguous(self):
        with self.assertRaises(sync.Ambiguous):
            sync.classify(assignment(143, linked={"number": 344, "state": ["merged"], "comments": []}))

    def test_closed_pr_with_no_marker_does_not_appear_as_codex_waiting(self):
        view = sync.active_view(snapshot([assignment(144, linked=closed_pr(344))], items={"144": item("PVTI_144")}))
        self.assertEqual(view[0]["bucket"], "closed")
        self.assertNotEqual(view[0]["bucket"], "needs-action")


class ExitRowIsolationTests(unittest.TestCase):
    """A bad row never hides a good neighbor, and an exit row never hides a valid one."""

    def test_exit_row_does_not_hide_a_working_neighbor(self):
        exited = assignment(150, linked=merged_pr(344))
        working = assignment(151, [comment(1, FOUNDER, T1, STARTED)], labels=["claude-ready"])
        snap = snapshot([exited, working], items={"150": item("PVTI_150"), "151": item("PVTI_151")})
        view = {r["issue"]: r["bucket"] for r in sync.active_view(snap)}
        plan = {p["issue"]: (p["action"], p.get("stage")) for p in sync.build_plan(snap)["plan"]}
        self.assertEqual(view, {150: "closed", 151: "in-flight"})
        self.assertEqual(plan, {150: ("skip", None), 151: ("update", "WORKING")})

    def test_malformed_label_events_are_row_level_unknown_for_view_and_plan(self):
        bad_shapes = ("not-a-list", ["claude-ready"], [{"id": 1, "label": "claude-ready", "action": "applied"}])
        for shape in bad_shapes:
            with self.subTest(events=shape):
                bad = assignment(152, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"])
                bad["label_events"] = shape
                good = assignment(153, [comment(1, FOUNDER, T1, STARTED)], labels=["claude-ready"])
                snap = snapshot([bad, good], items={"152": item("PVTI_152"), "153": item("PVTI_153")})
                view = {r["issue"]: r for r in sync.active_view(snap)}
                plan = {p["issue"]: p for p in sync.build_plan(snap)["plan"]}
                self.assertEqual(view[152]["bucket"], "unknown")
                self.assertEqual(plan[152]["action"], "skip")
                self.assertEqual((view[153]["bucket"], plan[153]["stage"]), ("in-flight", "WORKING"))

    def test_malformed_pr_state_on_a_queued_row_is_row_level_unknown(self):
        bad = assignment(154, linked={"number": 344, "state": ["merged"], "comments": []})
        good = assignment(155)
        snap = snapshot([bad, good], items={"154": item("PVTI_154"), "155": item("PVTI_155")})
        view = {r["issue"]: r["bucket"] for r in sync.active_view(snap)}
        plan = {p["issue"]: p["action"] for p in sync.build_plan(snap)["plan"]}
        self.assertEqual(view, {154: "unknown", 155: "queued"})
        self.assertEqual(plan, {154: "skip", 155: "update"})

    def test_view_and_plan_stay_read_only_for_exit_rows(self):
        snap = snapshot([assignment(156, linked=merged_pr(344))], items={"156": item("PVTI_156")})
        snap["assignments"][0]["founder_decision"] = "Approved"
        view = json.dumps(sync.active_view(snap))
        plan = sync.build_plan(snap)
        self.assertEqual(plan["writes_performed"], 0)
        self.assertNotIn("founder_decision", view)
        self.assertNotIn("Approved", view)


class Codex353FindingTests(unittest.TestCase):
    """Regressions for the three Codex P2 findings on stacked PR #353 (assignment #354)."""

    # Finding 1: a dispatch applied after a terminal marker must be ordered against the linked PR's own end.
    def test_dispatch_tied_with_pr_merge_time_after_completed_is_ambiguous(self):
        for linked in (merged_pr(merged_at=T2), closed_pr(closed_at=T2)):
            with self.subTest(state=linked["state"]):
                a = with_events(assignment(401, [comment(1, FOUNDER, T1, COMPLETED)],
                                           labels=["claude-ready"], linked=linked),
                                [ready_event(1, "applied", T2)])
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(a)

    def test_dispatch_applied_after_pr_end_following_completed_is_still_triggered(self):
        a = with_events(assignment(402, [comment(1, FOUNDER, T1, COMPLETED)],
                                   labels=["claude-ready"], linked=merged_pr(merged_at=T2)),
                        [ready_event(1, "applied", T3)])
        self.assertEqual(sync.classify(a)[0], "TRIGGERED")

    def test_stale_label_applied_before_pr_end_following_completed_does_not_dispatch(self):
        a = with_events(assignment(403, [comment(1, FOUNDER, T1, COMPLETED)],
                                   labels=["claude-ready"], linked=merged_pr(merged_at=T2)),
                        [ready_event(1, "applied", "2026-12-06T10:30:00Z")])
        self.assertEqual(sync.classify(a)[0], "ENGINEERING COMPLETE")

    def test_open_pr_dispatch_after_completed_is_unchanged_triggered(self):
        a = with_events(assignment(404, [comment(1, FOUNDER, T1, COMPLETED)],
                                   labels=["claude-ready"], linked=pr(HEAD, state="open")),
                        [ready_event(1, "applied", T2)])
        self.assertEqual(sync.classify(a)[0], "TRIGGERED")

    # Finding 2: only identical copies of one label event collapse; conflicting copies are ambiguous.
    def test_conflicting_copies_of_one_event_id_are_ambiguous_in_either_order(self):
        after = ready_event(1, "applied", T3)
        before = ready_event(1, "applied", T0)
        removed = ready_event(1, "removed", T3)
        for events in ([after, before], [before, after], [after, removed], [removed, after]):
            with self.subTest(events=[(e["action"], e["created_at"]) for e in events]):
                a = with_events(assignment(405, [comment(1, FOUNDER, T1, COMPLETED)], labels=["claude-ready"]),
                                events)
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(a)

    def test_identical_copies_with_equivalent_timestamp_spellings_still_collapse(self):
        a = with_events(assignment(406, labels=["claude-ready"]),
                        [ready_event(1, "applied", "2026-12-06T09:00:00Z"),
                         ready_event(1, "applied", "2026-12-06T09:00:00+00:00")])
        self.assertEqual(sync.classify(a)[0], "TRIGGERED")

    # Finding 3: a malformed linked-PR value is row-level unknown and never hides neighboring rows.
    def test_malformed_linked_pr_shape_is_ambiguous_for_marker_free_and_completed_rows(self):
        for bad in ([], "open", 7, ["open"], True):
            with self.subTest(pr=bad):
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(assignment(407, linked=bad))
                with self.assertRaises(sync.Ambiguous):
                    sync.classify(assignment(408, [comment(1, FOUNDER, T1, COMPLETED)], linked=bad))

    def test_malformed_pr_on_marker_free_row_does_not_hide_neighboring_rows(self):
        bad = assignment(409, linked=[])
        good_queued = assignment(410)
        good_triggered = assignment(411, labels=["claude-ready"])
        good_working = assignment(412, [comment(1, FOUNDER, T1, STARTED)])
        snap = snapshot([bad, good_queued, good_triggered, good_working],
                        items={str(n): item(f"PVTI_{n}") for n in (409, 410, 411, 412)})
        view = {r["issue"]: (r["stage"], r["bucket"]) for r in sync.active_view(snap)}
        self.assertEqual(view[409], (None, "unknown"))
        self.assertEqual(view[410], ("QUEUED", "queued"))
        self.assertEqual(view[411], ("TRIGGERED", "in-flight"))
        self.assertEqual(view[412], ("WORKING", "in-flight"))
        plan = {p["issue"]: p for p in sync.build_plan(snap)["plan"]}
        self.assertEqual(plan[409]["action"], "skip")
        self.assertIn("ambiguous evidence", plan[409]["reason"])
        self.assertEqual([plan[n]["stage"] for n in (410, 411, 412)], ["QUEUED", "TRIGGERED", "WORKING"])


class MergedQueueHistoryTests(unittest.TestCase):
    """Founder queue rule (#355): merged linked work leaves the active queue; its last outcome stays as history.

    The stage value is still written (the last outcome), so the Project keeps the history. A newer, verified
    dispatch is never moved out of the queue.
    """

    def test_blocked_row_with_merged_pr_leaves_queue_and_keeps_blocked_history(self):
        # Shaped like #345: BLOCKED marker, linked PR merged later, no claude-ready label.
        a = assignment(345, [comment(1, FOUNDER, T1, BLOCKED)], linked=merged_pr(339, merged_at=T2))
        snap = snapshot([a], items={"345": item("PVTI_345")})
        view = sync.active_view(snap)[0]
        self.assertEqual((view["stage"], view["bucket"]), ("BLOCKED", "history"))
        self.assertIn("left the active queue", view["reason"])
        plan = sync.build_plan(snap)["plan"][0]
        self.assertEqual((plan["action"], plan["stage"], plan["to"]), ("update", "BLOCKED", "Blocked"))

    def test_working_row_with_merged_pr_leaves_queue_but_keeps_stage(self):
        a = assignment(346, [comment(1, FOUNDER, T1, STARTED)], linked=merged_pr(340, merged_at=T2))
        view = sync.active_view(snapshot([a], items={"346": item("PVTI_346")}))[0]
        self.assertEqual((view["stage"], view["bucket"]), ("WORKING", "history"))

    def test_newer_dispatch_after_merge_stays_in_flight(self):
        # BLOCKED, then the PR merges, then claude-ready is applied again: a new dispatch must stay visible.
        a = with_events(
            assignment(347, [comment(1, FOUNDER, T1, BLOCKED)], labels=["claude-ready"], linked=merged_pr(341, merged_at=T2)),
            [ready_event(1, "applied", T0), ready_event(2, "applied", T3)],
        )
        view = sync.active_view(snapshot([a], items={"347": item("PVTI_347")}))[0]
        self.assertEqual((view["stage"], view["bucket"]), ("TRIGGERED", "in-flight"))

    def test_closed_without_merge_is_not_moved_to_history(self):
        # Narrow rule: only a verifiably merged PR is in scope of Jo's rule. A PR closed without merge stays visible.
        a = assignment(348, [comment(1, FOUNDER, T1, BLOCKED)], linked=closed_pr(342))
        view = sync.active_view(snapshot([a], items={"348": item("PVTI_348")}))[0]
        self.assertEqual((view["stage"], view["bucket"]), ("BLOCKED", "needs-action"))

    def test_open_pr_keeps_blocked_in_needs_action(self):
        a = assignment(349, [comment(1, FOUNDER, T1, BLOCKED)], linked=pr(HEAD))
        view = sync.active_view(snapshot([a], items={"349": item("PVTI_349")}))[0]
        self.assertEqual((view["stage"], view["bucket"]), ("BLOCKED", "needs-action"))

    def test_unreadable_pr_state_stays_visible_and_does_not_hide_neighbors(self):
        bad = assignment(350, [comment(1, FOUNDER, T1, BLOCKED)],
                         linked={"number": 343, "head_sha": HEAD, "state": ["merged"], "merged_at": T2, "comments": []})
        good = assignment(351, [comment(1, FOUNDER, T1, STARTED)], labels=["claude-ready"])
        snap = snapshot([bad, good], items={"350": item("PVTI_350"), "351": item("PVTI_351")})
        view = {r["issue"]: (r["stage"], r["bucket"]) for r in sync.active_view(snap)}
        self.assertEqual(view[350], ("BLOCKED", "needs-action"))
        self.assertEqual(view[351], ("WORKING", "in-flight"))


if __name__ == "__main__":
    unittest.main()
