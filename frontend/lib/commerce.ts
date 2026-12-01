import "server-only";
import { WooCommerceAdapter } from "./commerce-core";
import { applyProductContent } from "./product-content";
import { AW26_PRODUCT_IDS, AW26_VISIBLE, isActiveDropProduct, relatedStoreProductIds, relatedStoreProducts } from "./merchandising";
import { getOperatorCatalog, getOperatorProductBySlug, getOperatorProducts } from "./operator-commerce";
import type { Product } from "./types";

export { CommerceError } from "./commerce-core";
const adapter = new WooCommerceAdapter(process.env.WC_STORE_URL);

function catalogSummary(product: Product): Product {
  return product.previewOnly && product.type === "variable" ? { ...product, variants: [] } : product;
}

export const commerce = {
  async getProducts() {
    const publicProducts = (await adapter.getProducts()).map(applyProductContent);
    if (!AW26_VISIBLE) return publicProducts;
    const aw26 = await getOperatorCatalog(AW26_PRODUCT_IDS);
    const byId = new Map(publicProducts.map((product) => [product.wooProductId, product]));
    for (const product of aw26) byId.set(product.wooProductId, product);
    return [...byId.values()].map(catalogSummary);
  },
  async getProductBySlug(slug: string) {
    // Hidden AW26 products can still resolve through the public Store API, but
    // that response contains stale gallery entries no longer present in Woo.
    // Resolve known AW26 slugs through Operator first so the verified gallery
    // filter remains authoritative on product pages as well as catalog cards.
    if (AW26_VISIBLE) {
      const aw26Product = await getOperatorProductBySlug(slug);
      if (aw26Product) return aw26Product;
    }
    const product = await adapter.getProductBySlug(slug);
    if (product) return applyProductContent(product);
    return undefined;
  },
  async getRelatedProducts(product: Product) {
    const ids = relatedStoreProductIds(product);
    if (isActiveDropProduct(product.wooProductId)) {
      return (await getOperatorProducts(ids)).map(catalogSummary);
    }
    return relatedStoreProducts(product, await this.getProducts());
  },
};
