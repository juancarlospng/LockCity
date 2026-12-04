// First-touch attribution: UTMs, promoter id, referral code and initial
// referrer are captured on landing and persist through product → cart →
// checkout. Attached automatically to every analytics event; later sent
// to WooCommerce order meta and the Supabase attribution table.

const KEY = "lc-attribution";

export interface Attribution {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  promoter_id?: string;
  affiliate_id?: string;
  affiliate_code?: string;
  referral_source?: string;
  attributed_at?: string;
  coupon?: string;
  referrer?: string;
  landing_path?: string;
  captured_at?: string;
}

export function captureAttribution() {
  if (typeof window === "undefined") return;
  if (localStorage.getItem(KEY)) return; // first-touch wins
  const q = new URLSearchParams(window.location.search);
  const capturedAt = new Date().toISOString();
  const data: Attribution = {
    utm_source: q.get("utm_source") ?? undefined,
    utm_medium: q.get("utm_medium") ?? undefined,
    utm_campaign: q.get("utm_campaign") ?? undefined,
    promoter_id: q.get("promoter") ?? q.get("ref") ?? undefined,
    affiliate_id: q.get("affiliate_id") ?? q.get("affiliate") ?? undefined,
    affiliate_code: q.get("affiliate_code") ?? q.get("ref") ?? undefined,
    referral_source: q.get("referral_source") ?? q.get("utm_source") ?? (document.referrer || undefined),
    attributed_at: capturedAt,
    coupon: q.get("coupon") ?? undefined,
    referrer: document.referrer || undefined,
    landing_path: window.location.pathname,
    captured_at: capturedAt,
  };
  localStorage.setItem(KEY, JSON.stringify(data));
}

export function getAttribution(): Attribution {
  if (typeof window === "undefined") return {};
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? "{}");
  } catch {
    return {};
  }
}
