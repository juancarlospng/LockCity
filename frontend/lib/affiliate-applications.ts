import "server-only";

type AvailabilityResponse = {
  submissions_enabled?: unknown;
};

export async function affiliateApplicationsEnabled(): Promise<boolean> {
  const base = process.env.OPERATOR_API_URL?.trim();
  if (!base) return false;

  try {
    const parsed = new URL(base);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
      return false;
    }
    const headers: Record<string, string> = {};
    const protectionBypass = process.env.OPERATOR_PROTECTION_BYPASS_SECRET?.trim();
    if (protectionBypass) headers["x-vercel-protection-bypass"] = protectionBypass;
    const response = await fetch(
      `${parsed.origin}/api/operator/v1/affiliate-applications/public-status`,
      {
        headers,
        cache: "no-store",
        signal: AbortSignal.timeout(5_000),
      },
    );
    if (!response.ok) return false;
    const body = (await response.json()) as AvailabilityResponse;
    return body.submissions_enabled === true;
  } catch {
    return false;
  }
}
