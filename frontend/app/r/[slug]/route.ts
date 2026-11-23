import { NextRequest, NextResponse } from "next/server";
import {
  AFFILIATE_REFERRAL_COOKIE,
  AFFILIATE_REFERRAL_MAX_AGE,
  allowedReferralDestination,
  normalizeReferralSlug,
  signReferralAttribution,
} from "@/lib/referral-core";
import { resolveOperatorReferral } from "@/lib/referral-operator";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Context = { params: Promise<{ slug: string }> };

export async function GET(request: NextRequest, context: Context) {
  const slug = normalizeReferralSlug((await context.params).slug);
  if (!slug) return NextResponse.json({ error: "referral_not_found" }, { status: 404 });
  const destination = allowedReferralDestination(request.nextUrl.searchParams.get("to"));
  if (!destination) return NextResponse.json({ error: "invalid_referral_destination" }, { status: 400 });
  try {
    const referral = await resolveOperatorReferral(slug);
    if (!referral) return NextResponse.json({ error: "referral_not_found" }, { status: 404 });
    const secret = process.env.LOCK_CITY_AFFILIATE_REFERRAL_SECRET ?? "";
    const signed = signReferralAttribution(referral.affiliate_id, referral.referral_slug, secret);
    const response = NextResponse.redirect(new URL(destination, request.nextUrl.origin), 307);
    response.cookies.set({
      name: AFFILIATE_REFERRAL_COOKIE,
      value: signed,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/",
      maxAge: AFFILIATE_REFERRAL_MAX_AGE,
    });
    response.headers.set("Cache-Control", "no-store");
    return response;
  } catch {
    return NextResponse.json({ error: "referral_unavailable" }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
