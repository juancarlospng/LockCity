import "server-only";
import { CommerceError } from "./commerce-core";
import { AW26_PRODUCT_ID_BY_SLUG } from "./merchandising";
import type {
  Product,
  ProductAttribute,
  ProductAvailability,
  ProductCategory,
  ProductImage,
  ProductVariant,
} from "./types";

interface OperatorImage {
  id?: number;
  src?: string;
  alt?: string;
}

interface OperatorAttribute {
  id?: number;
  name?: string;
  options?: string[];
  variation?: boolean;
}

interface OperatorVariation {
  id?: number;
  status?: string;
  color?: string;
  size?: string;
  attributes?: { name?: string; option?: string }[];
  regular_price?: string;
  sale_price?: string;
  stock_status?: string;
  stock_quantity?: number | null;
  sku?: string;
}

interface OperatorProduct {
  id?: number;
  woo_product_id?: number;
  name?: string;
  slug?: string;
  status?: string;
  type?: string;
  catalog_visibility?: string;
  description?: string;
  short_description?: string;
  regular_price?: string;
  sale_price?: string;
  sku?: string;
  stock_status?: string;
  stock_quantity?: number | null;
  images?: OperatorImage[];
  categories?: ProductCategory[];
  attributes?: OperatorAttribute[];
  variations?: OperatorVariation[];
}

const AW26_IMAGE_COLOR_SLUGS: Readonly<Partial<Record<number, readonly string[]>>> = {
  3823: ["black", "navy", "smoke"],
  3854: ["black", "dust", "forest", "maroon", "navy", "vintage-brown"],
  3915: ["rust"],
  3932: ["black"],
  3941: ["black"],
  3950: ["black", "ivory", "peachy"],
  3973: ["white"],
  3979: ["black", "french-navy"],
  3996: ["white"],
  4005: ["white"],
  4022: ["black", "french-navy"],
  4040: ["black", "dark-olive", "oxford-navy"],
  4048: ["black", "forest-green", "navy"],
  4067: ["black"],
  4084: ["white"],
  4093: ["black", "dark-olive", "oxford-navy"],
  4143: ["black", "navy-blazer"],
};

// These products arrived from Woo with the same attachment repeated. Keep the
// commercial catalog read-only and complete their storefront galleries with a
// reviewed rear view stored alongside the frontend instead.
const SUPPLEMENTAL_REAR_IMAGES: Readonly<Partial<Record<number, ProductImage>>> = {
  3915: {
    src: "/product-media/lockmark-ribbed-beanie-rust-back.png",
    name: "Lockmark Ribbed Beanie rust back",
    alt: "Lockmark Ribbed Beanie in rust, back view",
  },
  3973: {
    src: "/product-media/lockmark-socks-white-back.png",
    name: "Lockmark Embroidered Socks white back",
    alt: "Lockmark Embroidered Socks in white, back view",
  },
  4005: {
    src: "/product-media/dreamers-crest-white-back.png",
    name: "Dreamers Crest Sweater white back",
    alt: "Dreamers Crest Sweater in white, back view",
  },
  4067: {
    src: "/product-media/lc-ice-day-black-back.png",
    name: "LC ICE DAY Sweatshirt black back",
    alt: "LC ICE DAY Sweatshirt in black, back view",
  },
};

const PRINTFUL_VIEW_SUFFIXES = [
  ["front", "left"], ["front", "right"], ["back", "left"], ["back", "right"],
  ["zoomed", "in"], ["front"], ["back"], ["left"], ["right"],
] as const;

function imageStemTokens(image: ProductImage): string[] {
  const pathname = (() => {
    try { return new URL(image.src).pathname; }
    catch { return image.src; }
  })();
  const filename = decodeURIComponent(pathname.split("/").pop() ?? pathname)
    .toLowerCase().replace(/\.[a-z0-9]+$/i, "");
  const tokens = filename.split(/[^a-z0-9]+/).filter(Boolean);
  if (/^[a-f0-9]{8,}$/.test(tokens.at(-1) ?? "")) tokens.pop();
  const view = PRINTFUL_VIEW_SUFFIXES.find((suffix) => (
    suffix.every((token, index) => tokens[tokens.length - suffix.length + index] === token)
  ));
  if (view) tokens.splice(tokens.length - view.length, view.length);
  return tokens;
}

