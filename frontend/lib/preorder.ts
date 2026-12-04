import type { Attribution } from "./attribution";
import type { CartItem, ProductPreorder } from "./types";
import {
  AW26_EXCLUDED_PRODUCT_IDS,
  AW26_PRODUCT_ID_BY_SLUG,
  AW26_PRODUCT_IDS,
} from "./merchandising";

export const AW26_PREORDER_START = "2026-11-11T00:00:00Z";
export const AW26_PREORDER_END = "2026-11-22T23:59:59Z";
export const AW26_PREORDER_TIMEZONE = "UTC";

// This switch is intentionally independent from the visibility flags used for
// visual QA. Turning AW26 on in V2 must never open sales by itself.
export const AW26_PREORDER_SALES_ENABLED = false;
export const AW26_CONTROLLED_TEST_PRODUCT_ID = 4067;
export const AW26_CONTROLLED_TEST_VARIATION_ID = 4070;
export const AW26_CONTROLLED_TEST_PRICE = 43.10;

type Environment = Record<string, string | undefined>;

function exactOrigin(value: string | undefined, expected: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.origin === expected && (url.pathname === "" || url.pathname === "/")
      && !url.search && !url.hash && !url.username && !url.password;
  } catch {
    return false;
  }
}

/** Exact, temporary production guard. The normal AW26 price table is untouched. */
export function controlledTestPriceModeEnabled(env: Environment = process.env): boolean {
  return env.AW26_PREORDER_CONTROLLED_TEST_PRICE === "true"
    && env.VERCEL_ENV === "production"
    && exactOrigin(env.SITE_URL, "https://lockcityclothes.com")
    && exactOrigin(env.WC_STORE_URL, "https://commerce.lockcityclothes.com")
    && env.AW26_PREORDER_SALES_ENABLED === "true"
    && env.AW26_PREORDER_TEST_MODE === "true"
    && env.AW26_PREORDER_TEST_PRODUCT_ID === String(AW26_CONTROLLED_TEST_PRODUCT_ID);
}

export function controlledTestPriceForVariation(
  productId: number | undefined,
  variationId: number | undefined,
  env: Environment = process.env,
): number | undefined {
  return controlledTestPriceModeEnabled(env)
    && productId === AW26_CONTROLLED_TEST_PRODUCT_ID
    && variationId === AW26_CONTROLLED_TEST_VARIATION_ID
    ? AW26_CONTROLLED_TEST_PRICE
    : undefined;
}

type PriceDefinition = {
  name: string;
  regularPrice: number;
  preorderPrice: number;
};

export const AW26_PREORDER_PRICES: Readonly<Record<number, PriceDefinition>> = {
  3823: { name: "LC Code Quarter-Zip Sweatshirt", regularPrice: 78, preorderPrice: 69 },
  3854: { name: "LC Code Oversized Hoodie", regularPrice: 84, preorderPrice: 75 },
  3915: { name: "Lockmark Ribbed Beanie", regularPrice: 36, preorderPrice: 32 },
  3932: { name: "Lockmark Luxe Bra", regularPrice: 58, preorderPrice: 52 },
  3941: { name: "Lockmark Fleece Shorts", regularPrice: 56, preorderPrice: 50 },
  3950: { name: "Lock City Mascot Youth Hoodie", regularPrice: 48, preorderPrice: 43 },
  3973: { name: "Lockmark Embroidered Socks", regularPrice: 42, preorderPrice: 38 },
  3979: { name: "Lockmark T-Shirt", regularPrice: 52, preorderPrice: 46 },
  3996: { name: "LC Code Athletic Shorts", regularPrice: 64, preorderPrice: 57 },
  4005: { name: "Dreamers Crest Sweater", regularPrice: 84, preorderPrice: 75 },
  4022: { name: "Lockmark Sport Shirt", regularPrice: 48, preorderPrice: 43 },
  4040: { name: "LC Code Corduroy Cap", regularPrice: 42, preorderPrice: 38 },
  4048: { name: "Lockmark Windbreaker", regularPrice: 52, preorderPrice: 46 },
  4067: { name: "LC ICE DAY Sweatshirt", regularPrice: 89, preorderPrice: 79 },
  4084: { name: "Lockmark Athletic Shorts", regularPrice: 64, preorderPrice: 57 },
  4093: { name: "Lockmark Corduroy Cap", regularPrice: 42, preorderPrice: 38 },
  4143: { name: "Lockmark Fleece Sweatpants", regularPrice: 72, preorderPrice: 64 },
};

