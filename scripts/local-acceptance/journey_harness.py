"""Synthetic job-journey wrapper for the local acceptance harness (review only, #522).

This file does NOT change the harness. It imports backend/tests/harness/local_signed_in.py as it is, then, before the harness starts:
- adds one fictional member, C, with fictional military transferable skills (no real person, no real record);
- replaces the AI stub's answers for member C only, with answers written for the three fictional postings in fixtures/job-postings/;
- records, for every mocked AI call, which tool was called, which posting it was for, and whether a given marker from the member's
  record reached the prompt. The log is written to the work folder (never to the repository).

Everything else is the harness's own: the loopback-only routes, the pinned Cognito SDK check, the CT_LOCAL_HARNESS guard, the real
application code, and the real checks that run on every AI answer (term evidence, provenance, placement, quality). The mocked answers
are fixed text, so this run tests the application's handling of them. It does not test a model's judgement.

Usage (from the repository root, never in production):
  CT_LOCAL_HARNESS=1 python scripts/local-acceptance/journey_harness.py --port 8765 --workdir <scratch folder> --sdk-path <approved copy>
"""
import json
import os
import pathlib
import re
import sqlite3
import sys
from types import SimpleNamespace

HERE = pathlib.Path(__file__).resolve().parent
BACKEND = HERE.parents[1] / "backend"
sys.path.insert(0, str(BACKEND / "tests" / "harness"))
sys.path.insert(0, str(BACKEND))

import local_signed_in as harness  # noqa: E402  (the existing harness, unchanged)
from tests.harness import ai_stub  # noqa: E402  (the stub the harness installs)

MILITARY_SUB = "synthetic-member-c"
MILITARY_MARKER = "Fictional Field Support Battalion"   # appears in member C's skill evidence: identifies member C in a prompt
RECORD_MARKER = "Ran the weekly cycle count for the supply room"   # appears only in the military service record (not in skills)

SKILLS_C = [
    ("Inventory control", "Supply Clerk, Fictional Field Support Battalion (2016-2020): counted and balanced 400 line items of equipment at each weekly inventory"),
    ("Training new staff", "Supply Clerk, Fictional Field Support Battalion (2016-2020): trained six new clerks on receiving and issue procedures"),
    ("Phone and request routing", "Supply Clerk, Fictional Field Support Battalion (2016-2020): answered phone and radio requests from unit staff and routed them to the right section"),
    ("Written record keeping", "Supply Clerk, Fictional Field Support Battalion (2016-2020): kept a written log of every issue and return"),
]

MILITARY_RECORD = {
    "organization": "Fictional Field Support Battalion",
    "role": "Supply Clerk",
    "start_date": "2016",
    "end_date": "2020",
    "duties": RECORD_MARKER + "\nCounted and balanced 400 line items of equipment at each weekly inventory\n"
              "Trained six new clerks on receiving and issue procedures\n"
              "Answered phone and radio requests from unit staff and routed them to the right section\n"
              "Kept a written log of every issue and return",
    "achievements": "Cut inventory count time by a third through a weekly cycle-count schedule",
    "transferable_skills": [
        {"skill": "Inventory control", "evidence": "Counted and balanced 400 line items of equipment at each weekly inventory"},
        {"skill": "Training", "evidence": "Trained six new clerks on receiving and issue procedures"},
        {"skill": "Phone and request routing", "evidence": "Answered phone and radio requests from unit staff and routed them to the right section"},
    ],
}

MEMBER_C_NAME = "Synthetic Member C"
MEMBER_C_CONTACT = "Anytown, ST | 555-0100 | member.c@example.invalid"


BULLET_PHONE = "Answered phone and radio requests from unit staff and routed them to the right section"
BULLET_LOG = "Kept a written log of every issue and return"
BULLET_COUNT = "Counted and balanced 400 line items of equipment at each weekly inventory"
BULLET_TRAIN = "Trained six new clerks on receiving and issue procedures"

