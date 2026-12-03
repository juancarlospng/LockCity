import asyncio
import os
from pathlib import Path

import httpx
import pytest

from operator_server import app  # noqa: E402
from operator_server import create_app  # noqa: E402
from start import production_settings  # noqa: E402


def test_operator_runtime_requirements_exclude_legacy_and_dev_packages():
    requirements = (Path(__file__).parent / "requirements-operator.txt").read_text(
        encoding="utf-8").lower()
    required = {"asyncpg", "bcrypt", "fastapi", "httpx", "pydantic", "starlette", "uvicorn"}
    names = {line.split("=", 1)[0] for line in requirements.splitlines() if line.strip()}
    assert names == required
    assert not {"emergentintegrations", "motor", "pymongo", "pytest", "black",
                "mypy", "flake8", "pandas", "numpy"} & names


def test_public_liveness_has_no_configuration_details():
    async def run():
        async with httpx.AsyncClient(
                transport=httpx.ASGITransport(app=app), base_url="http://test") as client:
            return await client.get("/api/health")

    response = asyncio.run(run())
    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


def test_operator_app_imports_without_mongodb_environment(monkeypatch):
    monkeypatch.delenv("MONGO_URL", raising=False)
    monkeypatch.delenv("DB_NAME", raising=False)
    assert app.title == "LOCK CITY Operator API"


def test_independent_app_exposes_only_requested_routes():
    routes = {(route.path, method) for route in app.routes
              for method in (route.methods or set())}
    assert routes == {
        ("/api/health", "GET"),
        ("/api/auth/login", "POST"),
        ("/api/auth/logout", "POST"),
        ("/api/auth/me", "GET"),
        ("/api/operator/v1/status", "GET"),
        ("/api/operator/v1/products", "GET"),
        ("/api/operator/v1/products/{product_id}", "GET"),
        ("/api/operator/v1/products/{product_id}", "PATCH"),
        ("/api/operator/v1/preorder/status", "GET"),
        ("/api/operator/v1/orders", "GET"),
        ("/api/operator/v1/orders", "POST"),
        ("/api/operator/v1/orders/{id}", "GET"),
        ("/api/operator/v1/orders/{id}/email", "POST"),
        ("/api/operator/v1/email-templates", "GET"),
        ("/api/operator/v1/aw26/products/{product_id}", "GET"),
        ("/api/operator/v1/aw26/products", "GET"),
        ("/api/operator/v1/aw26/products/{product_id}", "PATCH"),
        ("/api/operator/v1/aw26/products/{product_id}/hard-hide", "PATCH"),
        ("/api/operator/v1/aw26/categories", "GET"),
        ("/api/operator/v1/aw26/categories/bootstrap", "POST"),
        ("/api/operator/v1/audit", "GET"),
        ("/api/operator/v1/affiliates", "GET"),
        ("/api/operator/v1/affiliates", "POST"),
        ("/api/operator/v1/affiliate-applications", "GET"),
        ("/api/operator/v1/affiliate-applications", "POST"),
        ("/api/operator/v1/affiliate-applications/public-status", "GET"),
        ("/api/operator/v1/affiliate-applications/{application_id}", "GET"),
        ("/api/operator/v1/affiliate-applications/{application_id}", "PATCH"),
        ("/api/operator/v1/affiliate-applications/{application_id}/audit", "GET"),
        ("/api/operator/v1/affiliate-applications/{application_id}/approve", "POST"),
            ("/api/operator/v1/referrals/{slug}", "GET"),
        ("/api/operator/v1/affiliates/{affiliate_id}", "GET"),
        ("/api/operator/v1/affiliates/{affiliate_id}", "PATCH"),
        ("/api/operator/v1/affiliates/{affiliate_id}/commissions", "GET"),
        ("/api/operator/v1/affiliates/{affiliate_id}/commissions/sync", "POST"),
        ("/api/operator/v1/affiliates/{affiliate_id}/summary", "GET"),
        ("/api/operator/v1/affiliates/{affiliate_id}/withdrawals", "GET"),
        ("/api/operator/v1/affiliates/{affiliate_id}/withdrawals", "POST"),
        ("/api/operator/v1/affiliates/{affiliate_id}/audit", "GET"),
        ("/api/operator/v1/commissions/{commission_id}/approve", "POST"),
        ("/api/operator/v1/commissions/{commission_id}/reverse", "POST"),
        ("/api/operator/v1/withdrawals/{withdrawal_id}/approve", "POST"),
        ("/api/operator/v1/withdrawals/{withdrawal_id}/paid", "POST"),
        ("/api/operator/v1/withdrawals/{withdrawal_id}/cancel", "POST"),
        ("/operator", "GET"),
        ("/operator/assets/admin.css", "GET"),
        ("/operator/assets/admin.js", "GET"),
        ("/operator/assets/applications.css", "GET"),
        ("/operator/{path:path}", "GET"),
        ("/api/operator/v1/printful/status", "GET"),
        ("/api/operator/v1/printful/scopes", "GET"),
        ("/api/operator/v1/printful/templates", "GET"),
        ("/api/operator/v1/printful/templates/{template_id}", "GET"),
        ("/api/operator/v1/printful/orders", "GET"),
        ("/api/operator/v1/printful/orders/{id}", "GET"),
        ("/api/operator/v1/printful/templates/{template_id}/mockup-styles", "GET"),
        ("/api/operator/v1/printful/templates/{template_id}/mockup-tasks/dry-run", "POST"),
        ("/api/operator/v1/printful/templates/{template_id}/mockup-tasks", "POST"),
        ("/api/operator/v1/printful/mockup-tasks/{task_id}", "GET"),
        ("/api/operator/v1/printful/sync-products", "GET"),
        ("/api/operator/v1/printful/sync-products/{sync_product_id}", "GET"),
        ("/api/operator/v1/printful/catalog-variants/{catalog_variant_id}/prices", "GET"),
        ("/api/operator/v1/printful/catalog-products/{catalog_product_id}/prices", "GET"),
    }


