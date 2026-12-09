# Lock City V2 return bridge

Version 0.3.4 is the consolidated source of truth for the Lock City PayPal
return flow. It combines the host, URL and secret hardening recovered from the
Production 0.3.3 plugin with the verified Standard Card failure recovery and
idempotent result transport validated in staging. Committing this source does
not install or activate it on WordPress.

Before activation, define these server-side constants in WordPress without
committing their values:

- `LOCK_CITY_V2_URL` (`https://lock-city.vercel.app` in production)
- `LOCK_CITY_V2_BRIDGE_SECRET` (a random value of at least 32 characters,
  shared only with V2 as `CHECKOUT_BRIDGE_SECRET`)

The plugin leaves PayPal's success callback on WooCommerce. Once the PayPal
plugin has processed that callback, the bridge validates either the callback's
return URL or WooCommerce's final `order-received` endpoint. It then creates a
five-minute opaque result and posts it to `/order-confirmation`. V2 redeems the
code server-to-server and signs a short-lived HttpOnly result cookie. A verified
non-sensitive redemption remains idempotent for those five minutes so a lost
network response can be retried without replaying checkout. Order IDs, keys,
customer data, and credentials are not put in a return URL.

The frontend handoff is restricted to HTTPS Lock City hosts. The PayPal
Payments 4.1.x Standard Card gateway workaround runs only on the exact staging
and Production commerce hosts, only when `home_url()` and `site_url()` match,
and only for the plugin's `ppc-return-url` callback. The deployment-managed
`LOCK_CITY_V2_BRIDGE_SECRET` constant always takes precedence over the optional
WordPress setting.

Cancellation goes through a fixed WooCommerce endpoint and returns to
`/checkout?payment=cancelled`; it never creates a paid confirmation.

Standard Card failures are captured only after WooCommerce marks the matching
PayPal order failed. The bridge returns a verified failed result to V2, where
the shopper may explicitly restore the failed order's product IDs and
quantities. WooCommerce revalidates current products, prices and availability;
no customer, payment or order-key data is exposed to the browser.
