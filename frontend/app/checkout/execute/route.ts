import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { buildPayPalCheckoutPayload, extractPayPalRedirect, parsePayPalPaymentMethod, sanitizeRecaptchaProof } from "@/lib/checkout-core";
import { sanitizePreorderAttribution } from "@/lib/preorder";
import { CHECKOUT_ATTEMPT_COOKIE, newCheckoutAttemptToken } from "@/lib/return-bridge-core";
import { cartTokenForRequest, isPayPalExecutionEnabled, preorderTestConfiguration, sanitizedWooResponse, wooStoreRequest } from "@/lib/woocommerce-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const raw = await request.text();
    if (raw.length > 8192) throw new Error("Invalid checkout request.");
    const input = raw ? JSON.parse(raw) as unknown : {};
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("Invalid checkout request.");
    const source = input as Record<string, unknown>;
    if (Object.keys(source).some((key) => key !== "paymentMethod" && key !== "attribution" && key !== "recaptcha")) throw new Error("Invalid checkout request.");
    const paymentMethod = parsePayPalPaymentMethod(source.paymentMethod);
    if (!isPayPalExecutionEnabled(paymentMethod)) {
      return Response.json({
        code: "checkout_execution_disabled",
        message: "The selected PayPal payment method is disabled for this deployment.",
      }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    const attribution = sanitizePreorderAttribution(source.attribution);
    const recaptcha = sanitizeRecaptchaProof(source.recaptcha);
    const token = cartTokenForRequest(await cookies());
    const cart = await wooStoreRequest("cart", token, { method: "GET" });
    const payload = buildPayPalCheckoutPayload(cart, paymentMethod, attribution, preorderTestConfiguration(), recaptcha);
    const attemptToken = newCheckoutAttemptToken();
    payload.extensions = {
      ...payload.extensions,
      "lock-city-return": { attempt_token: attemptToken },
    };
    const requestId = crypto.randomUUID();
    const result = await wooStoreRequest("checkout", token, {
      method: "POST",
      body: JSON.stringify(payload),
    }, { requestId });
    const response = NextResponse.json({ redirect_url: extractPayPalRedirect(result) }, {
      headers: { "Cache-Control": "no-store" },
    });
    response.cookies.set({
      name: CHECKOUT_ATTEMPT_COOKIE,
      value: attemptToken,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 30 * 60,
    });
    return response;
  } catch (error) {
    return sanitizedWooResponse(error);
  }
}
