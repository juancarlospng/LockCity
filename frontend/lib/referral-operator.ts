import "server-only";
import { normalizeReferralSlug } from "./referral-core";

export interface ResolvedReferral {
  affiliate_id: string;
  referral_slug: string;
}

export async function resolveOperatorReferral(value: string): Promise<ResolvedReferral | undefined> {
  const slug = normalizeReferralSlug(value);
  if (!slug) return undefined;
  const base = process.env.OPERATOR_API_URL?.trim();
  const token = process.env.OPERATOR_API_TOKEN?.trim();
  const protectionBypass = process.env.OPERATOR_PROTECTION_BYPASS_SECRET?.trim();
  if (!base || !token || token.length < 32) throw new Error("Referral resolution is not configured.");
  let origin: string;
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error();
    origin = parsed.origin;
  } catch { throw new Error("Referral resolution is not configured."); }
  const headers: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (protectionBypass) headers["x-vercel-protection-bypass"] = protectionBypass;
  const response = await fetch(`${origin}/api/operator/v1/referrals/${encodeURIComponent(slug)}`, {
    headers,
    cache: "no-store",
    signal: AbortSignal.timeout(10000),
  });
  if (response.status === 404) return undefined;
  if (!response.ok) throw new Error("Referral resolution is temporarily unavailable.");
  const raw: unknown = await response.json().catch(() => null);
  if (!raw || typeof raw !== "object") throw new Error("Referral resolution returned invalid data.");
  const data = raw as Record<string, unknown>;
  if (typeof data.affiliate_id !== "string" || data.referral_slug !== slug) {
    throw new Error("Referral resolution returned invalid data.");
  }
  return { affiliate_id: data.affiliate_id, referral_slug: slug };
}
