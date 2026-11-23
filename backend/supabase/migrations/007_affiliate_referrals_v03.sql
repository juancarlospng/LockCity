begin;

-- Affiliate V03 adds first-party referral links while retaining the V02
-- coupon attribution path as a compatibility fallback.
alter table public.affiliates
  add column if not exists referral_slug text;

alter table public.affiliates
  alter column coupon_code drop not null;

alter table public.affiliates
  drop constraint if exists affiliates_referral_slug_format,
  add constraint affiliates_referral_slug_format
    check (
      referral_slug is null
      or (
        char_length(referral_slug) between 2 and 80
        and referral_slug = lower(referral_slug)
        and referral_slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$'
      )
    ),
  drop constraint if exists affiliates_attribution_method_required,
  add constraint affiliates_attribution_method_required
    check (coupon_code is not null or referral_slug is not null);

create unique index if not exists affiliates_referral_slug_unique
  on public.affiliates (lower(referral_slug))
  where referral_slug is not null;

-- Keep the same server-only access boundary established in V02.
alter table public.affiliates enable row level security;
revoke all on table public.affiliates from anon, authenticated;
grant select, insert, update on table public.affiliates to service_role;

commit;
