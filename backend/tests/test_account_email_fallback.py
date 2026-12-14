"""My User ID shows the sign-in email when the stored email column is empty (it is never filled at sign-up yet).

The email comes only from the signed Cognito ACCESS token's `username` claim, and only when that claim is shaped like one
email address. It is never stored and never taken from a resume or from the request. Real token checks, synthetic
identities, no network. Run from the backend folder:  python -m unittest discover -s tests -t .
"""
import time
import unittest
from unittest import mock

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import FastAPI
from fastapi.testclient import TestClient
import jwt
from jwt.algorithms import RSAAlgorithm
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import auth.dependencies as deps
from career.routes import router
from db import Base, get_db_session
from models import User

REGION, POOL, CLIENT = "us-test-1", "us-test-1_TESTPOOL", "test-app-client-id"
ISSUER = f"https://cognito-idp.{REGION}.amazonaws.com/{POOL}"
KID = "test-key-email-1"
SUB = "cccccccc-0000-4000-8000-00000000000c"


def _new_key():
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    private_pem = private.private_bytes(
        serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()
    ).decode()
    public_jwk = RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    public_jwk.update({"kid": KID, "use": "sig", "alg": "RS256"})
    return private_pem, public_jwk


PRIVATE, JWK = _new_key()


def make_access_token(**overrides):
    now = int(time.time())
    claims = {
        "iss": ISSUER, "sub": SUB, "token_use": "access", "client_id": CLIENT,
        "scope": "aws.cognito.signin.user.admin", "username": SUB, "iat": now, "exp": now + 3600,
    }
    claims.update(overrides)
    claims = {k: v for k, v in claims.items() if v is not None}
    return jwt.encode(claims, PRIVATE, algorithm="RS256", headers={"kid": KID})


def bearer(token):
    return {"Authorization": f"Bearer {token}"}


class AccountEmailFallbackTest(unittest.TestCase):
    def setUp(self):
        patches = [
            mock.patch.object(deps, "COGNITO_REGION", REGION),
            mock.patch.object(deps, "COGNITO_USER_POOL_ID", POOL),
            mock.patch.object(deps, "COGNITO_APP_CLIENT_ID", CLIENT),
            mock.patch.object(deps, "_jwks_cache", {"keys": [JWK]}),
            mock.patch.object(deps, "_fetch_jwks", lambda: {"keys": [JWK]}),
        ]
        for p in patches:
            p.start()
            self.addCleanup(p.stop)

        engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
        Base.metadata.create_all(engine)
        self.Session = sessionmaker(bind=engine)

        app = FastAPI()
        app.include_router(router, prefix="/api/career")

        def session():
            s = self.Session()
            try:
                yield s
            finally:
                s.close()

        app.dependency_overrides[get_db_session] = session
        self.client = TestClient(app)

    def me(self, **claims):
        return self.client.get("/api/career/me", headers=bearer(make_access_token(**claims)))

    def test_an_email_shaped_sign_in_name_is_shown_when_nothing_is_stored(self):
        res = self.me(username="member@example.com")
        self.assertEqual(res.status_code, 200)
        self.assertEqual(res.json()["email"], "member@example.com")

    def test_an_opaque_sign_in_name_gives_no_email_and_no_guess(self):
        res = self.me(username=SUB)
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(res.json()["email"])

    def test_malformed_sign_in_names_are_not_shown_as_email(self):
        for value in ["no-at-sign", "two@@example.com", "a@b@example.com", "@example.com", "member@", "member@localhost",
                      "member name@example.com", " member@example.com", "x" * 250 + "@example.com"]:
            with self.subTest(value=value):
                res = self.me(username=value)
                self.assertEqual(res.status_code, 200)
                self.assertIsNone(res.json()["email"])

    def test_an_id_token_style_email_claim_is_not_used(self):
        # Only the access token's username is read. An email claim alone never fills the field.
        res = self.me(username=SUB, email="member@example.com")
        self.assertIsNone(res.json()["email"])

    def test_a_stored_email_wins_over_the_sign_in_name(self):
        with self.Session() as s:
            s.add(User(cognito_sub=SUB, email="stored@example.com"))
            s.commit()
        res = self.me(username="member@example.com")
        self.assertEqual(res.json()["email"], "stored@example.com")

    def test_the_fallback_is_not_stored(self):
        self.me(username="member@example.com")
        with self.Session() as s:
            user = s.query(User).filter_by(cognito_sub=SUB).one()
            self.assertIsNone(user.email)

    def test_an_unsigned_or_wrong_client_token_is_still_refused(self):
        forged = jwt.encode({"iss": ISSUER, "sub": SUB, "token_use": "access", "client_id": CLIENT,
                             "username": "attacker@example.com", "exp": int(time.time()) + 60},
                            "not-the-real-key-" * 4, algorithm="HS256")
        self.assertEqual(self.client.get("/api/career/me", headers=bearer(forged)).status_code, 401)
        self.assertEqual(self.me(username="x@example.com", client_id="other-app").status_code, 401)


if __name__ == "__main__":
    unittest.main()
