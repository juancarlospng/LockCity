const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');

const read = (path) => readFileSync(join(__dirname, '..', path), 'utf8');

test('SEO origin and indexing switch stay server-side and default safely', () => {
  const seo = read('lib/seo.ts');
  const env = read('.env.example');
  assert.match(seo, /DEFAULT_SITE_URL = "https:\/\/lock-city\.vercel\.app"/);
  assert.match(seo, /process\.env\.SITE_URL/);
  assert.match(seo, /process\.env\.SEO_INDEXING_ENABLED === "true"/);
  assert.doesNotMatch(seo, /NEXT_PUBLIC_(SITE_URL|SEO_INDEXING)/);
  assert.match(env, /^SITE_URL=https:\/\/lock-city\.vercel\.app$/m);
  assert.match(env, /^SEO_INDEXING_ENABLED=false$/m);
});

test('global metadata uses the configured origin and title template', () => {
  const layout = read('app/layout.tsx');
  assert.match(layout, /metadataBase: siteUrl\(\)/);
  assert.match(layout, /template: `%s \| \$\{SITE_NAME\}`/);
  assert.match(layout, /robots: publicRobots\(\)/);
  assert.match(layout, /url: "\/favicon\.ico\?v=lockmark-20261216"/);
});

test('security headers harden every route while CSP remains report-only', () => {
  const config = read('next.config.mjs');
  assert.match(config, /Content-Security-Policy-Report-Only/);
  assert.doesNotMatch(config, /key: "Content-Security-Policy"/);
  assert.match(config, /frame-ancestors 'none'/);
  assert.match(config, /X-Frame-Options.*DENY/s);
  assert.match(config, /X-Content-Type-Options.*nosniff/s);
  assert.match(config, /Referrer-Policy.*strict-origin-when-cross-origin/s);
  assert.match(config, /Permissions-Policy/);
  assert.match(config, /Strict-Transport-Security.*max-age=63072000; includeSubDomains; preload/s);
  for (const integration of ['paypal.com', 'paypalobjects.com', 'connect.facebook.net', 'googletagmanager.com']) {
    assert.match(config, new RegExp(integration.replaceAll('.', '\\.')));
  }
});

test('favicon route uses the Lock City padlock mark', () => {
  const icon = read('app/favicon.ico/route.ts');
  assert.match(icon, /aria-label="Lock City lock"/);
  assert.match(icon, /Content-Type": "image\/svg\+xml/);
  assert.match(icon, /stroke-linecap="round"/);
  assert.match(icon, /x="14" y="29" width="36" height="27"/);
  assert.doesNotMatch(icon, /<circle/);
});

test('transactional and confirmation pages are explicitly noindex', () => {
  for (const path of [
    'app/checkout/page.tsx',
    'app/order-confirmation/page.tsx',
    'app/join/confirmed/page.tsx',
  ]) {
    assert.match(read(path), /noIndex: true/);
  }
});

test('robots blocks the entire QA storefront while indexing is disabled', () => {
  const robots = read('app/robots.ts');
  assert.match(robots, /if \(!seoIndexingEnabled\(\)\)/);
  assert.match(robots, /disallow: "\/"/);
  assert.match(robots, /allow: "\/"/);
  for (const route of ['/checkout', '/order-confirmation', '/join/confirmed', '/store/']) {
    assert.match(robots, new RegExp(route.replaceAll('/', '\\/')));
  }
  assert.match(robots, /sitemap: absoluteUrl\("\/sitemap\.xml"\)/);
});

test('sitemap is empty in QA and retains launch entries for future indexing', () => {
  const sitemap = read('app/sitemap.ts');
  assert.match(sitemap, /if \(!seoIndexingEnabled\(\)\) return \[\]/);
  for (const route of ['/shop', '/shipping', '/returns', '/contact', '/programs', '/privacy', '/terms']) {
    assert.match(sitemap, new RegExp(`"${route}"`));
  }
  assert.match(sitemap, /commerce\.getProducts\(\)/);
  assert.match(sitemap, /publicStoreProducts\(allProducts\)/);
  assert.match(sitemap, /coreProducts\(allProducts\)\.length > 0/);
  assert.match(sitemap, /activeDropProducts\(allProducts\)\.length > 0/);
  assert.match(sitemap, /\/product\/\$\{encodeURIComponent\(product\.slug\)\}/);
  for (const route of ['/affiliates', '/city', '/checkout', '/order-confirmation', '/join/confirmed']) {
    assert.doesNotMatch(sitemap, new RegExp(route));
  }
});

test('product and store structured data use real mapped fields without review claims', () => {
  const structured = read('lib/structured-data.ts');
  const productPage = read('app/product/[slug]/page.tsx');
  const home = read('app/page.tsx');
  assert.match(structured, /"@type": "Product"/);
  assert.match(structured, /product\.variants/);
  assert.match(structured, /variant\.availability/);
  assert.match(structured, /productImagePath\(product\.slug\)/);
  assert.doesNotMatch(structured, /product\.images\[0\]/);
  assert.match(structured, /"@type": "OnlineStore"/);
  assert.doesNotMatch(structured, /aggregateRating|reviewCount|ratingValue/);
  assert.match(productPage, /productStructuredData\(product\)/);
  assert.match(productPage, /productBreadcrumbData\(product\)/);
  assert.match(home, /onlineStoreStructuredData\(\)/);
});

test('marketing tracking is consent-gated and uses the official Meta Pixel contract', () => {
  const layout = read('app/layout.tsx');
  const consent = read('components/MarketingConsent.tsx');
  const consentState = read('lib/marketing-consent.ts');
  const analytics = read('lib/analytics.ts');
  const env = read('.env.example');

  assert.match(layout, /NEXT_PUBLIC_META_PIXEL_ID/);
  assert.match(layout, /<MarketingConsent metaPixelId=\{metaPixelId\}/);
  assert.match(layout, /gtmId \|\| metaPixelId/);
  assert.match(consent, /Only necessary/);
  assert.match(consent, /Accept cookies/);
  assert.match(consent, /\/privacy/);
  assert.match(consent, /connect\.facebook\.net\/en_US\/fbevents\.js/);
  assert.match(consent, /window\.fbq\("consent", "grant"\)/);
  assert.match(consent, /window\.fbq\?\.\("consent", "revoke"\)/);
  assert.match(consentState, /lc_cookie_consent_v1/);
  assert.match(consentState, /SameSite=Lax; Secure/);
  assert.match(consentState, /\["_fbp", "_fbc"\]/);
  assert.match(analytics, /page_view: "PageView"/);
  assert.match(analytics, /view_item: "ViewContent"/);
  assert.match(analytics, /add_to_cart: "AddToCart"/);
  assert.match(analytics, /currency: "USD"/);
  assert.match(env, /^NEXT_PUBLIC_META_PIXEL_ID=$/m);
});
