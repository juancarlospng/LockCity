# Lock City production baseline

Verified read-only on 2026-12-09 and re-verified directly against the installed
Production files on 2026-12-17. This document records deployed state; it does
not authorize deployment or mutation.

## Currently deployed

| Component | Production identity | Source / artifact |
| --- | --- | --- |
| Frontend | `dpl_3yVZCQKmgcf5aMShjP4ZE45iF8Wu` (`lockcityclothes.com`, Ready, Production) | commit `d605c409f613b83fbdb38580f8d5d915f1c2cb5f` |
| Operator | `dpl_4uR6CwW9cmhoe8iGtLY6LJR4vQ6n` (`lock-city-operator-blueether.vercel.app`, Ready, Production) | commit `0bca493b72f350c9bdb831e885de6bc32f8c85cc` |
| Operator Bridge | 0.3.0, active | byte-exact tag `production/operator-bridge-0.3.0-exact-20261217`; snapshot commit `a416b219db55ba1f08469175e3705846a2fc3aac` |
| AW26 Pre-order | 0.4.9, active | byte-exact tag `production/aw26-preorder-0.4.9-exact-20261217`; snapshot commit `631efd43cfc6249826f42bb71ca1f5022272e78f` |
| Return Bridge | 0.3.3, active | byte-exact tag `production/return-bridge-0.3.3-exact-20261217`; snapshot commit `86fa741685177349822aedb2e48444f182191649` |
| WooCommerce | 11.1.2 | WordPress Production plugin inventory |
| WooCommerce PayPal Payments | 4.1.3 | WordPress Production plugin inventory |

Production database migrations 005, 006, 007 and 008 were applied and verified
during the approved V02–V04 releases. No migration is part of the checkout
candidate.

## Production plugin artifact hashes

| Plugin | File | Bytes | SHA-256 |
| --- | --- | ---: | --- |
| Operator Bridge 0.3.0 | `lock-city-operator-bridge.php` | 25,601 | `531d31df9f33a74920a350082cda4d3bfd9316fd7b99f1ef31e8598142ef3569` |
| Operator Bridge 0.3.0 | `README.md` | 594 | `103a983989df3157fb1d2182e996dee77e41b717933672cf3c963d876c03e5ce` |
| AW26 Pre-order 0.4.9 | `lock-city-aw26-preorder.php` | 25,572 | `dd54642d16f9582069263b2be537968db534dcc51359f900fe642b50feed5193` |
| AW26 Pre-order 0.4.9 | `README.md` | 2,929 | `b48681225e805ae9c40630579e8e6e786d3549fbb9f7328dbf5bef5754ea67c8` |
| Return Bridge 0.3.3 | `lock-city-v2-return-bridge.php` | 13,650 | `ef0e72333832c943a3bbe795831c4307a6ede6a209b8c7c44827ea3610ef6e9d` |
| Return Bridge 0.3.3 | `README.md` | 1,968 | `1513624ba72d8a583d067f54a0c8f55bc949d5238b2c26fe68167b071710f934` |

The Production editor source, local recovery copy and the 2026-12-17 Git blobs
were compared byte-for-byte. Searches found secret *names* and secret-loading
code, but no embedded credentials, personal data or secret values.

The original 2026-12-09 tags remain available and were not moved or deleted.
Their source text is content-equivalent to Production after newline
normalization, but their blobs use CRLF while the installed files use LF. The
2026-12-17 `*-exact-*` tags above preserve the installed bytes and therefore
reproduce the recorded SHA-256 values exactly.

## Candidate and staging state

| Component | Candidate / staging identity | Status |
| --- | --- | --- |
| Frontend checkout | `6312d0013dfe3714f9f9dc381f54b9ae17a6c94f`; Preview `dpl_EBVXFfDo7jTrXkyb6WzbjSrNBvkm` | checkout stability candidate |
| Return Bridge | 0.3.4 at branch HEAD `37201d1f0098a99d9e98b502a109466423081848` | installed and active on staging; source tests 16/16 |
| Operator staging | `dpl_CiW4mMtuv61zUjaDx76KvUjzgTtj` | Preview, Ready |
| Return Bridge release ZIP | `artifacts/releases/lock-city-v2-return-bridge-0.3.4.zip` | SHA-256 `09ea4568d7c285b0d26c2ce2f885742bdfa3d5144f5aa9e6799d4ee4804e3a7d` |

