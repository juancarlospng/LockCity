const BRAND_FAVICON = `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" role="img" aria-label="Lock City lock">
  <rect width="64" height="64" fill="#050505"/>
  <path d="M22 31v-8a10 10 0 0 1 20 0v8" fill="none" stroke="#f1efe9" stroke-width="6" stroke-linecap="round"/>
  <rect x="14" y="29" width="36" height="27" rx="1" fill="#f1efe9"/>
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
