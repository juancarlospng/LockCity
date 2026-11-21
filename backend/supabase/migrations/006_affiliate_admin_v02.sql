begin;

-- Phase 2 administrative metadata. No payout credentials or banking data are
-- stored here; `payment_reference` is a short external/manual reference only.
alter table public.affiliate_commissions
  add column if not exists product_name text;

alter table public.affiliate_withdrawals
  add column if not exists approved_by text,
  add column if not exists approval_reason text,
  add column if not exists paid_by text,
  add column if not exists payment_reason text,
  add column if not exists payment_reference text;

alter table public.affiliate_withdrawals
  drop constraint if exists affiliate_withdrawals_approval_reason_length,
  add constraint affiliate_withdrawals_approval_reason_length
    check (approval_reason is null or char_length(approval_reason) between 3 and 500),
  drop constraint if exists affiliate_withdrawals_payment_reason_length,
  add constraint affiliate_withdrawals_payment_reason_length
    check (payment_reason is null or char_length(payment_reason) between 3 and 500),
  drop constraint if exists affiliate_withdrawals_payment_reference_length,
  add constraint affiliate_withdrawals_payment_reference_length
    check (payment_reference is null or char_length(payment_reference) between 2 and 200);

-- Preserve the server-only access model established by migration 005.
revoke all on table public.affiliate_commissions from anon, authenticated;
revoke all on table public.affiliate_withdrawals from anon, authenticated;
grant select, insert, update on table public.affiliate_commissions to service_role;
grant select, insert, update on table public.affiliate_withdrawals to service_role;

commit;
