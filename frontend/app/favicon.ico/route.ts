const BRAND_FAVICON = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Lock City">
  <rect width="64" height="64" fill="#050505"/>
  <circle cx="12" cy="16" r="4" fill="#f1efe9"/>
  <path fill="#f1efe9" d="M16 26h7v24h14v7H16V26Zm26 0h17v7H49v17h10v7H42V26Z"/>
</svg>`.trim();

export function GET() {
  return new Response(BRAND_FAVICON, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=86400, s-maxage=604800, stale-while-revalidate=86400",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
