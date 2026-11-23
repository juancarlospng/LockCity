"""Affiliate V02 services. WooCommerce remains the commercial source of truth."""
from __future__ import annotations

import asyncio
import os
import uuid
from datetime import datetime, timezone
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Literal

import asyncpg
from pydantic import (BaseModel, ConfigDict, Field, StrictInt, StrictStr,
                      field_validator, model_validator)

from operator_audit import AuditEventError, AuditEvents


MONEY = Decimal("0.01")
RATE = Decimal("0.000001")


def money(value: Any) -> Decimal:
    try:
        parsed = Decimal(str(value)).quantize(MONEY, rounding=ROUND_HALF_UP)
    except (InvalidOperation, ValueError):
        raise AuditEventError(502, "INVALID_WOOCOMMERCE_RESPONSE") from None
    if not parsed.is_finite() or parsed < 0:
        raise AuditEventError(502, "INVALID_WOOCOMMERCE_RESPONSE")
    return parsed


def money_text(value: Decimal) -> str:
    return format(value.quantize(MONEY, rounding=ROUND_HALF_UP), "f")


class AffiliateCreate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    display_name: StrictStr = Field(min_length=1, max_length=200)
    coupon_code: StrictStr | None = Field(
        default=None, pattern=r"^[A-Za-z0-9_-]{2,100}$")
    referral_slug: StrictStr | None = Field(
        default=None, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", min_length=2, max_length=80)
    commission_rate: Decimal = Field(default=Decimal("0.05"), ge=0, le=1)
    status: Literal["pending", "active"] = "pending"
    reason: StrictStr = Field(min_length=3, max_length=500)
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")

    @field_validator("referral_slug", mode="before")
    @classmethod
    def normalize_referral_slug(cls, value):
        return value.strip().lower() if isinstance(value, str) else value

    @model_validator(mode="after")
    def has_attribution_method(self):
        if self.coupon_code is None and self.referral_slug is None:
            raise ValueError("coupon_code or referral_slug is required")
        return self


class AffiliatePatch(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    display_name: StrictStr | None = Field(default=None, min_length=1, max_length=200)
    status: Literal["pending", "active", "suspended", "closed"] | None = None
    coupon_code: StrictStr | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{2,100}$")
    referral_slug: StrictStr | None = Field(
        default=None, pattern=r"^[a-z0-9]+(?:-[a-z0-9]+)*$", min_length=2, max_length=80)
    commission_rate: Decimal | None = Field(default=None, ge=0, le=1)
    reason: StrictStr = Field(min_length=3, max_length=500)
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")

    @model_validator(mode="after")
    def has_change(self):
        if not self.model_fields_set.intersection({
                "display_name", "status", "coupon_code", "referral_slug", "commission_rate"}):
            raise ValueError("at least one editable field is required")
        return self

    @field_validator("referral_slug", mode="before")
    @classmethod
    def normalize_referral_slug(cls, value):
        return value.strip().lower() if isinstance(value, str) else value


class CommissionSync(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    order_id: StrictInt = Field(gt=0, le=2147483647)
    reason: StrictStr = Field(min_length=3, max_length=500)
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")


class CommissionMutation(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    reason: StrictStr = Field(min_length=3, max_length=500)
    idempotency_key: StrictStr = Field(pattern=r"^[A-Za-z0-9_-]{16,128}$")


class WithdrawalCreate(CommissionMutation):
    amount: Decimal = Field(gt=0, max_digits=12, decimal_places=2)


class WithdrawalMutation(CommissionMutation):
    reference: StrictStr | None = Field(default=None, min_length=2, max_length=200)


class PostgresAffiliateStore:
    def __init__(self, database_url: str | None):
        self.database_url = database_url or ""
        self._pool = None
        self._pool_lock = asyncio.Lock()

    async def _get_pool(self):
        if not self.database_url:
            raise AuditEventError(503, "AFFILIATES_NOT_CONFIGURED")
        if self._pool is None:
            async with self._pool_lock:
                if self._pool is None:
                    try:
                        self._pool = await asyncpg.create_pool(
                            dsn=self.database_url, min_size=1, max_size=5,
                            command_timeout=20, statement_cache_size=0)
                    except Exception:
                        raise AuditEventError(503, "AFFILIATES_UNAVAILABLE") from None
        return self._pool

    @staticmethod
    def _record(row):
        if row is None:
            return None
        result = dict(row)
        for key, value in list(result.items()):
            if isinstance(value, (uuid.UUID, Decimal)):
                result[key] = str(value)
            elif key.endswith("_at") and value is not None:
                result[key] = value.isoformat()
        return result

    async def list_affiliates(
            self, page: int, size: int, *, status: str | None = None,
            coupon_code: str | None = None, search: str | None = None):
        pool = await self._get_pool()
        rows = await pool.fetch(
            """SELECT a.affiliate_id, a.display_name, a.status, a.coupon_code,
                      a.referral_slug,
                      a.commission_rate, a.created_at, a.updated_at,
                      COALESCE(s.pending, 0) pending,
                      COALESCE(s.available, 0) available,
                      COALESCE(s.reserved, 0) reserved,
                      COALESCE(s.paid, 0) paid,
                      COALESCE(s.total_commissions, 0) total_commissions,
                      COALESCE(s.total_orders_attributed, 0) total_orders_attributed
               FROM public.affiliates a
               LEFT JOIN LATERAL (
                 WITH commission_totals AS (
                   SELECT
                     COALESCE(sum(c.commission_amount)
                       FILTER (WHERE c.status='pending'), 0) pending,
                     COALESCE(sum(c.commission_amount)
                       FILTER (WHERE c.status IN ('available','reserved','paid')), 0) earned,
                     count(*) total_commissions,
                     count(DISTINCT c.order_id) total_orders_attributed
                   FROM public.affiliate_commissions c
                   WHERE c.affiliate_id = a.affiliate_id
                 ), allocation_totals AS (
                   SELECT
                     COALESCE(sum(wa.amount)
                       FILTER (WHERE w.status IN ('requested','approved')), 0) reserved,
                     COALESCE(sum(wa.amount)
                       FILTER (WHERE w.status='paid'), 0) paid
                   FROM public.affiliate_withdrawal_allocations wa
                   JOIN public.affiliate_withdrawals w USING (withdrawal_id)
                   JOIN public.affiliate_commissions c USING (commission_id)
                   WHERE c.affiliate_id = a.affiliate_id
                 )
                 SELECT pending, earned - reserved - paid available,
                        reserved, paid, total_commissions, total_orders_attributed
                 FROM commission_totals CROSS JOIN allocation_totals
               ) s ON true
               WHERE ($1::text IS NULL OR a.status = $1)
                 AND ($2::text IS NULL OR lower(a.coupon_code) = lower($2))
                 AND ($3::text IS NULL OR a.display_name ILIKE '%' || $3 || '%'
                      OR a.coupon_code ILIKE '%' || $3 || '%'
                      OR a.referral_slug ILIKE '%' || $3 || '%')
               ORDER BY a.created_at DESC LIMIT $4 OFFSET $5""",
            status, coupon_code, search, size, (page - 1) * size)
        return [self._record(row) for row in rows]

    async def get_affiliate(self, affiliate_id: str):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """SELECT affiliate_id, display_name, status, coupon_code, referral_slug,
                      commission_rate, created_at, updated_at
               FROM public.affiliates WHERE affiliate_id = $1""", uuid.UUID(affiliate_id))
        return self._record(row)

    async def create_affiliate(self, values: dict[str, Any]):
        pool = await self._get_pool()
        try:
            row = await pool.fetchrow(
                """INSERT INTO public.affiliates
                       (display_name, status, coupon_code, referral_slug, commission_rate)
                   VALUES ($1, $2, $3, $4, $5)
                   RETURNING affiliate_id, display_name, status, coupon_code, referral_slug,
                             commission_rate, created_at, updated_at""",
                values["display_name"], values["status"], values["coupon_code"],
                values["referral_slug"], values["commission_rate"])
        except asyncpg.UniqueViolationError as exc:
            code = ("REFERRAL_SLUG_ALREADY_ASSIGNED"
                    if exc.constraint_name == "affiliates_referral_slug_unique"
                    else "COUPON_ALREADY_ASSIGNED")
            raise AuditEventError(409, code) from None
        return self._record(row)

    async def update_affiliate(self, affiliate_id: str, changes: dict[str, Any]):
        allowed = {"display_name", "status", "coupon_code", "referral_slug", "commission_rate"}
        if not changes or set(changes) - allowed:
            raise AuditEventError(500, "INVALID_AFFILIATE_UPDATE")
        assignments, values = [], []
        for name, value in changes.items():
            values.append(value)
            assignments.append(f"{name} = ${len(values)}")
        values.append(uuid.UUID(affiliate_id))
        pool = await self._get_pool()
        try:
            row = await pool.fetchrow(
                f"""UPDATE public.affiliates
                    SET {', '.join(assignments)}, updated_at = now()
                    WHERE affiliate_id = ${len(values)}
                    RETURNING affiliate_id, display_name, status, coupon_code, referral_slug,
                              commission_rate, created_at, updated_at""", *values)
        except asyncpg.UniqueViolationError as exc:
            code = ("REFERRAL_SLUG_ALREADY_ASSIGNED"
                    if exc.constraint_name == "affiliates_referral_slug_unique"
                    else "COUPON_ALREADY_ASSIGNED")
            raise AuditEventError(409, code) from None
        return self._record(row)

    async def get_active_affiliate_by_slug(self, referral_slug: str):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """SELECT affiliate_id, referral_slug
               FROM public.affiliates
               WHERE lower(referral_slug) = lower($1) AND status = 'active'""",
            referral_slug)
        return self._record(row)

    async def list_commissions(
            self, affiliate_id: str, page: int, size: int,
            status: str | None = None):
        pool = await self._get_pool()
        rows = await pool.fetch(
            """SELECT commission_id, affiliate_id, order_id, order_line_id,
                      product_id, product_name, eligible_net_amount,
                      refunded_eligible_net_amount,
                      commission_rate_snapshot, commission_amount, status,
                      created_at, updated_at
               FROM public.affiliate_commissions WHERE affiliate_id = $1
                 AND ($2::text IS NULL OR status = $2)
               ORDER BY created_at DESC LIMIT $3 OFFSET $4""",
            uuid.UUID(affiliate_id), status, size, (page - 1) * size)
        return [self._record(row) for row in rows]

    async def get_commission(self, commission_id: str):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            "SELECT * FROM public.affiliate_commissions WHERE commission_id = $1",
            uuid.UUID(commission_id))
        return self._record(row)

    async def sync_commissions(self, affiliate_id: str, rows: list[dict[str, Any]]):
        pool = await self._get_pool()
        results = []
        async with pool.acquire() as connection:
            async with connection.transaction():
                for item in rows:
                    existing = await connection.fetchrow(
                        """SELECT commission_id, commission_rate_snapshot, status
                           FROM public.affiliate_commissions
                           WHERE order_id = $1 AND order_line_id = $2 FOR UPDATE""",
                        item["order_id"], item["order_line_id"])
                    if existing and str(existing["commission_rate_snapshot"]) != str(item["rate"]):
                        item["rate"] = existing["commission_rate_snapshot"]
                        item["amount"] = (item["eligible"] * item["rate"]).quantize(MONEY)
                    if existing and existing["status"] in {"reserved", "paid"}:
                        raise AuditEventError(409, "COMMISSION_RECONCILIATION_REQUIRES_REVIEW")
                    desired = "reversed" if item["eligible"] == 0 else (
                        existing["status"] if existing and existing["status"] == "available" else "pending")
                    row = await connection.fetchrow(
                        """INSERT INTO public.affiliate_commissions
                               (affiliate_id, order_id, order_line_id, product_id, product_name,
                                eligible_net_amount, refunded_eligible_net_amount,
                                commission_rate_snapshot, commission_amount, status)
                           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
                           ON CONFLICT (order_id, order_line_id) DO UPDATE SET
                             eligible_net_amount = EXCLUDED.eligible_net_amount,
                             refunded_eligible_net_amount = EXCLUDED.refunded_eligible_net_amount,
                             commission_amount = EXCLUDED.commission_amount,
                             status = EXCLUDED.status, updated_at = now()
                           RETURNING *""",
                        uuid.UUID(affiliate_id), item["order_id"], item["order_line_id"],
                        item["product_id"], item.get("product_name"), item["eligible"],
                        item["refunded"], item["rate"], item["amount"], desired)
                    results.append(self._record(row))
        return results

    async def transition_commission(self, commission_id: str, target: str):
        pool = await self._get_pool()
        async with pool.acquire() as connection:
            async with connection.transaction():
                row = await connection.fetchrow(
                    "SELECT * FROM public.affiliate_commissions WHERE commission_id = $1 FOR UPDATE",
                    uuid.UUID(commission_id))
                if row is None:
                    return None
                current = row["status"]
                if target == "available" and current != "pending":
                    raise AuditEventError(409, "INVALID_COMMISSION_TRANSITION")
                if target == "reversed" and current not in {"pending", "available"}:
                    raise AuditEventError(409, "INVALID_COMMISSION_TRANSITION")
                if target == "reversed":
                    allocated = await connection.fetchval(
                        """SELECT EXISTS (
                             SELECT 1 FROM public.affiliate_withdrawal_allocations a
                             JOIN public.affiliate_withdrawals w USING (withdrawal_id)
                             WHERE a.commission_id = $1 AND w.status IN ('requested','approved','paid'))""",
                        uuid.UUID(commission_id))
                    if allocated:
                        raise AuditEventError(409, "COMMISSION_ALREADY_RESERVED")
                updated = await connection.fetchrow(
                    """UPDATE public.affiliate_commissions SET status = $1, updated_at = now()
                       WHERE commission_id = $2 RETURNING *""",
                    target, uuid.UUID(commission_id))
                return self._record(updated)

    async def summary(self, affiliate_id: str):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            """WITH commission_totals AS (
                 SELECT
                   COALESCE(sum(commission_amount)
                     FILTER (WHERE status='pending'),0) pending,
                   COALESCE(sum(commission_amount)
                     FILTER (WHERE status IN ('available','reserved','paid')),0) earned,
                   COALESCE(sum(commission_amount)
                     FILTER (WHERE status='reversed'),0) reversed
                   , count(*) total_commissions
                   , count(DISTINCT order_id) total_orders_attributed
                 FROM public.affiliate_commissions WHERE affiliate_id = $1
               ), allocation_totals AS (
                 SELECT
                   COALESCE(sum(a.amount)
                     FILTER (WHERE w.status IN ('requested','approved')),0) reserved,
                   COALESCE(sum(a.amount)
                     FILTER (WHERE w.status='paid'),0) paid
                 FROM public.affiliate_withdrawal_allocations a
                 JOIN public.affiliate_withdrawals w USING (withdrawal_id)
                 JOIN public.affiliate_commissions c USING (commission_id)
                 WHERE c.affiliate_id = $1
               )
               SELECT pending, earned - reserved - paid AS available,
                      reserved, paid, reversed,
                      total_commissions, total_orders_attributed
               FROM commission_totals CROSS JOIN allocation_totals""",
            uuid.UUID(affiliate_id))
        result = {}
        for key, value in dict(row).items():
            result[key] = (int(value) if key in {"total_commissions", "total_orders_attributed"}
                           else money_text(Decimal(str(value))))
        return result

    async def create_withdrawal(self, affiliate_id: str, amount: Decimal):
        pool = await self._get_pool()
        async with pool.acquire() as connection:
            async with connection.transaction():
                rows = await connection.fetch(
                    """SELECT c.commission_id, c.commission_amount,
                              COALESCE((SELECT sum(a.amount)
                                FROM public.affiliate_withdrawal_allocations a
                                JOIN public.affiliate_withdrawals w USING (withdrawal_id)
                                WHERE a.commission_id=c.commission_id
                                  AND w.status IN ('requested','approved')),0) allocated
                       FROM public.affiliate_commissions c
                       WHERE c.affiliate_id=$1 AND c.status='available'
                       ORDER BY c.created_at
                       FOR UPDATE OF c""", uuid.UUID(affiliate_id))
                available = sum((Decimal(str(row["commission_amount"])) -
                                 Decimal(str(row["allocated"])) for row in rows), Decimal("0"))
                if available < amount:
                    raise AuditEventError(409, "INSUFFICIENT_AVAILABLE_BALANCE")
                withdrawal_id = uuid.uuid4()
                await connection.execute(
                    """INSERT INTO public.affiliate_withdrawals
                           (withdrawal_id, affiliate_id, amount, status)
                       VALUES ($1,$2,$3,'requested')""",
                    withdrawal_id, uuid.UUID(affiliate_id), amount)
                remaining = amount
                for row in rows:
                    free = Decimal(str(row["commission_amount"])) - Decimal(str(row["allocated"]))
                    reserved = min(free, remaining)
                    if reserved <= 0:
                        continue
                    await connection.execute(
                        """INSERT INTO public.affiliate_withdrawal_allocations
                               (withdrawal_id, commission_id, amount) VALUES ($1,$2,$3)""",
                        withdrawal_id, row["commission_id"], reserved)
                    if reserved == free:
                        await connection.execute(
                            """UPDATE public.affiliate_commissions SET status='reserved', updated_at=now()
                               WHERE commission_id=$1""", row["commission_id"])
                    remaining -= reserved
                    if remaining == 0:
                        break
                row = await connection.fetchrow(
                    "SELECT * FROM public.affiliate_withdrawals WHERE withdrawal_id=$1",
                    withdrawal_id)
                return self._record(row)

    async def list_withdrawals(self, affiliate_id: str, page: int, size: int):
        pool = await self._get_pool()
        rows = await pool.fetch(
            """SELECT * FROM public.affiliate_withdrawals WHERE affiliate_id=$1
               ORDER BY requested_at DESC LIMIT $2 OFFSET $3""",
            uuid.UUID(affiliate_id), size, (page - 1) * size)
        return [self._record(row) for row in rows]

    async def get_withdrawal(self, withdrawal_id: str):
        pool = await self._get_pool()
        row = await pool.fetchrow(
            "SELECT * FROM public.affiliate_withdrawals WHERE withdrawal_id=$1",
            uuid.UUID(withdrawal_id))
        return self._record(row)

    async def transition_withdrawal(
            self, withdrawal_id: str, target: str, actor_id: str,
            reason: str, reference: str | None):
        pool = await self._get_pool()
        async with pool.acquire() as connection:
            async with connection.transaction():
                row = await connection.fetchrow(
                    "SELECT * FROM public.affiliate_withdrawals WHERE withdrawal_id=$1 FOR UPDATE",
                    uuid.UUID(withdrawal_id))
                if row is None:
                    return None
                current = row["status"]
                if target == "approved" and current != "requested":
                    raise AuditEventError(409, "INVALID_WITHDRAWAL_TRANSITION")
                if target == "paid" and current != "approved":
                    raise AuditEventError(409, "INVALID_WITHDRAWAL_TRANSITION")
                if target == "cancelled" and current not in {"requested", "approved"}:
                    raise AuditEventError(409, "INVALID_WITHDRAWAL_TRANSITION")
                if target == "paid" and not reference:
                    raise AuditEventError(400, "PAYMENT_REFERENCE_REQUIRED")
                if target == "approved":
                    updated = await connection.fetchrow(
                        """UPDATE public.affiliate_withdrawals
                           SET status='approved', approved_at=now(), approved_by=$2,
                               approval_reason=$3
                           WHERE withdrawal_id=$1 RETURNING *""",
                        uuid.UUID(withdrawal_id), actor_id, reason)
                elif target == "paid":
                    updated = await connection.fetchrow(
                        """UPDATE public.affiliate_withdrawals
                           SET status='paid', paid_at=now(), paid_by=$2,
                               payment_reason=$3, payment_reference=$4
                           WHERE withdrawal_id=$1 RETURNING *""",
                        uuid.UUID(withdrawal_id), actor_id, reason, reference)
                    commission_ids = await connection.fetch(
                        """SELECT commission_id
                           FROM public.affiliate_withdrawal_allocations
                           WHERE withdrawal_id=$1""", uuid.UUID(withdrawal_id))
                    for commission in commission_ids:
                        fully_paid = await connection.fetchval(
                            """SELECT COALESCE(sum(a.amount)
                                      FILTER (WHERE w.status='paid'), 0) >= c.commission_amount
                               FROM public.affiliate_commissions c
                               LEFT JOIN public.affiliate_withdrawal_allocations a
                                 ON a.commission_id=c.commission_id
                               LEFT JOIN public.affiliate_withdrawals w
                                 ON w.withdrawal_id=a.withdrawal_id
                               WHERE c.commission_id=$1
                               GROUP BY c.commission_amount""", commission["commission_id"])
                        if fully_paid:
                            await connection.execute(
                                """UPDATE public.affiliate_commissions
                                   SET status='paid', updated_at=now()
                                   WHERE commission_id=$1""", commission["commission_id"])
                else:
                    updated = await connection.fetchrow(
                        """UPDATE public.affiliate_withdrawals
                           SET status='cancelled'
                           WHERE withdrawal_id=$1 RETURNING *""",
                        uuid.UUID(withdrawal_id))
                    commission_ids = await connection.fetch(
                        """SELECT commission_id
                           FROM public.affiliate_withdrawal_allocations
                           WHERE withdrawal_id=$1""", uuid.UUID(withdrawal_id))
                    for commission in commission_ids:
                        locked = await connection.fetchrow(
                            """SELECT commission_amount
                               FROM public.affiliate_commissions
                               WHERE commission_id=$1 FOR UPDATE""",
                            commission["commission_id"])
                        if locked is None:
                            continue
                        totals = await connection.fetchrow(
                            """SELECT
                                 COALESCE(sum(a.amount) FILTER
                                   (WHERE w.status IN ('requested','approved')),0) reserved,
                                 COALESCE(sum(a.amount) FILTER
                                   (WHERE w.status='paid'),0) paid
                               FROM public.affiliate_withdrawal_allocations a
                               JOIN public.affiliate_withdrawals w
                                 ON w.withdrawal_id=a.withdrawal_id
                               WHERE a.commission_id=$1""",
                            commission["commission_id"])
                        amount = Decimal(str(locked["commission_amount"]))
                        reserved = Decimal(str(totals["reserved"]))
                        paid = Decimal(str(totals["paid"]))
                        status = ("paid" if paid >= amount else
                                  "available" if paid + reserved < amount else "reserved")
                        await connection.execute(
                            """UPDATE public.affiliate_commissions
                               SET status=$2, updated_at=now()
                               WHERE commission_id=$1""",
                            commission["commission_id"], status)
                return self._record(updated)

    async def affiliate_audit_entity_ids(self, affiliate_id: str):
        pool = await self._get_pool()
        affiliate_uuid = uuid.UUID(affiliate_id)
        commission_rows = await pool.fetch(
            """SELECT commission_id, order_id FROM public.affiliate_commissions
               WHERE affiliate_id=$1""", affiliate_uuid)
        withdrawal_rows = await pool.fetch(
            """SELECT withdrawal_id FROM public.affiliate_withdrawals
               WHERE affiliate_id=$1""", affiliate_uuid)
        ids = {affiliate_id}
        ids.update(str(row["commission_id"]) for row in commission_rows)
        ids.update(str(row["order_id"]) for row in commission_rows)
        ids.update(str(row["withdrawal_id"]) for row in withdrawal_rows)
        return sorted(ids)

    async def close(self):
        if self._pool is not None:
            await self._pool.close()
            self._pool = None


