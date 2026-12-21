"""Q2 (review only): round_number on the three discovery requests is bounded to 1..50.
Synthetic in-process requests only."""
import unittest

from fastapi.testclient import TestClient

import abuse_guard
import main


class RoundNumberBound(unittest.TestCase):
    def setUp(self):
        abuse_guard.reset()
        self.client = TestClient(main.app)

    def post(self, round_number):
        return self.client.post("/api/elevate-discover", json={"resume_data": {}, "round_number": round_number},
                                headers={"cf-ray": "x", "cf-connecting-ip": "198.51.100.200"})

    def test_public_elevate_discover_refuses_an_out_of_range_round(self):
        for bad in (2 ** 31, 0, -1, 51):
            with self.subTest(round_number=bad):
                abuse_guard.reset()
                self.assertEqual(self.post(bad).status_code, 422)

    def test_the_member_discovery_models_carry_the_same_bound(self):
        from career.routes import JobDiscoverRequest, ResumeDiscoverRequest
        from pydantic import ValidationError
        for model in (ResumeDiscoverRequest, JobDiscoverRequest, main.ElevateDiscoverRequest):
            with self.subTest(model=model.__name__):
                self.assertEqual(model(resume_data={}).round_number, 1)
                self.assertEqual(model(resume_data={}, round_number=50).round_number, 50)
                with self.assertRaises(ValidationError):
                    model(resume_data={}, round_number=51)
                with self.assertRaises(ValidationError):
                    model(resume_data={}, round_number=0)


if __name__ == "__main__":
    unittest.main()
