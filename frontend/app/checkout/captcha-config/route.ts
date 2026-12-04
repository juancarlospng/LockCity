import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  try {
    const store = new URL(process.env.WC_STORE_URL ?? "");
    if (store.protocol !== "https:" || store.username || store.password) throw new Error();
    const frame = new URL("/", store);
    frame.searchParams.set("lock_city_recaptcha", "1");
    return NextResponse.json({ frame_url: frame.toString(), origin: store.origin }, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch {
    return NextResponse.json({ error: "captcha_configuration" }, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  }
}