function exactImageColors(images: ProductImage[]): Map<string, string | undefined> {
  const stems = images.map(imageStemTokens);
  let commonLength = stems[0]?.length ?? 0;
  for (const tokens of stems.slice(1)) {
    commonLength = Math.min(commonLength, tokens.length);
    let index = 0;
    while (index < commonLength && tokens[index] === stems[0][index]) index += 1;
    commonLength = index;
  }
  return new Map(images.map((image, index) => {
    const color = stems[index].slice(commonLength).join("-");
    return [image.src, color || undefined];
  }));
}

function uniqueImages(images: ProductImage[]): ProductImage[] {
  const seen = new Set<string>();
  return images.filter((image) => {
    let key = image.src;
    try {
      const url = new URL(image.src);
      url.hash = "";
      url.search = "";
      key = url.toString();
    } catch { /* Keep malformed sources distinguishable by their original value. */ }
    key = key.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function storefrontImages(productId: number, images: ProductImage[]): ProductImage[] {
  const unique = uniqueImages(images);
  const colors = AW26_IMAGE_COLOR_SLUGS[productId];
  if (!colors?.length) return unique;
  const allowed = new Set(colors.map((color) => slug(color)));
  const inferredColors = exactImageColors(unique);
  const filtered = unique.filter((image) => {
    const color = inferredColors.get(image.src);
    return color !== undefined && allowed.has(color);
  });
  return filtered.length > 0 ? filtered : unique;
}

function plainText(value?: string): string | undefined {
  const text = value
    ?.replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&quot;/gi, '"')
    .replace(/&#0?39;|&apos;/gi, "'")
    .replace(/\s+/g, " ")
    .trim();
  return text || undefined;
}

function price(value?: string): number | undefined {
  if (!value) return undefined;
  if (!/^\d+(?:\.\d{1,2})?$/.test(value)) {
    throw new CommerceError("woocommerce", "Invalid AW26 price returned by Operator API");
  }
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : undefined;
}

function effectivePrice(regular?: string, sale?: string): number | undefined {
  return price(sale) ?? price(regular);
}

function imageProxy(src: string): string {
  if (src.startsWith("/")) return src;
  return `/store/media?src=${encodeURIComponent(src)}`;
}

function slug(value: string): string {
  return value.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
}

function availability(stockStatus?: string, purchasable = false): ProductAvailability {
  const inStock = stockStatus === "instock";
  return {
    is_in_stock: inStock,
    is_purchasable: purchasable && inStock,
    is_on_backorder: stockStatus === "onbackorder",
    stock_status: stockStatus,
  };
}

function mapAttributes(attributes: OperatorAttribute[] = []): ProductAttribute[] {
  return attributes.flatMap((attribute, attributeIndex) => {
    if (!attribute.name || !Array.isArray(attribute.options)) return [];
    return [{
      id: Number.isInteger(attribute.id) ? attribute.id! : attributeIndex,
      name: attribute.name,
      has_variations: attribute.variation === true,
      terms: attribute.options.map((option, optionIndex) => ({
        id: optionIndex,
        name: option,
        slug: slug(option),
      })),
    }];
  });
}

function mapVariant(raw: OperatorVariation, parentId: number): ProductVariant | undefined {
  if (!Number.isInteger(raw.id)) return undefined;
  const attributes = (raw.attributes ?? []).flatMap((attribute) => (
    attribute.name && attribute.option ? [{ name: attribute.name, value: attribute.option }] : []
  ));
  const amount = effectivePrice(raw.regular_price, raw.sale_price);
  return {
    id: `woo-${raw.id}`,
    wooVariationId: raw.id,
    parentWooProductId: parentId,
    sku: raw.sku || undefined,
    color: raw.color || attributes.find((item) => /colou?r/i.test(item.name))?.value,
    size: raw.size || attributes.find((item) => /size|talla/i.test(item.name))?.value || "OS",
    attributes,
    price: amount,
    regularPrice: price(raw.regular_price),
    salePrice: price(raw.sale_price),
    currency: "USD",
    status: "COMING_SOON",
    availability: availability(raw.stock_status),
    detailsState: "resolved",
  };
}

const AW26_PREORDER_END = "2026-11-22T23:59:59Z";

/** The campaign price ends on November 22; the products remain normal retail. */
export function aw26StandardRetailOpen(now: Date = new Date()): boolean {
  const timestamp = now.getTime();
  return Number.isFinite(timestamp) && timestamp > Date.parse(AW26_PREORDER_END);
}

export function mapOperatorProduct(raw: OperatorProduct, options: { now?: Date } = {}): Product {
  if (!Number.isInteger(raw.id) || !raw.name || !raw.slug || !raw.type) {
    throw new CommerceError("woocommerce", "Invalid AW26 product returned by Operator API");
  }
  const allowlistedPreview = Object.values(AW26_PRODUCT_ID_BY_SLUG).includes(raw.id!);
  const productSalesEnabled = allowlistedPreview && raw.status === "publish"
    && aw26StandardRetailOpen(options.now);
  if ((raw.status !== "draft" && !(allowlistedPreview && raw.status === "publish"))
      || raw.catalog_visibility !== "hidden") {
    throw new CommerceError("woocommerce", "AW26 product is not safely hidden in WooCommerce");
  }

  const wooImages = storefrontImages(raw.id!, (raw.images ?? []).flatMap((image) => (
    image.src ? [{ id: image.id, src: image.src, alt: image.alt }] : []
  )));
  const supplementalRear = SUPPLEMENTAL_REAR_IMAGES[raw.id!];
  const sourceImages = uniqueImages([
    ...wooImages,
    ...(supplementalRear ? [supplementalRear] : []),
  ]);
  let variants = (raw.variations ?? []).flatMap((variant) => {
    const mapped = mapVariant(variant, raw.id!);
    return mapped ? [mapped] : [];
  });
  if (raw.type === "simple") {
    const amount = effectivePrice(raw.regular_price, raw.sale_price);
    variants = [{
      id: `woo-${raw.id}-default`,
      size: "OS",
      status: productSalesEnabled ? "AVAILABLE" : "COMING_SOON",
      price: amount,
      regularPrice: price(raw.regular_price),
      salePrice: price(raw.sale_price),
      currency: "USD",
      detailsState: "resolved",
      availability: availability(raw.stock_status, productSalesEnabled),
      attributes: [],
    }];
  }
  const prices = variants.map((variant) => variant.price).filter((value): value is number => value !== undefined);
  if (prices.length === 0) {
    throw new CommerceError("woocommerce", "AW26 product has no valid retail price");
  }
  const minPrice = Math.min(...prices);
  const maxPrice = Math.max(...prices);
  const inStock = variants.some((variant) => variant.availability?.is_in_stock === true);
  const categories = Array.isArray(raw.categories) ? raw.categories : [];
  variants = variants.map((variant) => ({
    ...variant,
    status: productSalesEnabled ? "AVAILABLE" : "COMING_SOON",
    availability: variant.availability ? {
      ...variant.availability,
      is_purchasable: productSalesEnabled && variant.availability.is_in_stock,
    } : variant.availability,
  }));

  return {
    id: `woo-${raw.id}`,
    wooProductId: raw.id,
    wooCartProductId: Number.isInteger(raw.woo_product_id) ? raw.woo_product_id : raw.id,
    type: raw.type,
    name: raw.name,
    slug: raw.slug,
    sku: raw.sku || undefined,
    price: minPrice,
    priceRange: minPrice === maxPrice ? undefined : { min: minPrice, max: maxPrice },
    currency: "USD",
    sourceImages,
    images: sourceImages.map((image) => imageProxy(image.src)),
    categories,
    attributes: mapAttributes(raw.attributes),
    category: categories[0]?.slug,
    collection: "aw26",
    hasOptions: raw.type === "variable",
    status: productSalesEnabled ? "AVAILABLE" : "COMING_SOON",
    availability: {
      is_in_stock: inStock,
      is_purchasable: productSalesEnabled && inStock,
      stock_status: inStock ? "instock" : "outofstock",
    },
    shortDescription: plainText(raw.short_description),
    description: plainText(raw.description),
    previewOnly: !productSalesEnabled,
    variants,
  };
}

function operatorConfig(): { baseUrl: string; token: string; protectionBypass?: string } {
  const baseUrl = process.env.OPERATOR_API_URL?.trim();
  const token = process.env.OPERATOR_API_TOKEN?.trim();
  const protectionBypass = process.env.OPERATOR_PROTECTION_BYPASS_SECRET?.trim();
  if (!baseUrl || !token) {
    throw new CommerceError("configuration", "AW26 preview connection is not configured");
  }
  let parsed: URL;
  try { parsed = new URL(baseUrl); }
  catch { throw new CommerceError("configuration", "AW26 preview URL is invalid"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new CommerceError("configuration", "AW26 preview URL is invalid");
  }
  return { baseUrl: parsed.origin, token, protectionBypass: protectionBypass || undefined };
}

async function operatorFetch(path: string): Promise<unknown> {
  const { baseUrl, token, protectionBypass } = operatorConfig();
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (protectionBypass) headers["x-vercel-protection-bypass"] = protectionBypass;
  let response: Response;
  try {
    response = await fetch(`${baseUrl}/api/operator/v1${path}`, {
      headers,
      next: { revalidate: 300 },
      signal: AbortSignal.timeout(60000),
    });
  } catch {
    throw new CommerceError("network", "Could not reach AW26 preview service");
  }
  if (!response.ok) {
    throw new CommerceError("woocommerce", `AW26 preview service returned HTTP ${response.status}`, response.status);
  }
  return response.json().catch(() => undefined);
}

const productCache = new Map<number, { expiresAt: number; product: Product }>();
const productInFlight = new Map<number, Promise<Product>>();
let catalogCache: { expiresAt: number; products: Product[] } | undefined;
let catalogInFlight: Promise<Product[]> | undefined;

export async function getOperatorProduct(productId: number): Promise<Product> {
  const cached = productCache.get(productId);
  if (cached && cached.expiresAt > Date.now()) return cached.product;
  const existing = productInFlight.get(productId);
  if (existing) return existing;
  const request = operatorFetch(`/aw26/products/${productId}`)
    .then((body) => mapOperatorProduct(body as OperatorProduct))
    .then((product) => {
      productCache.set(productId, { expiresAt: Date.now() + 300_000, product });
      return product;
    })
    .finally(() => productInFlight.delete(productId));
  productInFlight.set(productId, request);
  return request;
}

export async function getOperatorCatalog(productIds: readonly number[]): Promise<Product[]> {
  if (catalogCache && catalogCache.expiresAt > Date.now()) return catalogCache.products;
  if (!catalogInFlight) {
    catalogInFlight = operatorFetch("/aw26/products").then((body) => {
      const raw = (body as { products?: OperatorProduct[] })?.products;
      if (!Array.isArray(raw)) throw new CommerceError("woocommerce", "AW26 preview returned an invalid catalog");
      const requestedIds = new Set(productIds);
      const products = raw
        .filter((product) => typeof product.id === "number" && requestedIds.has(product.id))
        .map((product) => mapOperatorProduct(product));
      const byId = new Map(products.map((product) => [product.wooProductId!, product]));
      if (byId.size !== productIds.length || productIds.some((id) => !byId.has(id))) {
        throw new CommerceError("woocommerce", "AW26 preview returned an incomplete catalog");
      }
      const ordered = productIds.map((id) => byId.get(id)!);
      const expiresAt = Date.now() + 300_000;
      for (const product of ordered) productCache.set(product.wooProductId!, { expiresAt, product });
      catalogCache = { expiresAt, products: ordered };
      return ordered;
    }).finally(() => { catalogInFlight = undefined; });
  }
  return catalogInFlight;
}

export async function getOperatorProducts(productIds: readonly number[]): Promise<Product[]> {
  return Promise.all(productIds.map(getOperatorProduct));
}

export async function getOperatorProductBySlug(productSlug: string): Promise<Product | undefined> {
  const id = AW26_PRODUCT_ID_BY_SLUG[productSlug];
  return id ? getOperatorProduct(id) : undefined;
}
