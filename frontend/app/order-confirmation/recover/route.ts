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
  cartTokenForRequest,
  sanitizedWooResponse,
  wooStoreRequest,
} from "@/lib/woocommerce-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const RECOVERED_COOKIE = "lc_checkout_cart_recovered";

export async function POST() {
  let token = "";
  let started = false;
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

    token = cartTokenForRequest(jar);
    const initial = await wooStoreRequest("cart", token, { method: "GET" });
    if (!wooCartIsEmpty(initial)) {
      if (!wooCartMatchesRetry(initial, result.retryItems)) {
        throw new WooServerError("Your bag changed. Review it before retrying payment.", 409, "cart_not_empty");
      }
      const repeated = NextResponse.json({ recovered: true, repeated: true }, {
        headers: { "Cache-Control": "no-store" },
      });
      repeated.cookies.set({
        name: RECOVERED_COOKIE,
        value: receipt,
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/order-confirmation",
        maxAge: 10 * 60,
      });
      return repeated;
    }

    for (const item of result.retryItems) {
      started = true;
      await wooStoreRequest("cart/add-item", token, {
        method: "POST",
        body: JSON.stringify(item),
      });
    }
    for (const code of result.retryCoupons ?? []) {
      await wooStoreRequest("cart/apply-coupon", token, {
        method: "POST",
        body: JSON.stringify({ code }),
      });
    }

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
    return response;
  } catch (error) {
    if (started && token) {
      try { await wooStoreRequest("cart/items", token, { method: "DELETE" }); }
      catch { /* Keep the original sanitized recovery error. */ }
    }
    return sanitizedWooResponse(error);
  }
}
