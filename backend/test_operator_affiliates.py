import asyncio
import copy
import uuid
from decimal import Decimal

import pytest
from pydantic import ValidationError

from operator_affiliates import (AffiliateCreate, AffiliateService,
                                 CommissionMutation, CommissionSync,
                                 PostgresAffiliateStore, WithdrawalCreate,
                                 WithdrawalMutation)
from operator_audit import AuditEventError, AuditEvents


class MemoryAuditStore:
    def __init__(self):
        self.records = {}

    async def find_internal(self, key_hash):
        return self.records.get(key_hash)

    async def reserve(self, key_hash, record):
        if key_hash in self.records:
            return False
        self.records[key_hash] = {**copy.deepcopy(record), "state": "reserved", "result": None}
        return True

    async def update(self, key_hash, fields):
        self.records[key_hash].update(copy.deepcopy(fields))


class MemoryAffiliateStore:
    def __init__(self):
        self.affiliate_id = str(uuid.uuid4())
        self.affiliate = {"affiliate_id": self.affiliate_id, "display_name": "Creator",
                          "status": "active", "coupon_code": "CREATOR",
                          "referral_slug": "creator",
                          "commission_rate": "0.050000"}
        self.commissions = {}
        self.withdrawals = []
        self.sync_calls = 0

    async def get_affiliate(self, affiliate_id):
        return copy.deepcopy(self.affiliate) if affiliate_id == self.affiliate_id else None

    async def create_affiliate(self, values):
        if values["referral_slug"] == "creator":
            raise AuditEventError(409, "REFERRAL_SLUG_ALREADY_ASSIGNED")
        self.affiliate.update({"display_name": values["display_name"],
                               "coupon_code": values["coupon_code"],
                               "referral_slug": values["referral_slug"],
                               "commission_rate": str(values["commission_rate"]),
                               "status": values["status"]})
        return copy.deepcopy(self.affiliate)

    async def update_affiliate(self, affiliate_id, changes):
        if affiliate_id != self.affiliate_id:
            return None
        self.affiliate.update({key: str(value) if isinstance(value, Decimal) else value
                               for key, value in changes.items()})
        return copy.deepcopy(self.affiliate)

    async def get_active_affiliate_by_slug(self, referral_slug):
        if self.affiliate["status"] == "active" and self.affiliate["referral_slug"] == referral_slug:
            return {"affiliate_id": self.affiliate_id, "referral_slug": referral_slug}
        return None

    async def sync_commissions(self, affiliate_id, rows):
        self.sync_calls += 1
        results = []
        for item in rows:
            key = (item["order_id"], item["order_line_id"])
            existing = self.commissions.get(key)
            rate = existing["commission_rate_snapshot"] if existing else item["rate"]
            status = "reversed" if item["eligible"] == 0 else (
                existing["status"] if existing and existing["status"] == "available" else "pending")
            record = {
                "commission_id": existing["commission_id"] if existing else str(uuid.uuid4()),
                "affiliate_id": affiliate_id, "order_id": item["order_id"],
                "order_line_id": item["order_line_id"], "product_id": item["product_id"],
                "eligible_net_amount": str(item["eligible"]),
                "refunded_eligible_net_amount": str(item["refunded"]),
                "commission_rate_snapshot": str(rate),
                "commission_amount": str((item["eligible"] * Decimal(str(rate))).quantize(Decimal("0.01"))),
                "status": status,
            }
            self.commissions[key] = record
            results.append(copy.deepcopy(record))
        return results

    async def get_commission(self, commission_id):
        return next((copy.deepcopy(row) for row in self.commissions.values()
                     if row["commission_id"] == commission_id), None)

    async def transition_commission(self, commission_id, target):
        for row in self.commissions.values():
            if row["commission_id"] == commission_id:
                if target == "available" and row["status"] != "pending":
                    raise AuditEventError(409, "INVALID_COMMISSION_TRANSITION")
                if target == "reversed" and row["status"] not in {"pending", "available"}:
                    raise AuditEventError(409, "INVALID_COMMISSION_TRANSITION")
                row["status"] = target
                return copy.deepcopy(row)
        return None

    async def create_withdrawal(self, affiliate_id, amount):
        available = [row for row in self.commissions.values() if row["status"] == "available"]
        if sum((Decimal(row["commission_amount"]) for row in available), Decimal("0")) < amount:
            raise AuditEventError(409, "INSUFFICIENT_AVAILABLE_BALANCE")
        for row in available:
            row["status"] = "reserved"
        result = {"withdrawal_id": str(uuid.uuid4()), "affiliate_id": affiliate_id,
                  "amount": str(amount), "status": "requested"}
        self.withdrawals.append(result)
        return copy.deepcopy(result)

    async def get_withdrawal(self, withdrawal_id):
        return next((copy.deepcopy(row) for row in self.withdrawals
                     if row["withdrawal_id"] == withdrawal_id), None)

    async def transition_withdrawal(
            self, withdrawal_id, target, actor_id, reason, reference):
        for row in self.withdrawals:
            if row["withdrawal_id"] != withdrawal_id:
                continue
            if target == "approved" and row["status"] != "requested":
                raise AuditEventError(409, "INVALID_WITHDRAWAL_TRANSITION")
            if target == "paid" and row["status"] != "approved":
                raise AuditEventError(409, "INVALID_WITHDRAWAL_TRANSITION")
            if target == "cancelled" and row["status"] not in {"requested", "approved"}:
                raise AuditEventError(409, "INVALID_WITHDRAWAL_TRANSITION")
            if target == "paid" and not reference:
                raise AuditEventError(400, "PAYMENT_REFERENCE_REQUIRED")
            row["status"] = target
            if target in {"approved", "paid"}:
                row[f"{target}_by" if target == "approved" else "paid_by"] = actor_id
            if target == "paid":
                row["payment_reference"] = reference
                for commission in self.commissions.values():
                    if commission["status"] == "reserved":
                        commission["status"] = "paid"
            elif target == "cancelled":
                for commission in self.commissions.values():
                    if commission["status"] == "reserved":
                        commission["status"] = "available"
            return copy.deepcopy(row)
        return None


