# LOCK CITY — Architecture

## Two coordinated layers

**DOM interface** (semantic HTML, SEO, a11y, commerce): navigation, headings,
product UI, filters, forms, cart drawer. All critical information lives in DOM.

**WebGL experience** (Three.js via R3F, dynamically imported): hero city,
districts spatial selector. Progressive enhancement only — every canvas has
`role="img"`, an aria label, and a static fallback. Purchasing never depends
on WebGL.

## Project structure

```
app/
  layout.tsx            fonts, GTM (conditional), providers, nav, footer, cart, cursor
  template.tsx          fast route transition
  page.tsx              homepage scenes (Loader, Hero, LatestDrop, Districts,
                        TheCity=LOCKED IN, People, Archive, Transmissions, Join)
  shop|archive|city|journal/page.tsx
  collections/[slug]/page.tsx   district header + products via adapter
  product/[slug]/page.tsx       commercial product page (when catalog live)
  not-found.tsx         branded 404
  store/[...path]/route.ts      WooCommerce Store API same-origin proxy (503 if unset)
  join/route.ts                 newsletter subscription endpoint (503 until provider)
components/
  Navigation, MobileMenu, SearchOverlay (live store search), CartDrawer,
  Cursor, Media (procedural architectural graphic), ProductCard, ProductDetail,
  ShopGrid, EmptyState, Reveal/MaskText, Marquee, StatusBadge, Newsletter, Footer,
  AnalyticsRouteTracker
  home/  Loader, Hero, LatestDrop, Districts, TheCity, People, ArchiveTeaser,
         Transmissions
  three/ SceneCanvas (perf manager), HeroScene, DistrictScene
lib/
  types.ts        Product/ProductVariant with stable identifiers
                  (lock/woo/printful ids + SKU), Drop, Transmission, Person,
                  CartItem (mapped from WooCommerce cart responses)
  districts.ts    structural IA (CORE/DROP/COLLAB/ARCHIVE)
  commerce.ts     CommerceAdapter → WooCommerceAdapter | EmptyCommerceAdapter
  analytics.ts    typed GA4/GTM dataLayer events + purchaseOnce guard
  attribution.ts  first-touch UTM/promoter/coupon/referrer capture
  newsletter.ts   SubscriptionProvider abstraction (Null → Klaviyo later)
  cart-core.ts    Store API cart mapping, validation and same-origin client
  cart.tsx        WooCommerce-backed cart context, analytics-instrumented
backend/ (FastAPI, platform service)
  server.py       POST /api/webhooks/woocommerce — HMAC-SHA256 signature
                  validation, topic allowlist, idempotent persistence via
                  unique delivery_id in MongoDB, 503 fail-closed
  supabase/migrations/001_initial_schema.sql — Lock City OS schema (12
                  entities, RLS enabled, service-role only)
```

## Source of truth rules

WooCommerce = catalog/orders/revenue · Printful = fulfillment/cost ·
GA4 = behavior · Supabase = operational intelligence · Lock City AI =
analysis only (later). The frontend never duplicates the catalog; it maps
WooCommerce data through the adapter with stable identifiers.

`lib/merchandising.ts` is a temporary launch visibility layer. It groups stable
WooCommerce product IDs into Core, Shop extras, active Drop and Legacy without
copying names, prices, images, stock or other commercial data. An Admin API or
WooCommerce-managed collection should replace this allowlist when merchandising
management is available.

## Commerce flow (launch path)

1. Set server-only `WC_STORE_URL` → catalog, collections, search and cart go live.
2. `/store/*` keeps WooCommerce's Cart-Token in an HttpOnly same-site cookie;
   the browser receives cart data but never receives or stores the token itself.
3. `/checkout` updates the WooCommerce customer address, selects only returned
   shipping rates and displays WooCommerce totals. PayPal payload preparation is
   active; the order-creating POST remains gated off by default.
4. PayPal returns to WooCommerce first. The versioned WordPress bridge validates
   the real order and payment and posts a one-time opaque code to V2; V2 never
   trusts browser query parameters as proof of payment.

5. WooCommerce webhooks → backend `/api/webhooks/woocommerce` → MongoDB
   (now) → n8n/Supabase sync (P1).

Checkout cart mutations are serialized in one browser queue shared by the cart
drawer and checkout. Address revisions are debounced, pending revisions are
coalesced, stale responses are ignored, and each request has a bounded timeout.
See `CHECKOUT-QA.md` for the permanent release gate and E2E requirements.

## Three.js performance

- `next/dynamic` with `ssr:false` for every scene — Three.js is excluded from
  the initial bundle; a static gradient poster renders first
- `useQuality()` tiers HIGH/MEDIUM/LOW/STATIC (cores, memory, viewport)
- DPR caps, instanced building grid, no post-processing, particles 900/500/220
- Render loop pauses when canvas leaves viewport (IntersectionObserver) AND
  when the tab is hidden (`visibilitychange`)
- STATIC fallback for weak devices / reduced-motion / no WebGL

## Analytics

Events: page_view (SPA-aware), view_home, enter_city, view_collection,
view_item, select_size, add_to_cart, view_cart, remove_from_cart,
begin_checkout, purchase (deduplicated), email_signup, interact_3d.
All carry first-touch attribution metadata. Nothing loads until
`NEXT_PUBLIC_GTM_ID` is set; consent defaults are queued before GTM starts.

## Security

- Admin WooCommerce keys + webhook secret: server-only env vars
- Store API proxy: public surface by design, no credentials
- Webhooks: raw-body HMAC validation, constant-time compare, idempotency keys
- Supabase: RLS on all tables, no public policies, service-role only
- Financially sensitive actions (payouts, refunds, pricing) require the
  `approvals` table — never automatic

## Affiliate referral cookie

`GET /r/{slug}` resolves an active affiliate through the authenticated Operator
API, signs a minimal attribution token, stores it in the first-party HttpOnly
cookie `lc_aff_ref`, and redirects only to an allowlisted internal path. The
cookie lasts 30 days and uses last-touch only when another valid affiliate link
is visited. Direct, Google, and ordinary site navigation leave it unchanged.

The token contains only affiliate UUID, canonical slug, attribution timestamp,
expiry, and format version. It contains no name, email, commission rate, or
customer data. The server verifies it again at checkout and WooCommerce verifies
the same HMAC before writing order metadata.

This cookie is used to attribute sales and calculate affiliate compensation, not
for cross-device identification or general analytics. Whether consent is legally
required depends on jurisdiction and the site's exact disclosures; update the
Privacy and Cookie Policies before Production rollout and obtain jurisdiction-
specific legal review rather than treating this technical note as legal advice.

## Asset pipeline (future)

Real campaign/product photography replaces the procedural `Media` graphic.
Prefer optimized GLB/glTF for future hero-product VIEW IN 3D; mobile
performance outranks cinematic weight.
