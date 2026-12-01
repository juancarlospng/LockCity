import asyncio
from pathlib import Path

import httpx
from fastapi import FastAPI

from operator_admin_ui import create_operator_admin_router


def request(path):
    async def run():
        app = FastAPI()
        app.include_router(create_operator_admin_router())
        async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="https://operator.test") as client:
            return await client.get(path)
    return asyncio.run(run())


def test_all_affiliate_admin_routes_serve_same_origin_shell():
    affiliate_id = "11111111-1111-4111-8111-111111111111"
    for path in (
            "/operator/login", "/operator/affiliates", "/operator/affiliates/new",
            f"/operator/affiliates/{affiliate_id}",
            f"/operator/affiliates/{affiliate_id}/commissions",
            f"/operator/affiliates/{affiliate_id}/withdrawals"):
        response = request(path)
        assert response.status_code == 200
        assert "LOCK CITY" in response.text
        assert "connect-src 'self'" in response.headers["content-security-policy"]
        assert response.headers["cache-control"] == "no-store"
    for path in ("/operator/applications", f"/operator/applications/{affiliate_id}"):
        response = request(path)
        assert response.status_code == 200
        assert "Applications" in response.text


def test_unknown_operator_route_is_not_exposed():
    assert request("/operator/public-affiliate-dashboard").status_code == 404


def test_ui_uses_operator_auth_csrf_confirmations_and_no_direct_woo_credentials():
    source = Path(__file__).with_name("operator_admin_assets").joinpath("admin.js").read_text()
    assert "/api/auth/me" not in source  # composed by the authenticated helper
    assert "authApi('/me')" in source
    assert "X-CSRF-Token" in source
    assert "credentials:'same-origin'" in source
    assert "confirm(`Confirm commission-rate change" in source
    assert "Confirm that an external payment already occurred" in source
    assert "Cancel this withdrawal and release its reserved balance" in source
    assert "data-withdrawal=\"cancel\"" in source
    assert "/withdrawals/${button.dataset.id}/${action}" in source
    assert "renderApplications" in source
    assert "renderApplication" in source
    assert "/affiliate-applications/${id}/approve" in source
    for forbidden in ("consumer_key", "consumer_secret", "WC_REST_CONSUMER_KEY"):
        assert forbidden not in source


def test_ui_respects_read_only_safe_state():
    source = Path(__file__).with_name("operator_admin_assets").joinpath("admin.js").read_text()
    assert "writesEnabled = Boolean(state.affiliate_writes_enabled)" in source
    assert "affiliate writes are disabled" in source
    assert "${writesEnabled?'':'disabled'}" in source