class Woo:
    def __init__(self):
        self.coupon = {"id": 9, "code": "CREATOR", "status": "publish", "amount": "0.00"}
        self.order = {"order_id": 1001, "status": "processing", "currency": "USD",
                      "coupon_codes": ["CREATOR"], "line_items": [
                          {"id": 77, "product_id": 3745, "variation_id": 0,
                           "quantity": 1, "total": "100.00", "total_tax": "8.00"}],
                      "shipping_total": "20.00", "refunds": {},
                      "affiliate_attribution": None}

    async def coupon_by_code(self, code):
        if code.casefold() != self.coupon["code"].casefold():
            raise AuditEventError(404, "COUPON_NOT_FOUND")
        return copy.deepcopy(self.coupon)

    async def affiliate_order(self, order_id):
        if order_id != self.order["order_id"]:
            raise AuditEventError(404, "ORDER_NOT_FOUND")
        return copy.deepcopy(self.order)


def run(coroutine):
    return asyncio.run(coroutine)


def setup_service():
    store, woo, audit = MemoryAffiliateStore(), Woo(), MemoryAuditStore()
    return AffiliateService(store, woo, AuditEvents(audit)), store, woo, audit


def sync_body(key="affiliate-sync-order-1001"):
    return CommissionSync.model_validate({"order_id": 1001, "reason": "Reconcile paid order",
                                          "idempotency_key": key})


def test_valid_existing_coupon_creates_pending_affiliate():
    service, store, _, audit = setup_service()
    body = AffiliateCreate.model_validate({"display_name": "Creator", "coupon_code": "CREATOR",
                                           "commission_rate": "0.05", "reason": "Approved creator",
                                           "idempotency_key": "affiliate-create-key-0001"})
    status, result = run(service.create(body, "admin"))
    assert status == 201 and result["affiliate"]["status"] == "pending"
    assert next(iter(audit.records.values()))["state"] == "verified"
    assert store.affiliate["coupon_code"] == "CREATOR"


def test_create_can_explicitly_activate_after_coupon_validation():
    service, store, _, _ = setup_service()
    body = AffiliateCreate.model_validate({"display_name": "Creator", "coupon_code": "CREATOR",
                                           "commission_rate": "0.05", "status": "active",
                                           "reason": "Approved staging creator",
                                           "idempotency_key": "affiliate-create-active-01"})
    result = run(service.create(body, "admin"))[1]
    assert result["affiliate"]["status"] == "active"