export const AW26_PREORDER_POLICY = Object.freeze({
  commerceMode: "PRE_ORDER" as const,
  preorderStart: AW26_PREORDER_START,
  preorderEnd: AW26_PREORDER_END,
  timezone: AW26_PREORDER_TIMEZONE,
  chargeAtOrder: true,
  allowCoupons: false,
  allowAffiliateDiscount: false,
  allowAffiliateAttribution: true,
  allowCancellation: false,
  allowMixedCart: false,
  fulfillmentHold: true,
  fulfillmentDate: null,
  affiliateCommissionRate: null,
  commission_amount: null,
  commission_status: "PENDING" as const,
});

const aw26Ids = new Set<number>(AW26_PRODUCT_IDS);
const excludedAw26Ids = new Set<number>(AW26_EXCLUDED_PRODUCT_IDS);

export type PreorderRuntimeConfiguration = {
  salesEnabled: boolean;
  allowedProductId?: number;
  allowOutsideWindow?: boolean;
};

export type Aw26SalesPhase = "BEFORE_PREORDER" | "PREORDER" | "STANDARD";

/**
 * The AW26 campaign becomes ordinary retail after the pre-order window. The
 * end date removes the campaign price and restrictions; it does not close the
 * products.
 */
export function aw26SalesPhase(now: Date = new Date()): Aw26SalesPhase {
  const timestamp = now.getTime();
  if (!Number.isFinite(timestamp) || timestamp < Date.parse(AW26_PREORDER_START)) {
    return "BEFORE_PREORDER";
  }
  if (timestamp <= Date.parse(AW26_PREORDER_END)) return "PREORDER";
  return "STANDARD";
}

/**
 * Resolves the server-side AW26 sales mode without allowing an invalid
 * controlled-test configuration to fall through to general sales.
 */
export function preorderRuntimeConfiguration(
  env: Environment = process.env,
): PreorderRuntimeConfiguration {
  if (env.AW26_PREORDER_SALES_ENABLED !== "true") return { salesEnabled: false };

  if (env.AW26_PREORDER_TEST_MODE === "true") {
    const rawProductId = env.AW26_PREORDER_TEST_PRODUCT_ID?.trim() ?? "";
    if (!/^\d+$/.test(rawProductId)) return { salesEnabled: false };
    const productId = Number(rawProductId);
    if (!Number.isSafeInteger(productId) || !aw26Ids.has(productId) || excludedAw26Ids.has(productId)) {
      return { salesEnabled: false };
    }
    return { salesEnabled: true, allowedProductId: productId, allowOutsideWindow: true };
  }

  // General sales must be explicitly selected. Missing or malformed mode
  // values fail closed instead of silently widening product availability.
  if (env.AW26_PREORDER_TEST_MODE !== "false") return { salesEnabled: false };
  return { salesEnabled: true, allowOutsideWindow: false };
}

export function preorderProductSalesEnabled(
  productId: number | undefined,
  env: Environment = process.env,
  now: Date = new Date(),
): boolean {
  if (typeof productId !== "number" || !aw26Ids.has(productId) || excludedAw26Ids.has(productId)) return false;
  // Once the campaign is over, all active AW26 products use their normal Woo
  // price and availability. Pre-order flags are deliberately irrelevant.
  if (aw26SalesPhase(now) === "STANDARD") return true;
  const configuration = preorderRuntimeConfiguration(env);
  if (!configuration.salesEnabled) return false;
  if (configuration.allowedProductId !== undefined) return configuration.allowedProductId === productId;

  const timestamp = now.getTime();
  return Number.isFinite(timestamp)
    && timestamp >= Date.parse(AW26_PREORDER_START)
    && timestamp <= Date.parse(AW26_PREORDER_END);
}

const attributionFields = [
  "affiliate_id",
  "affiliate_code",
  "referral_source",
  "attributed_at",
] as const;

// These are the first-touch fields already stored by the storefront. Only the
// four fields above are forwarded to WooCommerce; the rest are accepted and
// deliberately discarded so legacy attribution records remain compatible.
const acceptedAttributionInputFields = new Set<keyof Attribution>([
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "promoter_id",
  "affiliate_id",
  "affiliate_code",
  "referral_source",
  "attributed_at",
  "coupon",
  "referrer",
  "landing_path",
  "captured_at",
]);

function cleanAttributionField(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const cleaned = value.trim();
  if (!cleaned || cleaned.length > maxLength || /[\u0000-\u001f\u007f]/.test(cleaned)) return undefined;
  return cleaned;
}

export function sanitizePreorderAttribution(value: unknown): Attribution {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const source = value as Record<string, unknown>;
  if (Object.keys(source).some((key) => !acceptedAttributionInputFields.has(key as keyof Attribution))) {
    throw new Error("Invalid affiliate attribution.");
  }
  const attributedAt = cleanAttributionField(source.attributed_at, 40);
  if (attributedAt && Number.isNaN(Date.parse(attributedAt))) {
    throw new Error("Invalid affiliate attribution.");
  }
  return {
    affiliate_id: cleanAttributionField(source.affiliate_id, 100),
    affiliate_code: cleanAttributionField(source.affiliate_code, 100),
    referral_source: cleanAttributionField(source.referral_source, 500),
    attributed_at: attributedAt,
  };
}

