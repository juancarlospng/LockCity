import { cookies } from "next/headers";
import { buildPayPalCheckoutPayload, mapCheckoutCart, parsePayPalPaymentMethod } from "@/lib/checkout-core";
import { cartTokenForRequest, isPayPalExecutionEnabled, preorderTestConfiguration, sanitizedWooResponse, wooStoreRequest } from "@/lib/woocommerce-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 1024) throw new Error("Invalid checkout request.");
    const input = raw ? JSON.parse(raw) as unknown : {};
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid checkout request.");
    const source = input as Record<string, unknown>;
    if (Object.keys(source).some((key) => key !== "paymentMethod")) throw new Error("Invalid checkout request.");
    const paymentMethod = parsePayPalPaymentMethod(source.paymentMethod);
    const token = cartTokenForRequest(await cookies());
    const cart = await wooStoreRequest("cart", token, { method: "GET" });
    const payload = buildPayPalCheckoutPayload(cart, paymentMethod, {}, preorderTestConfiguration());
    const snapshot = mapCheckoutCart(cart);
    return Response.json({
      ready: true,
      payment_method: paymentMethod,
      gateway: payload.payment_method,
      currency: "USD",
      expected_total: payload.expected_total,
      selected_shipping_rates: snapshot.selectedShippingRates.map((rate) => rate.rateId),
      execution_enabled: isPayPalExecutionEnabled(paymentMethod),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return sanitizedWooResponse(error);
  }
}
