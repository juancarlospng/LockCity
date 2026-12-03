"""Server-only Operator API. Never return upstream errors or raw WC objects."""
import asyncio
import hashlib
import hmac
import json
import logging
import os
import re
import time
import uuid
from datetime import datetime, timezone
from decimal import Decimal
from urllib.parse import urlsplit

import asyncpg
import httpx
from fastapi import APIRouter, Request
from pydantic import BaseModel, ConfigDict, Field, StrictInt, StrictStr, ValidationError
from starlette.responses import JSONResponse

from operator_audit import AuditEventError
from operator_affiliates import (AffiliateCreate, AffiliatePatch,
                                 CommissionMutation, CommissionSync,
                                 WithdrawalCreate, WithdrawalMutation)
from operator_affiliate_applications import (
    APPLICATION_STATUSES, AffiliateApplicationApprove, AffiliateApplicationPatch,
    AffiliateApplicationSubmit, verify_public_signature)
from operator_auth import AuthError
from operator_environment import runtime_status
from operator_orders import AdminOrderCreate, AdminOrderEmail


LOGGER = logging.getLogger(__name__)
AW26_SINGLE_WOO_TIMEOUT = httpx.Timeout(
    connect=30.0, read=45.0, write=10.0, pool=10.0)


class OperatorError(Exception):
    def __init__(self, status, code, details=None):
        self.status, self.code, self.details = status, code, details


class Rename(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: StrictStr = Field(min_length=1, max_length=200)
    reason: StrictStr = Field(min_length=1, max_length=500)
    expected_version: StrictStr = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")


AW26_WOO_PRODUCT_IDS = frozenset({
    3823, 3854, 3915, 3923, 3932, 3941, 3950, 3973, 3979,
    3996, 4005, 4022, 4040, 4048, 4067, 4084, 4093, 4102, 4143,
})
AW26_ACTIVE_WOO_PRODUCT_IDS = AW26_WOO_PRODUCT_IDS - {3923, 4102}
AW26_MERCHANDISING_WRITE_PRODUCT_IDS = AW26_ACTIVE_WOO_PRODUCT_IDS
# The isolated staging catalog was restored from the production export. Woo
# assigned new parent IDs during import, while the storefront contract must
# continue to expose the stable production IDs used by merchandising/routes.
# This translation is read-only and is applied only when APP_ENV=staging.
AW26_STAGING_WOO_PRODUCT_ID_MAP = {
    3823: 3868, 3854: 3875, 3915: 3901, 3932: 3902,
    3941: 3903, 3950: 3906, 3973: 3907, 3979: 3908,
    3996: 3884, 4005: 3909, 4022: 3910, 4040: 3913,
    4048: 3892, 4067: 3914, 4084: 3895, 4093: 3917,
    4143: 3899,
}


def aw26_upstream_product_id(product_id):
    if os.getenv("APP_ENV") == "staging":
        return AW26_STAGING_WOO_PRODUCT_ID_MAP.get(product_id, product_id)
    return product_id


AW26_CATEGORY_DEFINITIONS = (
    {"name": "Accessories", "slug": "accessories", "parent": 0},
    {"name": "AW26", "slug": "aw26", "parent": 0},
)
AW26_CATEGORY_POLICY_BY_TEMPLATE_ID = {
    106357278: "top", 106094567: "top", 105624073: "bottom",
    105623495: "top", 100892117: "hats", 107660910: "bottom",
    79403270: "top", 107660830: "top", 107658409: "top",
    107564276: "top", 107563824: "top", 107563422: "hats",
    107530836: "top", 107221423: "top", 106767107: "bottom",
    106766446: "accessories", 106357334: "hats",
}

ORDER_META_ALLOWLIST = frozenset({
    "lock_city_order_type",
    "lock_city_campaign",
    "lock_city_preorder_start",
    "lock_city_preorder_end",
    "lock_city_preorder_price",
    "lock_city_fulfillment_hold",
    "lock_city_allow_cancellation",
    "lock_city_affiliate_id",
    "lock_city_affiliate_code",
    "lock_city_referral_source",
    "lock_city_attributed_at",
    "_lock_city_affiliate_id",
    "_lock_city_affiliate_source",
    "_lock_city_affiliate_attributed_at",
})
ORDER_NOTE_KEYWORDS = ("paypal", "payment", "printful", "pre-order", "preorder")


class Aw26ProductPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    name: StrictStr | None = Field(default=None, min_length=1, max_length=200)
    description: StrictStr | None = Field(default=None, max_length=50000)
    short_description: StrictStr | None = Field(default=None, max_length=10000)
    categories: list[StrictInt] | None = Field(default=None, min_length=1, max_length=20)
    menu_order: StrictInt | None = Field(default=None, ge=0, le=10000)
    retail_price: StrictStr | None = Field(
        default=None, pattern=r"^(?:0|[1-9][0-9]{0,5})(?:\.[0-9]{1,2})?$")
    reason: StrictStr = Field(min_length=1, max_length=500)
    expected_version: StrictStr = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")


class Aw26HardHide(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reason: StrictStr = Field(min_length=1, max_length=500)
    expected_version: StrictStr = Field(pattern=r"^[a-f0-9]{64}$")
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")


def digest(value):
    return hashlib.sha256(json.dumps(value, sort_keys=True, ensure_ascii=True,
                                     separators=(",", ":")).encode()).hexdigest()


def product_view(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), int):
        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
    # Hash the complete resource to detect changes outside the editable field.
    return {"id": raw["id"], "name": raw.get("name", ""),
            "slug": raw.get("slug", ""), "status": raw.get("status", ""),
            "type": raw.get("type", ""), "version": digest(raw)}


def preorder_status_view(raw):
    if (not isinstance(raw, dict)
            or not isinstance(raw.get("aw26_preorder_sales_enabled"), bool)
            or raw.get("source") != "wordpress_runtime"
            or not isinstance(raw.get("environment"), str)
            or not isinstance(raw.get("checked_at"), str)):
        raise OperatorError(502, "INVALID_WORDPRESS_RESPONSE")
    try:
        checked_at = datetime.fromisoformat(raw["checked_at"].replace("Z", "+00:00"))
    except ValueError:
        raise OperatorError(502, "INVALID_WORDPRESS_RESPONSE") from None
    if checked_at.tzinfo is None:
        raise OperatorError(502, "INVALID_WORDPRESS_RESPONSE")
    return {
        "aw26_preorder_sales_enabled": raw["aw26_preorder_sales_enabled"],
        "source": "wordpress_runtime",
        "environment": raw["environment"][:40],
        "checked_at": raw["checked_at"],
    }


def _safe_order_meta(items):
    result = {}
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict) or item.get("key") not in ORDER_META_ALLOWLIST:
            continue
        value = item.get("value")
        if ((isinstance(value, (int, float, bool)) and not isinstance(value, str))
                or (isinstance(value, str) and len(value) <= 500)):
            result[item["key"]] = value
    return result


def _safe_order_note(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("note"), str):
        return None
    note = raw["note"].strip()
    if not note or not any(keyword in note.casefold() for keyword in ORDER_NOTE_KEYWORDS):
        return None
    lowered = note.casefold()
    if ("unpaid order cancelled" in lowered
            or ("time limit" in lowered and "cancel" in lowered)):
        source = "automatic_woo_timeout"
    elif "paypal" in lowered:
        source = "paypal"
    elif "pre-order" in lowered or "preorder" in lowered or "lock city" in lowered:
        source = "plugin"
    elif raw.get("added_by_user") is True:
        source = "manual_admin"
    else:
        source = "unknown"
    return {
        "date_created": raw.get("date_created") if isinstance(raw.get("date_created"), str) else None,
        "category": next((keyword for keyword in ORDER_NOTE_KEYWORDS
                          if keyword in note.casefold()), "order"),
        "cancellation_source": source,
    }


def order_view(raw, notes=None):
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), int):
        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
    line_items = []
    for item in raw.get("line_items", []) if isinstance(raw.get("line_items"), list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("product_id"), int):
            continue
        line_items.append({
            "product_id": item["product_id"],
            "variation_id": item.get("variation_id")
            if isinstance(item.get("variation_id"), int) else 0,
            "quantity": item.get("quantity")
            if isinstance(item.get("quantity"), (int, float)) else 0,
            "subtotal": _canonical_price(item.get("subtotal")),
            "total": _canonical_price(item.get("total")),
        })
    transaction_id = raw.get("transaction_id")
    safe_notes = []
    for note in notes if isinstance(notes, list) else []:
        normalized = _safe_order_note(note)
        if normalized:
            safe_notes.append(normalized)
    return {
        "order_id": raw["id"],
        "date_created": raw.get("date_created")
        if isinstance(raw.get("date_created"), str) else None,
        "status": raw.get("status") if isinstance(raw.get("status"), str) else "",
        "currency": raw.get("currency") if isinstance(raw.get("currency"), str) else "",
        "total": _canonical_price(raw.get("total")),
        "shipping_total": _canonical_price(raw.get("shipping_total")),
        "payment_method": raw.get("payment_method")
        if isinstance(raw.get("payment_method"), str) else "",
        "transaction_id_present": isinstance(transaction_id, str) and bool(transaction_id.strip()),
        "payment_captured": isinstance(raw.get("date_paid"), str) and bool(raw.get("date_paid")),
        "line_items": line_items,
        "metadata": _safe_order_meta(raw.get("meta_data")),
        "order_notes": safe_notes,
    }


def _safe_printful_metadata(items):
    safe = []
    forbidden = ("secret", "token", "password", "authorization", "consumer_key")
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        key = item.get("key")
        value = item.get("value")
        if (not isinstance(key, str) or "printful" not in key.lower()
                or any(word in key.lower() for word in forbidden)
                or not isinstance(value, (str, int, float, bool))
                or isinstance(value, str) and len(value) > 200):
            continue
        safe.append({"key": key, "value": value})
    return safe


def _attributes(items):
    result = []
    for item in items if isinstance(items, list) else []:
        if not isinstance(item, dict):
            continue
        name = item.get("name") if isinstance(item.get("name"), str) else ""
        option = item.get("option") if isinstance(item.get("option"), str) else ""
        if name:
            result.append({"name": name, "option": option})
    return result


def variation_view(raw):
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), int):
        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
    attributes = _attributes(raw.get("attributes"))
    named = {item["name"].strip().lower(): item["option"] for item in attributes}
    return {
        "id": raw["id"],
        "status": raw.get("status", ""),
        "color": next((value for name, value in named.items() if "color" in name or "colour" in name), None),
        "size": next((value for name, value in named.items() if "size" in name or "talla" in name), None),
        "attributes": attributes,
        "regular_price": raw.get("regular_price", ""),
        "sale_price": raw.get("sale_price", ""),
        "stock_status": raw.get("stock_status", ""),
        "stock_quantity": raw.get("stock_quantity"),
        "manage_stock": bool(raw.get("manage_stock")),
        "sku": raw.get("sku", ""),
        "printful": _safe_printful_metadata(raw.get("meta_data")),
    }


