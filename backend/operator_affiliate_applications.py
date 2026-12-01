"""V04 affiliate applications, isolated from public database access."""
from __future__ import annotations

import asyncio
import hashlib
import hmac
import os
import re
import time
import uuid
from decimal import Decimal
from typing import Any, Literal
from urllib.parse import urlsplit

import asyncpg
from pydantic import (BaseModel, ConfigDict, Field, StrictBool,
                      StrictInt, StrictStr, field_validator, model_validator)

from operator_audit import AuditEventError, AuditEvents
from operator_affiliates import RATE


COUNTRY_RE = re.compile(r"^[A-Z]{2}$")
SLUG_RE = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")
FINGERPRINT_RE = re.compile(r"^[a-f0-9]{64}$")
EMAIL_RE = re.compile(r"^[^@\s]{1,64}@[^@\s]{1,189}\.[^@\s]{2,63}$")
PRIVACY_VERSION = "2026-12-01"
APPLICATION_STATUSES = frozenset({"pending", "under_review", "approved", "rejected"})


def normalized_url(value: str | None, *, hosts: tuple[str, ...] = ()) -> str | None:
    if value is None:
        return None
    try:
        parsed = urlsplit(value.strip())
    except ValueError:
        raise ValueError("invalid URL") from None
    host = (parsed.hostname or "").lower()
    if (parsed.scheme != "https" or not host or parsed.username or parsed.password
            or parsed.fragment or (hosts and not any(
                host == allowed or host.endswith("." + allowed) for allowed in hosts))):
        raise ValueError("invalid URL")
    return parsed.geturl()


