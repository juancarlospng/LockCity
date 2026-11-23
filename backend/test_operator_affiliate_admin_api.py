import asyncio
import uuid
from types import SimpleNamespace

import httpx
from fastapi import FastAPI

from operator_api import create_router


AFFILIATE_ID = str(uuid.uuid4())
WITHDRAWAL_ID = str(uuid.uuid4())
TOKEN = "t" * 32


class OperatorStore:
    async def audit(self, _page, _size):
        return []


class AffiliateStore:
    def __init__(self):
        self.filters = None

    async def list_affiliates(self, page, size, **filters):
        self.filters = (page, size, filters)
        return []

    async def get_affiliate(self, affiliate_id):
        if affiliate_id != AFFILIATE_ID:
            return None
        return {"affiliate_id": affiliate_id, "display_name": "Creator"}

    async def get_active_affiliate_by_slug(self, referral_slug):
        if referral_slug == "test-one":
            return {"affiliate_id": AFFILIATE_ID, "referral_slug": referral_slug}
        return None

    async def list_commissions(self, _affiliate_id, _page, _size, _status=None):
        return []

    async def summary(self, _affiliate_id):
        return {"pending": "0.00", "available": "0.00", "reserved": "0.00",
                "paid": "0.00", "reversed": "0.00", "total_commissions": 0,
                "total_orders_attributed": 0}

    async def list_withdrawals(self, _affiliate_id, _page, _size):
        return []

    async def affiliate_audit_entity_ids(self, affiliate_id):
        return [affiliate_id]


class AffiliateService:
    def __init__(self):
        self.calls = []

    async def transition_withdrawal(self, withdrawal_id, target, body, actor):
        self.calls.append((withdrawal_id, target, getattr(body, "reference", None), actor))
        return 200, {"verified": True, "withdrawal": {
            "withdrawal_id": withdrawal_id, "status": target}}


class AuditStore:
    async def list_for_entities(self, actions, entity_ids, page, size):
        assert {"withdrawal.paid", "withdrawal.cancelled"} <= set(actions)
        assert entity_ids == [AFFILIATE_ID]
        return [{"action": "affiliate.create", "entity_id": AFFILIATE_ID,
                 "state": "verified"}]


class AuditEvents:
    store = AuditStore()


class BrowserAuth:
    def __init__(self):
        self.origin_checks = 0
        self.csrf_checks = []

    def require_origin(self, _request):
        self.origin_checks += 1

    async def authenticate(self, _request, csrf=False):
        self.csrf_checks.append(csrf)
        return SimpleNamespace(actor_id="primary_operator")


def build(monkeypatch):
    monkeypatch.setenv("OPERATOR_API_TOKEN", TOKEN)
    affiliate_store = AffiliateStore()
    affiliate_service = AffiliateService()
    app = FastAPI()
    app.include_router(create_router(
        OperatorStore(), affiliate_store=affiliate_store,
        affiliate_service=affiliate_service, audit_events=AuditEvents()))
    return app, affiliate_store, affiliate_service


def request(app, method, path, **kwargs):
    async def run():
        async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="https://operator.test") as client:
            return await client.request(
                method, "/api/operator/v1" + path,
                headers=kwargs.pop("headers", {"Authorization": "Bearer " + TOKEN}), **kwargs)
    return asyncio.run(run())


def test_affiliate_list_filters_are_validated_and_forwarded(monkeypatch):
    app, store, _ = build(monkeypatch)
    response = request(app, "GET", "/affiliates?status=active&coupon_code=CREATOR&search=lock")
    assert response.status_code == 200
    assert store.filters == (1, 20, {
        "status": "active", "coupon_code": "CREATOR", "search": "lock"})
    assert request(app, "GET", "/affiliates?status=unknown").status_code == 400


def test_affiliate_audit_is_scoped_and_sanitized(monkeypatch):
    app, _, _ = build(monkeypatch)
    response = request(app, "GET", f"/affiliates/{AFFILIATE_ID}/audit")
    assert response.status_code == 200
    assert response.json()["items"][0] == {
        "action": "affiliate.create", "entity_id": AFFILIATE_ID, "state": "verified"}


def test_withdrawal_transitions_require_flag_and_paid_reference(monkeypatch):
    app, _, service = build(monkeypatch)
    body = {"reason": "Reviewed by staging operator",
            "idempotency_key": "withdrawal-approve-api-01"}
    disabled = request(app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/approve", json=body)
    assert disabled.status_code == 403 and service.calls == []
    disabled_cancel = request(
        app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/cancel", json=body)
    assert disabled_cancel.status_code == 403 and service.calls == []
    monkeypatch.setenv("OPERATOR_AFFILIATE_WRITE_ENABLED", "true")
    approved = request(app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/approve", json=body)
    assert approved.status_code == 200 and service.calls[-1][1] == "approved"
    invalid_paid = request(app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/paid", json={
        "reason": "External transfer reconciled",
        "idempotency_key": "withdrawal-paid-api-0001"})
    assert invalid_paid.status_code == 400 and service.calls[-1][1] == "approved"
    paid = request(app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/paid", json={
        "reason": "External transfer reconciled", "reference": "STAGING-REF-001",
        "idempotency_key": "withdrawal-paid-api-0002"})
    assert paid.status_code == 200 and service.calls[-1][2] == "STAGING-REF-001"
    cancelled = request(app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/cancel", json={
        "reason": "Administrative cancellation",
        "idempotency_key": "withdrawal-cancel-api-0001"})
    assert cancelled.status_code == 200 and service.calls[-1][1] == "cancelled"
    assert service.calls[-1][2] is None


def test_affiliate_routes_reject_unauthenticated_requests(monkeypatch):
    app, _, _ = build(monkeypatch)
    response = request(app, "GET", "/affiliates", headers={})
    assert response.status_code == 401


def test_referral_resolution_returns_only_active_minimal_identity(monkeypatch):
    app, _, _ = build(monkeypatch)
    response = request(app, "GET", "/referrals/test-one")
    assert response.status_code == 200
    assert response.json() == {"affiliate_id": AFFILIATE_ID, "referral_slug": "test-one"}
    assert request(app, "GET", "/referrals/suspended").status_code == 404
    assert request(app, "GET", "/referrals/INVALID").status_code == 404


def test_browser_session_reads_do_not_require_origin_but_mutations_do(monkeypatch):
    monkeypatch.delenv("OPERATOR_API_TOKEN", raising=False)
    auth = BrowserAuth()
    affiliate_store = AffiliateStore()
    affiliate_service = AffiliateService()
    app = FastAPI()
    app.include_router(create_router(
        OperatorStore(), auth=auth, affiliate_store=affiliate_store,
        affiliate_service=affiliate_service, audit_events=AuditEvents()))

    read = request(app, "GET", "/affiliates", headers={})
    assert read.status_code == 200
    assert auth.origin_checks == 0
    assert auth.csrf_checks == [False]

    mutation = request(
        app, "POST", f"/withdrawals/{WITHDRAWAL_ID}/approve", headers={},
        json={"reason": "Reviewed by staging operator",
              "idempotency_key": "withdrawal-browser-auth-01"})
    assert mutation.status_code == 403
    assert auth.origin_checks == 1
    assert auth.csrf_checks[-1] is True
