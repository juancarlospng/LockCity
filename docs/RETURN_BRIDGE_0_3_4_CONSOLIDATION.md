# Return Bridge 0.3.4 consolidation

Date: 2026-12-09

## Inputs

| Source | Version | SHA-256 | Role |
| --- | --- | --- | --- |
| Candidate `6312d0013dfe3714f9f9dc381f54b9ae17a6c94f` | 0.2.9 | `224fe7204d0160d8d47c03155bb302a6f460504b8272c372d41368add7e419d5` | Standard Card failure recovery, bounded cart restoration and idempotent result redemption |
| Installed Production copy | 0.3.3 | `ef0e72333832c943a3bbe795831c4307a6ede6a209b8c7c44827ea3610ef6e9d` | Production URL, host, gateway lookup and secret hardening |
| Consolidated Git source | 0.3.4 | `116f06c6f7a63cceeeec54b199ee5903726e4ab861f0837d7c80e2620d17b3590` | Combined implementation; not installed on Production by this change |

The recovered local 0.3.3 file and the file read from the WordPress Production
plugin editor were byte-identical. A recoverable read-only copy was preserved
outside Git before consolidation.

## Functional decision matrix

| Capability | Preserved implementation | Reason |
| --- | --- | --- |
| Frontend return URL validation | Production 0.3.3 | HTTPS-only Lock City host allowlist; rejects user info, query strings and fragments |
| Bridge authentication | Production 0.3.3 | Deployment constant takes precedence over the optional WordPress setting |
| Standard Card gateway restoration | Production 0.3.3 | Exact commerce host, matching home/site URL, exact PayPal return endpoint and safe gateway registry lookup |
| Wallet and Standard Card support | Combined | Both known PayPal gateway identifiers remain allowlisted |
| Successful payment confirmation | Combined | The server resolves the order and only reports `paid` when WooCommerce reports `is_paid()` |
| Declined Standard Card handoff | Candidate 0.2.9, further scoped | Uses the PayPal order token to find exactly one failed Standard Card order and now requires the exact allowlisted return context |
| Failed cart restoration | Candidate 0.2.9 | Restores only bounded product/variation IDs, quantities and sanitized coupon codes; WooCommerce revalidates commercial data |
| Result replay protection | Candidate 0.2.9 | The opaque handoff code is random, short-lived and one-time; a five-minute retry cache contains only an already verified, non-sensitive result |
| Duplicate prevention | Candidate 0.2.9 | A repeated result redemption cannot replay checkout, order creation or capture |
| Return and cancel redirects | Combined | Fixed internal WordPress endpoints and allowlisted frontend handoff prevent open redirects |
| Logging | No new logging | No credentials, order keys, customer data or card data are added to logs |

## Validation

- Return Bridge regression tests: 16/16 pass.
- Full frontend suite: 155/155 pass.
- TypeScript typecheck: pass.
- Next.js production build: pass.
- `git diff --check`: pass.
- WordPress/PHP staging installation and activation: pass; WordPress replaced
  0.2.9 with 0.3.4 without an activation or fatal error.
- Protected checkout-result endpoint after installation: pass; an
  unauthenticated POST was rejected with HTTP 401 `lock_city_unauthorized`.
- Staging checkout availability after installation: pass; HTTP 200.

## Source-of-truth audit

- Frontend Production commit `d605c409f613b83fbdb38580f8d5d915f1c2cb5f` exists in local and remote Git history.
- Operator Production commit `0bca493b72f350c9bdb831e885de6bc32f8c85cc` exists in local and remote Git history.
- Return Bridge 0.3.3 was not reproducible from the candidate commit; 0.3.4 resolves this gap once this branch is committed and published.
- Operator Bridge 0.3.0 is not present as an exact version in the inspected Git history; current tracked source is 0.3.1.
- AW26 Pre-order 0.4.9 exists as a local Production source copy, but the inspected Git history ends at 0.4.3.

The final Production release gate must remain blocked until the new branch is
published, 0.3.4 is linted and validated in staging, and the two remaining
plugin source-of-truth gaps are reconciled without changing Production behavior.