def _canonical_price(value):
    if value in (None, ""):
        return ""
    try:
        return format(Decimal(str(value)).quantize(Decimal("0.01")), "f")
    except Exception:
        return str(value)


def aw26_commercial_state(raw, variations):
    """Return only stable commercial fields used for optimistic concurrency."""
    parent_attributes = []
    for item in raw.get("attributes", []) if isinstance(raw.get("attributes"), list) else []:
        if not isinstance(item, dict) or not isinstance(item.get("name"), str):
            continue
        options = item.get("options") if isinstance(item.get("options"), list) else []
        parent_attributes.append({
            "name": item["name"],
            "options": sorted(str(option) for option in options),
            "variation": bool(item.get("variation")),
        })
    parent_attributes.sort(key=lambda item: (item["name"].casefold(), item["name"]))

    stable_variations = []
    for item in variations:
        if not isinstance(item, dict) or not isinstance(item.get("id"), int):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        attributes = _attributes(item.get("attributes"))
        attributes.sort(key=lambda value: (value["name"].casefold(), value["name"], value["option"]))
        stable_variations.append({
            "id": item["id"],
            "regular_price": _canonical_price(item.get("regular_price")),
            "sale_price": _canonical_price(item.get("sale_price")),
            "status": item.get("status", ""),
            "sku": item.get("sku", ""),
            "stock_status": item.get("stock_status", ""),
            "stock_quantity": item.get("stock_quantity"),
            "manage_stock": bool(item.get("manage_stock")),
            "attributes": attributes,
        })
    stable_variations.sort(key=lambda item: item["id"])

    category_ids = sorted(item["id"] for item in raw.get("categories", [])
                          if isinstance(item, dict) and isinstance(item.get("id"), int))
    image_ids = [item["id"] for item in raw.get("images", [])
                 if isinstance(item, dict) and isinstance(item.get("id"), int)]
    return {
        "id": raw.get("id"),
        "name": raw.get("name", ""),
        "status": raw.get("status", ""),
        "type": raw.get("type", ""),
        "catalog_visibility": raw.get("catalog_visibility", ""),
        "description": raw.get("description", ""),
        "short_description": raw.get("short_description", ""),
        "category_ids": category_ids,
        "attributes": parent_attributes,
        "image_ids": image_ids,
        "menu_order": raw.get("menu_order", 0),
        "regular_price": _canonical_price(raw.get("regular_price")),
        "sale_price": _canonical_price(raw.get("sale_price")),
        "sku": raw.get("sku", ""),
        "stock_status": raw.get("stock_status", ""),
        "stock_quantity": raw.get("stock_quantity"),
        "manage_stock": bool(raw.get("manage_stock")),
        "variations": stable_variations,
    }


def aw26_commercial_version(raw, variations):
    return digest(aw26_commercial_state(raw, variations))


def aw26_product_view(raw, variations):
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), int):
        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
    variation_views = [variation_view(item) for item in variations]
    variation_ids = raw.get("variations")
    if not isinstance(variation_ids, list) or any(not isinstance(item, int) for item in variation_ids):
        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
    if set(variation_ids) != {item["id"] for item in variation_views}:
        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
    categories = [{"id": item.get("id"), "name": item.get("name", ""), "slug": item.get("slug", "")}
                  for item in raw.get("categories", []) if isinstance(item, dict)
                  and isinstance(item.get("id"), int)]
    images = [{"id": item.get("id"), "src": item.get("src", ""), "alt": item.get("alt", "")}
              for item in raw.get("images", []) if isinstance(item, dict)
              and isinstance(item.get("id"), int)]
    attributes = []
    for item in raw.get("attributes", []) if isinstance(raw.get("attributes"), list) else []:
        if isinstance(item, dict) and isinstance(item.get("name"), str):
            options = item.get("options") if isinstance(item.get("options"), list) else []
            attributes.append({"id": item.get("id"), "name": item["name"],
                               "options": [str(option) for option in options],
                               "variation": bool(item.get("variation"))})
    return {
        "id": raw["id"], "name": raw.get("name", ""), "slug": raw.get("slug", ""),
        "status": raw.get("status", ""), "type": raw.get("type", ""),
        "catalog_visibility": raw.get("catalog_visibility", ""),
        "description": raw.get("description", ""),
        "short_description": raw.get("short_description", ""),
        "menu_order": raw.get("menu_order", 0), "categories": categories,
        "regular_price": _canonical_price(raw.get("regular_price")),
        "sale_price": _canonical_price(raw.get("sale_price")),
        "sku": raw.get("sku", ""),
        "stock_status": raw.get("stock_status", ""),
        "stock_quantity": raw.get("stock_quantity"),
        "manage_stock": bool(raw.get("manage_stock")),
        "images": images, "attributes": attributes, "variation_ids": variation_ids,
        "variations": variation_views, "printful": _safe_printful_metadata(raw.get("meta_data")),
        "version": aw26_commercial_version(raw, variations),
    }