POSTINGS = {
    "front-desk": {
        "match_key": "Front Desk Coordinator",
        "comparison": {
            "job_title": "Front Desk Coordinator at Example Clinic",
            "match_report": {
                "match_level": "Average",
                "match_rationale": "The Career Profile shows phone and request routing, a written record and training from a military supply role. "
                                   "It shows no scheduling software and no front-desk or customer service job.",
                "strengths": ["Phone and radio request routing for unit staff", "A written log of every issue and return",
                              "Training six new clerks on procedures"],
                "required_qualification_gaps": [
                    {"requirement": "Experience with customer service or front-desk work, paid or unpaid", "importance": "required",
                     "status": "partial", "explanation": "Phone and request routing in a military unit is related work, not a front-desk or customer service role.",
                     "how_to_close": "A volunteer or part-time shift at a reception or help desk."},
                    {"requirement": "Comfort with computers and basic scheduling software", "importance": "required", "status": "missing",
                     "explanation": "The Career Profile does not mention scheduling software.",
                     "how_to_close": "A short course in basic scheduling software, or a role that uses it."},
                    {"requirement": "Experience with appointment or billing systems", "importance": "preferred", "status": "missing",
                     "explanation": "The Career Profile does not mention appointment or billing systems.",
                     "how_to_close": "Practice with an appointment system through a course or a volunteer shift."},
                ],
                "requirements_met": [
                    {"requirement": "Good with details and records", "importance": "required"},
                ],
            },
            "categories": ["Scheduling", "Phone and messages", "Records"],
            "questions": [
                {"id": "q1", "category": "Scheduling", "question": "Have you used scheduling or appointment software, even briefly?"},
                {"id": "q2", "category": "Phone and messages", "question": "How did you decide which phone or radio request went to which section?"},
                {"id": "q3", "category": "Records", "question": "How did you keep the written log accurate for every issue and return?"},
            ],
        },
        "terms": [
            {"term": "Scheduling system", "importance": "required", "kind": "skill", "support": "none", "evidence": ""},
            {"term": "Phone", "importance": "required", "kind": "phrase", "support": "literal", "evidence": "Phone and request routing, Supply Clerk role"},
            {"term": "Customer service", "importance": "required", "kind": "skill", "support": "transferable",
             "evidence": BULLET_PHONE},
            {"term": "Records", "importance": "required", "kind": "skill", "support": "literal", "evidence": "Written record keeping"},
            {"term": "Paperwork", "importance": "preferred", "kind": "phrase", "support": "transferable", "evidence": BULLET_LOG},
            {"term": "Appointment system", "importance": "preferred", "kind": "skill", "support": "none", "evidence": ""},
        ],
        "resume": {
            "headline": "Supply Clerk | Phone and Request Routing | Written Records",
            "summary": "Supply clerk who answered phone and radio requests from unit staff, routed them to the right section, and kept a written log of every issue and return.",
            "skills": ["Phone and request routing", "Written record keeping", "Inventory control"],
            "bullets": [BULLET_PHONE, BULLET_LOG, BULLET_COUNT],
        },
    },
    "shift-lead": {
        "match_key": "Shift Lead, Sales Floor",
        "comparison": {
            "job_title": "Shift Lead, Sales Floor at Sample Hardware Co.",
            "match_report": {
                "match_level": "Average",
                "match_rationale": "The Career Profile shows training new staff and accurate counts of equipment. "
                                   "It shows no register or cash handling and no shift leadership.",
                "strengths": ["Training six new clerks on procedures", "Counting 400 line items accurately at each inventory"],
                "required_qualification_gaps": [
                    {"requirement": "Experience handling money or a register, with accurate counts", "importance": "required", "status": "partial",
                     "explanation": "Accurate counts of equipment are related work. The Career Profile shows no cash or register work.",
                     "how_to_close": "A cash-handling shift or a short register training course."},
                    {"requirement": "Reliable attendance and comfort working weekends or evenings", "importance": "required", "status": "missing",
                     "explanation": "The Career Profile does not describe attendance or weekend or evening work.",
                     "how_to_close": "A reference from a supervisor, or a shift that shows weekend or evening work."},
                    {"requirement": "Basic product knowledge or a willingness to learn it quickly", "importance": "required", "status": "missing",
                     "explanation": "The Career Profile does not describe product knowledge.",
                     "how_to_close": "A short product course or a stockroom shift."},
                ],
                "requirements_met": [
                    {"requirement": "Experience leading, coaching or training other people", "importance": "required"},
                    {"requirement": "Inventory or stocking experience", "importance": "preferred"},
                ],
            },
            "categories": ["Cash handling", "Training", "Coverage"],
            "questions": [
                {"id": "q1", "category": "Cash handling", "question": "Have you ever balanced a cash drawer or a register, even in a volunteer setting?"},
                {"id": "q2", "category": "Training", "question": "How did you prepare new clerks, and how did you check they had learned it?"},
                {"id": "q3", "category": "Coverage", "question": "Did you ever cover for a teammate who was absent? What did you do?"},
            ],
        },
        "terms": [
            {"term": "Register", "importance": "required", "kind": "skill", "support": "none", "evidence": ""},
            {"term": "Cash handling", "importance": "required", "kind": "skill", "support": "none", "evidence": ""},
            {"term": "Train new team members", "importance": "required", "kind": "phrase", "support": "transferable",
             "evidence": BULLET_TRAIN},
            {"term": "Inventory", "importance": "preferred", "kind": "skill", "support": "literal",
             "evidence": "Inventory control, Supply Clerk role"},
            {"term": "Customer returns", "importance": "required", "kind": "phrase", "support": "transferable", "evidence": BULLET_LOG},
            {"term": "Product knowledge", "importance": "required", "kind": "skill", "support": "none", "evidence": ""},
        ],
        "resume": {
            "headline": "Inventory Control | Training New Staff | Written Records",
            "summary": "Supply clerk who counted and balanced 400 line items at each weekly inventory and trained six new clerks on receiving and issue procedures.",
            "skills": ["Inventory control", "Training new staff", "Written record keeping"],
            "bullets": [BULLET_COUNT, BULLET_TRAIN, BULLET_LOG],
        },
    },
    "customer-support": {
        "match_key": "Customer Support Associate",
        "comparison": {
            "job_title": "Customer Support Associate at Demo Logistics LLC",
            "match_report": {
                "match_level": "Low",
                "match_rationale": "The Career Profile shows phone and radio request routing and a written log of every issue. "
                                   "It shows no help desk, ticketing or customer support job.",
                "strengths": ["Phone and radio request routing", "A written log of every issue and return"],
                "required_qualification_gaps": [
                    {"requirement": "Experience with a help desk, call center or similar service role", "importance": "required", "status": "partial",
                     "explanation": "Phone and request routing in a military unit is related work, not a help desk or call center role.",
                     "how_to_close": "A volunteer shift on a help line."},
                    {"requirement": "Comfort with ticketing or CRM software", "importance": "required", "status": "missing",
                     "explanation": "The Career Profile does not mention ticketing or CRM software.",
                     "how_to_close": "A short course in a help desk ticketing tool."},
                    {"requirement": "Patience and empathy, and the ability to stay calm under pressure", "importance": "required", "status": "missing",
                     "explanation": "The Career Profile does not describe these qualities in a role.",
                     "how_to_close": "A specific example from a role, shared in an interview."},
                ],
                "requirements_met": [],
            },
            "categories": ["Help desk", "Written communication", "Tools"],
            "questions": [
                {"id": "q1", "category": "Tools", "question": "Have you worked with a ticketing or help desk tool, even in a volunteer role?"},
                {"id": "q2", "category": "Written communication", "question": "Describe a time you wrote something down so the next person did not need to ask again."},
                {"id": "q3", "category": "Help desk", "question": "How did you handle a difficult caller on the phone line?"},
            ],
        },
        "terms": [
            {"term": "Ticketing software", "importance": "required", "kind": "skill", "support": "none", "evidence": ""},
            {"term": "Help desk", "importance": "required", "kind": "skill", "support": "transferable", "evidence": BULLET_PHONE},
            {"term": "Written communication", "importance": "required", "kind": "skill", "support": "transferable", "evidence": BULLET_LOG},
            {"term": "Customer support", "importance": "required", "kind": "skill", "support": "transferable", "evidence": BULLET_PHONE},
            {"term": "Shipment tracking", "importance": "preferred", "kind": "skill", "support": "none", "evidence": ""},
            {"term": "Escalation", "importance": "required", "kind": "phrase", "support": "none", "evidence": ""},
        ],
        "resume": {
            "headline": "Phone and Request Routing | Written Records | Inventory Control",
            "summary": "Supply clerk who answered phone and radio requests, routed them to the right section, and kept a written log of every issue and return.",
            "skills": ["Phone and request routing", "Written record keeping"],
            "bullets": [BULLET_PHONE, BULLET_LOG, BULLET_COUNT],
        },
    },
}

