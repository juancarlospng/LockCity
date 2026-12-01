# Lock City staging catalog synchronization

This procedure copies catalog-only WooCommerce data from Production to staging.
Production remains read-only. It must never include customers, orders, users,
affiliates, commissions, credentials, sessions, payment data, or fulfillment data.

## Active catalog contract

- Public storefront: 27 products (8 Core, 2 Shop extras, 17 AW26).
- Product `2415` is not present in the Production catalog snapshot and is not in
  the public frontend allowlist.
- Products `3923` and `4102` are readable candidates but are excluded from the
  active AW26 set. Active AW26 contains exactly 17 products.

## Safety preflight

1. Confirm the destination host is `pruebasv2.lockcityclothes.com`.
2. Export and checksum a native WooCommerce staging catalog backup.
3. Install and activate the staging-only plugin in
   `wordpress/staging/lock-city-staging-catalog-import-guard/`.
4. Confirm the guard notice says outbound WooCommerce webhooks are blocked.
5. Confirm Printful is inactive, external emails are blocked, PayPal uses sandbox,
   and all Operator write flags are `false`.
6. Never preserve Production WordPress primary keys in the import.

## Build the controlled package

Use the native Production product CSV and the native staging backup:

```powershell
python tools/catalog_snapshot.py build `
  --source production-products.csv `
  --staging-backup staging-products-backup.csv `
  --output catalog-package `
  --live-source-base https://commerce.lockcityclothes.com/wp-json/wc/store/v1 `
  --staging-store-api https://pruebasv2.lockcityclothes.com/wp-json/wc/store/v1
```

The builder:

- filters to the 17 active AW26 parents and their existing variations;
- removes WordPress IDs;
- retains source IDs only in `_lock_city_source_product_id`;
- excludes Printful integration metadata;
- sets `_wc_facebook_sync_enabled=no`;
- removes unreachable source image URLs instead of inventing media;
- excludes already-present parents from the parent import;
- emits a JSON manifest with counts and SHA-256 checksums.

Review the manifest before any write. A rerun must not introduce new parent rows
when staging already contains the catalog.

## Two-phase import

1. Import `aw26-parents-import.csv` with **Update existing products disabled**.
2. Read back the new staging parent IDs and create a reviewed mapping from each
   Production source ID to its staging parent ID.
3. Resolve variation parents:

```powershell
python tools/catalog_snapshot.py finalize-variations `
  --template catalog-package/aw26-variations-template.csv `
  --mapping catalog-package/parent-mapping.json `
  --output catalog-package/aw26-variations-import.csv
```

4. Import `aw26-variations-import.csv` with **Update existing products disabled**.
5. Do not retry an uncertain or partially failed import blindly. Read back first.

The validated 2026-11-30 staging import created 11 missing parents after 6 had
already been imported, then imported 161 variations. The complete result was 17
parents, 161 variations, and no duplicated SKU.

## Read-back validation

```powershell
python tools/verify_catalog_import.py `
  --source production-products.csv `
  --mapping catalog-package/parent-mapping.json `
  --store-api https://pruebasv2.lockcityclothes.com/wp-json/wc/store/v1
```

PASS requires:

- 17 parents and 161 variations;
- exact parent names and product types;
- exact variation SKU sets and counts;
- matching regular prices, stock state, and attribute combinations;
- every imported image URL reachable;
- zero reported issues.

Also verify publish/hidden visibility in WooCommerce admin, Operator returns the
17-product active set, and Preview uses only staging Woo, Operator, database,
bridge, sandbox payment configuration, and disabled email/payout settings.

## Rollback

- Code: promote the recorded previous Vercel deployment.
- Import: keep the pre-import staging CSV backup. Do not delete products
  automatically; reconcile by `_lock_city_source_product_id` and SKU first.
- External delivery: keep the import guard active until read-back and Preview QA
  finish. Deactivate it only after imports are complete.
- If any outbound webhook, email, fulfillment, payment, or Production write is
  observed, stop immediately and treat the run as failed.