class WooClient:
    def _configuration(self):
        base = os.getenv("WC_REST_URL", "").rstrip("/")
        key = os.getenv("WC_REST_CONSUMER_KEY", "")
        secret = os.getenv("WC_REST_CONSUMER_SECRET", "")
        parsed = urlsplit(base)
        if (parsed.scheme != "https" or not parsed.hostname or parsed.username
                or parsed.password or parsed.query or parsed.fragment
                or not key or not secret):
            raise OperatorError(503, "WOOCOMMERCE_NOT_CONFIGURED")
        return base, key, secret

    async def _request(
            self, method, url, params=None, payload=None,
            not_found="PRODUCT_NOT_FOUND", timeout=None, stage=None):
        _, key, secret = self._configuration()
        started = time.monotonic()
        response = None
        try:
            async with httpx.AsyncClient(
                    timeout=timeout or 20, follow_redirects=False) as client:
                response = await client.request(
                    method, url,
                    auth=(key, secret), params=params, json=payload,
                    headers={"Cache-Control": "no-cache"})
            if response.status_code == 404:
                self._log_read_stage(stage, started, response.status_code, not_found)
                raise OperatorError(404, not_found)
            if not 200 <= response.status_code < 300:
                self._log_read_stage(
                    stage, started, response.status_code, "WOOCOMMERCE_ERROR")
                raise OperatorError(502, "WOOCOMMERCE_ERROR")
            result = response.json()
            self._log_read_stage(stage, started, response.status_code, "ok", False)
            return result, response.headers
        except OperatorError:
            raise
        except httpx.TimeoutException as error:
            self._log_timeout(stage, started, error)
            raise OperatorError(502, "WOOCOMMERCE_UNAVAILABLE") from None
        except httpx.HTTPError:
            status = response.status_code if response is not None else None
            self._log_read_stage(stage, started, status, "http_error")
            raise OperatorError(502, "WOOCOMMERCE_UNAVAILABLE") from None
        except ValueError:
            status = response.status_code if response is not None else None
            self._log_read_stage(stage, started, status, "invalid_json")
            raise OperatorError(502, "WOOCOMMERCE_UNAVAILABLE") from None

    @staticmethod
    def _log_read_stage(stage, started, upstream_status, result, warning=True):
        if stage is None:
            return
        log = LOGGER.warning if warning else LOGGER.info
        log(
            "woo_read stage=%s elapsed_ms=%d upstream_status=%s result=%s",
            stage, round((time.monotonic() - started) * 1000),
            upstream_status if upstream_status is not None else "unavailable", result)

    @staticmethod
    def _log_timeout(stage, started, error):
        if stage is None:
            return
        if isinstance(error, httpx.ConnectTimeout):
            subtype = "connect"
        elif isinstance(error, httpx.ReadTimeout):
            subtype = "read"
        elif isinstance(error, httpx.PoolTimeout):
            subtype = "pool"
        else:
            subtype = "other"
        LOGGER.warning(
            "woo_read stage=%s timeout_subtype=%s elapsed_ms=%d error_class=%s",
            stage, subtype, round((time.monotonic() - started) * 1000),
            error.__class__.__name__)

    async def call(
            self, method, path, params=None, payload=None,
            not_found="PRODUCT_NOT_FOUND", timeout=None, stage=None):
        base, _, _ = self._configuration()
        return await self._request(method, base + "/wp-json/wc/v3/" + path,
                                   params, payload, not_found, timeout, stage)

    async def preorder_status(self):
        base, _, _ = self._configuration()
        raw, _ = await self._request(
            "GET", base + "/wp-json/wc/v3/lock-city/preorder/status",
            not_found="PREORDER_STATUS_NOT_AVAILABLE")
        return preorder_status_view(raw)

    async def orders(self, filters):
        limit = filters["limit"]
        collected = []
        page = 1
        scanned = 0
        while page <= 5 and len(collected) < limit:
            params = {"context": "edit", "orderby": "date", "order": "desc",
                      "page": page, "per_page": 100}
            for name in ("status", "after", "before"):
                if filters.get(name) is not None:
                    params[name] = filters[name]
            batch, headers = await self.call(
                "GET", "orders", params=params, not_found="ORDER_NOT_FOUND")
            if not isinstance(batch, list):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            scanned += len(batch)
            for raw in batch:
                view = order_view(raw)
                if (filters.get("product_id") is not None
                        and not any(item["product_id"] == filters["product_id"]
                                    for item in view["line_items"])):
                    continue
                if (filters.get("payment_method") is not None
                        and view["payment_method"] != filters["payment_method"]):
                    continue
                collected.append(view)
                if len(collected) >= limit:
                    break
            try:
                pages = int(headers.get("X-WP-TotalPages", "1"))
            except (TypeError, ValueError):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE") from None
            if page >= pages:
                break
            page += 1
        return {"items": collected, "count": len(collected), "scanned": scanned,
                "scan_limited": page >= 5 and len(collected) < limit}

    async def order(self, order_id):
        raw, _ = await self.call(
            "GET", f"orders/{order_id}", params={"context": "edit"},
            not_found="ORDER_NOT_FOUND")
        notes, _ = await self.call(
            "GET", f"orders/{order_id}/notes", params={"per_page": 100},
            not_found="ORDER_NOT_FOUND")
        return order_view(raw, notes)

    async def read_product_for_order(self, product_id, variation_id=0):
        raw, _ = await self.call(
            "GET", f"products/{product_id}", params={"context": "edit"},
            not_found="PRODUCT_NOT_FOUND")
        if not isinstance(raw, dict):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        if variation_id:
            variation, _ = await self.call(
                "GET", f"products/{product_id}/variations/{variation_id}",
                params={"context": "edit"}, not_found="VARIATION_NOT_FOUND")
            if not isinstance(variation, dict):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            variation = dict(variation)
            variation["parent_id"] = product_id
            raw = dict(raw)
            raw["selected_variation"] = variation
        return raw

    async def create_operator_order(self, payload):
        result, _ = await self.call(
            "POST", "lock-city/operator/orders", payload=payload,
            not_found="OPERATOR_BRIDGE_NOT_AVAILABLE")
        return result

    async def send_operator_order_email(self, order_id, payload):
        result, _ = await self.call(
            "POST", f"lock-city/operator/orders/{order_id}/email", payload=payload,
            not_found="OPERATOR_BRIDGE_NOT_AVAILABLE")
        return result

    async def operator_email_templates(self):
        result, _ = await self.call(
            "GET", "lock-city/operator/email-templates",
            not_found="OPERATOR_BRIDGE_NOT_AVAILABLE")
        if not isinstance(result, dict) or not isinstance(result.get("templates"), list):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        return result

    async def coupon_by_code(self, code):
        result, _ = await self.call(
            "GET", "coupons", params={"code": code, "context": "edit", "per_page": 2},
            not_found="COUPON_NOT_FOUND")
        if not isinstance(result, list):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        matches = [item for item in result if isinstance(item, dict)
                   and str(item.get("code", "")).casefold() == code.casefold()]
        if len(matches) != 1:
            raise OperatorError(404, "COUPON_NOT_FOUND")
        raw = matches[0]
        return {"id": raw.get("id"), "code": raw.get("code", ""),
                "status": raw.get("status", ""), "amount": raw.get("amount", "")}

    async def affiliate_order(self, order_id):
        raw, _ = await self.call(
            "GET", f"orders/{order_id}", params={"context": "edit"},
            not_found="ORDER_NOT_FOUND")
        refunds, _ = await self.call(
            "GET", f"orders/{order_id}/refunds", params={"per_page": 100},
            not_found="ORDER_NOT_FOUND")
        if not isinstance(raw, dict) or not isinstance(refunds, list):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        lines = []
        for line in raw.get("line_items", []):
            if (not isinstance(line, dict) or not isinstance(line.get("id"), int)
                    or not isinstance(line.get("product_id"), int)):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            lines.append({"id": line["id"], "product_id": line["product_id"],
                          "variation_id": line.get("variation_id", 0),
                          "quantity": line.get("quantity", 0), "total": line.get("total", "")})
        refunded = {}
        for refund in refunds:
            if not isinstance(refund, dict):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            for line in refund.get("line_items", []):
                if not isinstance(line, dict):
                    raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
                original_id = None
                for meta in line.get("meta_data", []):
                    if isinstance(meta, dict) and meta.get("key") == "_refunded_item_id":
                        try:
                            original_id = int(meta.get("value"))
                        except (TypeError, ValueError):
                            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE") from None
                if original_id is None:
                    continue
                try:
                    amount = abs(Decimal(str(line.get("total", ""))))
                except Exception:
                    raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE") from None
                refunded[str(original_id)] = format(
                    Decimal(refunded.get(str(original_id), "0")) + amount, "f")
        codes = [item.get("code", "") for item in raw.get("coupon_lines", [])
                 if isinstance(item, dict) and isinstance(item.get("code"), str)]
        referral_meta = {}
        referral_keys = {
            "_lock_city_affiliate_id": "affiliate_id",
            "_lock_city_affiliate_source": "source",
            "_lock_city_affiliate_attributed_at": "attributed_at",
        }
        for item in raw.get("meta_data", []):
            if not isinstance(item, dict) or item.get("key") not in referral_keys:
                continue
            value = item.get("value")
            if isinstance(value, str) and len(value) <= 100:
                referral_meta[referral_keys[item["key"]]] = value
        return {"order_id": raw.get("id"), "status": raw.get("status", ""),
                "currency": raw.get("currency", ""), "coupon_codes": codes,
                "line_items": lines, "refunds": refunded,
                "affiliate_attribution": referral_meta or None}

    async def get(self, product_id):
        raw, _ = await self.call("GET", f"products/{product_id}")
        view = product_view(raw)
        if view["id"] != product_id:
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        return view

    async def rename(self, product_id, name):
        await self.call("PUT", f"products/{product_id}", payload={"name": name})

    async def get_aw26(self, product_id):
        upstream_product_id = aw26_upstream_product_id(product_id)
        raw_products, _ = await self.call(
            "GET", "products", params={
                "context": "edit", "include": str(upstream_product_id),
                "orderby": "include", "per_page": 2,
            }, timeout=AW26_SINGLE_WOO_TIMEOUT, stage="product")
        if not isinstance(raw_products, list):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        if not raw_products:
            raise OperatorError(404, "PRODUCT_NOT_FOUND")
        matching = [
            item for item in raw_products
            if isinstance(item, dict) and item.get("id") == upstream_product_id
        ]
        if len(raw_products) != 1 or len(matching) != 1:
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        raw = matching[0]
        variations = []
        page = 1
        while True:
            batch, headers = await self.call(
                "GET", f"products/{upstream_product_id}/variations",
                params={"context": "edit", "page": page, "per_page": 100},
                timeout=AW26_SINGLE_WOO_TIMEOUT, stage="variations")
            if not isinstance(batch, list):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            variations.extend(batch)
            try:
                total_pages = int(headers.get("X-WP-TotalPages", "1"))
            except (TypeError, ValueError):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE") from None
            if page >= total_pages:
                break
            page += 1
        view = aw26_product_view(raw, variations)
        if view["id"] != upstream_product_id:
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        view["woo_product_id"] = upstream_product_id
        view["id"] = product_id
        return view

    async def get_aw26_catalog(self, product_ids):
        """Read hidden AW26 parents once and fetch variations with bounded concurrency."""
        ids = tuple(product_ids)
        upstream_by_id = {item: aw26_upstream_product_id(item) for item in ids}
        public_by_upstream = {value: key for key, value in upstream_by_id.items()}
        upstream_ids = tuple(upstream_by_id[item] for item in ids)
        if len(public_by_upstream) != len(ids):
            raise OperatorError(500, "INVALID_AW26_STAGING_MAPPING")
        raw_products, _ = await self.call("GET", "products", params={
            "context": "edit", "include": ",".join(str(item) for item in upstream_ids),
            "orderby": "include", "per_page": 100,
        })
        if not isinstance(raw_products, list):
            raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
        by_id = {item.get("id"): item for item in raw_products if isinstance(item, dict)}
        if len(by_id) != len(ids) or any(item not in by_id for item in upstream_ids):
            raise OperatorError(502, "INCOMPLETE_AW26_CATALOG")
        semaphore = asyncio.Semaphore(4)

        async def read_product(product_id):
            upstream_product_id = upstream_by_id[product_id]
            async with semaphore:
                variations, page = [], 1
                while True:
                    batch, headers = await self.call(
                        "GET", f"products/{upstream_product_id}/variations",
                        params={"context": "edit", "page": page, "per_page": 100})
                    if not isinstance(batch, list):
                        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
                    variations.extend(batch)
                    try:
                        total_pages = int(headers.get("X-WP-TotalPages", "1"))
                    except (TypeError, ValueError):
                        raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE") from None
                    if page >= total_pages:
                        break
                    page += 1
                view = aw26_product_view(by_id[upstream_product_id], variations)
                view["woo_product_id"] = upstream_product_id
                view["id"] = product_id
                return view

        return await asyncio.gather(*(read_product(product_id) for product_id in ids))

    async def update_aw26(
            self, product_id, fields, variation_ids, retail_price=None,
            product_type=None):
        fields = dict(fields)
        if retail_price is not None and product_type == "simple":
            if variation_ids:
                raise OperatorError(409, "VARIATION_SET_UNSAFE")
            fields["regular_price"] = retail_price
        if fields:
            await self.call("PUT", f"products/{product_id}", payload=fields)
        if retail_price is not None and product_type == "variable":
            if not variation_ids or len(variation_ids) > 100:
                raise OperatorError(409, "VARIATION_SET_UNSAFE")
            await self.call("POST", f"products/{product_id}/variations/batch", payload={
                "update": [{"id": variation_id, "regular_price": retail_price}
                           for variation_id in variation_ids]
            })


