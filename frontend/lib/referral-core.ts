import { createHmac, timingSafeEqual } from "node:crypto";

export const AFFILIATE_REFERRAL_COOKIE = "lc_aff_ref";
export const AFFILIATE_REFERRAL_MAX_AGE = 60 * 60 * 24 * 30;
export const AFFILIATE_REFERRAL_EXTENSION = "lock-city-referral";

export interface ReferralAttribution {
  affiliate_id: string;
  referral_slug: string;
  attributed_at: string;
  exp: number;
  v: 1;
}

export class ReferralTokenError extends Error {
  constructor(message = "The affiliate referral is invalid.") {
    super(message);
    this.name = "ReferralTokenError";
  }
}

export function normalizeReferralSlug(value: string): string | undefined {
  const slug = value.trim().toLowerCase();
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug) && slug.length >= 2 && slug.length <= 80
    ? slug : undefined;
}

export function allowedReferralDestination(value: string | null): string | undefined {
  if (value === null || value === "") return "/";
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || /[\u0000-\u001f]/.test(value)) {
    return undefined;
  }
  let parsed: URL;
  try { parsed = new URL(value, "https://lock-city.invalid"); }
  catch { return undefined; }
  if (parsed.origin !== "https://lock-city.invalid") return undefined;
  const allowed = parsed.pathname === "/"
    || /^\/shop\/?$/.test(parsed.pathname)
    || /^\/product\/[a-z0-9-]+\/?$/.test(parsed.pathname)
    || /^\/collections\/[a-z0-9-]+\/?$/.test(parsed.pathname);
  return allowed ? `${parsed.pathname}${parsed.search}` : undefined;
}

function validSecret(secret: string): string {
  if (secret.length < 32) throw new ReferralTokenError("Affiliate referral signing is not configured.");
  return secret;
}

function encode(value: string | Buffer): string {
  return Buffer.from(value).toString("base64url");
}

function decode(value: string): string {
  try { return Buffer.from(value, "base64url").toString("utf8"); }
  catch { throw new ReferralTokenError(); }
}

export function signReferralAttribution(
  affiliateId: string,
  referralSlug: string,
  secret: string,
  nowMs = Date.now(),
): string {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(affiliateId)) {
    throw new ReferralTokenError();
  }
  const slug = normalizeReferralSlug(referralSlug);
  if (!slug) throw new ReferralTokenError();
  const attributedAt = new Date(nowMs).toISOString();
  const payload: ReferralAttribution = {
    v: 1,
    affiliate_id: affiliateId.toLowerCase(),
    referral_slug: slug,
    attributed_at: attributedAt,
    exp: Math.floor(nowMs / 1000) + AFFILIATE_REFERRAL_MAX_AGE,
  };
  const encoded = encode(JSON.stringify(payload));
  const signature = createHmac("sha256", validSecret(secret)).update(encoded).digest();
  return `${encoded}.${encode(signature)}`;
}

export function verifyReferralAttribution(
  token: string,
  secret: string,
  nowMs = Date.now(),
): ReferralAttribution {
  if (token.length > 700 || !/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]{43}$/.test(token)) {
    throw new ReferralTokenError();
  }
  const [encoded, supplied] = token.split(".");
  const expected = createHmac("sha256", validSecret(secret)).update(encoded).digest();
  let actual: Buffer;
  try { actual = Buffer.from(supplied, "base64url"); }
  catch { throw new ReferralTokenError(); }
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) throw new ReferralTokenError();
  let raw: unknown;
  try { raw = JSON.parse(decode(encoded)); }
  catch { throw new ReferralTokenError(); }
  if (!raw || typeof raw !== "object") throw new ReferralTokenError();
  const value = raw as Record<string, unknown>;
  if (Object.keys(value).sort().join(",") !== "affiliate_id,attributed_at,exp,referral_slug,v"
    || value.v !== 1
    || typeof value.affiliate_id !== "string"
    || typeof value.referral_slug !== "string"
    || typeof value.attributed_at !== "string"
    || typeof value.exp !== "number"
    || !Number.isInteger(value.exp)
    || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value.affiliate_id)
    || normalizeReferralSlug(value.referral_slug) !== value.referral_slug) {
    throw new ReferralTokenError();
  }
  const attributedMs = Date.parse(value.attributed_at);
  const nowSeconds = Math.floor(nowMs / 1000);
  if (!Number.isFinite(attributedMs)
    || attributedMs > nowMs + 5 * 60 * 1000
    || value.exp < nowSeconds
    || value.exp - Math.floor(attributedMs / 1000) > AFFILIATE_REFERRAL_MAX_AGE + 60) {
    throw new ReferralTokenError();
  }
  return value as unknown as ReferralAttribution;
}

export function referralCheckoutExtension(token: string | undefined, secret: string): Record<string, unknown> | undefined {
  if (!token) return undefined;
  verifyReferralAttribution(token, secret);
  return { [AFFILIATE_REFERRAL_EXTENSION]: { token } };
}
