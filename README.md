# Lock City V2 return bridge

This plugin is source code for the PayPal return flow. Version 0.3.3 is a
production-promotion candidate and has not been installed by this change.

Before activation, define these server-side constants in WordPress without
committing their values:

- `LOCK_CITY_V2_URL` (`https://lock-city.vercel.app` in production)
- `LOCK_CITY_V2_BRIDGE_SECRET` (a random value of at least 32 characters,
  shared only with V2 as `CHECKOUT_BRIDGE_SECRET`)

The plugin accepts only the WooCommerce PayPal Payments wallet
(`ppcp-gateway`) and Standard Card Button (`ppcp-card-button-gateway`)
gateways. It leaves PayPal's success callback on WooCommerce. Once the PayPal
plugin has processed that callback, the bridge validates either the callback's
return URL or WooCommerce's final `order-received` endpoint. It then creates a
five-minute one-time result and posts it to `/order-confirmation`. V2 redeems the
code server-to-server and signs a short-lived HttpOnly result cookie. Order IDs,
keys, customer data, and credentials are not put in a return URL.

Cancellation goes through a fixed WooCommerce endpoint and returns to
`/checkout?payment=cancelled`; it never creates a paid confirmation.

Version 0.3.3 contains the narrowly scoped workaround for WooCommerce PayPal
Payments issue #4679. It can restore only the enabled
`ppcp-card-button-gateway`, only when that gateway is missing from the filtered
available-gateway list, only during `wc-ajax=ppc-return-url`, and only when
both WordPress Home URL and Site URL exactly match one of these values:

- `https://pruebasv2.lockcityclothes.com`
- `https://commerce.lockcityclothes.com`

It does not alter normal checkout gateway availability or any other gateway.

The browser redirect is never payment authority. The one-time result is read
back from WooCommerce and reports `paid` only when `WC_Order::is_paid()` is
true. `LOCK_CITY_V2_URL` is restricted to the approved HTTPS storefront hosts.