LOG_PATH = None


def _posting_for(text: str):
    for key, spec in POSTINGS.items():
        if spec["match_key"] in text:
            return key
    return None


def _resume_data(spec):
    r = spec["resume"]
    return {
        "name": MEMBER_C_NAME,
        "contact": MEMBER_C_CONTACT,
        "headline": r["headline"],
        "summary": r["summary"],
        "skills": list(r["skills"]),
        "experience": [{
            "title": MILITARY_RECORD["role"],
            "subtitle": f"{MILITARY_RECORD['organization']} · {MILITARY_RECORD['start_date']} – {MILITARY_RECORD['end_date']}",
            "bullets": list(r["bullets"]),
        }],
        "education": [],
        "certifications": [],
    }


def _answer_comparison(spec, _prompt):
    c = spec["comparison"]
    # Typed answers ("detail"), the path this acceptance run uses; yes/no questions would send the default "skip" as an answer.
    questions = [{**q, "type": "detail"} for q in c["questions"]]
    return {"job_title": c["job_title"], "match_report": c["match_report"], "categories": c["categories"], "questions": questions}


def _answer_terms(spec, _prompt):
    return {"terms": spec["terms"]}


def _answer_resume(spec, _prompt):
    return {"resume_data": _resume_data(spec), "role_selection": []}


