"""#601 synthetic environment token binding: the backend accepts an access token only from the user pool and app client it is configured for.

Two synthetic environments, A and B, each have their own RSA key. Each test configures the backend for one environment and presents tokens the
way an attacker or the other environment would. Only the configured environment's signing key is published, as a real pool publishes only its
own keys. Synthetic values only: no Cognito, no network, no database. The Origin and Host headers are not an input to this check at all."""
import inspect
import re
import time
import types
import unittest
from unittest import mock

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from fastapi import HTTPException
from fastapi.security import HTTPAuthorizationCredentials
import jwt
from jwt.algorithms import RSAAlgorithm

import auth.dependencies as deps

REGION = "us-east-2"
POOL_A, CLIENT_A = "us-east-2_SYNTHENVA", "synthenva00000000000000000"
POOL_B, CLIENT_B = "us-east-2_SYNTHENVB", "synthenvb00000000000000000"
ISSUER_A = f"https://cognito-idp.{REGION}.amazonaws.com/{POOL_A}"
ISSUER_B = f"https://cognito-idp.{REGION}.amazonaws.com/{POOL_B}"


def make_key(kid):
    private = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = private.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()).decode()
    jwk = RSAAlgorithm.to_jwk(private.public_key(), as_dict=True)
    jwk["kid"] = kid
    return {"pem": pem, "jwk": jwk, "kid": kid}


class FakeQuery:
    def __init__(self, users):
        self.users = users
        self.key = None

    def filter_by(self, **kwargs):
        self.key = kwargs.get("cognito_sub")
        return self

    def one_or_none(self):
        return self.users.get(self.key)


class FakeDb:
    """Stands in for the database session. A refused token must never reach it."""
    def __init__(self, users):
        self.users = users
        self.touched = False

    def query(self, *args, **kwargs):
        self.touched = True
        return FakeQuery(self.users)

    def add(self, *args):
        raise AssertionError("these tests use existing rows only")


