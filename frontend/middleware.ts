import { NextRequest, NextResponse } from "next/server";
import {
  CHECKOUT_ATTEMPT_COOKIE,
  CHECKOUT_RESULT_COOKIE,
  parseBridgeVerification,
  signCheckoutResult,
  validCheckoutAttemptToken,
  type VerifiedCheckoutResult,
} from "@/lib/return-bridge-core";

export const config = { matcher: "/order-confirmation" };

function confirmationRedirect(request: NextRequest) {
  return new URL("/order-confirmation", request.url);
}

function diagnostic(event: string, detail: Record<string, string | number> = {}) {
  console.error(JSON.stringify({ event, ...detail }));
}

async function bridgeRequest(endpoint: URL, body: Record<string, string>, secret: string): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = await fetch(endpoint, {
        method: "POST",
        cache: "no-store",
        headers: {
          Authorization: `Bearer ${secret}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10000),
      });
      if (response.ok || response.status < 500) return response;
      lastError = new Error("Checkout verification service failed.");
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error("Checkout verification failed.");
}

async function parseBridgeResponse(response: Response, path: string): Promise<VerifiedCheckoutResult | null> {
  if (!response.ok) {
    diagnostic("checkout_return_upstream_rejected", { path, upstream_status: response.status });
    return null;
  }
  try {
    return parseBridgeVerification(await response.json());
  } catch {
    diagnostic("checkout_return_invalid_response", { path, upstream_status: response.status });
    return null;
  }
}

async function resolveResult(
  storeUrl: string,
  bridgeSecret: string,
  bridgeCode: string,
  attemptToken: string,
): Promise<VerifiedCheckoutResult | null> {
  if (bridgeCode) {
    const endpoint = new URL("/wp-json/lock-city/v1/checkout-result", storeUrl);
    const result = await parseBridgeResponse(
      await bridgeRequest(endpoint, { code: bridgeCode }, bridgeSecret),
      "checkout-result",
    );
    if (result) return result;
  }
  if (validCheckoutAttemptToken(attemptToken)) {
    const endpoint = new URL("/wp-json/lock-city/v1/checkout-reconcile", storeUrl);
    return parseBridgeResponse(
      await bridgeRequest(endpoint, { attempt_token: attemptToken }, bridgeSecret),
      "checkout-reconcile",
    );
  }
  return null;
}

export async function middleware(request: NextRequest) {
  const isPost = request.method === "POST";
  const isGet = request.method === "GET";
  if (!isPost && !isGet) return NextResponse.next();

  const bridgeSecret = process.env.CHECKOUT_BRIDGE_SECRET ?? "";
  const returnSecret = process.env.CHECKOUT_RETURN_SECRET ?? "";
  const storeUrl = process.env.WC_STORE_URL ?? "";
  if (bridgeSecret.length < 32 || returnSecret.length < 32 || !storeUrl) {
    diagnostic("checkout_return_not_configured");
    return isPost ? NextResponse.redirect(confirmationRedirect(request), 303) : NextResponse.next();
  }

  const contentLength = Number(request.headers.get("content-length") ?? 0);
  if (isPost && contentLength > 2048) {
    diagnostic("checkout_return_payload_too_large");
    return NextResponse.redirect(confirmationRedirect(request), 303);
  }

  try {
    let bridgeCode = "";
    if (isPost) {
      const form = await request.formData();
      const candidate = String(form.get("bridge_code") ?? "");
      if (/^[A-Za-z0-9_-]{43}$/.test(candidate)) bridgeCode = candidate;
      else diagnostic("checkout_return_invalid_code");
    }
    const attemptToken = request.cookies.get(CHECKOUT_ATTEMPT_COOKIE)?.value ?? "";
    if (!bridgeCode && !validCheckoutAttemptToken(attemptToken)) {
      return isPost ? NextResponse.redirect(confirmationRedirect(request), 303) : NextResponse.next();
    }

    const result = await resolveResult(storeUrl, bridgeSecret, bridgeCode, attemptToken);
    if (!result) {
      return isPost ? NextResponse.redirect(confirmationRedirect(request), 303) : NextResponse.next();
    }
    const signed = await signCheckoutResult(result, returnSecret);
    const response = NextResponse.redirect(confirmationRedirect(request), 303);
    response.cookies.set({
      name: CHECKOUT_RESULT_COOKIE,
      value: signed,
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      path: "/order-confirmation",
      maxAge: 10 * 60,
    });
    if (result.status !== "pending") {
      response.cookies.set({
        name: CHECKOUT_ATTEMPT_COOKIE,
        value: "",
        httpOnly: true,
        secure: process.env.NODE_ENV === "production",
        sameSite: "lax",
        path: "/",
        maxAge: 0,
      });
    }
    return response;
  } catch {
    diagnostic("checkout_return_transport_error");
    return isPost ? NextResponse.redirect(confirmationRedirect(request), 303) : NextResponse.next();
  }
}
