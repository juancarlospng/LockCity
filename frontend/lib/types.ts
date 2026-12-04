// Core domain models. Products carry stable identifiers — names can change,
// identifiers must not. WooCommerce remains the source of truth for catalog,
// orders and revenue. Printful for fulfillment. This frontend never
// duplicates the catalog; it maps it.

export type ProductStatus =
  | "AVAILABLE"
  | "PRE_ORDER"
  | "COMING_SOON"
  | "SOLD_OUT"
  | "UNAVAILABLE"
  | "UNKNOWN";

export type DropStatus = "ACTIVE" | "SOLD_OUT" | "ARCHIVED";

export interface ProductVariant {
  id: string;
  parentWooProductId?: number;
  size: string;
  color?: string;
  sku?: string;
  wooVariationId?: number;
  printfulVariantId?: string;
  status: ProductStatus;
  price?: number;
  regularPrice?: number;
  salePrice?: number;
  controlledTestPrice?: number;
  currency?: string;
  attributes?: { name: string; value: string }[];
  detailsState?: "unresolved" | "resolved";
  availability?: ProductAvailability;
  image?: string;
  sourceImage?: ProductImage;
}

export interface ProductAvailability {
  is_in_stock?: boolean;
  is_purchasable?: boolean;
  is_on_backorder?: boolean;
  stock_status?: string;
  low_stock_remaining?: number | null;
  stock_availability?: { text: string; class: string };
}
export interface ProductCategory { id: number; name: string; slug: string; link?: string }
export interface ProductAttribute {
  id: number;
  name: string;
  taxonomy?: string;
  has_variations?: boolean;
  terms: { id: number; name: string; slug: string }[];
}
export interface ProductImage {
  id?: number;
  src: string;
  thumbnail?: string;
  srcset?: string;
  sizes?: string;
  name?: string;
  alt?: string;
}

export interface ProductDetailContent {
  title: string;
  body: string;
}

export interface ProductSizeGuideMeasurement {
  label: string;
  valuesCm: number[];
}

export interface ProductSizeGuideContent {
  sizes?: string[];
  measurements?: ProductSizeGuideMeasurement[];
  notes?: string[];
  circumference?: {
    label: string;
    cm: string;
    inches: string;
  };
}

export interface ProductPreorder {
  commerceMode: "PRE_ORDER";
  regularPrice: number;
  preorderPrice: number;
  preorderStart: string;
  preorderEnd: string;
  timezone: string;
  chargeAtOrder: boolean;
  allowCoupons: false;
  allowAffiliateDiscount: false;
  allowAffiliateAttribution: true;
  allowCancellation: false;
  allowMixedCart: false;
  fulfillmentHold: true;
  fulfillmentDate: null;
  affiliateCommissionRate: null;
  salesEnabled: boolean;
}

export interface Product {
  type: string;
  categories: ProductCategory[];
  attributes: ProductAttribute[];
  hasOptions: boolean;
  variation?: string;
  availability: ProductAvailability;
  sourceImages: ProductImage[]; // Original metadata; render images through V2.
  priceRange?: { min: number; max: number };
  id: string; // internal stable id (lock_product_id)
  slug: string;
  name: string; // commercial name, e.g. LOCK HOODIE
  code?: string; // internal editorial identity, e.g. OBJECT_0041 — secondary metadata only
  price: number;
  currency: string;
  color?: string;
  category?: string;
  status: ProductStatus;
  collection?: string; // district slug
  shortDescription?: string;
  description?: string;
  details?: ProductDetailContent[];
  sizeGuide?: ProductSizeGuideContent;
  materials?: string;
  fit?: string;
  images: string[]; // real photography URLs; empty until assets exist
  sku?: string;
  wooProductId?: number;
  /** Actual Woo parent ID when an isolated staging import remaps public IDs. */
  wooCartProductId?: number;
  canonicalProductId?: number;
  printfulProductId?: string;
  previewOnly?: boolean;
  commerceMode?: "STANDARD" | "PRE_ORDER";
  preorder?: ProductPreorder;
  variants: ProductVariant[];
}

export interface Collection {
  slug: string;
  index: string; // district number, e.g. "02"
  name: string;
  description?: string;
}

export interface Drop {
  id: string;
  name: string;
  status: DropStatus;
  releasedAt?: string;
}

export interface Transmission {
  id: string;
  slug: string;
  category: "EDITORIAL" | "FILM" | "COLLAB" | "CITY" | "PEOPLE";
  title: string;
  excerpt?: string;
  image?: string;
  publishedAt?: string;
}

// People of the City — schema-ready for the future LOCKED IN NETWORK.
export interface Person {
  id: string; // person_id
  name: string;
  alias?: string;
  city?: string;
  country?: string;
  craft?: string; // artist / athlete / musician / dj / photographer / barber / designer / creator / entrepreneur / promoter / collaborator
  bio?: string;
  images: string[];
  video?: string;
  socials?: { platform: string; url: string }[];
  productsWorn?: string[]; // lock_product_id references
  campaign?: string;
  lockedInStory?: string;
}

// Cart items are mapped from the current WooCommerce Store API response.
export interface CartItem {
  key: string;
  id: number;
  productId?: number;
  canonicalProductId?: number;
  variationId?: number;
  type: "simple" | "variation";
  qty: number;
  quantityLimits: { minimum: number; maximum: number; multipleOf: number; editable: boolean };
  name: string;
  slug: string;
  sku?: string;
  price: number;
  regularPrice: number;
  salePrice: number;
  subtotal: number;
  total: number;
  currency: string;
  attributes: { name: string; value: string }[];
  size?: string;
  color?: string;
  image?: string;
}
