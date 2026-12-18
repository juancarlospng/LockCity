import "server-only";
import { CartApiError } from "./cart-core";
import type { PayPalPaymentMethod } from "./checkout-core";
import type { RetryCartItem } from "./return-bridge-core";
import { NORMAL_CART_COOKIE, selectCartSession } from "./controlled-cart-session";
import { preorderRuntimeConfiguration } from "./preorder";
import { normalizeWooError, wooCheckoutLog } from "./woo-error";

export const WC_CART_COOKIE = NORMAL_CART_COOKIE;

export class WooServerError extends Error {
  constructor(message: string, public readonly status = 502, public readonly code = "woocommerce") {
    super(message);
    this.name = "WooServerError";
  }
}

export function cartTokenForRequest(cookies: { get(name: string): { value: string } | undefined }): string {
  const session = selectCartSession(cookies);
  if (session.mode === "invalid") {
    throw new WooServerError("The controlled cart session is unavailable.", 503, "controlled_session_unavailable");
  }
  return session.cartToken ?? "";
}

function storeBaseUrl(): URL {
  const configured = process.env.WC_STORE_URL;
  if (!configured) throw new WooServerError("The store connection is not configured.", 503, "configuration");
  let url: URL;
  try { url = new URL(configured); }
  catch { throw new WooServerError("The store connection is invalid.", 503, "configuration"); }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new WooServerError("The store connection is invalid.", 503, "configuration");
  }
  return url;
}

function exactStagingCheckoutTarget(): boolean {
  if (process.env.VERCEL_ENV !== "preview") return false;
  try {
    const store = storeBaseUrl();
    return store.origin === "https://pruebasv2.lockcityclothes.com";
  } catch {
    return false;
  }
}

