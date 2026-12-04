export type NormalizedWooError = {
  code: string;
  message: string;
};

export type WooCheckoutLog = {
  request_id: string;
  timestamp: string;
  upstream_endpoint: "wc/store/v1/checkout";
  http_status: number;
  woo_error_code: string;
  sanitized_message: string;
};

const FALLBACK_CODE = "woocommerce";

function sanitizedCode(value: unknown): string {
  if (typeof value !== "string") return FALLBACK_CODE;
  const code = value.trim().slice(0, 100);
  return /^[a-z0-9_.:-]+$/i.test(code) ? code : FALLBACK_CODE;
}

export function sanitizeWooMessage(value: unknown, status: number): string {
  const fallback = `WooCommerce rejected the request (${status}).`;
  if (typeof value !== "string") return fallback;
  const message = value
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, "[redacted]")
    .replace(/(?:\+?\d[\d ().-]{7,}\d)/g, "[redacted]")
    .replace(/\b[A-Za-z0-9_-]{24,}\b/g, "[redacted]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 240);
  return message || fallback;
}

export function normalizeWooError(payload: unknown, status: number): NormalizedWooError {
  const source = payload && typeof payload === "object" && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  return {
    code: sanitizedCode(typeof source.code === "string" ? source.code : source.error),
    message: sanitizeWooMessage(source.message, status),
  };
}

export function wooCheckoutLog(
  requestId: string,
  status: number,
  error: NormalizedWooError,
  timestamp = new Date(),
): WooCheckoutLog {
  return {
    request_id: sanitizedCode(requestId),
    timestamp: timestamp.toISOString(),
    upstream_endpoint: "wc/store/v1/checkout",
    http_status: status,
    woo_error_code: sanitizedCode(error.code),
    sanitized_message: sanitizeWooMessage(error.message, status),
  };
}

