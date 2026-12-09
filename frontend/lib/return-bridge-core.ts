export const CHECKOUT_RESULT_COOKIE = "lc_checkout_result";

export type CheckoutResultStatus = "paid" | "pending" | "failed";

export interface RetryCartItem {
  id: number;
  quantity: number;
}

export interface VerifiedCheckoutResult {
  verified: true;
  status: CheckoutResultStatus;
  orderNumber: string;
  issuedAt: number;
  retryItems?: RetryCartItem[];
  retryCoupons?: string[];
}

function base64UrlEncode(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function base64UrlDecode(value: string): ArrayBuffer {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const padded = normalized + "=".repeat((4 - normalized.length % 4) % 4);
  const binary = atob(padded);
  return Uint8Array.from(binary, (character) => character.charCodeAt(0)).buffer as ArrayBuffer;
}

function validStatus(value: unknown): value is CheckoutResultStatus {
  return value === "paid" || value === "pending" || value === "failed";
}

export function parseBridgeVerification(value: unknown, issuedAt = Date.now()): VerifiedCheckoutResult {
  if (!value || typeof value !== "object") throw new Error("Invalid checkout verification response.");
  const source = value as Record<string, unknown>;
  const orderNumber = typeof source.order_number === "string" ? source.order_number : "";
  if (source.verified !== true || !validStatus(source.status) || !/^[A-Za-z0-9_-]{1,64}$/.test(orderNumber)) {
    throw new Error("Invalid checkout verification response.");
  }
  const retryItemsSource = source.retry_items;
  const retryCouponsSource = source.retry_coupons;
  const retryItems = Array.isArray(retryItemsSource) ? retryItemsSource.map((entry) => {
    if (!entry || typeof entry !== "object") throw new Error("Invalid checkout verification response.");
    const item = entry as Record<string, unknown>;
    const id = Number(item.id);
    const quantity = Number(item.quantity);
    if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(quantity) || quantity <= 0 || quantity > 99) {
      throw new Error("Invalid checkout verification response.");
    }
    return { id, quantity };
  }) : [];
  if (retryItems.length > 12 || (retryItems.length > 0 && source.status !== "failed")) {
    throw new Error("Invalid checkout verification response.");
  }
  const retryCoupons = Array.isArray(retryCouponsSource) ? retryCouponsSource.map((entry) => {
    if (typeof entry !== "string" || !/^[A-Za-z0-9._-]{1,64}$/.test(entry)) {
      throw new Error("Invalid checkout verification response.");
    }
    return entry;
  }) : [];
  if (retryCoupons.length > 12 || (retryCoupons.length > 0 && source.status !== "failed")) {
    throw new Error("Invalid checkout verification response.");
  }
  return {
    verified: true,
    status: source.status,
    orderNumber,
    issuedAt,
    ...(retryItems.length ? { retryItems } : {}),
    ...(retryCoupons.length ? { retryCoupons } : {}),
  };
}

async function hmacKey(secret: string): Promise<CryptoKey> {
  if (secret.length < 32) throw new Error("Checkout return verification is not configured.");
  return crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign", "verify"],
  );
}

export async function signCheckoutResult(result: VerifiedCheckoutResult, secret: string): Promise<string> {
  const payload = base64UrlEncode(new TextEncoder().encode(JSON.stringify(result)));
  const signature = await crypto.subtle.sign("HMAC", await hmacKey(secret), new TextEncoder().encode(payload));
  return `${payload}.${base64UrlEncode(new Uint8Array(signature))}`;
}

export async function verifyCheckoutResult(
  signed: string,
  secret: string,
  now = Date.now(),
): Promise<VerifiedCheckoutResult | null> {
  const [payload, signature, extra] = signed.split(".");
  if (!payload || !signature || extra) return null;
  let valid = false;
  try {
    valid = await crypto.subtle.verify(
      "HMAC",
      await hmacKey(secret),
      base64UrlDecode(signature),
      new TextEncoder().encode(payload),
    );
  } catch { return null; }
  if (!valid) return null;
  try {
    const source = JSON.parse(new TextDecoder().decode(base64UrlDecode(payload))) as Record<string, unknown>;
    const result = parseBridgeVerification({
      verified: source.verified,
      status: source.status,
      order_number: source.orderNumber,
      retry_items: source.retryItems,
      retry_coupons: source.retryCoupons,
    }, Number(source.issuedAt));
    if (!Number.isFinite(result.issuedAt) || result.issuedAt > now + 30_000 || now - result.issuedAt > 10 * 60_000) return null;
    return result;
  } catch { return null; }
}

export function cancelCheckoutUrl(origin: string): string {
  const url = new URL("/checkout", origin);
  url.searchParams.set("payment", "cancelled");
  return url.toString();
}

export async function checkoutFinalizationReceipt(signedResult: string): Promise<string> {
  if (!signedResult) return "";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(signedResult));
  return base64UrlEncode(new Uint8Array(digest));
}

export function wooCartIsEmpty(value: unknown): boolean {
  if (!value || typeof value !== "object") return false;
  const cart = value as Record<string, unknown>;
  return Array.isArray(cart.items) && cart.items.length === 0 && Number(cart.items_count) === 0;
}

export function wooCartMatchesRetry(value: unknown, expected: RetryCartItem[]): boolean {
  if (!value || typeof value !== "object" || expected.length === 0) return false;
  const items = (value as Record<string, unknown>).items;
  if (!Array.isArray(items)) return false;
  const totals = (entries: unknown[]) => {
    const counts = new Map<number, number>();
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") return null;
      const source = entry as Record<string, unknown>;
      const id = Number(source.id);
      const quantity = Number(source.quantity);
      if (!Number.isInteger(id) || id <= 0 || !Number.isInteger(quantity) || quantity <= 0) return null;
      counts.set(id, (counts.get(id) ?? 0) + quantity);
    }
    return [...counts.entries()].sort(([left], [right]) => left - right)
      .map(([id, quantity]) => `${id}:${quantity}`)
      .join("|");
  };
  return totals(items) === totals(expected);
}
