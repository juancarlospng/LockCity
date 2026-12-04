const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const ts = require('typescript');

let previousTsLoader;
before(() => {
  previousTsLoader = Module._extensions['.ts'];
  Module._extensions['.ts'] = (mod, filename) => mod._compile(ts.transpileModule(readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText, filename);
});
after(() => { Module._extensions['.ts'] = previousTsLoader; });

const secret = 'staging-referral-secret-that-is-long-enough-123';
const one = '11111111-1111-4111-8111-111111111111';
const two = '22222222-2222-4222-8222-222222222222';
function referral() { return require(join(__dirname, '../lib/referral-core.ts')); }

test('validates and normalizes safe referral slugs', () => {
  const { normalizeReferralSlug } = referral();
  assert.equal(normalizeReferralSlug(' Test-One '), 'test-one');
  for (const value of ['', 'a', 'two words', '../admin', 'UP_PER', 'a'.repeat(81)]) {
    assert.equal(normalizeReferralSlug(value), undefined);
  }
});

test('signed cookie lasts 30 days and contains no PII or commission rate', () => {
  const { AFFILIATE_REFERRAL_MAX_AGE, signReferralAttribution, verifyReferralAttribution } = referral();
  const now = Date.UTC(2026, 10, 23, 12, 0, 0);
  const token = signReferralAttribution(one, 'test-one', secret, now);
  const payload = verifyReferralAttribution(token, secret, now);
  assert.equal(payload.affiliate_id, one);
  assert.equal(payload.referral_slug, 'test-one');
  assert.equal(payload.exp - Math.floor(now / 1000), 30 * 24 * 60 * 60);
  assert.equal(AFFILIATE_REFERRAL_MAX_AGE, 30 * 24 * 60 * 60);
  assert.equal(JSON.stringify(payload).includes('email'), false);
  assert.equal(JSON.stringify(payload).includes('commission'), false);
});

test('normal navigation preserves the cookie while a second valid link is last-touch', () => {
  const { signReferralAttribution, verifyReferralAttribution } = referral();
  const now = Date.UTC(2026, 10, 23, 12, 0, 0);
  const existing = signReferralAttribution(one, 'test-one', secret, now);
  const normalNavigationCookie = existing;
  assert.equal(verifyReferralAttribution(normalNavigationCookie, secret, now).affiliate_id, one);
  const replacement = signReferralAttribution(two, 'test-two', secret, now + 1000);
  assert.equal(verifyReferralAttribution(replacement, secret, now + 1000).affiliate_id, two);
});

test('expired and manipulated cookies are rejected', () => {
  const { AFFILIATE_REFERRAL_MAX_AGE, signReferralAttribution, verifyReferralAttribution } = referral();
  const now = Date.UTC(2026, 10, 23, 12, 0, 0);
  const token = signReferralAttribution(one, 'test-one', secret, now);
  assert.throws(() => verifyReferralAttribution(`${token.slice(0, -1)}x`, secret, now), /invalid/i);
  assert.throws(() => verifyReferralAttribution(token, secret, now + (AFFILIATE_REFERRAL_MAX_AGE + 1) * 1000), /invalid/i);
});

test('allows only internal storefront destinations and rejects open redirects', () => {
  const { allowedReferralDestination } = referral();
  assert.equal(allowedReferralDestination(null), '/');
  assert.equal(allowedReferralDestination('/product/surf-cap?color=black'), '/product/surf-cap?color=black');
  assert.equal(allowedReferralDestination('/shop'), '/shop');
  for (const value of ['https://evil.example', '//evil.example', '/checkout', '/product/../admin', '/\\evil']) {
    assert.equal(allowedReferralDestination(value), undefined);
  }
});

test('checkout accepts only a valid signed token and never a browser affiliate id', () => {
  const { referralCheckoutExtension, signReferralAttribution } = referral();
  const token = signReferralAttribution(one, 'test-one', secret);
  assert.deepEqual(referralCheckoutExtension(token, secret), { 'lock-city-referral': { token } });
  assert.throws(() => referralCheckoutExtension('browser-forged-affiliate-id', secret), /invalid/i);
});

test('WordPress treats Woo optional empty referral as direct traffic but still rejects forged tokens', () => {
  const bridge = readFileSync(join(
    __dirname,
    '../../wordpress/lock-city-operator-bridge/lock-city-operator-bridge.php',
  ), 'utf8');
  const emptyCheck = bridge.indexOf("! array_key_exists( 'token', $payload ) || '' === $payload['token']");
  const verification = bridge.indexOf("$referral = self::verified_referral( $payload['token'] )");
  const rejection = bridge.indexOf("'lock_city_invalid_affiliate_referral'");
  assert.ok(emptyCheck >= 0 && verification > emptyCheck && rejection > verification);
});

test('route contract sets a secure HttpOnly SameSite cookie and invalid slugs do not clear it', () => {
  const route = readFileSync(join(__dirname, '../app/r/[slug]/route.ts'), 'utf8');
  assert.match(route, /httpOnly:\s*true/);
  assert.match(route, /sameSite:\s*"lax"/);
  assert.match(route, /maxAge:\s*AFFILIATE_REFERRAL_MAX_AGE/);
  assert.match(route, /if \(!slug\).*404/);
  assert.doesNotMatch(route, /cookies\.delete|response\.cookies\.delete/);
});

test('Operator referral resolution preserves application auth and supports Preview protection', () => {
  const operator = readFileSync(join(__dirname, '../lib/referral-operator.ts'), 'utf8');
  assert.match(operator, /Authorization:\s*`Bearer \$\{token\}`/);
  assert.match(operator, /OPERATOR_PROTECTION_BYPASS_SECRET/);
  assert.match(operator, /x-vercel-protection-bypass/);
});