def test_referral_only_affiliate_normalizes_slug_and_is_audited():
    service, store, _, audit = setup_service()
    body = AffiliateCreate.model_validate({
        "display_name": "Referral Creator", "referral_slug": "Test-One",
        "commission_rate": "0.05", "status": "active",
        "reason": "Approved referral creator",
        "idempotency_key": "affiliate-referral-create-01"})
    result = run(service.create(body, "admin"))[1]
    assert result["affiliate"]["referral_slug"] == "test-one"
    assert result["affiliate"]["coupon_code"] is None
    assert next(iter(audit.records.values()))["state"] == "verified"


def test_affiliate_requires_coupon_or_referral_slug():
    with pytest.raises(ValidationError):
        AffiliateCreate.model_validate({
            "display_name": "No attribution", "reason": "Invalid setup",
            "idempotency_key": "affiliate-no-attribution-01"})


def test_duplicate_referral_slug_is_rejected():
    service, _, _, _ = setup_service()
    body = AffiliateCreate.model_validate({
        "display_name": "Duplicate", "referral_slug": "creator",
        "reason": "Duplicate referral test",
        "idempotency_key": "affiliate-referral-duplicate-01"})
    with pytest.raises(AuditEventError, match="REFERRAL_SLUG_ALREADY_ASSIGNED"):
        run(service.create(body, "admin"))


def test_referral_slug_change_is_audited():
    service, store, _, audit = setup_service()
    from operator_affiliates import AffiliatePatch
    body = AffiliatePatch.model_validate({
        "referral_slug": "new-creator", "reason": "Creator requested a new slug",
        "idempotency_key": "affiliate-referral-update-01"})
    result = run(service.patch(store.affiliate_id, body, "admin"))[1]
    assert result["affiliate"]["referral_slug"] == "new-creator"
    event = next(iter(audit.records.values()))
    assert event["action"] == "affiliate.update" and event["state"] == "verified"


def test_missing_coupon_is_rejected_and_discounted_coupon_is_allowed():
    service, _, woo, _ = setup_service()
    body = AffiliateCreate.model_validate({"display_name": "Bad", "coupon_code": "MISSING",
                                           "reason": "Must already exist",
                                           "idempotency_key": "affiliate-create-key-0002"})
    with pytest.raises(AuditEventError, match="COUPON_NOT_FOUND"):
        run(service.create(body, "admin"))
    woo.coupon["amount"] = "5.00"
    body.coupon_code = "CREATOR"
    body.idempotency_key = "affiliate-create-key-0003"
    status, result = run(service.create(body, "admin"))
    assert status == 201
    assert result["affiliate"]["coupon_code"] == "CREATOR"


def test_discounted_coupon_commission_uses_woo_post_discount_net():
    service, store, woo, _ = setup_service()
    woo.coupon["amount"] = "10.00"
    woo.order["line_items"][0]["total"] = "90.00"
    result = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))[1]
    commission = result["commissions"][0]
    assert commission["eligible_net_amount"] == "90.00"
    assert commission["commission_amount"] == "4.50"


def test_order_without_affiliate_coupon_is_not_commissioned():
    service, store, woo, _ = setup_service()
    woo.order["coupon_codes"] = []
    with pytest.raises(AuditEventError, match="AFFILIATE_COUPON_NOT_USED"):
        run(service.sync_order(store.affiliate_id, sync_body(), "admin"))
    assert store.commissions == {}


def test_referral_metadata_has_priority_over_coupon_fallback():
    service, store, woo, _ = setup_service()
    woo.order["coupon_codes"] = []
    woo.order["affiliate_attribution"] = {
        "affiliate_id": store.affiliate_id,
        "source": "referral_link",
        "attributed_at": "2026-11-23T00:00:00+00:00",
    }
    result = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))[1]
    assert result["commissions"][0]["commission_amount"] == "5.00"


