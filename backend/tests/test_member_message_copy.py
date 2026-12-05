"""Copy rules for the messages the server sends to people (release-readiness copy pass, 5 Dec 2026).

Every error or notice a member can read follows docs/COPY-DECISIONS.md: curly apostrophes (’), "resume" with no accents,
and no developer wording such as an API path. This reads the source with ast, so it checks the strings themselves:
HTTPException details, the first argument of raised *Error(...) and _bad(...) calls, and module constants named
*_MESSAGE, REFUSED_* or *_LOCKED. AI prompts and code comments are not member-facing and are not checked.
"""
import ast
import pathlib
import re
import unittest

BACKEND = pathlib.Path(__file__).resolve().parents[1]
STRAIGHT_APOSTROPHE = re.compile(r"[A-Za-z]'[a-z]")
CONSTANT_NAME = re.compile(r"(_MESSAGE$|^REFUSED_|_LOCKED$)")


def _text(node):
    """The literal text of a str constant, f-string or implicit concatenation; None for anything else."""
    if isinstance(node, ast.Constant) and isinstance(node.value, str):
        return node.value
    if isinstance(node, ast.JoinedStr):
        return "".join(v.value if isinstance(v, ast.Constant) else "{}" for v in node.values)
    return None


def member_messages():
    found = []
    for path in sorted(BACKEND.rglob("*.py")):
        if "tests" in path.parts or "alembic" in path.parts:
            continue
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.Raise) and isinstance(node.exc, ast.Call):
                call = node.exc
                name = getattr(call.func, "id", None) or getattr(call.func, "attr", "")
                if name == "HTTPException":
                    texts = [_text(k.value) for k in call.keywords if k.arg == "detail"]
                elif name.endswith("Error") or name == "_bad":
                    texts = [_text(call.args[0])] if call.args else []
                else:
                    texts = []
                found += [(path.relative_to(BACKEND), node.lineno, t) for t in texts if t]
            if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                if CONSTANT_NAME.search(node.targets[0].id) and _text(node.value):
                    found.append((path.relative_to(BACKEND), node.lineno, _text(node.value)))
    return found


class MemberMessageCopy(unittest.TestCase):
    def test_the_scan_finds_the_messages(self):
        self.assertGreater(len(member_messages()), 60)

    def test_curly_apostrophes_in_member_messages(self):
        bad = [f"{p}:{n} {t[:70]}" for p, n, t in member_messages() if STRAIGHT_APOSTROPHE.search(t)]
        self.assertEqual(bad, [], "use the curly apostrophe (’)")

    def test_resume_has_no_accents_in_member_messages(self):
        bad = [f"{p}:{n} {t[:70]}" for p, n, t in member_messages() if re.search("résumé", t, re.I)]
        self.assertEqual(bad, [], 'write "resume" with no accents')

    def test_no_api_paths_in_member_messages(self):
        bad = [f"{p}:{n} {t[:70]}" for p, n, t in member_messages()
               if re.search(r"\b(GET|POST|PUT|PATCH|DELETE) /api/", t)]
        self.assertEqual(bad, [], "a member should not be shown an API path")


if __name__ == "__main__":
    unittest.main()