class PostgresStore:
    """Supabase/Postgres persistence for audit records and product locks."""

    _SAVE_COLUMNS = {
        "state": ("state", False),
        "before": ("before_payload", True),
        "after": ("after_payload", True),
        "result": ("result_payload", True),
        "http_status": ("http_status", False),
    }

    def __init__(self, database_url=None):
        self.database_url = database_url or ""
        self._pool = None
        self._pool_lock = asyncio.Lock()

    async def _get_pool(self):
        if not self.database_url:
            raise OperatorError(503, "AUDIT_NOT_CONFIGURED")
        if self._pool is None:
            async with self._pool_lock:
                if self._pool is None:
                    try:
                        self._pool = await asyncpg.create_pool(
                            dsn=self.database_url,
                            min_size=1,
                            max_size=5,
                            command_timeout=20,
                            statement_cache_size=0,
                        )
                    except Exception:
                        raise OperatorError(503, "AUDIT_UNAVAILABLE") from None
        return self._pool

    @staticmethod
    def _record(row):
        if row is None:
            return None
        record = dict(row)
        for field in ("operation_id", "created_at"):
            if record.get(field) is not None:
                record[field] = str(record[field])
        for field in ("before", "after", "result"):
            value = record.get(field)
            if isinstance(value, str):
                record[field] = json.loads(value)
        return record

    async def find(self, key):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """SELECT operation_id, product_id, fingerprint, reason, actor,
                      created_at, state, before_payload AS before,
                      after_payload AS after, result_payload AS result, http_status
               FROM public.operator_audit
               WHERE idempotency_key_hash = $1""",
            key,
        )
        return self._record(row)

    async def reserve(self, key, record):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """INSERT INTO public.operator_audit
                   (idempotency_key_hash, operation_id, product_id, fingerprint,
                    reason, actor, created_at, state, before_payload, after_payload)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10::jsonb)
               ON CONFLICT (idempotency_key_hash) DO NOTHING
               RETURNING idempotency_key_hash""",
            key,
            uuid.UUID(record["operation_id"]),
            record["product_id"],
            record["fingerprint"],
            record["reason"],
            record["actor"],
            datetime.fromisoformat(record["created_at"]),
            record["state"],
            json.dumps(record.get("before")),
            json.dumps(record.get("after")),
        )
        return row is not None

    async def lock(self, product_id, operation_id):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """INSERT INTO public.operator_locks (product_id, operation_id)
               VALUES ($1, $2)
               ON CONFLICT (product_id) DO NOTHING
               RETURNING product_id""",
            product_id,
            uuid.UUID(operation_id),
        )
        return row is not None

    async def unlock(self, product_id, operation_id):
        pool = await self._get_pool()
        await pool.execute(
            """DELETE FROM public.operator_locks
               WHERE product_id = $1 AND operation_id = $2""",
            product_id,
            uuid.UUID(operation_id),
        )

    async def reconcile_uncertain_lock(self, product_id, expected_version):
        """Release only an old uncertain lock whose resource is demonstrably unchanged."""
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """DELETE FROM public.operator_locks AS locks
               USING public.operator_audit AS audit
               WHERE locks.product_id = $1
                 AND locks.operation_id = audit.operation_id
                 AND audit.product_id = $1
                 AND audit.state = 'uncertain'
                 AND (audit.after_payload IS NULL OR audit.after_payload = 'null'::jsonb)
                 AND audit.before_payload->>'version' = $2
                 AND locks.acquired_at < now() - interval '5 minutes'
               RETURNING locks.operation_id""",
            product_id,
            expected_version,
        )
        return row is not None

    async def save(self, key, fields):
        if not fields:
            return
        unknown = set(fields) - self._SAVE_COLUMNS.keys()
        if unknown:
            raise OperatorError(500, "INVALID_AUDIT_UPDATE")
        assignments, values = [], []
        for field, value in fields.items():
            column, is_json = self._SAVE_COLUMNS[field]
            values.append(json.dumps(value) if is_json else value)
            cast = "::jsonb" if is_json else ""
            assignments.append(f"{column} = ${len(values)}{cast}")
        values.append(key)
        pool = await self._get_pool()
        await pool.execute(
            f"UPDATE public.operator_audit SET {', '.join(assignments)} "
            f"WHERE idempotency_key_hash = ${len(values)}",
            *values,
        )

    async def audit(self, page, size):
        pool = await self._get_pool()
        rows = await pool.fetch(
            """SELECT operation_id, product_id, reason, actor, created_at, state,
                      before_payload AS before, after_payload AS after,
                      result_payload AS result, http_status
               FROM public.operator_audit
               ORDER BY created_at DESC
               LIMIT $1 OFFSET $2""",
            size,
            (page - 1) * size,
        )
        return [self._record(row) for row in rows]

    async def create_mockup_plan(self, plan):
        plan_id = uuid.uuid4()
        now = datetime.now(timezone.utc)
        pool = await self._get_pool()
        async with pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute(
                    """INSERT INTO public.operator_mockup_plans
                           (plan_id, template_id, product_payload, requested_variants,
                            requested_styles, status, created_at, updated_at)
                       VALUES ($1, $2, $3::jsonb, $4::jsonb, $5::jsonb,
                               'planned', $6, $6)""",
                    plan_id,
                    plan["templateId"],
                    json.dumps(plan["product"]),
                    json.dumps(plan["selectedRepresentativeVariants"]),
                    json.dumps(plan["requestedStyles"]),
                    now,
                )
                await connection.execute(
                    """INSERT INTO public.operator_mockup_audit
                           (plan_id, template_id, action, status, created_at)
                       VALUES ($1, $2, 'dry_run', 'planned', $3)""",
                    plan_id, plan["templateId"], now,
                )
        return str(plan_id)

    async def claim_mockup_plan(self, plan_id, template_id):
        pool = await self._get_pool()
        now = datetime.now(timezone.utc)
        async with pool.acquire() as connection:
            async with connection.transaction():
                row = await connection.fetchrow(
                    """UPDATE public.operator_mockup_plans
                       SET status = 'scheduling', updated_at = $3
                       WHERE plan_id = $1 AND template_id = $2 AND status = 'planned'
                       RETURNING product_payload AS product,
                                 requested_variants AS variants,
                                 requested_styles AS styles""",
                    uuid.UUID(plan_id), template_id, now,
                )
                if row is None:
                    return None
                await connection.execute(
                    """INSERT INTO public.operator_mockup_audit
                           (plan_id, template_id, action, status, created_at)
                       VALUES ($1, $2, 'generation', 'scheduling', $3)""",
                    uuid.UUID(plan_id), template_id, now,
                )
        result = dict(row)
        for key in ("product", "variants", "styles"):
            if isinstance(result.get(key), str):
                result[key] = json.loads(result[key])
        return result

    async def complete_mockup_plan(self, plan_id, template_id, task_keys):
        pool = await self._get_pool()
        now = datetime.now(timezone.utc)
        async with pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute(
                    """UPDATE public.operator_mockup_plans
                       SET status = 'pending', task_keys = $2::jsonb, updated_at = $3
                       WHERE plan_id = $1 AND status = 'scheduling'""",
                    uuid.UUID(plan_id), json.dumps(task_keys), now,
                )
                for task_key in task_keys:
                    await connection.execute(
                        """INSERT INTO public.operator_mockup_audit
                               (plan_id, template_id, action, task_key, status, created_at)
                           VALUES ($1, $2, 'generation', $3, 'pending', $4)""",
                        uuid.UUID(plan_id), template_id, task_key, now,
                    )

    async def fail_mockup_plan(self, plan_id, template_id):
        pool = await self._get_pool()
        now = datetime.now(timezone.utc)
        async with pool.acquire() as connection:
            async with connection.transaction():
                await connection.execute(
                    """UPDATE public.operator_mockup_plans
                       SET status = 'failed', updated_at = $2 WHERE plan_id = $1""",
                    uuid.UUID(plan_id), now,
                )
                await connection.execute(
                    """INSERT INTO public.operator_mockup_audit
                           (plan_id, template_id, action, status, created_at)
                       VALUES ($1, $2, 'generation', 'failed', $3)""",
                    uuid.UUID(plan_id), template_id, now,
                )

    async def mockup_task_context(self, task_key):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """SELECT plan_id, template_id, product_payload AS product,
                      requested_variants AS variants, requested_styles AS styles
               FROM public.operator_mockup_plans
               WHERE task_keys @> $1::jsonb""",
            json.dumps([task_key]),
        )
        if row is None:
            return None
        result = dict(row)
        result["plan_id"] = str(result["plan_id"])
        for key in ("product", "variants", "styles"):
            if isinstance(result.get(key), str):
                result[key] = json.loads(result[key])
        return result

    async def record_mockup_task_status(self, context, task_key, status):
        pool = await self._get_pool()
        await pool.execute(
            """INSERT INTO public.operator_mockup_audit
                   (plan_id, template_id, action, task_key, status, created_at)
               VALUES ($1, $2, 'status_check', $3, $4, $5)""",
            uuid.UUID(context["plan_id"]), context["template_id"], task_key,
            status, datetime.now(timezone.utc),
        )

    async def ping(self):
        pool = await self._get_pool()
        await pool.fetchval("SELECT 1")

    async def close(self):
        if self._pool is not None:
            await self._pool.close()
            self._pool = None


class OperatorService:
    def __init__(self, store, woo):
        self.store, self.woo = store, woo

    async def patch(self, product_id, body):
        key = digest(body.idempotency_key)
        fingerprint = digest({"id": product_id, **body.model_dump()})
        previous = await self.store.find(key)
        if previous:
            if previous["fingerprint"] != fingerprint:
                raise OperatorError(409, "IDEMPOTENCY_CONFLICT")
            return previous.get("http_status") or 409, previous.get("result") or {
                "error": "OPERATION_IN_PROGRESS", "operation_id": previous["operation_id"]}
        op = str(uuid.uuid4())
        record = {"operation_id": op, "product_id": product_id,
                  "fingerprint": fingerprint, "reason": body.reason,
                  "actor": "operator", "created_at": datetime.now(timezone.utc).isoformat(),
                  "state": "pending", "before": None, "after": None}
        if not await self.store.reserve(key, record):
            return await self.patch(product_id, body)
        locked = False
        write_started = False
        resolved = False
        try:
            locked = await self.store.lock(product_id, op)
            if not locked:
                raise OperatorError(409, "PRODUCT_BUSY")
            before = await self.woo.get(product_id)
            await self.store.save(key, {"before": before})
            if before["version"] != body.expected_version:
                raise OperatorError(409, "VERSION_CONFLICT")
            # Persist intent before sending a mutation; never automatically retry writes.
            await self.store.save(key, {"state": "writing"})
            write_started = True
            await self.woo.rename(product_id, body.name)
            after = await self.woo.get(product_id)
            verified = after["id"] == product_id and after["name"] == body.name
            status = 200 if verified else 502
            result = {"operation_id": op, "verified": verified, "product": after}
            if not verified:
                result["error"] = "VERIFICATION_FAILED"
            await self.store.save(key, {"state": "verified" if verified else "unverified",
                                        "after": after, "result": result, "http_status": status})
            resolved = verified
            return status, result
        except OperatorError as exc:
            result = {"error": exc.code, "operation_id": op, "verified": False}
            await self.store.save(key, {"state": "uncertain" if write_started else "rejected",
                                        "result": result, "http_status": exc.status})
            return exc.status, result
        except Exception:
            # Audit persistence or an unexpected failure can leave a write outcome unknown.
            return 503, {"error": "OPERATION_UNCERTAIN", "operation_id": op, "verified": False}
        finally:
            if locked and (not write_started or resolved):
                await self.store.unlock(product_id, op)