def test_on_hold_fixture_is_eligible_only_in_staging(monkeypatch):
    service, store, woo, _ = setup_service()
    woo.order["status"] = "on-hold"
    woo.order["coupon_codes"] = []
    woo.order["affiliate_attribution"] = {
        "affiliate_id": store.affiliate_id,
        "source": "referral_link",
        "attributed_at": "2026-11-23T00:00:00+00:00",
    }
    monkeypatch.setenv("APP_ENV", "production")
    with pytest.raises(AuditEventError, match="ORDER_NOT_COMMISSION_ELIGIBLE"):
        run(service.sync_order(store.affiliate_id, sync_body(), "admin"))
    monkeypatch.setenv("APP_ENV", "staging")
    result = run(service.sync_order(
        store.affiliate_id, sync_body("affiliate-staging-onhold-01"), "admin"))[1]
    assert result["commissions"][0]["status"] == "pending"


def test_referral_metadata_cannot_attribute_to_a_different_affiliate():
    service, store, woo, _ = setup_service()
    woo.order["affiliate_attribution"] = {
        "affiliate_id": str(uuid.uuid4()),
        "source": "referral_link",
        "attributed_at": "2026-11-23T00:00:00+00:00",
    }
    with pytest.raises(AuditEventError, match="AFFILIATE_ATTRIBUTION_MISMATCH"):
        run(service.sync_order(store.affiliate_id, sync_body(), "admin"))


def test_partial_or_invalid_referral_metadata_does_not_fall_back_to_coupon():
    service, store, woo, _ = setup_service()
    woo.order["affiliate_attribution"] = {"affiliate_id": store.affiliate_id}
    with pytest.raises(AuditEventError, match="INVALID_AFFILIATE_ATTRIBUTION"):
        run(service.sync_order(store.affiliate_id, sync_body(), "admin"))


def test_shipping_and_tax_are_excluded_and_rate_is_snapshotted_once():
    service, store, woo, _ = setup_service()
    first = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))[1]
    commission = first["commissions"][0]
    assert commission["eligible_net_amount"] == "100.00"
    assert commission["commission_amount"] == "5.00"
    assert commission["commission_rate_snapshot"] == "0.050000"
    assert woo.order["shipping_total"] == "20.00"  # deliberately absent from the base
    store.affiliate["commission_rate"] = "0.100000"
    second = run(service.sync_order(
        store.affiliate_id, sync_body("affiliate-sync-order-1001-new"), "admin"))[1]
    assert second["commissions"][0]["commission_rate_snapshot"] == "0.050000"
    assert second["commissions"][0]["commission_amount"] == "5.00"


def test_identical_processing_is_idempotent_and_does_not_duplicate_order_line():
    service, store, _, _ = setup_service()
    first = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))
    second = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))
    assert first[1]["commissions"][0]["commission_id"] == second[1]["commissions"][0]["commission_id"]
    assert second[1]["replayed"] is True and store.sync_calls == 1 and len(store.commissions) == 1


def test_partial_and_full_refunds_adjust_then_reverse():
    service, store, woo, _ = setup_service()
    run(service.sync_order(store.affiliate_id, sync_body(), "admin"))
    woo.order["refunds"] = {"77": "25.00"}
    partial = run(service.sync_order(
        store.affiliate_id, sync_body("affiliate-sync-refund-partial"), "admin"))[1]["commissions"][0]
    assert partial["eligible_net_amount"] == "75.00" and partial["commission_amount"] == "3.75"
    woo.order["refunds"] = {"77": "100.00"}
    full = run(service.sync_order(
        store.affiliate_id, sync_body("affiliate-sync-refund-total"), "admin"))[1]["commissions"][0]
    assert full["status"] == "reversed" and full["commission_amount"] == "0.00"


