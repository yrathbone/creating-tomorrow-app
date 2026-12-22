"""The AI stub answers the Spotlight Review call (submit_review) with a deterministic, synthetic review (test-only).

The browser harness uses this answer to show a Review result after a signed-in member presses Review. These tests check that the
answer is returned through the real review_profile() path, and that its shape matches REVIEW_TOOL's input_schema. Synthetic data only.
"""
import os
import unittest
from unittest import mock

import profile_review
from tests.harness import ai_stub

_TYPES = {"object": dict, "array": list, "string": str, "boolean": bool, "null": type(None)}


def _schema_errors(schema, value, path="$"):
    """A small checker for the JSON Schema keywords REVIEW_TOOL uses: type, required, properties, items."""
    allowed = schema.get("type")
    if allowed is not None:
        names = allowed if isinstance(allowed, list) else [allowed]
        if not any(isinstance(value, _TYPES[name]) for name in names):
            return [f"{path}: expected {names}, got {type(value).__name__}"]
    errors = []
    if isinstance(value, dict):
        for key in schema.get("required", []):
            if key not in value:
                errors.append(f"{path}.{key}: missing")
        for key, sub in schema.get("properties", {}).items():
            if key in value:
                errors.extend(_schema_errors(sub, value[key], f"{path}.{key}"))
    if isinstance(value, list) and "items" in schema:
        for i, item in enumerate(value):
            errors.extend(_schema_errors(schema["items"], item, f"{path}[{i}]"))
    return errors


class SpotlightReviewFixture(unittest.TestCase):
    def setUp(self):
        ai_stub.install()
        patcher = mock.patch.dict(os.environ, {"ANTHROPIC_API_KEY": "stub-not-a-real-key"})
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_review_call_is_answered_through_review_profile(self):
        result = profile_review.review_profile([], "Headline: Customer Service Lead\n\nExperience: Led a team of 6 agents", "")
        self.assertIn("submit_review", ai_stub.STUB_CLIENT.messages.calls)
        for key in profile_review.REQUIRED_TOP_LEVEL_KEYS:
            self.assertIn(key, result)
        self.assertIs(result["insufficient_information"], False)
        self.assertTrue(result["strengths"], "the synthetic review has at least one strength to show")

    def test_fixture_matches_the_review_tool_schema(self):
        result = profile_review.review_profile([], "Headline: Customer Service Lead", "")
        self.assertEqual(_schema_errors(profile_review.REVIEW_TOOL["input_schema"], result), [])

    def test_fixture_is_deterministic(self):
        first = profile_review.review_profile([], "Headline: Customer Service Lead", "")
        second = profile_review.review_profile([], "Headline: Customer Service Lead", "")
        self.assertEqual(first, second)

    def test_fixture_uses_only_synthetic_profile_facts(self):
        result = profile_review.review_profile([], "Headline: Customer Service Lead", "")
        text = repr(result)
        for fact in ("Led a team of 6 agents", "25%", "Zendesk"):
            self.assertIn(fact, text)
        self.assertNotIn("@", text, "no contact detail in the synthetic review")


if __name__ == "__main__":
    unittest.main()
