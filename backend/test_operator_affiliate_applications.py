import hashlib
import hmac
import json
import time
import uuid
from decimal import Decimal

import pytest
from pydantic import ValidationError

from operator_affiliate_applications import (
    AffiliateApplicationApprove, AffiliateApplicationPatch,
    AffiliateApplicationService, AffiliateApplicationSubmit,
    verify_public_signature)
from operator_audit import AuditEventError


VALID = {
    "full_name": "Test Creator", "email": "CREATOR@example.com", "country": "ch",
    "instagram_url": "https://www.instagram.com/testcreator", "tiktok_url": None,
    "website_url": None, "audience_size": 1200, "about": "Independent creator",
    "motivation": "I want to introduce Lock City to my creative community.",
    "privacy_accepted": True, "privacy_version": "2026-12-01", "company": "",
}


class Audit:
    def __init__(self):
        self.rows = {}

    async def reserve(self, **kwargs):
        key = kwargs["idempotency_key"]
        fingerprint = json.dumps(kwargs["fingerprint_payload"], sort_keys=True, default=str)
        if key in self.rows:
            existing = self.rows[key]
            if existing["fingerprint"] != fingerprint:
                raise AuditEventError(409, "IDEMPOTENCY_KEY_REUSED")
            return key, existing["operation_id"], existing
        operation_id = str(uuid.uuid4())
        self.rows[key] = {"operation_id": operation_id, "fingerprint": fingerprint,
                          "state": "reserved"}
        return key, operation_id, None

    async def mark(self, key, state, **fields):
        self.rows[key].update({"state": state, **fields})

    @staticmethod
    def replay(existing):
        if existing["state"] == "verified":
            result = dict(existing["result"]); result["replayed"] = True
            return existing["http_status"], result
        raise AuditEventError(409, "OPERATION_IN_PROGRESS")


class Store:
    def __init__(self):
        self.rate = True
        self.application = None
        self.affiliates = []

    async def consume_rate_limit(self, _fingerprint):
        return self.rate

    async def create(self, values):
        self.application = {**values, "application_id": str(uuid.uuid4()),
                            "status": "pending"}
        return self.application

    async def get(self, application_id):
        if self.application and self.application["application_id"] == application_id:
            return self.application
        return None

    async def patch(self, application_id, changes, _actor):
        if await self.get(application_id) is None:
            return None
        self.application.update(changes)
        return self.application

    async def approve(self, application_id, values, _actor):
        if await self.get(application_id) is None:
            raise AuditEventError(404, "APPLICATION_NOT_FOUND")
        affiliate = {**values, "affiliate_id": str(uuid.uuid4()), "status": "active"}
        self.affiliates.append(affiliate)
        self.application.update({"status": "approved", "affiliate_id": affiliate["affiliate_id"]})
        return self.application, affiliate


class Affiliates:
    async def _valid_coupon(self, code):
        if code != "ZERO-CODE":
            raise AuditEventError(404, "COUPON_NOT_FOUND")
        return {"id": 1, "code": code}


def run(coro):
    import asyncio
    return asyncio.run(coro)


def test_public_schema_normalizes_and_requires_a_channel_and_consent():
    value = AffiliateApplicationSubmit.model_validate(VALID)
    assert value.email == "creator@example.com"
    assert value.country == "CH"
    assert value.instagram_url == "https://www.instagram.com/testcreator"
    for changes in (
            {"instagram_url": None},
            {"privacy_accepted": False},
            {"instagram_url": "http://instagram.com/insecure"},
            {"instagram_url": "https://evil.example/test"}):
        with pytest.raises(ValidationError):
            AffiliateApplicationSubmit.model_validate({**VALID, **changes})


def test_public_submission_is_minimal_audited_and_idempotent():
    store, audit = Store(), Audit()
    service = AffiliateApplicationService(store, Affiliates(), audit)
    body = AffiliateApplicationSubmit.model_validate(VALID)
    fingerprint = "a" * 64
    first_status, first = run(service.submit(body, fingerprint, "application-key-123456"))
    second_status, second = run(service.submit(body, fingerprint, "application-key-123456"))
    assert first_status == second_status == 201
    assert first["application_id"] == second["application_id"]
    assert second["replayed"] is True
    assert audit.rows["application-key-123456"]["after"] == {"status": "pending"}
    assert "email" not in audit.rows["application-key-123456"]["after"]


def test_public_rate_limit_blocks_before_persistence():
    store, audit = Store(), Audit(); store.rate = False
    service = AffiliateApplicationService(store, Affiliates(), audit)
    with pytest.raises(AuditEventError) as caught:
        run(service.submit(AffiliateApplicationSubmit.model_validate(VALID), "b" * 64,
                           "application-key-123456"))
    assert (caught.value.status, caught.value.code) == (429, "APPLICATION_RATE_LIMITED")
    assert store.application is None


def test_review_and_approval_create_exactly_one_active_v03_affiliate():
    store, audit = Store(), Audit()
    service = AffiliateApplicationService(store, Affiliates(), audit)
    _, submitted = run(service.submit(
        AffiliateApplicationSubmit.model_validate(VALID), "c" * 64,
        "application-key-123456"))
    application_id = submitted["application_id"]
    _, reviewed = run(service.patch(application_id, AffiliateApplicationPatch(
        status="under_review", internal_notes="Promising channel fit.",
        reason="Begin review", idempotency_key="application-review-123456"), "admin"))
    assert reviewed["application"]["status"] == "under_review"
    body = AffiliateApplicationApprove(
        display_name="Test Creator", referral_slug="test-creator", coupon_code="ZERO-CODE",
        commission_rate=Decimal("0.05"), reason="Approved after review",
        idempotency_key="application-approve-123456")
    status, result = run(service.approve(application_id, body, "admin"))
    replay_status, replay = run(service.approve(application_id, body, "admin"))
    assert status == replay_status == 201
    assert result["application"]["status"] == "approved"
    assert result["affiliate"]["referral_slug"] == "test-creator"
    assert len(store.affiliates) == 1 and replay["replayed"] is True


def test_signature_is_time_bound_and_does_not_expose_secret(monkeypatch):
    secret = "s" * 40
    monkeypatch.setenv("AFFILIATE_APPLICATION_PROXY_SECRET", secret)
    raw = b'{"safe":true}'
    timestamp = str(int(time.time()))
    fingerprint = "d" * 64
    digest = hashlib.sha256(raw).hexdigest()
    signature = hmac.new(secret.encode(), f"{timestamp}.{digest}.{fingerprint}".encode(),
                         hashlib.sha256).hexdigest()
    verify_public_signature(raw, timestamp, fingerprint, signature)
    with pytest.raises(AuditEventError):
        verify_public_signature(raw, str(int(timestamp) - 301), fingerprint, signature)
    with pytest.raises(AuditEventError):
        verify_public_signature(raw + b"x", timestamp, fingerprint, signature)