HISTORY = re.compile(r"^- \[(?P<id>[^\]]*)\] \((?P<cat>[^,()]*), (?P<type>[^()]*?)\)(?: \(follow-up to [^)]*\))? Q: (?P<q>.*)\n  A: (?P<a>.*)$", re.M)


def _answer_discover(prompt):
    """Either more questions or the facts for the member to confirm. Facts are the member's own typed answers, verbatim."""
    key = None
    for m in HISTORY.finditer(prompt):
        for spec_key, spec in POSTINGS.items():
            if any(q["question"] == m.group("q").strip() for q in spec["comparison"]["questions"]):
                key = spec_key
                break
        if key:
            break
    if key is None:
        return None   # not one of the fictional postings: the harness's own stub answers, unchanged
    answered = [m for m in HISTORY.finditer(prompt) if m.group("a").strip()]
    if not answered:
        return ("submit_questions", {"questions": [
            {**q, "type": "detail", "follow_up_to": None} for q in POSTINGS[key]["comparison"]["questions"]]})
    facts = [{"id": f"fact-{i + 1}", "category": m.group("cat").strip(), "bullet_text": m.group("a").strip()}
             for i, m in enumerate(answered)]
    return ("submit_confirm", {"discovered_facts": facts})


def _log(entry: dict) -> None:
    if LOG_PATH:
        with open(LOG_PATH, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(entry, ensure_ascii=False) + "\n")


def _block(name, data):
    block = SimpleNamespace(type="tool_use", name=name, input=data, id="stub-" + name)
    return SimpleNamespace(stop_reason="tool_use", content=[block],
                           usage=SimpleNamespace(input_tokens=0, output_tokens=0, cache_creation_input_tokens=0, cache_read_input_tokens=0))