def test_production_launcher_binds_provider_port_and_forces_read_only(monkeypatch):
    monkeypatch.setenv("PORT", "9123")
    monkeypatch.setenv("OPERATOR_WRITES_ENABLED", "true")
    monkeypatch.setenv("AW26_PUBLISH_ENABLED", "true")
    monkeypatch.delenv("AW26_PRODUCT_WRITE_ENABLED", raising=False)
    monkeypatch.setenv("PRINTFUL_MOCKUP_GENERATION_ENABLED", "true")
    monkeypatch.delenv("OPERATOR_ORDER_CREATE_ENABLED", raising=False)
    monkeypatch.delenv("OPERATOR_EMAIL_SEND_ENABLED", raising=False)
    monkeypatch.delenv("OPERATOR_AFFILIATE_WRITE_ENABLED", raising=False)
    settings = production_settings()
    assert settings == {"app": "operator_server:app", "host": "0.0.0.0", "port": 9123}
    assert os.environ["OPERATOR_WRITES_ENABLED"] == "false"
    assert os.environ["AW26_PUBLISH_ENABLED"] == "false"
    assert os.environ["AW26_PRODUCT_WRITE_ENABLED"] == "false"
    assert os.environ["PRINTFUL_MOCKUP_GENERATION_ENABLED"] == "false"
    assert os.environ["OPERATOR_ORDER_CREATE_ENABLED"] == "false"
    assert os.environ["OPERATOR_EMAIL_SEND_ENABLED"] == "false"
    assert os.environ["OPERATOR_AFFILIATE_WRITE_ENABLED"] == "false"


def test_staging_refuses_production_woo_target(monkeypatch):
    monkeypatch.setenv("APP_ENV", "staging")
    monkeypatch.setenv("PAYPAL_MODE", "sandbox")
    monkeypatch.setenv("WC_REST_URL", "https://commerce.lockcityclothes.com")
    with pytest.raises(RuntimeError, match="staging Operator must target"):
        create_app(store=object())


def test_staging_requires_sandbox_paypal_marker(monkeypatch):
    monkeypatch.setenv("APP_ENV", "staging")
    monkeypatch.setenv("WC_REST_URL", "https://pruebasv2.lockcityclothes.com")
    monkeypatch.setenv("PAYPAL_MODE", "live")
    with pytest.raises(RuntimeError, match="PAYPAL_MODE=sandbox"):
        create_app(store=object())


def test_production_launcher_rejects_invalid_port(monkeypatch):
    monkeypatch.setenv("PORT", "invalid")
    try:
        production_settings()
        assert False, "invalid PORT was accepted"
    except RuntimeError as exc:
        assert str(exc) == "PORT must be an integer"
