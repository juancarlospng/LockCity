const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const read = p => fs.readFileSync(path.join(root, p), 'utf8');

test('public affiliate page has complete accessible intake and exact success copy', () => {
  const page = read('app/affiliates/page.tsx');
  const form = read('components/AffiliateApplicationForm.tsx');
  assert.match(page, /Build the city with us/);
  for (const name of ['full_name','email','country','instagram_url','tiktok_url','website_url','audience_size','about','motivation','privacy_accepted']) assert.match(form, new RegExp(`name="${name}"`));
  assert.match(form, /at least one Instagram, TikTok or website URL/i);
  assert.match(form, /Thank you for applying to the Lock City Affiliate Program\. Your application has been received and will be reviewed by our team\./);
  assert.match(form, /aria-live="polite"/);
  assert.match(form, /aria-busy=/);
});

test('same-origin proxy signs requests server-side and never exposes secrets to the client form', () => {
  const route = read('app/affiliates/apply/route.ts');
  const form = read('components/AffiliateApplicationForm.tsx');
  assert.match(route, /AFFILIATE_APPLICATION_PROXY_SECRET/);
  assert.match(route, /createHmac/);
  assert.match(route, /origin !== request\.nextUrl\.origin/);
  assert.match(route, /X-Lock-City-Application-Signature/);
  assert.doesNotMatch(form, /OPERATOR_API_TOKEN|AFFILIATE_APPLICATION_PROXY_SECRET|DATABASE_URL|SUPABASE/);
});

test('footer and privacy policy disclose the affiliate application flow', () => {
  assert.match(read('components/Footer.tsx'), /Become an Affiliate/);
  const privacy = read('app/privacy/page.tsx');
  assert.match(privacy, /Affiliate application details/);
  assert.match(privacy, /Lock City Affiliate Program/);
});
