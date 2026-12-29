"""Checks on the question IDs in a skill-scan reply (#651).

A provider reply is not trusted to be well formed. Before the page can use a question, its ID must be a safe string, unique in its
batch, and not a repeat of an earlier round. A follow-up must name exactly one earlier question. A refused batch is a failed attempt:
the caller retries once, as it does for any other malformed reply, and then gives the existing safe error. Nothing is renamed,
reassigned or dropped silently.

Case is kept: "Q1" and "q1" are different IDs. The same rules are applied in the browser (skillScanBatchProblem in skillScan.js).
"""
import re

MAX_QUESTION_ID_LENGTH = 64
_SAFE_QUESTION_ID = re.compile(rf"[A-Za-z0-9_-]{{1,{MAX_QUESTION_ID_LENGTH}}}")


class QuestionIdError(ValueError):
    """A reply's question IDs cannot be used. A ValueError, so the existing retry treats it as one failed attempt."""


def is_safe_question_id(value) -> bool:
    """A string of 1 to 64 ASCII letters, digits, underscores or hyphens. Anything else, including whitespace, quotes and markup, is refused."""
    return isinstance(value, str) and _SAFE_QUESTION_ID.fullmatch(value) is not None


def check_question_batch(questions, history=()) -> None:
    """Raise QuestionIdError unless `questions` (one batch from the provider) can be used after `history` (the earlier answered questions).

    - the batch is a list; each question is an object with a safe string "id";
    - no ID repeats inside the batch, and no ID repeats an earlier question in `history`;
    - a non-null "follow_up_to" is a safe string that names exactly one earlier question in `history`.
    An empty batch is valid.
    """
    if not isinstance(questions, list):
        raise QuestionIdError("questions_not_list")

    earlier: dict = {}
    for entry in history:
        entry_id = entry.get("id") if isinstance(entry, dict) else None
        if isinstance(entry_id, str):
            earlier[entry_id] = earlier.get(entry_id, 0) + 1

    seen: set = set()
    for question in questions:
        if not isinstance(question, dict):
            raise QuestionIdError("question_not_object")
        question_id = question.get("id")
        if not is_safe_question_id(question_id):
            raise QuestionIdError("invalid_question_id")
        if question_id in seen:
            raise QuestionIdError("duplicate_question_id")
        if question_id in earlier:
            raise QuestionIdError("question_id_reused")
        seen.add(question_id)

    for question in questions:
        target = question.get("follow_up_to")
        if target is None:
            continue
        if not is_safe_question_id(target):
            raise QuestionIdError("invalid_follow_up_reference")
        if earlier.get(target, 0) != 1:
            raise QuestionIdError("follow_up_reference_not_unambiguous")
