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


def messages_in(tree, path):
    """(path, line, text) for every member-facing message in one parsed module."""
    found = []
    for node in ast.walk(tree):
        # Raised errors, and errors built and returned for a caller to raise (extractor._friendly_unreadable).
        if isinstance(node, (ast.Raise, ast.Return)) and isinstance(getattr(node, "exc", None) or getattr(node, "value", None), ast.Call):
            call = node.exc if isinstance(node, ast.Raise) else node.value
            name = getattr(call.func, "id", None) or getattr(call.func, "attr", "")
            if name == "HTTPException":
                texts = [_text(k.value) for k in call.keywords if k.arg == "detail"]
            elif name.endswith("Error") or name == "_bad":
                texts = [_text(call.args[0])] if call.args else []
            else:
                texts = []
            found += [(path, node.lineno, t) for t in texts if t]
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            if CONSTANT_NAME.search(node.targets[0].id) and _text(node.value):
                found.append((path, node.lineno, _text(node.value)))
    return found


def member_messages():
    found = []
    for path in sorted(BACKEND.rglob("*.py")):
        if "tests" in path.parts or "alembic" in path.parts:
            continue
        found += messages_in(ast.parse(path.read_text(encoding="utf-8")), path.relative_to(BACKEND))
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
               if re.search(r"/api/", t)]
        self.assertEqual(bad, [], "a member should not be shown an API path")


    def test_returned_errors_are_scanned_too(self):
        texts = [t for p, n, t in member_messages() if p.name == "extractor.py"]
        self.assertTrue(any(t.startswith("Could not read that .") for t in texts), texts)

    def test_a_returned_error_alone_is_collected_and_flagged(self):
        # Only a return builds this error; nothing raises it. If return scanning were turned off, it would be missed.
        tree = ast.parse("def check():\n    return ValueError('Upload failed. Try /api/upload again.')\n")
        found = messages_in(tree, pathlib.Path("fixture.py"))
        self.assertEqual([t for _, _, t in found], ["Upload failed. Try /api/upload again."])
        self.assertTrue(re.search(r"/api/", found[0][2]), "the API path check would flag it")

    def test_the_unreadable_file_message_reads_well(self):
        from extractor import _friendly_unreadable
        msg = str(_friendly_unreadable("cv.pdf"))
        self.assertEqual(msg, "Could not read that .pdf file. It may be corrupted, empty, or not a valid .pdf file.")
        self.assertNotIn("/api/", msg)

    def test_the_no_profile_message_names_the_real_consent_button(self):
        # Consent happens on the sign-in page, before the dashboard opens, so the message must point at that button.
        login = (BACKEND.parent / "frontend" / "career" / "login.html").read_text(encoding="utf-8")
        label = re.search(r'id="consent-btn">([^<]+)</button>', login).group(1)
        texts = [t for p, n, t in member_messages() if t.startswith("You don’t have a Career Profile yet.")]
        self.assertEqual(len(texts), 1, texts)
        self.assertIn(f"“{label}.”", texts[0])
        self.assertNotIn("dashboard", texts[0])


if __name__ == "__main__":
    unittest.main()