The tested staging ZIP contains the exact Git files:

- `lock-city-v2-return-bridge.php`: SHA-256
  `116f06c6f7a63cceeeec54b199ee5903726e4ab861f0837d7c80e2620d17b3590`.
- `README.md`: SHA-256
  `2b451b4e0142d2036ec7581375ce1a997ab3214a8e32e1423d5f625372a94cef`.

## Relevant differences

### Operator Bridge 0.3.0 versus tracked 0.3.1

- 0.3.1 accepts Woo's optional empty referral token as direct traffic while
  still rejecting a non-empty invalid token.
- 0.3.0 retains the authenticated, read-only shipping estimate endpoint.
- 0.3.1 removes that estimate endpoint and its isolated in-memory shipping
  session helper.
- Authentication, `manage_woocommerce`, order/email idempotency and signed V03
  attribution otherwise remain represented.

Production remains on 0.3.0. It must not be replaced by 0.3.1 as part of the
checkout release without a separately approved dependency decision.

### AW26 Pre-order 0.4.9 versus candidate-tree 0.4.3

Production 0.4.9 adds the November 11–22 window, post-campaign standard-retail
behavior, exact staging/Production target checks, controlled product 4067 test
guards, observability, Store API metadata and the associated checkout rules.
The installed 0.4.9 is therefore the commercial source of truth and must remain
unchanged during the checkout release.

### Return Bridge 0.3.3 versus 0.3.4

0.3.4 preserves Production 0.3.3 origin/HTTPS allowlists, signed one-time
results, gateway restoration scope and open-redirect protections. It adds the
validated Standard Card failed-return recovery, retry item/coupon restoration,
and replay-safe result redemption described in
`docs/RETURN_BRIDGE_0_3_4_CONSOLIDATION.md`.

## Required Production variables

Values are never stored here.

Frontend required names:

- `SITE_URL`
- `WC_STORE_URL`
- `CHECKOUT_BRIDGE_SECRET`
- `CHECKOUT_RETURN_SECRET`
- `PAYPAL_CARD_EXECUTION_ENABLED`
- `PAYPAL_WALLET_EXECUTION_ENABLED`
- `LOCK_CITY_AFFILIATE_REFERRAL_SECRET`
- the existing reCAPTCHA configuration names documented by the frontend

Operator required names remain those documented in `backend/OPERATOR_API.md`,
including `DATABASE_URL`, Operator session/auth variables, Woo REST variables
and write flags. The checkout release does not change Operator variables.

## Component dependencies

- The frontend Store API proxy requires `WC_STORE_URL` to be the exact
  WooCommerce Production origin.
- Return Bridge and frontend must share the configured bridge secret.
- Return Bridge 0.3.4 is compatible with PayPal gateway IDs `ppcp-gateway` and
  `ppcp-card-button-gateway` from WooCommerce PayPal Payments 4.1.3.
- AW26 0.4.9 remains authoritative for product-window and order metadata rules.
- V03 signed referral data requires the frontend referral secret and Operator
  Bridge referral extension to agree.

## Proposed deployment order (not authorized here)

1. Confirm Production payment flags and all required variable presence on the
   active frontend deployment.
2. Confirm no checkout is in a maintenance window and retain the current plugin
   artifact for immediate restoration.
3. Update only Return Bridge 0.3.3 to the exact tested 0.3.4 ZIP.
4. Verify the authenticated result endpoint rejects an unauthenticated request,
   and verify WordPress health without creating an order.
5. Deploy only the frontend from the final authorized commit.
6. Run non-mutating smoke checks, then one separately authorized legitimate
   commercial validation if required.

Updating the bridge first is compatible with the current frontend because its
existing signed success path is preserved. Rolling the frontend back while
0.3.4 remains installed is also compatible for the same reason.

## Rollback

1. Stop new checkout execution only if a critical regression requires it; do
   not change unrelated Operator flags.
2. Restore the previous frontend deployment
   `dpl_3yVZCQKmgcf5aMShjP4ZE45iF8Wu`.
3. If the bridge itself is implicated, restore the exact 0.3.3 snapshot from
   tag `production/return-bridge-0.3.3-exact-20261217`.
4. Leave Operator, Operator Bridge 0.3.0, AW26 0.4.9, database and migrations
   untouched.
5. Recheck cart recovery, checkout availability and signed return rejection.

Never restore the database automatically for this release.
