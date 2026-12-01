// GA4 via GTM and Meta Pixel. Meta is loaded only after explicit marketing
// consent. Event names follow GA4 ecommerce conventions plus Lock City custom
// events. Every event automatically carries attribution metadata.

import { getAttribution } from "./attribution";
import { readMarketingConsent } from "./marketing-consent";

declare global {
  interface Window {
    dataLayer?: Array<Record<string, unknown> | unknown[]>;
  }
}

export interface AnalyticsItem {
  item_id: string; // lock_product_id / woo_product_id
  item_name: string;
  price?: number;
  quantity?: number;
  item_variant?: string;
  item_category?: string;
}

const META_STANDARD_EVENTS: Record<string, string> = {
  page_view: "PageView",
  view_item: "ViewContent",
  add_to_cart: "AddToCart",
  begin_checkout: "InitiateCheckout",
  purchase: "Purchase",
  email_signup: "Lead",
};

function metaParameters(parameters: Record<string, unknown>) {
  const items = Array.isArray(parameters.items) ? (parameters.items as AnalyticsItem[]) : [];
  return {
    content_ids: items.map((item) => item.item_id),
    content_name: items[0]?.item_name,
    content_type: items.length ? "product" : undefined,
    contents: items.map((item) => ({
      id: item.item_id,
      quantity: item.quantity ?? 1,
      item_price: item.price,
    })),
    currency: parameters.currency,
    value: parameters.value,
  };
}

export function track(event: string, parameters: Record<string, unknown> = {}) {
  if (typeof window === "undefined") return;

  if (process.env.NEXT_PUBLIC_GTM_ID) {
    window.dataLayer = window.dataLayer || [];
    window.dataLayer.push({ event, ...getAttribution(), ...parameters });
  }

  if (
    process.env.NEXT_PUBLIC_META_PIXEL_ID &&
    readMarketingConsent() === "marketing" &&
    window.fbq
  ) {
    const metaEvent = META_STANDARD_EVENTS[event];
    if (metaEvent) window.fbq("track", metaEvent, metaParameters(parameters));
    else window.fbq("trackCustom", event, parameters);
  }
}

export const viewHome = () => track("view_home");
export const enterCity = () => track("enter_city");
export const viewDrop = (dropId: string) => track("view_drop", { drop_id: dropId });
export const viewCollection = (slug: string) => track("view_collection", { collection: slug });
export const interact3D = (objectId: string, action: string) =>
  track("interact_3d", { object_id: objectId, action });

export function viewItem(item: AnalyticsItem) {
  track("view_item", { currency: "USD", value: item.price ?? 0, items: [item] });
}
export function selectSize(itemId: string, size: string) {
  track("select_size", { item_id: itemId, size });
}
export function addToCart(item: AnalyticsItem) {
  track("add_to_cart", {
    currency: "USD",
    value: (item.price ?? 0) * (item.quantity ?? 1),
    items: [item],
  });
}
export function viewCart(items: AnalyticsItem[], value: number) {
  track("view_cart", { currency: "USD", value, items });
}
export function removeFromCart(item: AnalyticsItem) {
  track("remove_from_cart", { currency: "USD", value: item.price ?? 0, items: [item] });
}
export function beginCheckout(items: AnalyticsItem[], value: number) {
  track("begin_checkout", { currency: "USD", value, items });
}
export function emailSignup(country?: string) {
  track("email_signup", { country });
}
export function promoterClick(promoterId: string) {
  track("promoter_click", { promoter_id: promoterId });
}

// Guards against duplicate purchase events on refresh/remount.
export function purchaseOnce(args: {
  transaction_id: string;
  value: number;
  shipping?: number;
  items: AnalyticsItem[];
}) {
  if (typeof window === "undefined") return;
  const key = `lc-purchase:${args.transaction_id}`;
  if (sessionStorage.getItem(key)) return;
  sessionStorage.setItem(key, "1");
  track("purchase", { currency: "USD", ...args });
}