_original_create = ai_stub._Messages.create


def _create(self, *, model, max_tokens, system, tools, tool_choice, messages, **kw):
    prompt = messages[-1]["content"] if messages else ""
    if not isinstance(prompt, str):
        prompt = "\n".join(str(p.get("text", "")) for p in prompt if isinstance(p, dict))
    forced = tool_choice.get("name") if isinstance(tool_choice, dict) else None
    tool_type = tool_choice.get("type") if isinstance(tool_choice, dict) else None
    military = MILITARY_MARKER in prompt

    if tool_type == "any":   # the interview step: submit_questions or submit_confirm, decided by the history
        answer = _answer_discover(prompt)
        if answer is not None:
            name, data = answer
            _log({"tool": name, "via": "discover", "posting": None, "military_marker": military,
                  "record_in_prompt": RECORD_MARKER in prompt})
            self.calls.append(name)
            return _block(name, data)
        return _original_create(self, model=model, max_tokens=max_tokens, system=system, tools=tools, tool_choice=tool_choice,
                                messages=messages, **kw)

    key = _posting_for(prompt)
    handlers = {
        "submit_job_comparison": _answer_comparison,
        "submit_term_plan": _answer_terms,
        "submit_tailored_resume": _answer_resume,
        "submit_revised_resume": _answer_resume,
    }
    if military and forced in handlers:
        _log({"tool": forced, "via": "forced", "posting": key, "military_marker": True,
              "record_in_prompt": RECORD_MARKER in prompt})
        self.calls.append(forced)
        if key is None:
            raise RuntimeError(f"journey stub: no fictional posting identified for {forced}; refusing to guess")
        return _block(forced, handlers[forced](POSTINGS[key], prompt))
    return _original_create(self, model=model, max_tokens=max_tokens, system=system, tools=tools, tool_choice=tool_choice,
                            messages=messages, **kw)


ai_stub._Messages.create = _create


_original_seed = harness.seed


def _seed(db_path):
    global LOG_PATH
    LOG_PATH = str(pathlib.Path(db_path).parent / "journey-ai-calls.jsonl")
    # The call log is created exclusively: an existing log is refused, never removed or appended to (#600).
    harness.create_new_file(pathlib.Path(LOG_PATH))
    _original_seed(db_path)
    con = sqlite3.connect(db_path)
    con.execute("insert into users (cognito_sub, consent_given_at) values (?, datetime('now'))", (MILITARY_SUB,))
    uid = con.execute("select id from users where cognito_sub=?", (MILITARY_SUB,)).fetchone()[0]
    con.execute("insert into career_profiles (user_id) values (?)", (uid,))
    pid = con.execute("select id from career_profiles where user_id=?", (uid,)).fetchone()[0]
    con.execute("insert into resume_versions (career_profile_id, resume_data) values (?, ?)",
                (pid, json.dumps({"name": MEMBER_C_NAME, "summary": "Synthetic test résumé.", "contact": "test@example.invalid"})))
    rec = MILITARY_RECORD
    con.execute(
        "insert into military_services (career_profile_id, organization, role, start_date, end_date, duties, achievements, "
        "transferable_skills, include_in_linkedin) values (?, ?, ?, ?, ?, ?, ?, ?, 0)",
        (pid, rec["organization"], rec["role"], rec["start_date"], rec["end_date"], rec["duties"], rec["achievements"],
         json.dumps(rec["transferable_skills"])))
    for name, source_text in SKILLS_C:
        con.execute("insert into skills (career_profile_id, name, source_text, source) values (?, ?, ?, ?)",
                    (pid, name, source_text, "manual"))
    con.commit()
    con.close()
    harness.MEMBERS["c"] = MILITARY_SUB   # the sign-in route accepts member=c only after the fictional member exists


harness.seed = _seed


if __name__ == "__main__":
    # The call log is also checked in the preflight, before the work folder is touched (#600).
    harness.OWNED_FILES = tuple(harness.OWNED_FILES) + ("journey-ai-calls.jsonl",)
    harness.main_cli()
