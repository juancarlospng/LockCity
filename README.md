# Lock City AW26 Pre-order

Server-side WooCommerce enforcement for the AW26 pre-order flow. It keeps all
prices in a fixed product allowlist, applies them during cart total calculation,
rejects mixed carts, discounts and excluded products, and writes trusted order
metadata during Store API checkout.

Version 0.4.9 treats the end of the campaign as a pricing transition, not a
product shutdown. After `2026-11-22T23:59:59Z`, active AW26 products continue
as ordinary WooCommerce retail: stored Woo prices, normal coupon/cart rules,
and no pre-order metadata or fulfillment hold. The excluded product IDs remain
blocked and no stored product price is rewritten.

The plugin defaults to closed. Opening the controlled sales window requires this
server-side constant in WordPress configuration:

```php
define( 'AW26_PREORDER_SALES_ENABLED', true );
```

Version 0.4.5 adds a separate, fail-closed production-controlled mode. It can
open only canonical product 4067 (including its variations) and only when the
WordPress Home URL and Site URL are both exactly
`https://commerce.lockcityclothes.com` and the WordPress environment type is
`production`:

```php
define( 'AW26_PREORDER_CONTROLLED_MODE', true );
define( 'AW26_PREORDER_CONTROLLED_PRODUCT_ID', 4067 );
```

The controlled mode does not require or activate
`AW26_PREORDER_SALES_ENABLED`. A missing, malformed or different product ID,
an unexpected environment, or any Home/Site URL mismatch closes the controlled
runtime without falling back to normal AW26 sales. Remove the product constant
and set the mode to `false` immediately after an authorized validation.

Do not enable it until the authorized product is `publish + hidden`, V2 has the
matching server-side flag enabled, and the payment execution flag is enabled for
the controlled test environment. Printful remains configured for manual order
confirmation; this plugin does not call or modify Printful.

Version 0.4.5 also provides the headless reCAPTCHA bridge used by V2. Google
runs on the WooCommerce origin, only a short-lived proof is sent to V2, and the
v2/v3 secret keys remain inside WordPress. Override the allowed parent only when
the production V2 origin changes:

```php
define( 'LOCK_CITY_V2_ORIGIN', 'https://lock-city.vercel.app' );
```

For authenticated, read-only operational checks, version 0.4.5 exposes
`GET /wp-json/wc/v3/lock-city/preorder/status`. It returns only the effective
pre-order switch, WordPress environment type and check time. The route requires
the WooCommerce management capability and never returns configuration contents,
paths or credentials.

The administrator-controlled staging test switch remains available under
WooCommerce > AW26 Staging Test. It defaults off, is limited to canonical product
4067, and remains inert unless both the WordPress Home URL and Site URL are exactly
`https://pruebasv2.lockcityclothes.com`. It does not alter campaign dates or rules.