class Aw26ProductService:
    EDITABLE_FIELDS = ("name", "description", "short_description", "categories", "menu_order")

    def __init__(self, store, woo):
        self.store, self.woo = store, woo

    async def categories(self):
        items, page = [], 1
        while True:
            batch, headers = await self.woo.call(
                "GET", "products/categories",
                params={"page": page, "per_page": 100, "hide_empty": "false"})
            if not isinstance(batch, list):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            items.extend(batch)
            try:
                total_pages = int(headers.get("X-WP-TotalPages", "1"))
            except (TypeError, ValueError):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE") from None
            if page >= total_pages:
                break
            page += 1
        names = {item.get("id"): item.get("name", "") for item in items
                 if isinstance(item, dict) and isinstance(item.get("id"), int)}
        return [{"id": item["id"], "name": item.get("name", ""),
                 "slug": item.get("slug", ""), "parent": item.get("parent", 0),
                 "parent_name": names.get(item.get("parent"), "")}
                for item in items if isinstance(item, dict) and isinstance(item.get("id"), int)]

    async def ensure_categories(self):
        categories = await self.categories()
        result = []
        for expected in AW26_CATEGORY_DEFINITIONS:
            candidates = [item for item in categories if (
                item["slug"].casefold() == expected["slug"].casefold()
                or item["name"].casefold() == expected["name"].casefold())]
            exact = [item for item in candidates if item["parent"] == 0]
            if len(exact) > 1 or candidates and not exact:
                raise OperatorError(409, "CATEGORY_CONFLICT")
            if exact:
                item = exact[0]
                result.append({**item, "created": False})
                continue
            raw, _ = await self.woo.call(
                "POST", "products/categories", payload=expected)
            if (not isinstance(raw, dict) or not isinstance(raw.get("id"), int)
                    or raw.get("parent", 0) != 0):
                raise OperatorError(502, "INVALID_UPSTREAM_RESPONSE")
            item = {"id": raw["id"], "name": raw.get("name", ""),
                    "slug": raw.get("slug", ""), "parent": raw.get("parent", 0),
                    "parent_name": "", "created": True}
            categories.append(item)
            result.append(item)
        return result

    @staticmethod
    def _write_fields(body):
        fields = {name: getattr(body, name) for name in Aw26ProductService.EDITABLE_FIELDS
                  if getattr(body, name) is not None}
        if "categories" in fields:
            fields["categories"] = [{"id": category_id} for category_id in fields["categories"]]
        return fields

    @staticmethod
    def _price(value):
        if value is None:
            return None
        try:
            return format(Decimal(value).quantize(Decimal("0.01")), "f")
        except Exception:
            return None

    @staticmethod
    def _verified(before, after, body):
        if (after["id"] != before["id"] or after["status"] != "draft"
                or after["type"] != before["type"]
                or after["catalog_visibility"] != "hidden"
                or after["variation_ids"] != before["variation_ids"]):
            return False
        for field in ("name", "description", "short_description", "menu_order"):
            expected = getattr(body, field)
            if expected is not None and after[field] != expected:
                return False
            if expected is None and after[field] != before[field]:
                return False
        if body.categories is not None:
            if ({item["id"] for item in after["categories"]} != set(body.categories)
                    or len(after["categories"]) != len(body.categories)):
                return False
        elif after["categories"] != before["categories"]:
            return False
        if ([item["id"] for item in after["images"]]
                != [item["id"] for item in before["images"]]):
            return False
        for field in (
                "slug", "attributes", "printful", "sale_price", "sku",
                "stock_status", "stock_quantity", "manage_stock"):
            if after[field] != before[field]:
                return False
        expected_price = Aw26ProductService._price(body.retail_price)
        if before["type"] == "simple":
            if after["variations"] or before["variations"]:
                return False
            if expected_price is not None and Aw26ProductService._price(
                    after["regular_price"]) != expected_price:
                return False
            if expected_price is None and after["regular_price"] != before["regular_price"]:
                return False
        elif before["type"] != "variable":
            return False
        elif after["regular_price"] != before["regular_price"]:
            return False
        before_variations = {item["id"]: item for item in before["variations"]}
        after_variations = {item["id"]: item for item in after["variations"]}
        if before_variations.keys() != after_variations.keys():
            return False
        for variation_id, old in before_variations.items():
            current = after_variations[variation_id]
            if any(current[field] != old[field] for field in (
                    "sku", "stock_status", "stock_quantity", "manage_stock", "status",
                    "sale_price", "attributes", "printful")):
                return False
            if before["type"] == "variable":
                if (expected_price is None
                        and current["regular_price"] != old["regular_price"]):
                    return False
                if (expected_price is not None and Aw26ProductService._price(
                        current["regular_price"]) != expected_price):
                    return False
        return True

    async def patch(self, product_id, body):
        key = digest(body.idempotency_key)
        fingerprint = digest({"route": "aw26", "id": product_id, **body.model_dump()})
        previous = await self.store.find(key)
        if previous:
            if previous["fingerprint"] != fingerprint:
                raise OperatorError(409, "IDEMPOTENCY_CONFLICT")
            return previous.get("http_status") or 409, previous.get("result") or {
                "error": "OPERATION_IN_PROGRESS", "operation_id": previous["operation_id"]}
        op = str(uuid.uuid4())
        record = {
            "operation_id": op, "product_id": product_id, "fingerprint": fingerprint,
            "reason": body.reason, "actor": "operator-aw26",
            "created_at": datetime.now(timezone.utc).isoformat(), "state": "pending",
            "before": None, "after": None,
        }
        if not await self.store.reserve(key, record):
            return await self.patch(product_id, body)
        locked = False
        write_started = False
        resolved = False
        try:
            locked = await self.store.lock(product_id, op)
            if not locked:
                current = await self.woo.get_aw26(product_id)
                if (current["version"] == body.expected_version
                        and await self.store.reconcile_uncertain_lock(
                            product_id, body.expected_version)):
                    locked = await self.store.lock(product_id, op)
                if not locked:
                    raise OperatorError(409, "PRODUCT_BUSY")
            before = await self.woo.get_aw26(product_id)
            await self.store.save(key, {"before": before})
            if before["version"] != body.expected_version:
                raise OperatorError(409, "VERSION_CONFLICT")
            if before["type"] not in {"simple", "variable"}:
                raise OperatorError(409, "PRODUCT_TYPE_UNSUPPORTED")
            if (before["status"] != "draft"
                    or before["catalog_visibility"] != "hidden"):
                raise OperatorError(409, "PRODUCT_NOT_HARD_HIDDEN")
            await self.store.save(key, {"state": "writing"})
            write_started = True
            await self.woo.update_aw26(
                product_id, self._write_fields(body), before["variation_ids"],
                self._price(body.retail_price), before["type"])
            after = await self.woo.get_aw26(product_id)
            verified = self._verified(before, after, body)
            status = 200 if verified else 502
            result = {"operation_id": op, "verified": verified, "product": after}
            if not verified:
                result["error"] = "VERIFICATION_FAILED"
            await self.store.save(key, {
                "state": "verified" if verified else "unverified", "after": after,
                "result": result, "http_status": status,
            })
            resolved = verified
            return status, result
        except OperatorError as exc:
            result = {"error": exc.code, "operation_id": op, "verified": False}
            await self.store.save(key, {
                "state": "uncertain" if write_started else "rejected",
                "result": result, "http_status": exc.status,
            })
            return exc.status, result
        except Exception:
            return 503, {"error": "OPERATION_UNCERTAIN", "operation_id": op, "verified": False}
        finally:
            if locked and (not write_started or resolved):
                await self.store.unlock(product_id, op)

    async def hard_hide(self, product_id, body):
        key = digest(body.idempotency_key)
        fingerprint = digest({"route": "aw26-hard-hide", "id": product_id, **body.model_dump()})
        previous = await self.store.find(key)
        if previous:
            if previous["fingerprint"] != fingerprint:
                raise OperatorError(409, "IDEMPOTENCY_CONFLICT")
            return previous.get("http_status") or 409, previous.get("result") or {
                "error": "OPERATION_IN_PROGRESS", "operation_id": previous["operation_id"]}
        op = str(uuid.uuid4())
        record = {
            "operation_id": op, "product_id": product_id, "fingerprint": fingerprint,
            "reason": body.reason, "actor": "operator-aw26-hard-hide",
            "created_at": datetime.now(timezone.utc).isoformat(), "state": "pending",
            "before": None, "after": None,
        }
        if not await self.store.reserve(key, record):
            return await self.hard_hide(product_id, body)
        locked = False
        write_started = False
        resolved = False
        try:
            locked = await self.store.lock(product_id, op)
            if not locked:
                current = await self.woo.get_aw26(product_id)
                if (current["version"] == body.expected_version
                        and await self.store.reconcile_uncertain_lock(
                            product_id, body.expected_version)):
                    locked = await self.store.lock(product_id, op)
                if not locked:
                    raise OperatorError(409, "PRODUCT_BUSY")
            before = await self.woo.get_aw26(product_id)
            await self.store.save(key, {"before": before})
            if before["version"] != body.expected_version:
                raise OperatorError(409, "VERSION_CONFLICT")
            if before["status"] != "draft" or before["catalog_visibility"] != "hidden":
                await self.store.save(key, {"state": "writing"})
                write_started = True
                await self.woo.update_aw26(
                    product_id, {"status": "draft", "catalog_visibility": "hidden"},
                    before["variation_ids"])
            after = await self.woo.get_aw26(product_id)
            expected = {key: value for key, value in before.items() if key != "version"}
            expected.update({"status": "draft", "catalog_visibility": "hidden"})
            observed = {key: value for key, value in after.items() if key != "version"}
            verified = observed == expected
            status = 200 if verified else 502
            result = {"operation_id": op, "verified": verified, "product": after}
            if not verified:
                result["error"] = "VERIFICATION_FAILED"
            await self.store.save(key, {
                "state": "verified" if verified else "unverified", "after": after,
                "result": result, "http_status": status,
            })
            resolved = verified
            return status, result
        except OperatorError as exc:
            result = {"error": exc.code, "operation_id": op, "verified": False}
            await self.store.save(key, {
                "state": "uncertain" if write_started else "rejected",
                "result": result, "http_status": exc.status,
            })
            return exc.status, result
        except Exception:
            return 503, {"error": "OPERATION_UNCERTAIN", "operation_id": op, "verified": False}
        finally:
            if locked and (not write_started or resolved):
                await self.store.unlock(product_id, op)


