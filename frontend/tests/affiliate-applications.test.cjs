const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('public Programs page has complete accessible intake and exact brand copy', () => {
  const page = read('app/programs/page.tsx');
  const form = read('components/AffiliateApplicationForm.tsx');
  const availability = read('lib/affiliate-applications.ts');
  assert.match(page, /title: "Lock City Programs"/);
  assert.match(page, /path: "\/programs"/);
  assert.match(page, /Lock City Programs/);
  assert.match(page, /Build the city with us/);
  for (const name of ['full_name','email','country','instagram_url','tiktok_url','website_url','audience_size','about','motivation','privacy_accepted']) assert.match(form, new RegExp(`name="${name}"`));
  assert.match(form, /at least one Instagram, TikTok or website URL/i);
  assert.match(form, /Thank you for applying to Lock City Programs\. Your application has been received and will be reviewed by our team\./);
  assert.match(form, /Apply to Join/);
  assert.match(form, /fetch\("\/programs\/apply"/);
  assert.match(form, /aria-live="polite"/);
  assert.match(form, /aria-busy=/);
  assert.match(page, /affiliateApplicationsEnabled/);
  assert.match(page, /submissionsEnabled=\{submissionsEnabled\}/);
  assert.match(form, /Applications are temporarily unavailable/);
  assert.match(form, /disabled=\{state === "loading" \|\| !submissionsEnabled\}/);
  assert.match(form, /if \(!submissionsEnabled\) return;/);
  assert.match(form, /aria-disabled=\{!submissionsEnabled\}/);
  assert.match(form, /role="status"/);
  assert.match(availability, /cache: "no-store"/);
  assert.match(availability, /if \(!base\) return false/);
  assert.match(availability, /if \(!response\.ok\) return false/);
  assert.match(availability, /catch \{\s*return false;/);
  assert.match(availability, /body\.submissions_enabled === true/);
});

test('same-origin proxy signs requests server-side and never exposes secrets to the client form', () => {
  const route = read('app/programs/apply/route.ts');
  const legacyRoute = read('app/affiliates/apply/route.ts');
  const form = read('components/AffiliateApplicationForm.tsx');
  const availability = read('lib/affiliate-applications.ts');
  assert.match(route, /AFFILIATE_APPLICATION_PROXY_SECRET/);
  assert.match(route, /createHmac/);
  assert.match(route, /origin !== request\.nextUrl\.origin/);
  assert.match(route, /X-Lock-City-Application-Signature/);
  assert.match(legacyRoute, /@\/app\/programs\/apply\/route/);
  assert.doesNotMatch(form, /OPERATOR_API_TOKEN|AFFILIATE_APPLICATION_PROXY_SECRET|DATABASE_URL|SUPABASE/);
  assert.doesNotMatch(availability, /OPERATOR_API_TOKEN|AFFILIATE_APPLICATION_PROXY_SECRET|DATABASE_URL|SUPABASE/);
  assert.match(route, /AFFILIATE_APPLICATION_SUBMISSIONS_DISABLED/);
  assert.match(route, /applications_unavailable/);
});

test('legacy public route redirects permanently and public branding uses Programs', () => {
  const redirect = read('app/affiliates/page.tsx');
  assert.match(redirect, /permanentRedirect\("\/programs"\)/);
  assert.match(read('components/Footer.tsx'), /href: "\/programs", label: "Programs"/);
  const privacy = read('app/privacy/page.tsx');
  assert.match(privacy, /Affiliate application details/);
  assert.match(privacy, /Lock City Programs/);
  assert.doesNotMatch(privacy, /Lock City Affiliate Program/);
});
