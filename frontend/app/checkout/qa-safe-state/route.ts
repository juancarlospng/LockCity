import { NextResponse } from "next/server";

export const runtime = "nodejs";

function jsonRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

/** Temporary Preview-only probe. Never returns credentials or arbitrary Operator data. */
export async function GET() {
  if (process.env.VERCEL_ENV !== "preview") {
    return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
  const base = process.env.OPERATOR_API_URL?.trim().replace(/\/$/, "");
  const token = process.env.OPERATOR_API_TOKEN?.trim();
  if (!base || !token) {
    return NextResponse.json({ error: "operator_not_configured" }, { status: 503 });
  }
  const headers = new Headers({ Authorization: `Bearer ${token}` });
  const bypass = process.env.OPERATOR_PROTECTION_BYPASS_SECRET?.trim();
  if (bypass) headers.set("x-vercel-protection-bypass", bypass);
  let response: Response;
  try {
    response = await fetch(`${base}/api/operator/v1/status`, {
      headers, cache: "no-store", signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return NextResponse.json({ error: "operator_unavailable" }, { status: 502 });
  }
  const source = jsonRecord(await response.json().catch(() => null));
  if (!response.ok) {
    return NextResponse.json({ error: "operator_status_unavailable", status: response.status }, { status: 502 });
  }
  const printful = jsonRecord(source.printful_context);
  return NextResponse.json({
    status: source.status,
    audit: source.audit,
    woocommerce: source.woocommerce,
    environment: source.environment,
    woo_target: source.woo_target,
    paypal_environment: source.paypal_environment,
    printful_access: printful.access,
    writes_enabled: source.writes_enabled === true,
    order_create_enabled: source.order_create_enabled === true,
    email_send_enabled: source.email_send_enabled === true,
    affiliate_writes_enabled: source.affiliate_writes_enabled === true,
    aw26_product_writes_enabled: source.aw26_product_writes_enabled === true,
    aw26_publish_enabled: source.aw26_publish_enabled === true,
  }, { headers: { "Cache-Control": "no-store" } });
}
