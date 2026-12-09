import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  CHECKOUT_RESULT_COOKIE,
  checkoutFinalizationReceipt,
  verifyCheckoutResult,
  wooCartIsEmpty,
  wooCartMatchesRetry,
} from "@/lib/return-bridge-core";
import {
  WooServerError,
  WC_CART_COOKIE,
  createCheckoutRetrySession,
  sanitizedWooResponse,
  wooStoreRequest,
} from "@/lib/woocommerce-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RECOVERED_COOKIE = "lc_checkout_cart_recovered";

export async function POST() {
  try {
    const jar = await cookies();
    const signed = jar.get(CHECKOUT_RESULT_COOKIE)?.value ?? "";
    const secret = process.env.CHECKOUT_RETURN_SECRET ?? "";
    const result = signed && secret ? await verifyCheckoutResult(signed, secret) : null;
    if (!result || result.status !== "failed" || !result.retryItems?.length) {
      return Response.json({ error: "verified_failed_order_required" }, {
        status: 403,
        headers: { "Cache-Control": "no-store" },
      });
    }

    const receipt = await checkoutFinalizationReceipt(signed);
    if (jar.get(RECOVERED_COOKIE)?.value === receipt) {
      return Response.json({ recovered: true, repeated: true }, {
        headers: { "Cache-Control": "no-store" },
      });
    }

    const oldToken = jar.get(WC_CART_COOKIE)?.value ?? "";
    if (oldToken) {
      const initial = await wooStoreRequest("cart", oldToken, { method: "GET" });
      if (!wooCartIsEmpty(initial) && !wooCartMatchesRetry(initial, result.retryItems)) {
        throw new WooServerError("Your bag changed. Review it before retrying payment.", 409, "cart_not_empty");
      }
    }

    const token = await createCheckoutRetrySession(result.retryItems, result.retryCoupons);
    const recovered = await wooStoreRequest("cart", token, { method: "GET" });
    if (!wooCartMatchesRetry(recovered, result.retryItems)) {
      throw new WooServerError("WooCommerce did not restore the bag.");
    }

    const response = NextResponse.json({ recovered: true }, {
      headers: { "Cache-Control": "no-store" },
    });
    response.cookies.set({
      name: RECOVERED_COOKIE,
      value: receipt,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/order-confirmation",
      maxAge: 10 * 60,
    });
    response.cookies.set({
      name: WC_CART_COOKIE,
      value: token,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return response;
  } catch (error) {
    return sanitizedWooResponse(error);
  }
}