class EnvironmentTokenBindingTests(unittest.TestCase):
    def setUp(self):
        self.key_a = make_key("env-a-key")
        self.key_b = make_key("env-b-key")
        self.sub = "synthetic-member-a"
        self.users = {self.sub: types.SimpleNamespace(cognito_sub=self.sub, deleted_at=None)}

    def configure(self, env):
        """Publishes only the chosen environment's key, the way that pool's JWKS would."""
        if env == "A":
            pool, client, jwks = POOL_A, CLIENT_A, {self.key_a["kid"]: self.key_a["jwk"]}
        else:
            pool, client, jwks = POOL_B, CLIENT_B, {self.key_b["kid"]: self.key_b["jwk"]}

        def fetch(kid):
            if kid not in jwks:
                raise deps.JWTError("Signing key not found in Cognito’s published JWKS.")
            return jwks[kid]

        for patch in (
            mock.patch.object(deps, "COGNITO_REGION", REGION),
            # #635: this file tests the signature and claims with a stand-in session; the erasure marker is tested in test_erasure_lifecycle_635
            mock.patch.object(deps, "active_erasure_time", lambda db, sub, now=None: None),
            # #636: the stand-in session has no database to lock (the identity lock is tested in test_erasure_serialization_636)
            mock.patch("auth.erasure.lock_identity", lambda db, sub: None),
            mock.patch.object(deps, "COGNITO_USER_POOL_ID", pool),
            mock.patch.object(deps, "COGNITO_APP_CLIENT_ID", client),
            mock.patch.object(deps, "_get_signing_key", fetch),
        ):
            patch.start()
            self.addCleanup(patch.stop)

    def token(self, key, *, iss, client, token_use="access", exp_delta=600, sign_key=None):
        claims = {"sub": self.sub, "iss": iss, "client_id": client, "token_use": token_use, "exp": int(time.time()) + exp_delta}
        return jwt.encode(claims, (sign_key or key)["pem"], algorithm="RS256", headers={"kid": key["kid"]})

    def accepted(self, token):
        db = FakeDb(self.users)
        user = deps.get_current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token), db)
        self.assertTrue(db.touched, "an accepted token reaches the member lookup")
        self.assertEqual(user.cognito_sub, self.sub)

    def refused(self, token, detail):
        db = FakeDb(self.users)
        with self.assertRaises(HTTPException) as caught:
            deps.get_current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=token), db)
        self.assertEqual(caught.exception.status_code, 401)
        self.assertEqual(caught.exception.detail, detail)
        self.assertFalse(db.touched, "a refused token never reaches the database")

    def test_positive_control_environment_a_access_token_is_accepted(self):
        self.configure("A")
        self.accepted(self.token(self.key_a, iss=ISSUER_A, client=CLIENT_A))

    def test_environment_b_token_presented_to_environment_a_is_refused(self):
        self.configure("A")
        self.refused(self.token(self.key_b, iss=ISSUER_B, client=CLIENT_B), "Invalid or expired token.")

    def test_environment_a_token_presented_to_environment_b_settings_is_refused(self):
        self.configure("B")
        self.refused(self.token(self.key_a, iss=ISSUER_A, client=CLIENT_A), "Invalid or expired token.")

    def test_environment_b_issuer_with_an_environment_a_signature_is_refused(self):
        self.configure("A")
        self.refused(self.token(self.key_a, iss=ISSUER_B, client=CLIENT_A), "Invalid or expired token.")

    def test_right_issuer_and_key_but_another_environment_client_is_refused(self):
        self.configure("A")
        self.refused(self.token(self.key_a, iss=ISSUER_A, client=CLIENT_B), "Token was not issued for this application.")

    def test_an_id_token_from_the_right_environment_is_refused(self):
        self.configure("A")
        self.refused(self.token(self.key_a, iss=ISSUER_A, client=CLIENT_A, token_use="id"), "An access token is required, not an ID token.")

    def test_a_token_signed_with_another_key_under_environment_a_kid_is_refused(self):
        self.configure("A")
        attacker = make_key("env-a-key")  # same key ID, different key material
        self.refused(self.token(self.key_a, iss=ISSUER_A, client=CLIENT_A, sign_key=attacker), "Invalid or expired token.")

    def test_an_expired_environment_a_token_is_refused(self):
        self.configure("A")
        self.refused(self.token(self.key_a, iss=ISSUER_A, client=CLIENT_A, exp_delta=-60), "Invalid or expired token.")

    def test_a_token_without_a_subject_is_refused(self):
        self.configure("A")
        claims = {"iss": ISSUER_A, "client_id": CLIENT_A, "token_use": "access", "exp": int(time.time()) + 600}
        token = jwt.encode(claims, self.key_a["pem"], algorithm="RS256", headers={"kid": self.key_a["kid"]})
        self.refused(token, "Invalid or expired token.")

    def test_an_environment_without_full_configuration_refuses_every_token(self):
        self.configure("A")
        with mock.patch.object(deps, "COGNITO_APP_CLIENT_ID", None):
            db = FakeDb(self.users)
            with self.assertRaises(HTTPException) as caught:
                deps.get_current_user(HTTPAuthorizationCredentials(scheme="Bearer", credentials=self.token(self.key_a, iss=ISSUER_A, client=CLIENT_A)), db)
        self.assertEqual(caught.exception.status_code, 503)
        self.assertFalse(db.touched)

    def test_authentication_takes_no_origin_or_host_input(self):
        parameters = list(inspect.signature(deps.get_current_user).parameters)
        self.assertEqual(parameters, ["credentials", "db"], "only the bearer credential and the database session are inputs")
        self.assertIsNone(re.search(r"\b(origin|host)\b", inspect.getsource(deps.get_current_user), re.IGNORECASE))


if __name__ == "__main__":
    unittest.main()
