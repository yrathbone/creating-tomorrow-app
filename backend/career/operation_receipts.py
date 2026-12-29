"""Owner-bound operation receipts for keyed saves (migration 0024, #578 and #580).

A client that sends an Idempotency-Key header gets an authoritative answer for that key:
- The first request with a key writes its change and its receipt in one transaction, so both exist or neither does.
- The same key with the same request returns the recorded outcome and writes nothing.
- The same key with a different request is refused (409) and writes nothing.
- Two requests with the same key at the same moment cannot both write. The unique key on (owner, key) makes the later
  one roll back and read the earlier one's receipt.
- A receipt is found only for its owner. Another person's key and an unknown key get the same answer.

A request without a key keeps the behavior it had before migration 0024. That legacy path is a known residual risk and is
not a pilot-safe path; see docs/design/pilot-save-integrity-proposal.md.

The request digest is an HMAC-SHA-256 keyed with CT_OPERATION_DIGEST_KEY, a server secret that must be set (at least 32
characters). Without it, keyed saves are refused with 503 and nothing is written. A bare hash of a short skill name could be
checked by guessing, so the key is required rather than optional. This module does not create or store that secret.
"""
import hashlib
import hmac
import json
import os
import re

from fastapi import HTTPException
from fastapi.responses import JSONResponse
from sqlalchemy.orm import Session

from models import CareerOperationReceipt

ROUTE_SKILL_CREATE = "skills.create"
ROUTE_LAYOUT_SET = "resume-layout.set"
SECRET_ENV = "CT_OPERATION_DIGEST_KEY"
MIN_SECRET_LENGTH = 32
# A client key is a random value of 128 bits or more, written with letters, digits, "-" or "_" (a UUID or base64url).
_KEY_PATTERN = re.compile(r"[A-Za-z0-9_-]{22,64}")

CODE_KEY_REUSED = "save_key_reused"
CODE_LAYOUT_CHANGED = "layout_changed"
CODE_NOT_CONFIGURED = "save_receipts_not_configured"
CODE_UNCERTAIN = "save_uncertain"


class CodedRefusal(Exception):
    """A definite refusal (or an uncertain answer) with a machine-readable code. Routes turn it into a JSON response."""

    def __init__(self, status_code: int, code: str, message: str, **extra):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.extra = extra

    def response(self) -> JSONResponse:
        return JSONResponse(status_code=self.status_code, content={"detail": self.message, "code": self.code, **self.extra})


def parse_operation_key(raw: str | None) -> str | None:
    """None when no key was sent. A key that is present but malformed is refused before anything is read or written."""
    if raw is None:
        return None
    key = raw.strip()
    if not _KEY_PATTERN.fullmatch(key):
        raise HTTPException(status_code=400, detail="This save could not be identified. Reload the page and try again.")
    return key


def _digest_secret() -> bytes:
    secret = os.environ.get(SECRET_ENV, "").strip()
    if len(secret) < MIN_SECRET_LENGTH:
        raise CodedRefusal(
            503, CODE_NOT_CONFIGURED,
            "Saving this change is not available on this server yet. Nothing was saved.",
        )
    return secret.encode("utf-8")


def payload_digest(route: str, payload: dict) -> str:
    """A keyed digest of the normalized request. It binds the route, so one key cannot be replayed on another route."""
    canonical = json.dumps({"route": route, "payload": payload}, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return hmac.new(_digest_secret(), canonical.encode("utf-8"), hashlib.sha256).hexdigest()


def find_receipt(db: Session, owner_id: int, op_key: str) -> CareerOperationReceipt | None:
    return db.query(CareerOperationReceipt).filter_by(owner_user_id=owner_id, op_key=op_key).one_or_none()


def add_receipt(db: Session, owner_id: int, op_key: str, route: str, digest: str, result_ref: str) -> None:
    """Adds the receipt to the open transaction. It commits only together with the write it describes."""
    db.add(CareerOperationReceipt(owner_user_id=owner_id, op_key=op_key, route=route, payload_digest=digest, result_ref=result_ref))


def check_same_request(receipt: CareerOperationReceipt, route: str, digest: str) -> None:
    if receipt.route != route or not hmac.compare_digest(receipt.payload_digest, digest):
        raise CodedRefusal(
            409, CODE_KEY_REUSED,
            "This save key was already used for a different change, so this request saved nothing. Reload the page to see what was saved.",
        )


def resolve_after_conflict(db: Session, owner_id: int, op_key: str, route: str, digest: str) -> CareerOperationReceipt:
    """Called after a rollback caused by a duplicate key. The request that won the key has committed, so its receipt is visible."""
    receipt = find_receipt(db, owner_id, op_key)
    if receipt is None:
        raise CodedRefusal(
            503, CODE_UNCERTAIN,
            "We couldn't confirm whether this save went through. Check your list before you try again.",
        )
    check_same_request(receipt, route, digest)
    return receipt
