# Checkout stability release gate

The WooCommerce cart is the only commercial source of truth. The browser keeps
editable form fields separately, but prices, coupons, shipping, tax, inventory
and totals are rendered only from the latest confirmed Woo cart response.

## Mutation contract

- Cart mutations are serialized through `checkoutOperationQueue`.
- Web Locks extend serialization across tabs when supported.
- Address edits are debounced and pending revisions are coalesced to the latest
  valid payload.
- A response may update the UI only when its customer fingerprint is still the
  latest intent.
- Browser requests have a bounded timeout. Mutating POST requests are not
  automatically replayed after an uncertain timeout.
- Shipping rates are hidden while the visible address differs from the Woo
  package destination.
- Standard/Economy is preferred when Woo has not retained a valid selection;
  Express is never forced.
- Address sync, shipping selection, payment preparation and payment execution
  use separate UI phases. Every phase ends in success, a recoverable error or a
  bounded timeout.

## Required checks

Run before every checkout release:

```text
npm run typecheck
npm test
npm run build
npm run test:e2e
```

The Playwright suite covers rapid address edits, ten consecutive country
changes, obsolete responses, 429/500/offline recovery, persisted-address
hydration, cart quantity refresh, unavailable shipping, Wallet/Card selection,
shared cart serialization and repeated payment clicks on desktop and mobile.

Run the live address/coupon/preparation matrix only against an approved Preview
whose `WC_STORE_URL` points to the isolated WooCommerce staging store:

```text
CHECKOUT_PREVIEW_URL=https://<approved-preview> node scripts/staging-checkout-matrix.mjs
```

The script uses product 3745 in a temporary anonymous staging cart, covers CH,
US, DE, FR, GB, ES, CA and DO, verifies apply/remove for the staging-only
`affiliate-test` coupon, queries payment preparation without executing it, and
clears the cart in a `finally` block. It never calls `/checkout/execute`.

An approved release also requires the isolated staging matrix and ten complete
PayPal Sandbox orders described in the checkout release runbook. Mocks and HTTP
200 responses never replace that commercial E2E evidence. Production QA must
stop before `/checkout/execute` and must create zero orders or payments.

## Source-of-truth rule

Production must be built from an exact remote commit. No checkout deployment may
depend on untracked files, an older branch that is not descended from current
Production, or a Preview whose commit cannot be identified.