def test_approve_reverse_withdrawal_balance_and_idempotency():
    service, store, _, audit = setup_service()
    commission = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))[1]["commissions"][0]
    approve = CommissionMutation.model_validate({"reason": "Return window reviewed",
                                                 "idempotency_key": "commission-approve-key-01"})
    available = run(service.transition(commission["commission_id"], "available", approve, "admin"))[1]
    assert available["commission"]["status"] == "available"
    withdrawal = WithdrawalCreate.model_validate({"amount": "5.00", "reason": "Manual payout request",
                                                  "idempotency_key": "withdrawal-create-key-01"})
    first = run(service.withdrawal(store.affiliate_id, withdrawal, "admin"))
    second = run(service.withdrawal(store.affiliate_id, withdrawal, "admin"))
    assert first[1]["withdrawal"]["withdrawal_id"] == second[1]["withdrawal"]["withdrawal_id"]
    assert second[1]["replayed"] is True and len(store.withdrawals) == 1
    another = withdrawal.model_copy(update={"idempotency_key": "withdrawal-create-key-02"})
    with pytest.raises(AuditEventError, match="INSUFFICIENT_AVAILABLE_BALANCE"):
        run(service.withdrawal(store.affiliate_id, another, "admin"))
    assert all(record["state"] in {"verified", "failed"} for record in audit.records.values())


def test_withdrawal_requires_requested_approved_paid_and_blocks_double_paid():
    service, store, _, audit = setup_service()
    commission = run(service.sync_order(store.affiliate_id, sync_body(), "admin"))[1]["commissions"][0]
    approve_commission = CommissionMutation.model_validate({
        "reason": "Return window reviewed", "idempotency_key": "commission-approve-admin-01"})
    run(service.transition(commission["commission_id"], "available", approve_commission, "admin"))
    withdrawal = run(service.withdrawal(store.affiliate_id, WithdrawalCreate.model_validate({
        "amount": "5.00", "reason": "Manual payout request",
        "idempotency_key": "withdrawal-admin-create-01"}), "admin"))[1]["withdrawal"]
    approval = WithdrawalMutation.model_validate({
        "reason": "Reviewed available balance", "idempotency_key": "withdrawal-admin-approve-01"})
    approved = run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "approved", approval, "admin"))[1]
    assert approved["withdrawal"]["status"] == "approved"
    payment = WithdrawalMutation.model_validate({
        "reason": "External transfer reconciled", "reference": "STAGING-REF-001",
        "idempotency_key": "withdrawal-admin-paid-0001"})
    paid = run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "paid", payment, "admin"))[1]
    replay = run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "paid", payment, "admin"))[1]
    assert paid["withdrawal"]["status"] == "paid" and replay["replayed"] is True
    different = payment.model_copy(update={"idempotency_key": "withdrawal-admin-paid-0002"})
    with pytest.raises(AuditEventError, match="INVALID_WITHDRAWAL_TRANSITION"):
        run(service.transition_withdrawal(withdrawal["withdrawal_id"], "paid", different, "admin"))
    actions = {row["action"] for row in audit.records.values()}
    assert {"withdrawal.approve", "withdrawal.paid"} <= actions


@pytest.mark.parametrize("approve_first", [False, True])
def test_cancel_withdrawal_releases_balance_and_is_audited(approve_first):
    service, store, _, audit = setup_service()
    commission = run(service.sync_order(
        store.affiliate_id, sync_body(), "admin"))[1]["commissions"][0]
    run(service.transition(commission["commission_id"], "available",
                           CommissionMutation.model_validate({
                               "reason": "Return window reviewed",
                               "idempotency_key": "commission-cancel-ready-01"}), "admin"))
    withdrawal = run(service.withdrawal(
        store.affiliate_id, WithdrawalCreate.model_validate({
            "amount": "5.00", "reason": "Manual payout request",
            "idempotency_key": "withdrawal-cancel-create-01"}), "admin"))[1]["withdrawal"]
    if approve_first:
        run(service.transition_withdrawal(
            withdrawal["withdrawal_id"], "approved",
            WithdrawalMutation.model_validate({
                "reason": "Reviewed available balance",
                "idempotency_key": "withdrawal-cancel-approve-01"}), "admin"))
    cancel = CommissionMutation.model_validate({
        "reason": "Administrative cancellation",
        "idempotency_key": "withdrawal-cancel-operation-01"})
    first = run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "cancelled", cancel, "admin"))[1]
    replay = run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "cancelled", cancel, "admin"))[1]
    assert first["withdrawal"]["status"] == "cancelled"
    assert replay["replayed"] is True
    assert store.commissions[(1001, 77)]["status"] == "available"
    assert any(
        row["action"] == "withdrawal.cancelled" and row["state"] == "verified"
        for row in audit.records.values())
    with pytest.raises(AuditEventError, match="IDEMPOTENCY_KEY_REUSED"):
        run(service.transition_withdrawal(
            withdrawal["withdrawal_id"], "cancelled",
            cancel.model_copy(update={"reason": "Different cancellation reason"}), "admin"))
    with pytest.raises(AuditEventError, match="INVALID_WITHDRAWAL_TRANSITION"):
        run(service.transition_withdrawal(
            withdrawal["withdrawal_id"], "cancelled",
            cancel.model_copy(update={"idempotency_key": "withdrawal-double-cancel-01"}),
            "admin"))


