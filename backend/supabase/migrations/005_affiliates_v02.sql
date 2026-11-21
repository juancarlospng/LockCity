begin;

-- Affiliate V02 is intentionally separate from the legacy promoters and
-- commission_ledger tables. WooCommerce remains the commercial source of truth.
create table if not exists public.affiliates (
  affiliate_id uuid primary key default gen_random_uuid(),
  display_name text not null check (char_length(display_name) between 1 and 200),
  status text not null default 'pending'
    check (status in ('pending', 'active', 'suspended', 'closed')),
  coupon_code text not null check (char_length(coupon_code) between 1 and 100),
  commission_rate numeric(7,6) not null default 0.05
    check (commission_rate >= 0 and commission_rate <= 1),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create unique index if not exists affiliates_coupon_code_unique
  on public.affiliates (lower(coupon_code));

create table if not exists public.affiliate_commissions (
  commission_id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(affiliate_id) on delete restrict,
  order_id bigint not null check (order_id > 0),
  order_line_id bigint not null check (order_line_id > 0),
  product_id bigint not null check (product_id > 0),
  eligible_net_amount numeric(12,2) not null check (eligible_net_amount >= 0),
  refunded_eligible_net_amount numeric(12,2) not null default 0
    check (refunded_eligible_net_amount >= 0),
  commission_rate_snapshot numeric(7,6) not null
    check (commission_rate_snapshot >= 0 and commission_rate_snapshot <= 1),
  commission_amount numeric(12,2) not null check (commission_amount >= 0),
  status text not null default 'pending'
    check (status in ('pending', 'available', 'reversed', 'reserved', 'paid')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (order_id, order_line_id)
);

create index if not exists affiliate_commissions_affiliate_status_idx
  on public.affiliate_commissions (affiliate_id, status, created_at);

create table if not exists public.affiliate_withdrawals (
  withdrawal_id uuid primary key default gen_random_uuid(),
  affiliate_id uuid not null references public.affiliates(affiliate_id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  status text not null default 'requested'
    check (status in ('requested', 'approved', 'paid', 'cancelled')),
  requested_at timestamptz not null default now(),
  approved_at timestamptz,
  paid_at timestamptz
);

-- Allocations let a withdrawal reserve an exact amount atomically without
-- splitting the immutable commission record or paying anything automatically.
create table if not exists public.affiliate_withdrawal_allocations (
  withdrawal_id uuid not null references public.affiliate_withdrawals(withdrawal_id) on delete restrict,
  commission_id uuid not null references public.affiliate_commissions(commission_id) on delete restrict,
  amount numeric(12,2) not null check (amount > 0),
  primary key (withdrawal_id, commission_id)
);

create index if not exists affiliate_withdrawal_allocations_commission_idx
  on public.affiliate_withdrawal_allocations (commission_id);

alter table public.affiliates enable row level security;
alter table public.affiliate_commissions enable row level security;
alter table public.affiliate_withdrawals enable row level security;
alter table public.affiliate_withdrawal_allocations enable row level security;

revoke all on table public.affiliates from anon, authenticated;
revoke all on table public.affiliate_commissions from anon, authenticated;
revoke all on table public.affiliate_withdrawals from anon, authenticated;
revoke all on table public.affiliate_withdrawal_allocations from anon, authenticated;

grant select, insert, update on table public.affiliates to service_role;
grant select, insert, update on table public.affiliate_commissions to service_role;
grant select, insert, update on table public.affiliate_withdrawals to service_role;
grant select, insert on table public.affiliate_withdrawal_allocations to service_role;

commit;