export function preorderForProduct(
  productId?: number,
  salesEnabled = AW26_PREORDER_SALES_ENABLED,
  now: Date = new Date(),
): ProductPreorder | undefined {
  if (!productId) return undefined;
  if (aw26SalesPhase(now) === "STANDARD") return undefined;
  const prices = AW26_PREORDER_PRICES[productId];
  if (!prices) return undefined;
  return {
    ...AW26_PREORDER_POLICY,
    regularPrice: prices.regularPrice,
    preorderPrice: prices.preorderPrice,
    salesEnabled,
  };
}

export function isPreorderProductId(productId?: number): boolean {
  return typeof productId === "number" && aw26Ids.has(productId);
}

export function isActivePreorderProductId(productId?: number, now: Date = new Date()): boolean {
  return isPreorderProductId(productId) && aw26SalesPhase(now) !== "STANDARD";
}

export function preorderProductIdForCartItem(
  item: Pick<CartItem, "id" | "productId" | "canonicalProductId" | "slug">,
): number | undefined {
  if (typeof item.canonicalProductId === "number" && aw26Ids.has(item.canonicalProductId)) {
    return item.canonicalProductId;
  }
  if (typeof item.productId === "number" && (aw26Ids.has(item.productId) || excludedAw26Ids.has(item.productId))) {
    return item.productId;
  }
  if (aw26Ids.has(item.id) || excludedAw26Ids.has(item.id)) return item.id;
  return AW26_PRODUCT_ID_BY_SLUG[item.slug];
}

export function isExcludedPreorderCartItem(
  item: Pick<CartItem, "id" | "productId" | "canonicalProductId" | "slug">,
): boolean {
  const productId = preorderProductIdForCartItem(item);
  return typeof productId === "number" && excludedAw26Ids.has(productId);
}

export function isPreorderCartItem(
  item: Pick<CartItem, "id" | "productId" | "canonicalProductId" | "slug">,
  now: Date = new Date(),
): boolean {
  return isActivePreorderProductId(preorderProductIdForCartItem(item), now);
}

export const MIXED_CART_MESSAGE = "Pre-order and in-stock items must be placed in separate orders.";
export const PREORDER_COUPON_MESSAGE = "Promotional codes do not apply to pre-order items.";
export const PREORDER_CLOSED_MESSAGE = "AW26 pre-order is not open yet.";

export function preorderSalesViolation(
  productId: number,
  salesEnabled = AW26_PREORDER_SALES_ENABLED,
  now: Date = new Date(),
): string | undefined {
  return isActivePreorderProductId(productId, now) && !salesEnabled
    ? PREORDER_CLOSED_MESSAGE
    : undefined;
}

export function mixedCartViolation(
  items: Pick<CartItem, "id" | "productId" | "canonicalProductId" | "slug">[],
  incomingProductId: number,
  now: Date = new Date(),
): string | undefined {
  const incomingPreorder = isActivePreorderProductId(incomingProductId, now);
  const hasPreorder = items.some((item) => isPreorderCartItem(item, now));
  const hasInStock = items.some((item) => !isPreorderCartItem(item, now));
  if ((incomingPreorder && hasInStock) || (!incomingPreorder && hasPreorder)) {
    return MIXED_CART_MESSAGE;
  }
  return undefined;
}

export function buildPreorderOrderMetadata(
  productIds: number[],
  attribution: Attribution = {},
  now: Date = new Date(),
): Record<string, string | boolean | number | null> | undefined {
  if (aw26SalesPhase(now) === "STANDARD") return undefined;
  const configured = productIds.flatMap((productId) => {
    const product = AW26_PREORDER_PRICES[productId];
    return product ? [product] : [];
  });
  if (configured.length === 0) return undefined;
  const prices = [...new Set(configured.map((product) => product.preorderPrice))];
  const safeAttribution = sanitizePreorderAttribution(attribution);
  const metadata: Record<string, string | boolean | number | null> = {
    lock_city_order_type: "PRE_ORDER",
    lock_city_campaign: "AW26",
    lock_city_preorder_start: AW26_PREORDER_START,
    lock_city_preorder_end: AW26_PREORDER_END,
    lock_city_preorder_price: prices.length === 1 ? prices[0] : null,
    lock_city_fulfillment_hold: true,
    lock_city_allow_cancellation: false,
  };
  for (const field of attributionFields) {
    const value = safeAttribution[field];
    if (value) metadata[`lock_city_${field}`] = value;
  }
  return metadata;
}

