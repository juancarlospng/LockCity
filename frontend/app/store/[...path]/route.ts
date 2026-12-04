import { NextRequest, NextResponse } from "next/server";
import { fetchWooMedia } from "@/lib/media-core";
import { selectCartSession } from "@/lib/controlled-cart-session";

export const runtime = "nodejs";

// Same-origin proxy to the public WooCommerce Store API. The Store API is
// customer-facing by design; no admin credential is ever involved here.
// The WooCommerce Cart-Token stays server-side in an HttpOnly cookie.
// NOTE: mounted at /store (not /api) — the /api prefix is reserved for the
// backend service by the platform ingress.

const storeUrl = process.env.WC_STORE_URL;
function notConfigured() {
  return NextResponse.json(
    { error: "configuration", message: "The store connection is not configured." },
    { status: 503 }
  );
}

async function proxy(req: NextRequest, path: string[]) {
  if (!storeUrl) return notConfigured();
  // Order creation is intentionally available only through the separately
  // gated server route. A browser cannot bypass the review step by posting to
  // this generic Store API proxy.
  if (path.length === 1 && path[0] === "checkout" && req.method !== "GET") {
    return NextResponse.json(
      { error: "checkout_execution_disabled", message: "Live checkout is disabled." },
      { status: 403 }
    );
  }

  const upstream = new URL(`/wp-json/wc/store/v1/${path.join("/")}`, storeUrl);
  upstream.search = req.nextUrl.search;
  const isCartRequest = path[0] === "cart";
  const isCartRead = isCartRequest && req.method === "GET";
  const session = selectCartSession(req.cookies);
  if (isCartRequest && session.mode === "invalid") {
    return NextResponse.json(
      { error: "controlled_session_unavailable", message: "The controlled cart session is unavailable." },
      { status: 503, headers: { "Cache-Control": "no-store" } },
    );
  }
  // The live store has an intermediary cache that ignores Cart-Token on
  // repeated GET URLs. A private cache buster prevents one customer's empty
  // cart response being reused for another cart session.
  if (isCartRead) upstream.searchParams.set("_lc_cart", crypto.randomUUID());

  const headers = new Headers();
  for (const name of ["content-type"]) {
    const value = req.headers.get(name);
    if (value) headers.set(name, value);
  }
  if (isCartRead) headers.set("Cache-Control", "no-cache");
  const cartToken = isCartRequest ? session.cartToken : undefined;
  if (cartToken) headers.set("Cart-Token", cartToken);

  const body = ["GET", "HEAD"].includes(req.method)
    ? undefined
    : await req.arrayBuffer();

  let response = await fetch(upstream, {
    method: req.method,
    headers,
    body,
    cache: "no-store",
    signal: AbortSignal.timeout(15000),
  });

  // An expired token cannot recover the old cart. Only an idempotent GET may
  // safely initialize a replacement session; mutations are never replayed.
  if (cartToken && req.method === "GET" && path.length === 1 && path[0] === "cart" && [401, 403].includes(response.status)) {
    headers.delete("Cart-Token");
    response = await fetch(upstream, { method: "GET", headers, cache: "no-store", signal: AbortSignal.timeout(15000) });
  }

  const output = new NextResponse(response.body, { status: response.status });
  for (const name of [
    "content-type",
    "nonce",
    "x-wp-total",
    "x-wp-totalpages",
  ]) {
    const value = response.headers.get(name);
    if (value) output.headers.set(name, value);
  }
  const nextToken = isCartRequest ? response.headers.get("cart-token") : null;
  if (nextToken) {
    output.cookies.set({
      name: session.cookieName,
      value: nextToken,
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    if (session.mode === "controlled" && session.deploymentCookieName && session.deploymentKey) {
      output.cookies.set({
        name: session.deploymentCookieName,
        value: session.deploymentKey,
        httpOnly: true,
        sameSite: "lax",
        secure: true,
        path: "/",
        maxAge: 60 * 60 * 24 * 30,
      });
    }
  }
  return output;
}

type Ctx = { params: Promise<{ path: string[] }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const { path } = await ctx.params;
  if (!storeUrl) return notConfigured();
  try {
    // Read-only image proxy: only this store's uploads, no arbitrary hosts or redirects.
    if (path.length === 1 && path[0] === "media") {
      const source = req.nextUrl.searchParams.get("src") ?? "";
      let media: Response | undefined;
      try { media = await fetchWooMedia(source, storeUrl); }
      catch { return NextResponse.json({ error: "invalid_image" }, { status: 400 }); }
      if (!media) return NextResponse.json({ error: "image_unavailable" }, { status: 502 });
      const type = media.headers.get("content-type") ?? "image/jpeg";
      return new NextResponse(media.body, { headers: { "Content-Type": type, "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400", "X-Content-Type-Options": "nosniff" } });
    }
    if (path[0] === "products") {
      const upstream = new URL(`/wp-json/wc/store/v1/${path.map(encodeURIComponent).join("/")}`, storeUrl);
      upstream.search = req.nextUrl.search;
      const response = await fetch(upstream, { cache: "no-store", signal: AbortSignal.timeout(15000) });
      if (!response.ok) return NextResponse.json({ error: "woocommerce", upstream_status: response.status }, { status: response.status });
      const data: unknown = await response.json().catch(() => null);
      if (!data || typeof data !== "object") return NextResponse.json({ error: "woocommerce" }, { status: 502 });
      const output = NextResponse.json(data);
      for (const name of ["x-wp-total", "x-wp-totalpages"]) {
        const value = response.headers.get(name);
        if (value) output.headers.set(name, value);
      }
      return output;
    }
    return proxy(req, path);
  } catch {
    return NextResponse.json({ error: "network", message: "Could not reach the store." }, { status: 502 });
  }
}
export async function POST(req: NextRequest, ctx: Ctx) {
  return proxy(req, (await ctx.params).path);
}
export async function PUT(req: NextRequest, ctx: Ctx) {
  return proxy(req, (await ctx.params).path);
}
export async function DELETE(req: NextRequest, ctx: Ctx) {
  return proxy(req, (await ctx.params).path);
}
