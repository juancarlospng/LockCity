import { createHash, createHmac, randomUUID } from "crypto";
import { NextRequest } from "next/server";

const MAX_BODY = 32_768;

export async function POST(request: NextRequest) {
  const origin = request.headers.get("origin");
  if (!origin || origin !== request.nextUrl.origin) return Response.json({ error: "invalid_origin" }, { status: 403 });
  if (!request.headers.get("content-type")?.toLowerCase().startsWith("application/json")) return Response.json({ error: "invalid_content_type" }, { status: 415 });
  const raw = await request.text();
  if (!raw || Buffer.byteLength(raw) > MAX_BODY) return Response.json({ error: "invalid_request" }, { status: 413 });
  const base = process.env.OPERATOR_API_URL?.trim();
  const secret = process.env.AFFILIATE_APPLICATION_PROXY_SECRET?.trim();
  if (!base || !secret || secret.length < 32) return Response.json({ error: "applications_unavailable" }, { status: 503 });
  const forwarded = request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const fingerprint = createHmac("sha256", secret).update(forwarded).digest("hex");
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const bodyHash = createHash("sha256").update(raw).digest("hex");
  const signature = createHmac("sha256", secret).update(`${timestamp}.${bodyHash}.${fingerprint}`).digest("hex");
  const idempotency = request.headers.get("idempotency-key") || `application-${randomUUID().replaceAll("-", "")}`;
  const headers: Record<string,string> = {
    "Content-Type": "application/json", "Idempotency-Key": idempotency,
    "X-Lock-City-Application-Timestamp": timestamp,
    "X-Lock-City-Client-Fingerprint": fingerprint,
    "X-Lock-City-Application-Signature": signature,
  };
  const bypass = process.env.OPERATOR_PROTECTION_BYPASS_SECRET?.trim();
  if (bypass) headers["x-vercel-protection-bypass"] = bypass;
  try {
    const response = await fetch(`${base.replace(/\/$/, "")}/api/operator/v1/affiliate-applications`, { method: "POST", headers, body: raw, cache: "no-store", signal: AbortSignal.timeout(12_000) });
    const body = await response.json().catch(() => ({ error: "invalid_operator_response" }));
    const exposed = body.error === "APPLICATION_ALREADY_EXISTS"
      ? "application_already_exists"
      : body.error === "APPLICATION_RATE_LIMITED"
        ? "rate_limited"
        : body.error === "AFFILIATE_APPLICATION_SUBMISSIONS_DISABLED"
          ? "applications_unavailable"
          : response.ok
            ? undefined
            : "application_failed";
    return Response.json(response.ok ? { received: true } : { error: exposed }, { status: response.status, headers: { "Cache-Control": "no-store" } });
  } catch { return Response.json({ error: "applications_unavailable" }, { status: 503 }); }
}