def create_router(
        store, woo=None, printful=None, auth=None,
        audit_events=None, order_service=None, affiliate_store=None,
        affiliate_service=None, application_store=None, application_service=None):
    from printful_api import (AW26_EDITORIAL_RECOMMENDATIONS, AW26_TEMPLATE_IDS,
                              PrintfulClient, normalize_mockup_task_result,
                              plan_mockup_batches)

    router = APIRouter(prefix="/api/operator/v1")
    service = OperatorService(store, woo or WooClient())
    aw26_service = Aw26ProductService(store, service.woo)
    printful_client = printful or PrintfulClient()

    async def dispatch(request, action):
        try:
            token = os.getenv("OPERATOR_API_TOKEN", "")
            supplied = request.headers.get("authorization", "")
            bearer_ok = (len(token) >= 32 and hmac.compare_digest(
                supplied.encode(), ("Bearer " + token).encode()))
            if bearer_ok:
                request.state.operator_actor = "server_to_server"
            elif auth is not None:
                mutating = request.method not in {"GET", "HEAD", "OPTIONS"}
                # Normal same-origin browser GET requests do not carry an
                # Origin header.  Keep Origin + CSRF mandatory for every
                # mutation while authenticating read-only requests by their
                # strict, secure session cookie.
                if mutating:
                    auth.require_origin(request)
                session = await auth.authenticate(request, csrf=mutating)
                request.state.operator_actor = session.actor_id
            elif len(token) < 32:
                raise OperatorError(503, "OPERATOR_NOT_CONFIGURED")
            else:
                raise OperatorError(401, "UNAUTHORIZED")
            status, result = await action()
        except AuthError as exc:
            status, result = exc.status, {"error": exc.code}
        except AuditEventError as exc:
            status, result = exc.status, {"error": exc.code}
            if exc.record is not None:
                operation_id = exc.record.get("operation_id")
                if operation_id:
                    result["operation_id"] = operation_id
        except OperatorError as exc:
            status, result = exc.status, {"error": exc.code}
            if exc.details is not None:
                result["details"] = exc.details
        except Exception:
            status, result = 503, {"error": "OPERATOR_UNAVAILABLE"}
        return JSONResponse(result, status_code=status, headers={"Cache-Control": "no-store"})

    def pagination(request):
        try:
            page = int(request.query_params.get("page", "1"))
            size = int(request.query_params.get("per_page", "20"))
            if not 1 <= page <= 100000 or not 1 <= size <= 100:
                raise ValueError()
            return page, size
        except ValueError:
            raise OperatorError(400, "INVALID_PAGINATION") from None

    def valid_id(value):
        if not value.isascii() or not value.isdecimal() or not 1 <= int(value) <= 2147483647:
            raise OperatorError(400, "INVALID_PRODUCT_ID")
        return int(value)

    def valid_uuid(value, code):
        try:
            parsed = uuid.UUID(value)
        except (ValueError, TypeError, AttributeError):
            raise OperatorError(400, code) from None
        if str(parsed) != value.lower():
            raise OperatorError(400, code)
        return str(parsed)

    def affiliate_writes_enabled():
        if os.getenv("OPERATOR_AFFILIATE_WRITE_ENABLED") != "true":
            raise OperatorError(403, "AFFILIATE_WRITES_DISABLED")

    async def affiliate_body(request, model, limit=16384):
        raw = await request.body()
        if len(raw) > limit:
            raise OperatorError(413, "BODY_TOO_LARGE")
        try:
            return model.model_validate_json(raw)
        except ValidationError:
            raise OperatorError(400, "INVALID_AFFILIATE_REQUEST") from None

    async def application_body(request, model, limit=32768):
        raw = await request.body()
        if len(raw) > limit:
            raise OperatorError(413, "BODY_TOO_LARGE")
        try:
            return raw, model.model_validate_json(raw)
        except ValidationError:
            raise OperatorError(400, "INVALID_AFFILIATE_APPLICATION") from None

    def application_filters(request):
        allowed = {"page", "per_page", "status", "search"}
        if any(key not in allowed for key in request.query_params.keys()):
            raise OperatorError(400, "INVALID_APPLICATION_FILTER")
        status = request.query_params.get("status")
        if status is not None and status not in APPLICATION_STATUSES:
            raise OperatorError(400, "INVALID_APPLICATION_FILTER")
        search = request.query_params.get("search")
        if search is not None and (not search.strip() or len(search) > 100):
            raise OperatorError(400, "INVALID_APPLICATION_FILTER")
        return status, search.strip() if search else None

    def affiliate_filters(request):
        allowed = {"page", "per_page", "status", "coupon_code", "search"}
        if any(key not in allowed for key in request.query_params.keys()):
            raise OperatorError(400, "INVALID_AFFILIATE_FILTER")
        status = request.query_params.get("status")
        if status is not None and status not in {"pending", "active", "suspended", "closed"}:
            raise OperatorError(400, "INVALID_AFFILIATE_FILTER")
        coupon = request.query_params.get("coupon_code")
        search = request.query_params.get("search")
        if coupon is not None and not re.fullmatch(r"[A-Za-z0-9_-]{2,100}", coupon):
            raise OperatorError(400, "INVALID_AFFILIATE_FILTER")
        if search is not None and (not search.strip() or len(search) > 100):
            raise OperatorError(400, "INVALID_AFFILIATE_FILTER")
        return status, coupon, search.strip() if search else None

    def commission_filter(request):
        allowed = {"page", "per_page", "status"}
        if any(key not in allowed for key in request.query_params.keys()):
            raise OperatorError(400, "INVALID_COMMISSION_FILTER")
        status = request.query_params.get("status")
        if status is not None and status not in {
                "pending", "available", "reversed", "reserved", "paid"}:
            raise OperatorError(400, "INVALID_COMMISSION_FILTER")
        return status

    def valid_aw26_template(value):
        template_id = valid_id(value)
        if template_id not in AW26_TEMPLATE_IDS:
            raise OperatorError(403, "TEMPLATE_NOT_ALLOWED")
        return template_id

    def valid_aw26_product(value):
        product_id = valid_id(value)
        if product_id not in AW26_WOO_PRODUCT_IDS:
            raise OperatorError(403, "AW26_PRODUCT_NOT_ALLOWED")
        return product_id

    def valid_plan_id(value):
        try:
            parsed = uuid.UUID(value)
        except (ValueError, TypeError, AttributeError):
            raise OperatorError(400, "INVALID_MOCKUP_PLAN") from None
        if str(parsed) != value.lower():
            raise OperatorError(400, "INVALID_MOCKUP_PLAN")
        return str(parsed)

    def printful_pagination(request):
        try:
            limit = int(request.query_params.get("limit", "20"))
            offset = int(request.query_params.get("offset", "0"))
            if not 1 <= limit <= 100 or not 0 <= offset <= 1000000:
                raise ValueError()
            return limit, offset
        except ValueError:
            raise OperatorError(400, "INVALID_PAGINATION") from None

    def order_filters(request):
        allowed = {"status", "product_id", "after", "before", "payment_method", "limit"}
        if any(key not in allowed for key in request.query_params.keys()):
            raise OperatorError(400, "INVALID_ORDER_FILTER")
        result = {"limit": 20}
        try:
            if "limit" in request.query_params:
                result["limit"] = int(request.query_params["limit"])
            if not 1 <= result["limit"] <= 100:
                raise ValueError()
            if "product_id" in request.query_params:
                result["product_id"] = valid_id(request.query_params["product_id"])
            status_value = request.query_params.get("status")
            valid_statuses = {
                "any", "pending", "processing", "on-hold", "completed", "cancelled",
                "refunded", "failed", "trash", "checkout-draft",
            }
            if status_value is not None:
                if status_value not in valid_statuses:
                    raise ValueError()
                result["status"] = status_value
            payment_method = request.query_params.get("payment_method")
            if payment_method is not None:
                if not re.fullmatch(r"[a-z0-9_-]{1,80}", payment_method):
                    raise ValueError()
                result["payment_method"] = payment_method
            for name in ("after", "before"):
                value = request.query_params.get(name)
                if value is None:
                    continue
                parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
                if parsed.tzinfo is None:
                    raise ValueError()
                result[name] = value
            if result.get("after") and result.get("before"):
                after = datetime.fromisoformat(result["after"].replace("Z", "+00:00"))
                before = datetime.fromisoformat(result["before"].replace("Z", "+00:00"))
                if after >= before:
                    raise ValueError()
        except (ValueError, TypeError, OverflowError):
            raise OperatorError(400, "INVALID_ORDER_FILTER") from None
        return result

    def printful_order_filters(request):
        allowed = {"limit", "offset", "status", "external_id"}
        if any(key not in allowed for key in request.query_params.keys()):
            raise OperatorError(400, "INVALID_PRINTFUL_ORDER_FILTER")
        limit, offset = printful_pagination(request)
        status_value = request.query_params.get("status")
        external_id = request.query_params.get("external_id")
        if status_value is not None and not re.fullmatch(r"[a-z0-9_-]{1,40}", status_value):
            raise OperatorError(400, "INVALID_PRINTFUL_ORDER_FILTER")
        if external_id is not None and not re.fullmatch(r"[A-Za-z0-9_-]{1,100}", external_id):
            raise OperatorError(400, "INVALID_PRINTFUL_ORDER_FILTER")
        return limit, offset, status_value, external_id

    @router.get("/status")
    async def status(request: Request):
        async def action():
            await store.ping()
            await service.woo.call("GET", "products", params={"per_page": 1})
            return 200, {"status": "ok", "audit": "ok", "woocommerce": "ok",
                         **runtime_status(),
                         "writes_enabled": os.getenv("OPERATOR_WRITES_ENABLED") == "true",
                         "order_create_enabled":
                             os.getenv("OPERATOR_ORDER_CREATE_ENABLED") == "true",
                         "email_send_enabled":
                             os.getenv("OPERATOR_EMAIL_SEND_ENABLED") == "true",
                         "affiliate_writes_enabled":
                             os.getenv("OPERATOR_AFFILIATE_WRITE_ENABLED") == "true",
                         "affiliate_application_submit_enabled":
                             os.getenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED") == "true",
                         "aw26_product_writes_enabled":
                             os.getenv("AW26_PRODUCT_WRITE_ENABLED") == "true",
                         "aw26_publish_enabled": os.getenv("AW26_PUBLISH_ENABLED") == "true"}
        return await dispatch(request, action)

    @router.get("/products")
    async def products(request: Request):
        async def action():
            page, size = pagination(request)
            raw, headers = await service.woo.call("GET", "products", params={"page": page, "per_page": size})
            total, pages = int(headers["X-WP-Total"]), int(headers["X-WP-TotalPages"])
            return 200, {"products": [product_view(p) for p in raw], "page": page,
                         "per_page": size, "total": total, "total_pages": pages,
                         "next_page": page + 1 if page < pages else None}
        return await dispatch(request, action)

    @router.get("/products/{product_id}")
    async def product(product_id: str, request: Request):
        async def action():
            return 200, await service.woo.get(valid_id(product_id))
        return await dispatch(request, action)

    @router.get("/preorder/status")
    async def preorder_status(request: Request):
        async def action():
            return 200, await service.woo.preorder_status()
        return await dispatch(request, action)

    @router.get("/orders")
    async def orders(request: Request):
        async def action():
            return 200, await service.woo.orders(order_filters(request))
        return await dispatch(request, action)

    @router.post("/orders")
    async def create_order(request: Request):
        async def action():
            if os.getenv("OPERATOR_ORDER_CREATE_ENABLED") != "true":
                raise OperatorError(403, "ORDER_CREATION_DISABLED")
            if order_service is None:
                raise OperatorError(503, "ORDER_SERVICE_NOT_CONFIGURED")
            raw = await request.body()
            if len(raw) > 32768:
                raise OperatorError(413, "BODY_TOO_LARGE")
            try:
                body = AdminOrderCreate.model_validate_json(raw)
            except ValidationError:
                raise OperatorError(400, "INVALID_ORDER_REQUEST") from None
            return await order_service.create(
                body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.get("/orders/{id}")
    async def order(id: str, request: Request):
        async def action():
            return 200, await service.woo.order(valid_id(id))
        return await dispatch(request, action)

    @router.get("/email-templates")
    async def email_templates(request: Request):
        async def action():
            return 200, await service.woo.operator_email_templates()
        return await dispatch(request, action)

    @router.post("/orders/{id}/email")
    async def send_order_email(id: str, request: Request):
        async def action():
            if os.getenv("OPERATOR_EMAIL_SEND_ENABLED") != "true":
                raise OperatorError(403, "EMAIL_SEND_DISABLED")
            if order_service is None:
                raise OperatorError(503, "ORDER_SERVICE_NOT_CONFIGURED")
            order_id = valid_id(id)
            raw = await request.body()
            if len(raw) > 8192:
                raise OperatorError(413, "BODY_TOO_LARGE")
            try:
                body = AdminOrderEmail.model_validate_json(raw)
            except ValidationError:
                raise OperatorError(400, "INVALID_EMAIL_REQUEST") from None
            return await order_service.email(
                order_id, body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.patch("/products/{product_id}")
    async def patch(product_id: str, request: Request):
        async def action():
            product_id_int = valid_id(product_id)
            if os.getenv("OPERATOR_WRITES_ENABLED") != "true":
                raise OperatorError(403, "WRITES_DISABLED")
            raw = b""
            async for chunk in request.stream():
                raw += chunk
                if len(raw) > 8192:
                    raise OperatorError(413, "BODY_TOO_LARGE")
            try:
                body = Rename.model_validate_json(raw)
                if any(ord(c) < 32 or c in "<>" for c in body.name):
                    raise ValueError()
            except (ValidationError, ValueError):
                raise OperatorError(400, "INVALID_PATCH") from None
            return await service.patch(product_id_int, body)
        return await dispatch(request, action)

    @router.get("/aw26/products")
    async def aw26_products(request: Request):
        async def action():
            products = await aw26_service.woo.get_aw26_catalog(
                sorted(AW26_ACTIVE_WOO_PRODUCT_IDS))
            return 200, {"products": products}
        return await dispatch(request, action)

    @router.get("/aw26/products/{product_id}")
    async def aw26_product(product_id: str, request: Request):
        async def action():
            return 200, await aw26_service.woo.get_aw26(valid_aw26_product(product_id))
        return await dispatch(request, action)

    @router.get("/aw26/categories")
    async def aw26_categories(request: Request):
        async def action():
            return 200, {"categories": await aw26_service.categories()}
        return await dispatch(request, action)

    @router.post("/aw26/categories/bootstrap")
    async def aw26_category_bootstrap(request: Request):
        async def action():
            if os.getenv("AW26_PRODUCT_WRITE_ENABLED") != "true":
                raise OperatorError(403, "AW26_PRODUCT_WRITES_DISABLED")
            if os.getenv("AW26_PUBLISH_ENABLED") == "true":
                raise OperatorError(503, "AW26_PUBLISH_CONFIGURATION_UNSAFE")
            return 200, {"categories": await aw26_service.ensure_categories()}
        return await dispatch(request, action)

    @router.patch("/aw26/products/{product_id}")
    async def patch_aw26_product(product_id: str, request: Request):
        async def action():
            product_id_int = valid_aw26_product(product_id)
            if product_id_int not in AW26_MERCHANDISING_WRITE_PRODUCT_IDS:
                raise OperatorError(403, "AW26_MERCHANDISING_WRITE_NOT_ALLOWED")
            if os.getenv("AW26_PRODUCT_WRITE_ENABLED") != "true":
                raise OperatorError(403, "AW26_PRODUCT_WRITES_DISABLED")
            if os.getenv("AW26_PUBLISH_ENABLED") == "true":
                raise OperatorError(503, "AW26_PUBLISH_CONFIGURATION_UNSAFE")
            raw = await request.body()
            if len(raw) > 65536:
                raise OperatorError(413, "BODY_TOO_LARGE")
            try:
                body = Aw26ProductPatch.model_validate_json(raw)
                editable = [*Aw26ProductService.EDITABLE_FIELDS, "retail_price"]
                if not any(getattr(body, field) is not None for field in editable):
                    raise ValueError()
                if body.categories is not None and (
                        len(set(body.categories)) != len(body.categories)
                        or any(category_id < 1 for category_id in body.categories)):
                    raise ValueError()
                if body.name is not None and any(ord(char) < 32 or char in "<>" for char in body.name):
                    raise ValueError()
                for value in (body.description, body.short_description):
                    lowered = (value or "").lower()
                    if "\x00" in lowered or "<script" in lowered or "javascript:" in lowered:
                        raise ValueError()
            except (ValidationError, ValueError):
                raise OperatorError(400, "INVALID_AW26_PATCH") from None
            return await aw26_service.patch(product_id_int, body)
        return await dispatch(request, action)

    @router.patch("/aw26/products/{product_id}/hard-hide")
    async def hard_hide_aw26_product(product_id: str, request: Request):
        async def action():
            product_id_int = valid_aw26_product(product_id)
            if os.getenv("AW26_PRODUCT_WRITE_ENABLED") != "true":
                raise OperatorError(403, "AW26_PRODUCT_WRITES_DISABLED")
            if os.getenv("AW26_PUBLISH_ENABLED") == "true":
                raise OperatorError(503, "AW26_PUBLISH_CONFIGURATION_UNSAFE")
            raw = await request.body()
            if len(raw) > 8192:
                raise OperatorError(413, "BODY_TOO_LARGE")
            try:
                body = Aw26HardHide.model_validate_json(raw)
            except ValidationError:
                raise OperatorError(400, "INVALID_AW26_HARD_HIDE") from None
            return await aw26_service.hard_hide(product_id_int, body)
        return await dispatch(request, action)

    @router.get("/audit")
    async def audit(request: Request):
        async def action():
            page, size = pagination(request)
            events = []
            if audit_events is not None:
                events = await audit_events.store.list(page, size)
            return 200, {"operations": await store.audit(page, size),
                         "events": events, "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.get("/affiliates")
    async def affiliates(request: Request):
        async def action():
            if affiliate_store is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            page, size = pagination(request)
            status, coupon, search = affiliate_filters(request)
            return 200, {"items": await affiliate_store.list_affiliates(
                             page, size, status=status, coupon_code=coupon, search=search),
                         "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.post("/affiliate-applications")
    async def submit_affiliate_application(request: Request):
        async def action():
            if os.getenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED") != "true":
                raise OperatorError(403, "AFFILIATE_APPLICATION_SUBMISSIONS_DISABLED")
            if application_service is None:
                raise OperatorError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
            raw, body = await application_body(request, AffiliateApplicationSubmit)
            timestamp = request.headers.get("x-lock-city-application-timestamp", "")
            fingerprint = request.headers.get("x-lock-city-client-fingerprint", "")
            signature = request.headers.get("x-lock-city-application-signature", "")
            idempotency_key = request.headers.get("idempotency-key", "")
            verify_public_signature(raw, timestamp, fingerprint, signature)
            return await application_service.submit(body, fingerprint, idempotency_key)
        try:
            status_code, result = await action()
        except AuditEventError as exc:
            status_code, result = exc.status, {"error": exc.code}
        except OperatorError as exc:
            status_code, result = exc.status, {"error": exc.code}
        except Exception:
            status_code, result = 503, {"error": "AFFILIATE_APPLICATIONS_UNAVAILABLE"}
        return JSONResponse(result, status_code=status_code,
                            headers={"Cache-Control": "no-store"})

    @router.get("/affiliate-applications/public-status")
    async def affiliate_application_public_status():
        """Expose only the effective submission gate needed by the public UI."""
        enabled = (os.getenv("AFFILIATE_APPLICATION_SUBMIT_ENABLED") == "true"
                   and application_service is not None)
        return JSONResponse(
            {"submissions_enabled": enabled},
            headers={"Cache-Control": "no-store"})

    @router.get("/affiliate-applications")
    async def list_affiliate_applications(request: Request):
        async def action():
            if application_store is None:
                raise OperatorError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
            page, size = pagination(request)
            status_value, search = application_filters(request)
            return 200, {"items": await application_store.list(
                page, size, status_value, search), "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.get("/affiliate-applications/{application_id}")
    async def get_affiliate_application(application_id: str, request: Request):
        async def action():
            if application_store is None:
                raise OperatorError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
            parsed = valid_uuid(application_id, "INVALID_APPLICATION_ID")
            result = await application_store.get(parsed)
            if result is None:
                raise OperatorError(404, "APPLICATION_NOT_FOUND")
            return 200, result
        return await dispatch(request, action)

    @router.get("/affiliate-applications/{application_id}/audit")
    async def affiliate_application_audit(application_id: str, request: Request):
        async def action():
            if application_store is None or audit_events is None:
                raise OperatorError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
            parsed = valid_uuid(application_id, "INVALID_APPLICATION_ID")
            if await application_store.get(parsed) is None:
                raise OperatorError(404, "APPLICATION_NOT_FOUND")
            page, size = pagination(request)
            items = await audit_events.store.list_for_entities([
                "affiliate_application.submit", "affiliate_application.update",
                "affiliate_application.approve"], [parsed], page, size)
            return 200, {"items": items, "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.patch("/affiliate-applications/{application_id}")
    async def patch_affiliate_application(application_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if application_service is None:
                raise OperatorError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
            parsed = valid_uuid(application_id, "INVALID_APPLICATION_ID")
            _, body = await application_body(request, AffiliateApplicationPatch)
            return await application_service.patch(
                parsed, body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.post("/affiliate-applications/{application_id}/approve")
    async def approve_affiliate_application(application_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if application_service is None:
                raise OperatorError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
            parsed = valid_uuid(application_id, "INVALID_APPLICATION_ID")
            _, body = await application_body(request, AffiliateApplicationApprove)
            return await application_service.approve(
                parsed, body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.get("/referrals/{slug}")
    async def referral(slug: str, request: Request):
        async def action():
            if affiliate_store is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            if not re.fullmatch(r"[a-z0-9]+(?:-[a-z0-9]+)*", slug) \
                    or not 2 <= len(slug) <= 80:
                raise OperatorError(404, "REFERRAL_NOT_FOUND")
            result = await affiliate_store.get_active_affiliate_by_slug(slug)
            if result is None:
                raise OperatorError(404, "REFERRAL_NOT_FOUND")
            return 200, result
        return await dispatch(request, action)

    @router.get("/affiliates/{affiliate_id}")
    async def affiliate(affiliate_id: str, request: Request):
        async def action():
            if affiliate_store is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            result = await affiliate_store.get_affiliate(parsed)
            if result is None:
                raise OperatorError(404, "AFFILIATE_NOT_FOUND")
            return 200, result
        return await dispatch(request, action)

    @router.post("/affiliates")
    async def create_affiliate(request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            body = await affiliate_body(request, AffiliateCreate)
            return await affiliate_service.create(
                body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.patch("/affiliates/{affiliate_id}")
    async def patch_affiliate(affiliate_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            body = await affiliate_body(request, AffiliatePatch)
            return await affiliate_service.patch(
                parsed, body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.get("/affiliates/{affiliate_id}/commissions")
    async def affiliate_commissions(affiliate_id: str, request: Request):
        async def action():
            if affiliate_store is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            if await affiliate_store.get_affiliate(parsed) is None:
                raise OperatorError(404, "AFFILIATE_NOT_FOUND")
            page, size = pagination(request)
            status = commission_filter(request)
            return 200, {"items": await affiliate_store.list_commissions(
                             parsed, page, size, status),
                         "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.get("/affiliates/{affiliate_id}/summary")
    async def affiliate_summary(affiliate_id: str, request: Request):
        async def action():
            if affiliate_store is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            affiliate_row = await affiliate_store.get_affiliate(parsed)
            if affiliate_row is None:
                raise OperatorError(404, "AFFILIATE_NOT_FOUND")
            return 200, {"affiliate_id": parsed,
                         "currency": "USD", **await affiliate_store.summary(parsed)}
        return await dispatch(request, action)

    @router.post("/affiliates/{affiliate_id}/commissions/sync")
    async def sync_affiliate_commissions(affiliate_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            body = await affiliate_body(request, CommissionSync)
            return await affiliate_service.sync_order(
                parsed, body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.post("/affiliates/{affiliate_id}/withdrawals")
    async def create_affiliate_withdrawal(affiliate_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            body = await affiliate_body(request, WithdrawalCreate)
            return await affiliate_service.withdrawal(
                parsed, body, getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.get("/affiliates/{affiliate_id}/withdrawals")
    async def affiliate_withdrawals(affiliate_id: str, request: Request):
        async def action():
            if affiliate_store is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            if await affiliate_store.get_affiliate(parsed) is None:
                raise OperatorError(404, "AFFILIATE_NOT_FOUND")
            page, size = pagination(request)
            return 200, {"items": await affiliate_store.list_withdrawals(parsed, page, size),
                         "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.get("/affiliates/{affiliate_id}/audit")
    async def affiliate_audit(affiliate_id: str, request: Request):
        async def action():
            if affiliate_store is None or audit_events is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(affiliate_id, "INVALID_AFFILIATE_ID")
            if await affiliate_store.get_affiliate(parsed) is None:
                raise OperatorError(404, "AFFILIATE_NOT_FOUND")
            page, size = pagination(request)
            entity_ids = await affiliate_store.affiliate_audit_entity_ids(parsed)
            actions = [
                "affiliate.create", "affiliate.update", "commission.sync",
                "commission.available", "commission.reverse", "withdrawal.create",
                "withdrawal.approve", "withdrawal.paid", "withdrawal.cancelled",
            ]
            items = await audit_events.store.list_for_entities(
                actions, entity_ids, page, size)
            return 200, {"items": items, "page": page, "per_page": size}
        return await dispatch(request, action)

    @router.post("/commissions/{commission_id}/approve")
    async def approve_commission(commission_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(commission_id, "INVALID_COMMISSION_ID")
            body = await affiliate_body(request, CommissionMutation)
            return await affiliate_service.transition(
                parsed, "available", body,
                getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.post("/commissions/{commission_id}/reverse")
    async def reverse_commission(commission_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(commission_id, "INVALID_COMMISSION_ID")
            body = await affiliate_body(request, CommissionMutation)
            return await affiliate_service.transition(
                parsed, "reversed", body,
                getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.post("/withdrawals/{withdrawal_id}/approve")
    async def approve_withdrawal(withdrawal_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(withdrawal_id, "INVALID_WITHDRAWAL_ID")
            body = await affiliate_body(request, WithdrawalMutation)
            return await affiliate_service.transition_withdrawal(
                parsed, "approved", body,
                getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.post("/withdrawals/{withdrawal_id}/paid")
    async def mark_withdrawal_paid(withdrawal_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(withdrawal_id, "INVALID_WITHDRAWAL_ID")
            body = await affiliate_body(request, WithdrawalMutation)
            if not body.reference:
                raise OperatorError(400, "PAYMENT_REFERENCE_REQUIRED")
            return await affiliate_service.transition_withdrawal(
                parsed, "paid", body,
                getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.post("/withdrawals/{withdrawal_id}/cancel")
    async def cancel_withdrawal(withdrawal_id: str, request: Request):
        async def action():
            affiliate_writes_enabled()
            if affiliate_service is None:
                raise OperatorError(503, "AFFILIATES_NOT_CONFIGURED")
            parsed = valid_uuid(withdrawal_id, "INVALID_WITHDRAWAL_ID")
            body = await affiliate_body(request, CommissionMutation)
            return await affiliate_service.transition_withdrawal(
                parsed, "cancelled", body,
                getattr(request.state, "operator_actor", "unknown"))
        return await dispatch(request, action)

    @router.get("/printful/status")
    async def printful_status(request: Request):
        async def action():
            capabilities = {}
            errors = {}
            for name, call in (
                    ("productTemplatesRead", lambda: printful_client.templates(1, 0)),
                    ("syncProductsRead", lambda: printful_client.sync_products(1, 0))):
                try:
                    await call()
                    capabilities[name] = True
                except OperatorError as exc:
                    if exc.code == "PRINTFUL_NOT_CONFIGURED":
                        raise
                    capabilities[name] = False
                    errors[name] = exc.code
            result = {"ok": all(capabilities.values()), **capabilities}
            if errors:
                result["errors"] = errors
            return 200, result
        return await dispatch(request, action)

    @router.get("/printful/scopes")
    async def printful_scopes(request: Request):
        async def action():
            return 200, await printful_client.scopes()
        return await dispatch(request, action)

    @router.get("/printful/templates")
    async def printful_templates(request: Request):
        async def action():
            return 200, await printful_client.templates(*printful_pagination(request))
        return await dispatch(request, action)

    @router.get("/printful/orders")
    async def printful_orders(request: Request):
        async def action():
            return 200, await printful_client.orders(*printful_order_filters(request))
        return await dispatch(request, action)

    @router.get("/printful/orders/{id}")
    async def printful_order(id: str, request: Request):
        async def action():
            if not (id.isascii() and (
                    id.isdecimal() or (
                        id.startswith("@")
                        and re.fullmatch(r"@[A-Za-z0-9_-]{1,100}", id)))):
                raise OperatorError(400, "INVALID_PRINTFUL_ORDER_ID")
            return 200, await printful_client.order(id)
        return await dispatch(request, action)

    @router.get("/printful/templates/{template_id}")
    async def printful_template(template_id: str, request: Request):
        async def action():
            return 200, await printful_client.template(valid_id(template_id))
        return await dispatch(request, action)

    @router.get("/printful/templates/{template_id}/mockup-styles")
    async def printful_mockup_styles(template_id: str, request: Request):
        async def action():
            return 200, await printful_client.mockup_styles(valid_id(template_id))
        return await dispatch(request, action)

    @router.post("/printful/templates/{template_id}/mockup-tasks/dry-run")
    async def dry_run_printful_mockup_task(template_id: str, request: Request):
        async def action():
            raw = await request.body()
            if len(raw) > 2048:
                raise OperatorError(413, "BODY_TOO_LARGE")
            variant_ids = style_ids = None
            if raw:
                try:
                    body = json.loads(raw)
                    if not isinstance(body, dict) or set(body) != {"variantIds", "styleIds"}:
                        raise ValueError()
                    variant_ids, style_ids = body["variantIds"], body["styleIds"]
                    if (not isinstance(variant_ids, list) or not isinstance(style_ids, list)
                            or not 1 <= len(variant_ids) <= 20 or not 1 <= len(style_ids) <= 50
                            or any(not isinstance(item, int) or isinstance(item, bool) or item < 1
                                   for item in variant_ids + style_ids)
                            or len(set(variant_ids)) != len(variant_ids)
                            or len(set(style_ids)) != len(style_ids)):
                        raise ValueError()
                except (ValueError, TypeError, json.JSONDecodeError):
                    raise OperatorError(400, "INVALID_MOCKUP_SELECTION") from None
            plan = await printful_client.mockup_plan(
                valid_aw26_template(template_id), variant_ids, style_ids)
            plan["planId"] = await store.create_mockup_plan(plan)
            return 200, plan
        return await dispatch(request, action)

    @router.post("/printful/templates/{template_id}/mockup-tasks")
    async def create_printful_mockup_task(template_id: str, request: Request):
        async def action():
            if os.getenv("PRINTFUL_MOCKUP_GENERATION_ENABLED") != "true":
                raise OperatorError(403, "MOCKUP_GENERATION_DISABLED")
            template_id_int = valid_aw26_template(template_id)
            raw = await request.body()
            if len(raw) > 2048:
                raise OperatorError(413, "BODY_TOO_LARGE")
            try:
                body = json.loads(raw)
                if not isinstance(body, dict) or set(body) != {"planId"}:
                    raise ValueError()
                plan_id = valid_plan_id(body["planId"])
            except (ValueError, TypeError):
                raise OperatorError(400, "INVALID_MOCKUP_REQUEST") from None
            plan = await store.claim_mockup_plan(plan_id, template_id_int)
            if plan is None:
                raise OperatorError(409, "MOCKUP_PLAN_NOT_AVAILABLE")
            batches = plan_mockup_batches(plan["variants"], plan["styles"])
            if not batches:
                raise OperatorError(409, "MOCKUP_PLAN_NOT_AVAILABLE")
            try:
                task_ids = []
                for batch in batches:
                    result = await printful_client.create_mockup_task(
                        template_id_int, batch["variantIds"], batch["styleIds"])
                    task_ids.extend(result["taskIds"])
                await store.complete_mockup_plan(plan_id, template_id_int, task_ids)
            except Exception:
                await store.fail_mockup_plan(plan_id, template_id_int)
                raise
            return 200, {
                "templateId": template_id_int,
                "planId": plan_id,
                "taskKeys": task_ids,
                "status": "pending",
                "requestedVariants": plan["variants"],
                "requestedStyles": plan["styles"],
            }
        return await dispatch(request, action)

    @router.get("/printful/mockup-tasks/{task_id}")
    async def printful_mockup_task(task_id: str, request: Request):
        async def action():
            task_id_int = valid_id(task_id)
            context = await store.mockup_task_context(task_id_int)
            if context is None:
                raise OperatorError(404, "MOCKUP_TASK_NOT_FOUND")
            raw_result = await printful_client.mockup_task(task_id_int)
            capabilities = await printful_client.mockup_styles(context["template_id"])
            result = normalize_mockup_task_result(
                raw_result, task_id_int, context, capabilities["styles"])
            await store.record_mockup_task_status(context, task_id_int, result["status"])
            return 200, {
                **result,
                "planId": context["plan_id"],
                "templateId": context["template_id"],
                "product": context["product"],
                "requestedVariants": context["variants"],
                "requestedStyles": context["styles"],
                "editorialRecommendation": AW26_EDITORIAL_RECOMMENDATIONS.get(
                    context["template_id"]),
            }
        return await dispatch(request, action)

    @router.get("/printful/sync-products")
    async def printful_sync_products(request: Request):
        async def action():
            return 200, await printful_client.sync_products(*printful_pagination(request))
        return await dispatch(request, action)

    @router.get("/printful/sync-products/{sync_product_id}")
    async def printful_sync_product(sync_product_id: str, request: Request):
        async def action():
            return 200, await printful_client.sync_product(valid_id(sync_product_id))
        return await dispatch(request, action)

    @router.get("/printful/catalog-variants/{catalog_variant_id}/prices")
    async def printful_catalog_variant_prices(catalog_variant_id: str, request: Request):
        async def action():
            return 200, await printful_client.catalog_variant_prices(
                valid_id(catalog_variant_id))
        return await dispatch(request, action)

    @router.get("/printful/catalog-products/{catalog_product_id}/prices")
    async def printful_catalog_product_prices(catalog_product_id: str, request: Request):
        async def action():
            return 200, await printful_client.catalog_product_prices(
                valid_id(catalog_product_id))
        return await dispatch(request, action)

    return router
