import { cookies } from "next/headers";
import { buildPayPalCheckoutPayload, extractPayPalRedirect } from "@/lib/checkout-core";
import { isCheckoutExecutionEnabled, sanitizedWooResponse, WC_CART_COOKIE, wooStoreRequest } from "@/lib/woocommerce-server";
import { AFFILIATE_REFERRAL_COOKIE, ReferralTokenError, referralCheckoutExtension } from "@/lib/referral-core";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  if (!isCheckoutExecutionEnabled()) {
    return Response.json({
      error: "checkout_execution_disabled",
      message: "PayPal checkout execution is disabled for this deployment.",
    }, { status: 403, headers: { "Cache-Control": "no-store" } });
  }
  try {
    const cookieStore = await cookies();
    const token = cookieStore.get(WC_CART_COOKIE)?.value ?? "";
    const cart = await wooStoreRequest("cart", token, { method: "GET" });
    const referralToken = cookieStore.get(AFFILIATE_REFERRAL_COOKIE)?.value;
    const referralExtension = referralCheckoutExtension(
      referralToken,
      process.env.LOCK_CITY_AFFILIATE_REFERRAL_SECRET ?? "",
    );
    const basePayload = buildPayPalCheckoutPayload(cart);
    const payload = referralExtension
      ? { ...basePayload, extensions: referralExtension }
      : basePayload;
    const result = await wooStoreRequest("checkout", token, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return Response.json({ redirect_url: extractPayPalRedirect(result) }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    if (error instanceof ReferralTokenError) {
      return Response.json({ error: "invalid_affiliate_referral" }, {
        status: 400,
        headers: { "Cache-Control": "no-store" },
      });
    }
    return sanitizedWooResponse(error);
  }
}