class AffiliateService:
    def __init__(self, store: Any, woo: Any, audit: AuditEvents):
        self.store, self.woo, self.audit = store, woo, audit

    async def _affiliate(self, affiliate_id: str):
        affiliate = await self.store.get_affiliate(affiliate_id)
        if affiliate is None:
            raise AuditEventError(404, "AFFILIATE_NOT_FOUND")
        return affiliate

    async def _valid_coupon(self, code: str):
        coupon = await self.woo.coupon_by_code(code)
        if (not isinstance(coupon, dict) or coupon.get("code", "").casefold() != code.casefold()
                or coupon.get("status") != "publish"):
            raise AuditEventError(404, "COUPON_NOT_FOUND")
        if money(coupon.get("amount", "0")) != 0:
            raise AuditEventError(409, "AFFILIATE_COUPON_MUST_HAVE_ZERO_DISCOUNT")
        return {"id": coupon.get("id"), "code": coupon["code"]}

    @staticmethod
    def _referral_affiliate_id(order: dict[str, Any]) -> str | None:
        attribution = order.get("affiliate_attribution")
        if attribution is None:
            return None
        if not isinstance(attribution, dict) or set(attribution) != {
                "affiliate_id", "source", "attributed_at"}:
            raise AuditEventError(409, "INVALID_AFFILIATE_ATTRIBUTION")
        try:
            affiliate_id = str(uuid.UUID(str(attribution["affiliate_id"])))
            attributed_at = datetime.fromisoformat(
                str(attribution["attributed_at"]).replace("Z", "+00:00"))
        except (ValueError, TypeError):
            raise AuditEventError(409, "INVALID_AFFILIATE_ATTRIBUTION") from None
        if (attribution.get("source") != "referral_link"
                or attributed_at.tzinfo is None
                or attributed_at > datetime.now(timezone.utc)):
            raise AuditEventError(409, "INVALID_AFFILIATE_ATTRIBUTION")
        return affiliate_id

    async def create(self, body: AffiliateCreate, actor_id: str):
        payload = body.model_dump(mode="json")
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor_id, action="affiliate.create", entity_type="affiliate",
            entity_id=None, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            coupon = await self._valid_coupon(body.coupon_code) if body.coupon_code else None
            affiliate = await self.store.create_affiliate({
                "display_name": body.display_name,
                "coupon_code": coupon["code"] if coupon else None,
                "referral_slug": body.referral_slug,
                "commission_rate": body.commission_rate.quantize(RATE),
                "status": body.status})
            result = {"operation_id": operation_id, "verified": True,
                      "replayed": False, "affiliate": affiliate}
            await self.audit.mark(key, "verified", entity_id=affiliate["affiliate_id"],
                                  after=affiliate, result=result, http_status=201)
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

    async def patch(self, affiliate_id: str, body: AffiliatePatch, actor_id: str):
        before = await self._affiliate(affiliate_id)
        payload = {"affiliate_id": affiliate_id, **body.model_dump(mode="json")}
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor_id, action="affiliate.update", entity_type="affiliate",
            entity_id=affiliate_id, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        changes = body.model_dump(
            exclude={"reason", "idempotency_key"}, exclude_unset=True)
        try:
            if changes.get("coupon_code") is not None:
                changes["coupon_code"] = (await self._valid_coupon(changes["coupon_code"]))["code"]
            if "commission_rate" in changes:
                changes["commission_rate"] = changes["commission_rate"].quantize(RATE)
            merged = {**before, **changes}
            if not merged.get("coupon_code") and not merged.get("referral_slug"):
                raise AuditEventError(409, "AFFILIATE_ATTRIBUTION_METHOD_REQUIRED")
            after = await self.store.update_affiliate(affiliate_id, changes)
            if after is None:
                raise AuditEventError(404, "AFFILIATE_NOT_FOUND")
            result = {"operation_id": operation_id, "verified": True,
                      "replayed": False, "affiliate": after}
            await self.audit.mark(key, "verified", before=before, after=after,
                                  result=result, http_status=200)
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

    async def sync_order(self, affiliate_id: str, body: CommissionSync, actor_id: str):
        affiliate = await self._affiliate(affiliate_id)
        payload = {"affiliate_id": affiliate_id, **body.model_dump(mode="json")}
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor_id, action="commission.sync", entity_type="order",
            entity_id=str(body.order_id), reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            order = await self.woo.affiliate_order(body.order_id)
            eligible_statuses = {"processing", "completed", "refunded"}
            if os.getenv("APP_ENV") == "staging":
                eligible_statuses.add("on-hold")
            if order.get("status") not in eligible_statuses:
                raise AuditEventError(409, "ORDER_NOT_COMMISSION_ELIGIBLE")
            referral_affiliate_id = self._referral_affiliate_id(order)
            if referral_affiliate_id is not None:
                if referral_affiliate_id != affiliate_id:
                    raise AuditEventError(409, "AFFILIATE_ATTRIBUTION_MISMATCH")
            else:
                codes = {str(code).casefold() for code in order.get("coupon_codes", [])}
                coupon = affiliate.get("coupon_code")
                if not coupon or coupon.casefold() not in codes:
                    raise AuditEventError(409, "AFFILIATE_COUPON_NOT_USED")
            refunds = order.get("refunds", {})
            rows = []
            rate = Decimal(str(affiliate["commission_rate"])).quantize(RATE)
            for line in order.get("line_items", []):
                original = money(line.get("total"))
                refunded = min(original, money(refunds.get(str(line.get("id")), "0")))
                eligible = original - refunded
                rows.append({"order_id": body.order_id, "order_line_id": line["id"],
                             "product_id": line["product_id"], "eligible": eligible,
                             "product_name": str(line.get("name") or
                                                 f"Product #{line['product_id']}")[:300],
                             "refunded": refunded, "rate": rate,
                             "amount": (eligible * rate).quantize(MONEY, rounding=ROUND_HALF_UP)})
            if not rows:
                raise AuditEventError(409, "ORDER_HAS_NO_ELIGIBLE_LINES")
            commissions = await self.store.sync_commissions(affiliate_id, rows)
            result = {"operation_id": operation_id, "verified": True,
                      "replayed": False, "commissions": commissions}
            await self.audit.mark(key, "verified", after={
                "order_id": body.order_id,
                "commission_ids": [item["commission_id"] for item in commissions]},
                result=result, http_status=200)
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

    async def transition(self, commission_id: str, target: str,
                         body: CommissionMutation, actor_id: str):
        before = await self.store.get_commission(commission_id)
        if before is None:
            raise AuditEventError(404, "COMMISSION_NOT_FOUND")
        payload = {"commission_id": commission_id, "target": target,
                   **body.model_dump(mode="json")}
        action = "commission.available" if target == "available" else "commission.reverse"
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor_id, action=action, entity_type="commission",
            entity_id=commission_id, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            after = await self.store.transition_commission(commission_id, target)
            if after is None:
                raise AuditEventError(404, "COMMISSION_NOT_FOUND")
            result = {"operation_id": operation_id, "verified": True,
                      "replayed": False, "commission": after}
            await self.audit.mark(key, "verified", before=before, after=after,
                                  result=result, http_status=200)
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

    async def withdrawal(self, affiliate_id: str, body: WithdrawalCreate, actor_id: str):
        await self._affiliate(affiliate_id)
        payload = {"affiliate_id": affiliate_id, **body.model_dump(mode="json")}
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor_id, action="withdrawal.create", entity_type="withdrawal",
            entity_id=None, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            withdrawal = await self.store.create_withdrawal(
                affiliate_id, body.amount.quantize(MONEY))
            result = {"operation_id": operation_id, "verified": True,
                      "replayed": False, "withdrawal": withdrawal}
            await self.audit.mark(key, "verified",
                                  entity_id=withdrawal["withdrawal_id"],
                                  after=withdrawal, result=result, http_status=201)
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

    async def transition_withdrawal(
            self, withdrawal_id: str, target: str,
            body: WithdrawalMutation, actor_id: str):
        before = await self.store.get_withdrawal(withdrawal_id)
        if before is None:
            raise AuditEventError(404, "WITHDRAWAL_NOT_FOUND")
        payload = {"withdrawal_id": withdrawal_id, "target": target,
                   **body.model_dump(mode="json")}
        action = {"approved": "withdrawal.approve", "paid": "withdrawal.paid",
                  "cancelled": "withdrawal.cancelled"}[target]
        key, operation_id, existing = await self.audit.reserve(
            idempotency_key=body.idempotency_key, fingerprint_payload=payload,
            actor_id=actor_id, action=action, entity_type="withdrawal",
            entity_id=withdrawal_id, reason=body.reason)
        if existing is not None:
            return self.audit.replay(existing)
        try:
            after = await self.store.transition_withdrawal(
                withdrawal_id, target, actor_id, body.reason,
                getattr(body, "reference", None))
            if after is None:
                raise AuditEventError(404, "WITHDRAWAL_NOT_FOUND")
            result = {"operation_id": operation_id, "verified": True,
                      "replayed": False, "withdrawal": after}
            await self.audit.mark(key, "verified", before=before, after=after,
                                  result=result, http_status=200)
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