class AffiliateApplicationSubmit(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    full_name: StrictStr = Field(min_length=2, max_length=160)
    email: StrictStr = Field(min_length=3, max_length=254)
    country: StrictStr = Field(pattern=r"^[A-Za-z]{2}$")
    instagram_url: StrictStr | None = Field(default=None, max_length=500)
    tiktok_url: StrictStr | None = Field(default=None, max_length=500)
    website_url: StrictStr | None = Field(default=None, max_length=500)
    audience_size: StrictInt | None = Field(default=None, ge=0, le=2_000_000_000)
    about: StrictStr | None = Field(default=None, max_length=2000)
    motivation: StrictStr = Field(min_length=20, max_length=3000)
    privacy_accepted: StrictBool
    privacy_version: StrictStr = Field(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$")
    company: StrictStr = Field(default="", max_length=0)

    @field_validator("email", mode="after")
    @classmethod
    def normalize_email(cls, value):
        normalized = value.lower()
        if not EMAIL_RE.fullmatch(normalized):
            raise ValueError("invalid email")
        return normalized

    @field_validator("country", mode="after")
    @classmethod
    def normalize_country(cls, value):
        return value.upper()

    @field_validator("instagram_url", mode="after")
    @classmethod
    def instagram(cls, value):
        return normalized_url(value, hosts=("instagram.com",))

    @field_validator("tiktok_url", mode="after")
    @classmethod
    def tiktok(cls, value):
        return normalized_url(value, hosts=("tiktok.com",))

    @field_validator("website_url", mode="after")
    @classmethod
    def website(cls, value):
        return normalized_url(value)

    @model_validator(mode="after")
    def validate_application(self):
        if not self.privacy_accepted or self.privacy_version != PRIVACY_VERSION:
            raise ValueError("privacy consent is required")
        if not any((self.instagram_url, self.tiktok_url, self.website_url)):
            raise ValueError("at least one promotion channel is required")
        return self


class AffiliateApplicationPatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    status: Literal["under_review", "rejected"] | None = None
    internal_notes: StrictStr | None = Field(default=None, max_length=4000)
    reason: StrictStr = Field(min_length=3, max_length=500)
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")

    @model_validator(mode="after")
    def has_change(self):
        if not self.model_fields_set.intersection({"status", "internal_notes"}):
            raise ValueError("at least one editable field is required")
        return self


class AffiliateApplicationApprove(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    display_name: StrictStr = Field(min_length=1, max_length=200)
    referral_slug: StrictStr = Field(
        pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", min_length=2, max_length=80)
    coupon_code: StrictStr | None = Field(
        default=None, pattern=r"^[A-Za-z0-9_-]{2,100}$")
    commission_rate: Decimal = Field(default=Decimal("0.05"), ge=0, le=1)
    reason: StrictStr = Field(min_length=3, max_length=500)
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")

    @field_validator("referral_slug", mode="after")
    @classmethod
    def normalize_slug(cls, value):
        return value.lower()


class PostgresAffiliateApplicationStore:
    def __init__(self, database_url: str | None):
        self.database_url = database_url or ""
        self._pool = None
        self._pool_lock = asyncio.Lock()

    async def _get_pool(self):
        if not self.database_url:
            raise AuditEventError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
        if self._pool is None:
            async with self._pool_lock:
                if self._pool is None:
                    try:
                        self._pool = await asyncpg.create_pool(
                            dsn=self.database_url, min_size=1, max_size=5,
                            command_timeout=20, statement_cache_size=0)
                    except Exception:
                        raise AuditEventError(
                            503, "AFFILIATE_APPLICATIONS_UNAVAILABLE") from None
        return self._pool

    @staticmethod
    def _record(row):
        if row is None:
            return None
        result = dict(row)
        for key, value in tuple(result.items()):
            if isinstance(value, (uuid.UUID, Decimal)):
                result[key] = str(value)
            elif key.endswith("_at") and value is not None:
                result[key] = value.isoformat()
        return result

    async def consume_rate_limit(self, fingerprint_hash: str, limit: int = 5) -> bool:
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """INSERT INTO public.affiliate_application_rate_limits
                      (fingerprint_hash, window_start, attempts)
               VALUES ($1, date_trunc('hour', now()), 1)
               ON CONFLICT (fingerprint_hash, window_start)
               DO UPDATE SET attempts = affiliate_application_rate_limits.attempts + 1
               RETURNING attempts""", fingerprint_hash)
        return int(row["attempts"]) <= limit

    async def create(self, values: dict[str, Any]):
        pool = await self._get_pool()
        try:
            row = await pool.fetchrow(
                """INSERT INTO public.affiliate_applications
                       (full_name, email, email_normalized, country,
                        instagram_url, tiktok_url, website_url, audience_size,
                        about, motivation, privacy_accepted, privacy_version)
                   VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,true,$11)
                   RETURNING application_id, status, created_at""",
                values["full_name"], values["email"], values["email"],
                values["country"], values.get("instagram_url"),
                values.get("tiktok_url"), values.get("website_url"),
                values.get("audience_size"), values.get("about"),
                values["motivation"], values["privacy_version"])
        except asyncpg.UniqueViolationError:
            raise AuditEventError(409, "APPLICATION_ALREADY_EXISTS") from None
        return self._record(row)

    async def list(self, page: int, size: int, status: str | None, search: str | None):
        pool = await self._get_pool()
        rows = await pool.fetch(
            """SELECT application_id, full_name, email, country, status,
                      affiliate_id, reviewed_at, created_at, updated_at
               FROM public.affiliate_applications
               WHERE ($1::text IS NULL OR status=$1)
                 AND ($2::text IS NULL OR full_name ILIKE '%'||$2||'%'
                      OR email_normalized ILIKE '%'||lower($2)||'%')
               ORDER BY created_at DESC LIMIT $3 OFFSET $4""",
            status, search, size, (page - 1) * size)
        return [self._record(row) for row in rows]

    async def get(self, application_id: str):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            "SELECT * FROM public.affiliate_applications WHERE application_id=$1",
            uuid.UUID(application_id))
        return self._record(row)

    async def patch(self, application_id: str, changes: dict[str, Any], actor: str):
        fields, values = [], []
        for key in ("status", "internal_notes"):
            if key in changes:
                values.append(changes[key])
                fields.append(f"{key}=${len(values)}")
        values.extend([actor, uuid.UUID(application_id)])
        fields.extend([f"reviewed_by=${len(values)-1}", "reviewed_at=now()", "updated_at=now()"])
        pool = await self._get_pool()
        row = await pool.fetchrow(
            f"""UPDATE public.affiliate_applications SET {', '.join(fields)}
                WHERE application_id=${len(values)} AND status <> 'approved'
                RETURNING *""", *values)
        return self._record(row)

    async def approve(self, application_id: str, values: dict[str, Any], actor: str):
        pool = await self._get_pool()
        async with pool.acquire() as connection:
            async with connection.transaction():
                application = await connection.fetchrow(
                    "SELECT * FROM public.affiliate_applications WHERE application_id=$1 FOR UPDATE",
                    uuid.UUID(application_id))
                if application is None:
                    raise AuditEventError(404, "APPLICATION_NOT_FOUND")
                if application["status"] == "approved":
                    raise AuditEventError(409, "APPLICATION_ALREADY_APPROVED")
                try:
                    affiliate = await connection.fetchrow(
                        """INSERT INTO public.affiliates
                               (display_name, coupon_code, referral_slug, commission_rate, status)
                           VALUES ($1,$2,$3,$4,'active')
                           RETURNING affiliate_id, display_name, coupon_code, referral_slug,
                                     commission_rate, status, created_at, updated_at""",
                        values["display_name"], values.get("coupon_code"),
                        values["referral_slug"], values["commission_rate"])
                except asyncpg.UniqueViolationError:
                    raise AuditEventError(409, "AFFILIATE_ALREADY_EXISTS") from None
                updated = await connection.fetchrow(
                    """UPDATE public.affiliate_applications
                       SET status='approved', affiliate_id=$1, reviewed_by=$2,
                           reviewed_at=now(), updated_at=now()
                       WHERE application_id=$3 RETURNING *""",
                    affiliate["affiliate_id"], actor, uuid.UUID(application_id))
                return self._record(updated), self._record(affiliate)

    async def close(self):
        if self._pool is not None:
            await self._pool.close()
            self._pool = None


class AffiliateApplicationService:
    def __init__(self, store: Any, affiliate_service: Any, audit: AuditEvents):
        self.store, self.affiliate_service, self.audit = store, affiliate_service, audit

    async def submit(self, body: AffiliateApplicationSubmit, fingerprint: str,
                     idempotency_key: str):
        if not FINGERPRINT_RE.fullmatch(fingerprint):
            raise AuditEventError(400, "INVALID_CLIENT_FINGERPRINT")
        if not await self.store.consume_rate_limit(fingerprint):
            raise AuditEventError(429, "APPLICATION_RATE_LIMITED")
        public = body.model_dump(exclude={"company"}, mode="json")
        fingerprint_payload = {**public, "email": hashlib.sha256(
            body.email.encode("utf-8")).hexdigest()}
        fingerprint_payload.pop("full_name")
        fingerprint_payload.pop("about", None)
        fingerprint_payload.pop("motivation")
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=idempotency_key, fingerprint_payload=fingerprint_payload,
            actor_id="public_affiliate_application", action="affiliate_application.submit",
            entity_type="affiliate_application", entity_id=None,
            reason="public affiliate application")
        if existing is not None:
            return self.audit.replay(existing)
        try:
            application = await self.store.create(public)
            result = {"operation_id": operation_id,
                      "application_id": application["application_id"],
                      "status": "pending", "verified": True, "replayed": False}
            await self.audit.mark(
                key, "verified", entity_id=application["application_id"],
                after={"status": "pending"}, result=result, http_status=201)
            return 201, result
        except AuditEventError as exc:
            await self.audit.mark(key, "failed", result={"error": exc.code},
                                  http_status=exc.status, error_code=exc.code)
            raise
        except Exception:
            result = {"error": "OPERATION_UNCERTAIN", "operation_id": operation_id,
                      "verified": False}
            await self.audit.mark(key, "uncertain", result=result, http_status=503,
                                  error_code="OPERATION_UNCERTAIN")
            raise AuditEventError(503, "OPERATION_UNCERTAIN", result) from None

    async def patch(self, application_id: str, body: AffiliateApplicationPatch, actor: str):
        before = await self.store.get(application_id)
        if before is None:
            raise AuditEventError(404, "APPLICATION_NOT_FOUND")
        payload = {"application_id": application_id, **body.model_dump(mode="json")}
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor, action="affiliate_application.update",
            entity_type="affiliate_application", entity_id=application_id, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            changes = body.model_dump(
                exclude={"reason", "idempotency_key"}, exclude_unset=True)
            after = await self.store.patch(application_id, changes, actor)
            if after is None:
                raise AuditEventError(409, "INVALID_APPLICATION_TRANSITION")
            application_result = {name: after.get(name) for name in (
                "application_id", "status", "affiliate_id", "reviewed_at")}
            result = {"operation_id": operation_id, "application": application_result,
                      "verified": True, "replayed": False}
            await self.audit.mark(key, "verified", before={"status": before["status"]},
                                  after={"status": after["status"]}, result=result,
                                  http_status=200)
            return 200, result
        except AuditEventError as exc:
            await self.audit.mark(key, "failed", result={"error": exc.code},
                                  http_status=exc.status, error_code=exc.code)
            raise
        except Exception:
            result = {"error": "OPERATION_UNCERTAIN", "operation_id": operation_id,
                      "verified": False}
            await self.audit.mark(key, "uncertain", result=result, http_status=503,
                                  error_code="OPERATION_UNCERTAIN")
            raise AuditEventError(503, "OPERATION_UNCERTAIN", result) from None

    async def approve(self, application_id: str, body: AffiliateApplicationApprove, actor: str):
        before = await self.store.get(application_id)
        if before is None:
            raise AuditEventError(404, "APPLICATION_NOT_FOUND")
        payload = {"application_id": application_id, **body.model_dump(mode="json")}
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor, action="affiliate_application.approve",
            entity_type="affiliate_application", entity_id=application_id, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            coupon = None
            if body.coupon_code:
                coupon = await self.affiliate_service._valid_coupon(body.coupon_code)
            application, affiliate = await self.store.approve(application_id, {
                "display_name": body.display_name,
                "referral_slug": body.referral_slug,
                "coupon_code": coupon["code"] if coupon else None,
                "commission_rate": body.commission_rate.quantize(RATE)}, actor)
            application_result = {key: application.get(key) for key in (
                "application_id", "status", "affiliate_id", "reviewed_at")}
            affiliate_result = {key: affiliate.get(key) for key in (
                "affiliate_id", "status", "referral_slug", "coupon_code",
                "commission_rate")}
            result = {"operation_id": operation_id, "application": application_result,
                      "affiliate": affiliate_result, "verified": True, "replayed": False}
            await self.audit.mark(
                key, "verified", entity_id=application_id,
                before={"status": before["status"]},
                after={"status": "approved", "affiliate_id": affiliate["affiliate_id"]},
                result=result, http_status=201)
            return 201, result
        except AuditEventError as exc:
            await self.audit.mark(key, "failed", result={"error": exc.code},
                                  http_status=exc.status, error_code=exc.code)
            raise
        except Exception:
            result = {"error": "OPERATION_UNCERTAIN", "operation_id": operation_id,
                      "verified": False}
            await self.audit.mark(key, "uncertain", result=result, http_status=503,
                                  error_code="OPERATION_UNCERTAIN")
            raise AuditEventError(503, "OPERATION_UNCERTAIN", result) from None


def verify_public_signature(raw: bytes, timestamp: str, fingerprint: str, signature: str):
    secret = os.getenv("AFFILIATE_APPLICATION_PROXY_SECRET", "")
    if len(secret) < 32:
        raise AuditEventError(503, "AFFILIATE_APPLICATIONS_NOT_CONFIGURED")
    try:
        sent_at = int(timestamp)
    except (TypeError, ValueError):
        raise AuditEventError(401, "INVALID_APPLICATION_SIGNATURE") from None
    if abs(int(time.time()) - sent_at) > 300 or not FINGERPRINT_RE.fullmatch(fingerprint):
        raise AuditEventError(401, "INVALID_APPLICATION_SIGNATURE")
    body_hash = hashlib.sha256(raw).hexdigest()
    expected = hmac.new(
        secret.encode("utf-8"), f"{timestamp}.{body_hash}.{fingerprint}".encode("utf-8"),
        hashlib.sha256).hexdigest()
    if not hmac.compare_digest(expected, signature):
        raise AuditEventError(401, "INVALID_APPLICATION_SIGNATURE")