async function storeCartRequest(path: string, cartToken?: string, body?: unknown): Promise<Response> {
  const upstream = new URL(`/wp-json/wc/store/v1/${path}`, storeBaseUrl());
  if (path === "cart" && body === undefined) upstream.searchParams.set("_lc_cart", crypto.randomUUID());
  const headers = new Headers({ "Cache-Control": "no-cache" });
  if (cartToken) headers.set("Cart-Token", cartToken);
  if (body !== undefined) headers.set("Content-Type", "application/json");
  return fetch(upstream, {
    method: body === undefined ? "GET" : "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });
}

function cartItemsForNewSession(raw: unknown): Array<Record<string, unknown>> {
  if (!raw || typeof raw !== "object") throw new WooServerError("The existing cart is invalid.", 502, "cart_session_invalid");
  const items = (raw as Record<string, unknown>).items;
  if (!Array.isArray(items)) throw new WooServerError("The existing cart is invalid.", 502, "cart_session_invalid");
  return items.map((entry) => {
    if (!entry || typeof entry !== "object") throw new WooServerError("The existing cart is invalid.", 502, "cart_session_invalid");
    const item = entry as Record<string, unknown>;
    const id = Number(item.id);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(quantity) || quantity <= 0) {
      throw new WooServerError("The existing cart is invalid.", 502, "cart_session_invalid");
    }
    const variation = Array.isArray(item.variation)
      ? item.variation.flatMap((attribute) => {
        if (!attribute || typeof attribute !== "object") return [];
        const value = attribute as Record<string, unknown>;
        return typeof value.attribute === "string" && typeof value.value === "string"
          ? [{ attribute: value.attribute, value: value.value }]
          : [];
      })
      : [];
    return { id, quantity, ...(variation.length ? { variation } : {}) };
  });
}

/** Rotate only the staging Store API session while preserving the cart. */
export async function renewStagingCheckoutSession(oldToken: string): Promise<string> {
  if (!exactStagingCheckoutTarget()) {
    throw new WooServerError("Fresh checkout sessions are unavailable on this deployment.", 403, "fresh_session_forbidden");
  }
  if (!oldToken) throw new WooServerError("The WooCommerce cart session is missing.", 400, "cart_session_missing");

  const oldResponse = await storeCartRequest("cart", oldToken);
  const oldCart: unknown = await oldResponse.json().catch(() => null);
  if (!oldResponse.ok) throw sanitizeWooError(oldCart, oldResponse.status);
  const items = cartItemsForNewSession(oldCart);
  if (items.length === 0) throw new WooServerError("The cart is empty.", 400, "cart_empty");

  const freshResponse = await storeCartRequest("cart");
  const freshCart: unknown = await freshResponse.json().catch(() => null);
  if (!freshResponse.ok) throw sanitizeWooError(freshCart, freshResponse.status);
  let freshToken = freshResponse.headers.get("cart-token") ?? "";
  if (!freshToken || freshToken === oldToken) {
    throw new WooServerError("WooCommerce did not create a fresh cart session.", 502, "fresh_session_failed");
  }

  for (const item of items) {
    const response = await storeCartRequest("cart/add-item", freshToken, item);
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw sanitizeWooError(payload, response.status);
    freshToken = response.headers.get("cart-token") ?? freshToken;
  }

  const source = oldCart as Record<string, unknown>;
  const billing = source.billing_address;
  const shipping = source.shipping_address;
  if (billing && typeof billing === "object" && shipping && typeof shipping === "object") {
    const response = await storeCartRequest("cart/update-customer", freshToken, {
      billing_address: billing,
      shipping_address: shipping,
    });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw sanitizeWooError(payload, response.status);
    freshToken = response.headers.get("cart-token") ?? freshToken;
  }
  return freshToken;
}

async function createCartSession(
  items: RetryCartItem[],
  coupons: string[] = [],
): Promise<string> {
  const freshResponse = await storeCartRequest("cart");
  const freshCart: unknown = await freshResponse.json().catch(() => null);
  if (!freshResponse.ok) throw sanitizeWooError(freshCart, freshResponse.status);
  let freshToken = freshResponse.headers.get("cart-token") ?? "";
  if (!freshToken) throw new WooServerError("WooCommerce did not create a fresh cart session.", 502, "fresh_session_failed");

  for (const item of items) {
    const response = await storeCartRequest("cart/add-item", freshToken, item);
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw sanitizeWooError(payload, response.status);
    freshToken = response.headers.get("cart-token") ?? freshToken;
  }
  for (const code of coupons) {
    const response = await storeCartRequest("cart/apply-coupon", freshToken, { code });
    const payload: unknown = await response.json().catch(() => null);
    if (!response.ok) throw sanitizeWooError(payload, response.status);
    freshToken = response.headers.get("cart-token") ?? freshToken;
  }
  return freshToken;
}

/** Start a new Woo session after a signed failed payment without reusing its order state. */
export async function createCheckoutRetrySession(
  items: RetryCartItem[],
  coupons: string[] = [],
): Promise<string> {
  if (items.length === 0 || items.length > 12 || coupons.length > 12) {
    throw new WooServerError("The failed checkout cannot be restored.", 400, "retry_cart_invalid");
  }
  return createCartSession(items, coupons);
}

/**
 * Atomically switch the browser to a fresh session containing only items that
 * were not consumed by the verified paid order. No checkout is executed.
 */
export async function createPostCheckoutSession(items: RetryCartItem[]): Promise<string> {
  if (items.length > 24) {
    throw new WooServerError("The post-checkout cart is invalid.", 400, "post_checkout_cart_invalid");
  }
  return createCartSession(items);
}

export function isPayPalExecutionEnabled(paymentMethod: PayPalPaymentMethod): boolean {
  const flag = paymentMethod === "PAYPAL_WALLET"
    ? process.env.PAYPAL_WALLET_EXECUTION_ENABLED
    : process.env.PAYPAL_CARD_EXECUTION_ENABLED;
  if (flag !== "true") return false;
  try {
    const store = new URL(process.env.WC_STORE_URL ?? "");
    return store.protocol === "https:" && !store.username && !store.password;
  } catch {
    return false;
  }
}

export function preorderTestConfiguration(): {
  salesEnabled: boolean;
  allowedProductId?: number;
  allowOutsideWindow?: boolean;
} {
  return preorderRuntimeConfiguration();
}

function sanitizeWooError(payload: unknown, status: number): WooServerError {
  const normalized = normalizeWooError(payload, status);
  return new WooServerError(normalized.message, status, normalized.code);
}

export async function wooStoreRequest(
  path: string,
  cartToken: string,
  init: RequestInit = {},
  diagnostics: { requestId?: string } = {},
): Promise<unknown> {
  if (!cartToken) throw new WooServerError("The WooCommerce cart session is missing.", 400, "cart_session_missing");
  const upstream = new URL(`/wp-json/wc/store/v1/${path.replace(/^\/+/, "")}`, storeBaseUrl());
  if (path === "cart" && (!init.method || init.method === "GET")) upstream.searchParams.set("_lc_cart", crypto.randomUUID());
  const headers = new Headers(init.headers);
  headers.set("Cart-Token", cartToken);
  if (init.body !== undefined) headers.set("Content-Type", "application/json");
  let response: Response;
  try {
    response = await fetch(upstream, {
      ...init,
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    if (path === "checkout" && init.method === "POST") {
      console.error(JSON.stringify(wooCheckoutLog(
        diagnostics.requestId ?? crypto.randomUUID(),
        502,
        { code: "network", message: "Could not reach WooCommerce." },
      )));
    }
    throw new WooServerError("Could not reach WooCommerce.");
  }
  const payload: unknown = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = sanitizeWooError(payload, response.status);
    if (path === "checkout" && init.method === "POST") {
      console.error(JSON.stringify(wooCheckoutLog(
        diagnostics.requestId ?? crypto.randomUUID(),
        response.status,
        { code: error.code, message: error.message },
      )));
    }
    throw error;
  }
  return payload;
}

export function sanitizedWooResponse(error: unknown): Response {
  if (error instanceof WooServerError) {
    return Response.json({ code: error.code, message: error.message }, { status: error.status });
  }
  if (error instanceof CartApiError) {
    return Response.json({ code: error.code ?? "checkout_validation", message: error.message }, { status: error.status ?? 400 });
  }
  return Response.json({ code: "network", message: "Could not reach WooCommerce." }, { status: 502 });
}
