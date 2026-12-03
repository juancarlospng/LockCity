import asyncio
import hashlib
import hmac
import json
import time
import uuid

import httpx
from fastapi import FastAPI

from operator_api import create_router


TOKEN = "t" * 32
SECRET = "s" * 40
APPLICATION_ID = str(uuid.uuid4())


class OperatorStore:
    async def audit(self, _page, _size):
        return []


class ApplicationStore:
    async def list(self, page, size, status, search):
        return [{"application_id": APPLICATION_ID, "status": status or "pending",
                 "full_name": search or "Creator"}]

    async def get(self, application_id):
        if application_id == APPLICATION_ID:
            return {"application_id": application_id, "status": "pending"}
        return None


class ApplicationService:
    def __init__(self):
        self.submits = []
        self.patches = []

    async def submit(self, body, fingerprint, idempotency_key):
        self.submits.append((body, fingerprint, idempotency_key))
        return 201, {"application_id": APPLICATION_ID, "status": "pending",
                     "verified": True, "replayed": False}

    async def patch(self, application_id, body, actor):
        self.patches.append((application_id, body, actor))
        return 200, {"application": {"application_id": application_id,
                                      "status": body.status or "pending"}}


def build(monkeypatch):
    monkeypatch.setenv("OPERATOR_API_TOKEN", TOKEN)
    monkeypatch.setenv("AFFILIATE_APPLICATION_PROXY_SECRET", SECRET)
    store, service = ApplicationStore(), ApplicationService()
    app = FastAPI()
    app.include_router(create_router(
        OperatorStore(), application_store=store, application_service=service))
    return app, service


def call(app, method, path, **kwargs):
    async def run():
        async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="https://operator.test") as client:
            return await client.request(method, "/api/operator/v1" + path, **kwargs)
    return asyncio.run(run())


def signed_headers(raw):
    timestamp = str(int(time.time()))
    fingerprint = "a" * 64
    digest = hashlib.sha256(raw).hexdigest()
    signature = hmac.new(SECRET.encode(), f"{timestamp}.{digest}.{fingerprint}".encode(),
                         hashlib.sha256).hexdigest()
    return {"Content-Type": "application/json", "Idempotency-Key": "application-api-key-001",
            "X-Lock-City-Application-Timestamp": timestamp,
            "X-Lock-City-Client-Fingerprint": fingerprint,
            "X-Lock-City-Application-Signature": signature}


def payload():
    return {"full_name": "Creator", "email": "creator@example.com", "country": "US",
            "instagram_url": "https://instagram.com/creator", "tiktok_url": None,
            "website_url": None, "audience_size": None, "about": None,
            "motivation": "I want to build with the Lock City community.",
            "privacy_accepted": True, "privacy_version": "2026-12-01", "company": ""}


def test_public_submission_requires_enablement_and_valid_signature(monkeypatch):
    app, service = build(monkeypatch)
    raw = json.dumps(payload(), separators=(",", ":")).encode()
    disabled = call(app, "POST", "/affiliate-applications", content=raw,
                    headers=signed_headers(raw))
    assert disabled.status_code == 403 and service.submits == []
    monkeypatch.setenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED", "true")
    invalid = call(app, "POST", "/affiliate-applications", content=raw,
                   headers={**signed_headers(raw), "X-Lock-City-Application-Signature": "0" * 64})
    assert invalid.status_code == 401 and service.submits == []
    accepted = call(app, "POST", "/affiliate-applications", content=raw,
                    headers=signed_headers(raw))
    assert accepted.status_code == 201 and accepted.json()["status"] == "pending"
    assert len(service.submits) == 1


def test_public_submission_status_uses_effective_flag_and_fails_closed(monkeypatch):
    app, _ = build(monkeypatch)
    monkeypatch.delenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED", raising=False)
    unknown = call(app, "GET", "/affiliate-applications/public-status")
    assert unknown.status_code == 200
    assert unknown.json() == {"submissions_enabled": False}
    assert unknown.headers["cache-control"] == "no-store"

    monkeypatch.setenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED", "false")
    disabled = call(app, "GET", "/affiliate-applications/public-status")
    assert disabled.status_code == 200
    assert disabled.json() == {"submissions_enabled": False}

    monkeypatch.setenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED", "true")
    enabled = call(app, "GET", "/affiliate-applications/public-status")
    assert enabled.status_code == 200
    assert enabled.json() == {"submissions_enabled": True}


def test_public_submission_status_requires_configured_service(monkeypatch):
    monkeypatch.setenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED", "true")
    monkeypatch.setenv("OPERATOR_API_TOKEN", TOKEN)
    app = FastAPI()
    app.include_router(create_router(OperatorStore()))
    response = call(app, "GET", "/affiliate-applications/public-status")
    assert response.status_code == 200
    assert response.json() == {"submissions_enabled": False}


def test_admin_application_reads_require_auth_and_mutations_require_write_flag(monkeypatch):
    app, service = build(monkeypatch)
    assert call(app, "GET", "/affiliate-applications").status_code == 401
    headers = {"Authorization": "Bearer " + TOKEN}
    listed = call(app, "GET", "/affiliate-applications?status=pending&search=Creator",
                  headers=headers)
    assert listed.status_code == 200 and len(listed.json()["items"]) == 1
    body = {"status": "under_review", "reason": "Review started",
            "idempotency_key": "application-review-api-01"}
    assert call(app, "PATCH", f"/affiliate-applications/{APPLICATION_ID}",
                headers=headers, json=body).status_code == 403
    monkeypatch.setenv("OPERATOR_AFFILIATE_WRITE_ENABLED", "true")
    updated = call(app, "PATCH", f"/affiliate-applications/{APPLICATION_ID}",
                   headers=headers, json=body)
    assert updated.status_code == 200 and len(service.patches) == 1
