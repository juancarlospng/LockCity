export const STAGING_AW26_TEST_PRODUCT = Object.freeze({
  wooProductId: 3834,
  wooVariationId: 3835,
  variationSku: "STAGING-4067-3XL",
  wooSlug: "test-lc-ice-day-sweatshirt",
  canonicalProductId: 4067,
  canonicalSlug: "lc-ice-day-sweatshirt",
  canonicalName: "LC ICE DAY Sweatshirt",
  size: "3XL",
  regularPrice: 89,
  preorderPrice: 79,
});

type Environment = Record<string, string | undefined>;

function exactStagingWooTarget(value?: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:"
      && url.hostname === "pruebasv2.lockcityclothes.com"
      && url.username === ""
      && url.password === ""
      && (url.pathname === "/" || url.pathname === "")
      && url.search === ""
      && url.hash === "";
  } catch {
    return false;
  }
}

export function stagingAw26MappingEnabled(env: Environment = process.env): boolean {
  const serverConfigured = env.V2_ENVIRONMENT === "staging"
    && exactStagingWooTarget(env.WC_STORE_URL);
  const browserConfigured = env.NEXT_PUBLIC_V2_ENVIRONMENT === "staging"
    && env.NEXT_PUBLIC_WC_STORE_HOST === "pruebasv2.lockcityclothes.com";
  return serverConfigured || browserConfigured;
}

export function checkoutHrefForEnvironment(env: Environment = process.env): string {
  return stagingAw26MappingEnabled(env) ? "/checkout?fresh=1" : "/checkout";
}

export function stagingAw26MappingForCanonical(
  canonicalProductId: number,
  env: Environment = process.env,
) {
  return stagingAw26MappingEnabled(env)
    && canonicalProductId === STAGING_AW26_TEST_PRODUCT.canonicalProductId
    ? STAGING_AW26_TEST_PRODUCT
    : undefined;
}

export function stagingAw26MappingForSlug(slug: string, env: Environment = process.env) {
  return stagingAw26MappingEnabled(env)
    && (slug === STAGING_AW26_TEST_PRODUCT.wooSlug || slug === STAGING_AW26_TEST_PRODUCT.canonicalSlug)
    ? STAGING_AW26_TEST_PRODUCT
    : undefined;
}

export function stagingCanonicalProductIdForWooItem(
  item: { productId?: number; variationId?: number; id?: number; sku?: string },
  env: Environment = process.env,
): number | undefined {
  if (!stagingAw26MappingEnabled(env)) return undefined;
  const variationId = item.variationId ?? item.id;
  const productMatches = item.productId === STAGING_AW26_TEST_PRODUCT.wooProductId;
  const variationMatches = variationId === STAGING_AW26_TEST_PRODUCT.wooVariationId;
  const skuMatches = item.sku === STAGING_AW26_TEST_PRODUCT.variationSku;
  return productMatches || (variationMatches && skuMatches)
    ? STAGING_AW26_TEST_PRODUCT.canonicalProductId
    : undefined;
}

