import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { renewStagingCheckoutSession, sanitizedWooResponse, WC_CART_COOKIE } from "@/lib/woocommerce-server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST() {
  try {
    const jar = await cookies();
    const oldToken = jar.get(WC_CART_COOKIE)?.value ?? "";
    const freshToken = await renewStagingCheckoutSession(oldToken);
    const response = NextResponse.json({ fresh: true }, { headers: { "Cache-Control": "no-store" } });
    response.cookies.set({
      name: WC_CART_COOKIE,
      value: freshToken,
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return response;
  } catch (error) {
    return sanitizedWooResponse(error);
  }
}

