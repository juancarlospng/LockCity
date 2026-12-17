# Lock City Operator Bridge

Version 0.3.0 retains the staging 0.2.2 authenticated order, email, and
read-only shipping-estimate routes and adds the Affiliate V03 Store API
extension `lock-city-referral`.

Configure `LOCK_CITY_AFFILIATE_REFERRAL_SECRET` as a server-side WordPress
constant or environment variable. It must match the staging storefront secret
and contain at least 32 random characters. Never expose it in JavaScript.

The checkout extension accepts only a signed token. It does not accept browser-
supplied affiliate IDs, commission rates, prices, totals, payment data, or PII.