def test_paid_withdrawal_cannot_be_cancelled():
    service, store, _, _ = setup_service()
    commission = run(service.sync_order(
        store.affiliate_id, sync_body(), "admin"))[1]["commissions"][0]
    run(service.transition(commission["commission_id"], "available",
                           CommissionMutation.model_validate({
                               "reason": "Return window reviewed",
                               "idempotency_key": "commission-paid-cancel-01"}), "admin"))
    withdrawal = run(service.withdrawal(
        store.affiliate_id, WithdrawalCreate.model_validate({
            "amount": "5.00", "reason": "Manual payout request",
            "idempotency_key": "withdrawal-paid-cancel-create-01"}), "admin"))[1]["withdrawal"]
    run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "approved", WithdrawalMutation.model_validate({
            "reason": "Reviewed available balance",
            "idempotency_key": "withdrawal-paid-cancel-approve-01"}), "admin"))
    run(service.transition_withdrawal(
        withdrawal["withdrawal_id"], "paid", WithdrawalMutation.model_validate({
            "reason": "External transfer reconciled", "reference": "MANUAL-REF-001",
            "idempotency_key": "withdrawal-paid-cancel-paid-01"}), "admin"))
    with pytest.raises(AuditEventError, match="INVALID_WITHDRAWAL_TRANSITION"):
        run(service.transition_withdrawal(
            withdrawal["withdrawal_id"], "cancelled",
            CommissionMutation.model_validate({
                "reason": "Must not cancel paid",
                "idempotency_key": "withdrawal-paid-cancel-block-01"}), "admin"))


class SummaryPool:
    def __init__(self, row):
        self.row = row
        self.query = ""

    async def fetchrow(self, query, *_args):
        self.query = query
        return self.row


@pytest.mark.parametrize(
    ("earned", "reserved", "paid", "available"),
    [
        ("1.35", "1.35", "0.00", "0.00"),  # full reservation
        ("1.35", "1.00", "0.00", "0.35"),  # partial reservation
        ("3.00", "2.25", "0.00", "0.75"),  # one withdrawal, two commissions
        ("1.35", "0.00", "1.00", "0.35"),  # partial paid allocation
        ("1.35", "0.00", "0.00", "1.35"),  # cancelled allocation is released
    ],
)
def test_summary_uses_allocation_amounts_without_double_counting(
        earned, reserved, paid, available):
    store = PostgresAffiliateStore("postgresql://server-side-only")
    pool = SummaryPool({"pending": Decimal("0"), "available": Decimal(available),
                        "reserved": Decimal(reserved),
                        "paid": Decimal(paid), "reversed": Decimal("0"),
                        "total_commissions": 2, "total_orders_attributed": 1})
    store._pool = pool

    result = run(store.summary(str(uuid.uuid4())))

    assert result == {"pending": "0.00", "available": available, "reserved": reserved,
                      "paid": paid, "reversed": "0.00", "total_commissions": 2,
                      "total_orders_attributed": 1}
    assert Decimal(available) + Decimal(reserved) + Decimal(paid) == Decimal(earned)
    assert "sum(a.amount)" in pool.query
    assert "earned - reserved - paid AS available" in pool.query
    assert "w.status IN ('requested','approved')" in pool.query
    assert "w.status='paid'" in pool.query
    assert "cancelled" not in pool.query


def test_forbidden_commercial_fields_are_rejected():
    base = {"display_name": "Creator", "coupon_code": "CREATOR", "reason": "Approved creator",
            "idempotency_key": "affiliate-create-key-0004"}
    for field in ("price", "total", "payment_method", "transaction_id", "set_paid"):
        with pytest.raises(ValidationError):
            AffiliateCreate.model_validate({**base, field: "forbidden"})
