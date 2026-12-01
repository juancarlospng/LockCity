export const MARKETING_CONSENT_COOKIE = "lc_cookie_consent_v1";
export const MARKETING_CONSENT_MAX_AGE = 60 * 60 * 24 * 180;

export type MarketingConsent = "marketing" | "necessary" | null;

export function readMarketingConsent(cookieHeader?: string): MarketingConsent {
  if (typeof document === "undefined" && cookieHeader === undefined) return null;

  const cookies = cookieHeader ?? document.cookie;
  const value = cookies
    .split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${MARKETING_CONSENT_COOKIE}=`))
    ?.split("=")[1];

  return value === "marketing" || value === "necessary" ? value : null;
}

export function writeMarketingConsent(value: Exclude<MarketingConsent, null>) {
  document.cookie = `${MARKETING_CONSENT_COOKIE}=${value}; Path=/; Max-Age=${MARKETING_CONSENT_MAX_AGE}; SameSite=Lax; Secure`;
}

export function clearMetaCookies() {
  for (const name of ["_fbp", "_fbc"]) {
    document.cookie = `${name}=; Path=/; Max-Age=0; SameSite=Lax; Secure`;
  }
}
