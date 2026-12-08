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
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText, filename);
});
after(() => { Module._extensions['.ts'] = previousTsLoader; });

function checkoutModule() { return require(join(__dirname, '../lib/checkout-core.ts')); }

function rawCheckout({ country = 'US', rate = 'printful_shipping_standard', shipping = '495', total = '6495' } = {}) {
  return {
    items: [{
      key: 'variable-key', id: 3636, quantity: 1, type: 'variation', name: 'L1 Polo',
      permalink: 'https://lockcityclothes.com/product/l1-polo/', sku: 'L1-BLACK-S',
      quantity_limits: { minimum: 1, maximum: 5, multiple_of: 1, editable: true },
      variation: [{ attribute: 'Color', value: 'Black' }, { attribute: 'Size', value: 'S' }],
      prices: { price: '6000', regular_price: '6000', sale_price: '6000', currency_code: 'USD', currency_minor_unit: 2 },
      totals: { line_subtotal: '6000', line_total: '6000', currency_code: 'USD', currency_minor_unit: 2 },
      images: [],
    }],
    items_count: 1,
    needs_shipping: true,
    has_calculated_shipping: true,
    billing_address: { first_name: 'Alex', last_name: 'Test', address_1: '1 Test Street', address_2: '', city: 'Test City', state: country === 'US' ? 'NY' : '', postcode: country === 'US' ? '10001' : '10115', country, email: 'checkout@example.test', phone: '+1 212 555 0100' },
    shipping_address: { first_name: 'Alex', last_name: 'Test', address_1: '1 Test Street', address_2: '', city: 'Test City', state: country === 'US' ? 'NY' : '', postcode: country === 'US' ? '10001' : '10115', country },
    shipping_rates: [{ package_id: 0, destination: {
      first_name: 'Alex', last_name: 'Test', address_1: '1 Test Street', address_2: '',
      city: 'Test City', state: country === 'US' ? 'NY' : '', postcode: country === 'US' ? '10001' : '10115', country,
    }, shipping_rates: [{
      rate_id: rate, method_id: rate, instance_id: 0, name: 'Standard shipping',
      description: '', delivery_time: '5–12 business days', price: shipping, taxes: '0',
      currency_code: 'USD', currency_minor_unit: 2, selected: true,
    }] }],
    totals: {
      total_items: '6000', total_items_tax: '0', total_shipping: shipping,
      total_shipping_tax: '0', total_tax: '0', total_price: total,
      currency_code: 'USD', currency_minor_unit: 2,
    },
  };
}

function preorderCheckout() {
  const checkout = rawCheckout({ shipping: '495', total: '3695' });
  checkout.items = [{
    ...checkout.items[0],
    id: 3915,
    type: 'simple',
    name: 'Lockmark Ribbed Beanie',
    permalink: 'https://lockcityclothes.com/product/lockmark-ribbed-beanie/',
    sku: 'BEANIE-RUST-OS',
    variation: [],
    prices: {
      price: '3200', regular_price: '3600', sale_price: '3200',
      currency_code: 'USD', currency_minor_unit: 2,
    },
    totals: { line_subtotal: '3200', line_total: '3200', currency_code: 'USD', currency_minor_unit: 2 },
  }];
  checkout.items_count = 1;
  checkout.totals.total_items = '3200';
  checkout.totals.total_price = '3695';
  return checkout;
}

function stagingPreorderCheckout() {
  const checkout = rawCheckout({ shipping: '495', total: '8395' });
  checkout.items = [{
    ...checkout.items[0],
    id: 3835,
    type: 'variation',
    name: 'TEST — LC ICE DAY Sweatshirt - 3XL',
    permalink: 'https://pruebasv2.lockcityclothes.com/product/test-lc-ice-day-sweatshirt/',
    sku: 'STAGING-4067-3XL',
    variation: [{ attribute: 'Size', value: '3XL' }],
    prices: {
      price: '7900', regular_price: '8900', sale_price: '7900',
      currency_code: 'USD', currency_minor_unit: 2,
    },
    totals: { line_subtotal: '7900', line_total: '7900', currency_code: 'USD', currency_minor_unit: 2 },
  }];
  checkout.items_count = 1;
  checkout.totals.total_items = '7900';
  checkout.totals.total_price = '8395';
  return checkout;
}

function controlledLargePreorderCheckout({ variationId = 4070, unitPrice = '4310' } = {}) {
  const checkout = rawCheckout({ shipping: '1139', total: String(Number(unitPrice) + 1139) });
  checkout.items = [{
    ...checkout.items[0],
    id: variationId,
    type: 'variation',
    name: 'LC ICE DAY Sweatshirt - L',
    permalink: 'https://lockcityclothes.com/product/lc-ice-day-sweatshirt/',
    sku: `LC-ICE-DAY-${variationId}`,
    variation: [{ attribute: 'Size', value: variationId === 4070 ? 'L' : 'S' }],
    prices: {
      price: unitPrice, regular_price: '8900', sale_price: unitPrice,
      currency_code: 'USD', currency_minor_unit: 2,
    },
    totals: { line_subtotal: unitPrice, line_total: unitPrice, currency_code: 'USD', currency_minor_unit: 2 },
  }];
  checkout.items_count = 1;
  checkout.totals.total_items = unitPrice;
  checkout.totals.total_price = String(Number(unitPrice) + 1139);
  return checkout;
}

test('maps only WooCommerce shipping rates and totals for USA, Germany and Switzerland', () => {
  const { mapCheckoutCart } = checkoutModule();
  const cases = [
    ['US', '495', '6495'], ['DE', '499', '6499'], ['CH', '1039', '7039'],
  ];
  for (const [country, shipping, total] of cases) {
    const cart = mapCheckoutCart(rawCheckout({ country, shipping, total }));
    assert.equal(cart.currency, 'USD');
    assert.equal(cart.shipping, Number(shipping) / 100);
    assert.equal(cart.total, Number(total) / 100);
    assert.equal(cart.shippingPackages[0].rates[0].methodId, 'printful_shipping_standard');
    assert.equal(cart.shippingPackages[0].rates[0].selected, true);
  }
});

test('maps the exact Woo shipping package destination used to calculate rates', () => {
  const { mapCheckoutCart } = checkoutModule();
  const cart = mapCheckoutCart(rawCheckout({ country: 'US' }));
  assert.equal(cart.shippingPackages[0].destination.country, 'US');
  assert.equal(cart.shippingPackages[0].destination.state, 'NY');
  assert.equal(cart.shippingPackages[0].destination.postcode, '10001');
});

test('hydrates a stored Woo country even when the address is incomplete', () => {
  const { hasCheckoutAddressLocation } = checkoutModule();
  const address = rawCheckout({ country: 'US' }).shipping_address;
  address.country = 'DO';
  address.state = 'DO-25';
  address.address_1 = '';
  address.city = '';
  address.postcode = '';
  assert.equal(hasCheckoutAddressLocation(address), true);
});

test('never exposes Dominican Republic rates while the visible form says United States', () => {
  const { mapCheckoutCart, shippingRatesMatchAddress } = checkoutModule();
  const raw = rawCheckout({ country: 'US' });
  raw.billing_address.country = 'DO';
  raw.billing_address.state = 'DO-25';
  raw.shipping_address.country = 'DO';
  raw.shipping_address.state = 'DO-25';
  raw.shipping_rates[0].destination = { ...raw.shipping_address };
  const cart = mapCheckoutCart(raw);
  assert.equal(shippingRatesMatchAddress(cart, raw.shipping_address), true);
  assert.equal(shippingRatesMatchAddress(cart, {
    ...raw.shipping_address, country: 'US', state: 'NY', postcode: '10001', city: 'New York', address_1: '350 Fifth Avenue',
  }), false);
});

test('suspends previous rates during country, state, postcode or city transitions', () => {
  const { mapCheckoutCart, shippingRatesMatchAddress } = checkoutModule();
  const raw = rawCheckout({ country: 'US' });
  const cart = mapCheckoutCart(raw);
  for (const changed of [
    { country: 'DO' }, { state: 'CA' }, { postcode: '90210' }, { city: 'Los Angeles' },
  ]) {
    assert.equal(shippingRatesMatchAddress(cart, { ...raw.shipping_address, ...changed }), false);
  }
});

test('fresh or failed Store API state cannot display stale shipping rates', () => {
  const { mapCheckoutCart, shippingRatesMatchAddress } = checkoutModule();
  const raw = rawCheckout({ country: 'US' });
  const cart = mapCheckoutCart(raw);
  const blank = Object.fromEntries(Object.keys(raw.shipping_address).map((key) => [key, '']));
  assert.equal(shippingRatesMatchAddress(cart, blank), false);
  cart.hasCalculatedShipping = false;
  assert.equal(shippingRatesMatchAddress(cart, raw.shipping_address), false);
});

test('keeps Woo selected Standard and never replaces it with optional Express', () => {
  const { mapCheckoutCart } = checkoutModule();
  const raw = rawCheckout({ country: 'US' });
  raw.shipping_rates[0].shipping_rates.push({
    ...raw.shipping_rates[0].shipping_rates[0],
    rate_id: 'printful_shipping_PRINTFUL_FAST', method_id: 'printful_shipping_PRINTFUL_FAST',
    name: 'Express', price: '5896', selected: false,
  });
  const cart = mapCheckoutCart(raw);
  assert.equal(cart.shippingPackages[0].rates.find((rate) => rate.name === 'Standard shipping').selected, true);
  assert.equal(cart.shippingPackages[0].rates.find((rate) => rate.name === 'Express').selected, false);
  assert.equal(cart.selectedShippingRates[0].name, 'Standard shipping');
});

test('checkout renders rates only when the form and Woo package destination are coherent', () => {
  const source = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(source, /hasCheckoutAddressLocation\(normalizedBilling\)/);
  assert.match(source, /shippingRatesMatchAddress\(checkout, delivery\)/);
  assert.match(source, /shippingRatesVisible = addressesReady && customerSynced/);
  assert.match(source, /shippingDestinationMatches/);
  assert.match(source, /shippingUnavailable/);
  assert.match(source, /shipping-rates-suspended/);
  assert.match(source, /Enter shipping address to calculate delivery\./);
  assert.match(source, /!shippingRatesVisible/);
});

test('checkout exposes server-authoritative promo code controls and discount totals', () => {
  const source = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  const promo = readFileSync(join(__dirname, '../components/PromoCodeForm.tsx'), 'utf8');
  assert.match(source, /client\.applyCoupon\(code\)/);
  assert.match(source, /client\.removeCoupon\(code\)/);
  assert.match(source, /checkout\.couponCodes/);
  assert.match(source, /checkout\.discount > 0/);
  assert.match(source, /couponsAllowed=\{!hasPreorder\}/);
  assert.match(source, /inputId="checkout-promo-code-input"/);
  assert.match(promo, /data-testid="promo-code-form"/);
  assert.match(promo, /Promotional codes do not apply to pre-order items\./);
});

test('accepts only the two logical PayPal methods and maps them to exact server gateways', () => {
  const { buildPayPalCheckoutPayload, parsePayPalPaymentMethod, paypalGatewayForPaymentMethod } = checkoutModule();
  const checkout = rawCheckout();
  checkout.billing_address.phone = '+1 212 555 0100';
  const payload = buildPayPalCheckoutPayload(checkout, 'PAYPAL_WALLET');
  assert.equal(payload.payment_method, 'ppcp-gateway');
  assert.deepEqual(payload.payment_data, []);
  assert.equal(payload.expected_total, '6495');
  assert.equal(payload.billing_address.email, 'checkout@example.test');
  assert.equal(payload.billing_address.phone, '+1 212 555 0100');
  assert.equal(payload.shipping_address.phone, '+1 212 555 0100');
  assert.equal(payload.shipping_address.country, 'US');
  assert.equal(JSON.stringify(payload).includes('Cart-Token'), false);
  assert.equal(buildPayPalCheckoutPayload(checkout, 'PAYPAL_STANDARD_CARD').payment_method, 'ppcp-card-button-gateway');
  assert.equal(parsePayPalPaymentMethod('PAYPAL_WALLET'), 'PAYPAL_WALLET');
  assert.equal(parsePayPalPaymentMethod('PAYPAL_STANDARD_CARD'), 'PAYPAL_STANDARD_CARD');
  assert.throws(() => parsePayPalPaymentMethod('ppcp-gateway'), /not allowed/);
  assert.throws(() => parsePayPalPaymentMethod('stripe'), /not allowed/);
  assert.throws(() => paypalGatewayForPaymentMethod('stripe'), /not allowed/);
});

test('phone is required before Woo checkout and is normalized into billing and shipping payloads', () => {
  const { buildCustomerPayload, buildPayPalCheckoutPayload } = checkoutModule();
  const checkout = rawCheckout();
  checkout.billing_address.phone = '   ';
  assert.throws(() => buildCustomerPayload(checkout.billing_address, checkout.shipping_address), (error) => {
    assert.equal(error.code, 'phone_required');
    assert.equal(error.status, 400);
    assert.equal(error.message, 'Phone is required.');
    return true;
  });
  assert.throws(() => buildPayPalCheckoutPayload(checkout, 'PAYPAL_STANDARD_CARD'), /Phone is required/);

  checkout.billing_address.phone = '  +1 212 555 0100  ';
  const payload = buildPayPalCheckoutPayload(checkout, 'PAYPAL_STANDARD_CARD');
  assert.equal(payload.billing_address.phone, '+1 212 555 0100');
  assert.equal(payload.shipping_address.phone, '+1 212 555 0100');
});

test('server validates the required phone before posting to the Woo checkout endpoint', () => {
  const source = readFileSync(join(__dirname, '../app/checkout/execute/route.ts'), 'utf8');
  const recaptcha = source.indexOf('sanitizeRecaptchaProof(source.recaptcha)');
  const validation = source.indexOf('buildPayPalCheckoutPayload(cart');
  const upstreamCheckout = source.indexOf('wooStoreRequest("checkout"');
  assert.ok(recaptcha >= 0 && validation > recaptcha);
  assert.ok(validation >= 0 && upstreamCheckout > validation);
  assert.match(source, /return sanitizedWooResponse\(error\)/);
});

test('adds a validated PayPal reCAPTCHA proof to the Store API extension', () => {
  const { buildPayPalCheckoutPayload, requireFreshRecaptchaProof, sanitizeRecaptchaProof } = checkoutModule();
  const proof = { token: 'verified-token-abcdefghijklmnopqrstuvwxyz', version: 'v3' };
  const payload = buildPayPalCheckoutPayload(rawCheckout(), 'PAYPAL_WALLET', {}, undefined, proof);
  assert.deepEqual(payload.extensions.ppcp_recaptcha, proof);
  const card = buildPayPalCheckoutPayload(rawCheckout(), 'PAYPAL_STANDARD_CARD', {}, undefined, proof);
  assert.deepEqual(card.extensions.ppcp_recaptcha, proof);
  assert.deepEqual(sanitizeRecaptchaProof(proof), proof);
  assert.throws(() => sanitizeRecaptchaProof(undefined), /CAPTCHA verification/);
  assert.throws(() => sanitizeRecaptchaProof({ token: 'short', version: 'v3' }), /CAPTCHA verification/);
  assert.throws(() => sanitizeRecaptchaProof({ token: proof.token, version: 'v4' }), /CAPTCHA verification/);
  assert.deepEqual(requireFreshRecaptchaProof({ proof, receivedAt: 1_000 }, 90_000), proof);
  assert.throws(() => requireFreshRecaptchaProof(undefined, 90_000), /security verification/);
  assert.throws(() => requireFreshRecaptchaProof({ proof, receivedAt: 1_000 }, 91_001), /expired/);
});

test('Standard Card requires a CAPTCHA proof before execute and never sends a missing proof', async () => {
  const { WooCheckoutClient } = checkoutModule();
  let requests = 0;
  const client = new WooCheckoutClient(async () => {
    requests += 1;
    return new Response(JSON.stringify({ redirect_url: 'https://www.paypal.com/checkoutnow?token=fake' }), { status: 200 });
  });
  await assert.rejects(client.executePayPal('PAYPAL_STANDARD_CARD'), /CAPTCHA verification/);
  assert.equal(requests, 0);
  const proof = { token: 'verified-token-abcdefghijklmnopqrstuvwxyz', version: 'v3' };
  await client.executePayPal('PAYPAL_STANDARD_CARD', {}, proof);
  assert.equal(requests, 1);
});

test('refuses uncalculated shipping, missing rates, empty carts and non-USD totals', () => {
  const { buildPayPalCheckoutPayload } = checkoutModule();
  const uncalculated = rawCheckout(); uncalculated.has_calculated_shipping = false;
  assert.throws(() => buildPayPalCheckoutPayload(uncalculated, 'PAYPAL_WALLET'), /Calculate shipping/);
  const missing = rawCheckout(); missing.shipping_rates[0].shipping_rates[0].selected = false;
  assert.throws(() => buildPayPalCheckoutPayload(missing, 'PAYPAL_WALLET'), /Select a WooCommerce shipping rate/);
  const empty = rawCheckout(); empty.items = []; empty.items_count = 0;
  assert.throws(() => buildPayPalCheckoutPayload(empty, 'PAYPAL_WALLET'), /cart is empty/);
  const eur = rawCheckout(); eur.totals.currency_code = 'EUR';
  assert.throws(() => buildPayPalCheckoutPayload(eur, 'PAYPAL_WALLET'), /only accepts.*USD/);
});

test('updates customer, selects a real rate and keeps prepare separate from execution', async () => {
  const { WooCheckoutClient, buildCustomerPayload } = checkoutModule();
  const calls = [];
  const client = new WooCheckoutClient(async (url, init) => {
    calls.push([init.method, url, init.body ? JSON.parse(init.body) : undefined]);
    if (url === '/checkout/prepare') return new Response(JSON.stringify({
      ready: true, payment_method: 'PAYPAL_WALLET', gateway: 'ppcp-gateway', currency: 'USD', expected_total: '6495',
      selected_shipping_rates: ['printful_shipping_standard'], execution_enabled: false,
    }), { status: 200 });
    return new Response(JSON.stringify(rawCheckout()), { status: 200 });
  });
  const billing = rawCheckout().billing_address;
  const shipping = rawCheckout().shipping_address;
  await client.updateCustomer(buildCustomerPayload(billing, shipping));
  await client.selectShippingRate(0, 'printful_shipping_standard');
  const prepared = await client.preparePayPal('PAYPAL_WALLET');
  assert.equal(prepared.executionEnabled, false);
  assert.deepEqual(calls.map(([method, url]) => [method, url]), [
    ['POST', '/store/cart/update-customer'],
    ['POST', '/store/cart/select-shipping-rate'],
    ['POST', '/checkout/prepare'],
  ]);
  assert.deepEqual(calls[1][2], { package_id: 0, rate_id: 'printful_shipping_standard' });
  assert.deepEqual(calls[2][2], { paymentMethod: 'PAYPAL_WALLET' });
});

test('checkout applies and removes normalized promo codes through Woo Store API', async () => {
  const { WooCheckoutClient } = checkoutModule();
  const calls = [];
  const client = new WooCheckoutClient(async (url, init) => {
    calls.push([init.method, url, init.body ? JSON.parse(init.body) : undefined]);
    return new Response(JSON.stringify(rawCheckout()), { status: 200 });
  });
  await client.applyCoupon('#WILLIAMISLOCKEDIN');
  await client.removeCoupon('WILLIAMISLOCKEDIN');
  assert.deepEqual(calls, [
    ['POST', '/store/cart/apply-coupon', { code: 'WILLIAMISLOCKEDIN' }],
    ['POST', '/store/cart/remove-coupon', { code: 'WILLIAMISLOCKEDIN' }],
  ]);
});

test('uses bundled Woo country data without requesting the nonexistent Store API route', async () => {
  const { WooCheckoutClient } = checkoutModule();
  let calls = 0;
  const client = new WooCheckoutClient(async () => {
    calls += 1;
    throw new Error('Country data must not require a network request');
  });
  const countries = await client.getCountries();
  assert.equal(calls, 0);
  assert.ok(countries.length > 200);
  assert.equal(countries.find((country) => country.code === 'DE').name, 'Germany');
  assert.equal(countries.find((country) => country.code === 'CH').name, 'Switzerland');
  assert.equal(countries.find((country) => country.code === 'CH').states.length, 26);
  assert.deepEqual(countries.find((country) => country.code === 'CH').states.find((state) => state.code === 'ZH'), {
    code: 'ZH', name: 'Zürich',
  });
  assert.ok(countries.find((country) => country.code === 'US').states.some((state) => state.code === 'NY'));
});

test('uses WooCommerce 11.1 country address rules for every priority market', () => {
  const { fallbackCountries } = require(join(__dirname, '../lib/countries.ts'));
  const countries = fallbackCountries();
  const byCode = new Map(countries.map((country) => [country.code, country]));
  const expected = {
    US: [54, 'select', true], CA: [13, 'select', true], GB: [0, 'text', false],
    CH: [26, 'select', false], DE: [16, 'select', false], FR: [0, 'none', false],
    IT: [107, 'select', true], ES: [52, 'select', true], PT: [0, 'none', false],
    NL: [0, 'none', false], BE: [0, 'none', false], AT: [0, 'none', false],
    AU: [8, 'select', true], NZ: [16, 'select', false], MX: [32, 'select', true],
    BR: [27, 'select', true], JP: [47, 'select', true], DO: [42, 'select', true],
  };
  for (const [code, [stateCount, stateMode, stateRequired]] of Object.entries(expected)) {
    const country = byCode.get(code);
    assert.ok(country, `${code} must be available`);
    assert.equal(country.states.length, stateCount, `${code} subdivision count`);
    assert.equal(country.stateMode, stateMode, `${code} region input mode`);
    assert.equal(country.stateRequired, stateRequired, `${code} region requirement`);
  }
  assert.equal(byCode.get('AE').postcodeHidden, true);
  assert.equal(byCode.get('AE').postcodeRequired, false);
});

test('audits every bundled Woo subdivision for unique canonical code and reversible label mapping', () => {
  const { fallbackCountries, normalizeRegionCode } = require(join(__dirname, '../lib/countries.ts'));
  const countries = fallbackCountries();
  assert.equal(countries.length, 249);
  let subdivisionCount = 0;
  for (const country of countries) {
    const codes = new Set();
    for (const state of country.states) {
      subdivisionCount += 1;
      assert.ok(state.code && state.name, `${country.code} subdivision must have code and label`);
      assert.equal(codes.has(state.code), false, `${country.code}/${state.code} must be unique`);
      codes.add(state.code);
      assert.equal(normalizeRegionCode(countries, country.code, state.code), state.code);
      assert.equal(normalizeRegionCode(countries, country.code, state.name), state.code);
    }
    if (country.stateMode === 'select') assert.ok(country.states.length > 0);
    if (country.stateMode === 'none') assert.equal(country.states.length, 0);
  }
  // Woo 11.1.0 has 2,041 source lines, but PHP collapses one duplicate Morocco
  // key; the effective canonical map therefore contains 2,040 subdivisions.
  assert.equal(subdivisionCount, 2040);
});

test('normalizes labels to canonical Woo codes and never invents a subdivision code', () => {
  const { fallbackCountries, normalizeRegionCode } = require(join(__dirname, '../lib/countries.ts'));
  const countries = fallbackCountries();
  assert.equal(normalizeRegionCode(countries, 'US', 'California'), 'CA');
  assert.equal(normalizeRegionCode(countries, 'CA', 'Ontario'), 'ON');
  assert.equal(normalizeRegionCode(countries, 'AU', 'New South Wales'), 'NSW');
  assert.equal(normalizeRegionCode(countries, 'CH', 'ZURICH'), 'ZH');
  assert.equal(normalizeRegionCode(countries, 'CH', 'not-a-canton'), '');
  assert.equal(normalizeRegionCode(countries, 'GB', 'Greater London'), 'Greater London');
  assert.equal(normalizeRegionCode(countries, 'FR', 'stale-region'), '');
});

test('preserves free-text regions and phone while allowing Woo-optional postcode fields', () => {
  const { buildCustomerPayload } = checkoutModule();
  const checkout = rawCheckout({ country: 'GB' });
  checkout.billing_address.state = 'Greater London';
  checkout.shipping_address.state = 'Greater London';
  checkout.billing_address.postcode = '';
  checkout.shipping_address.postcode = '';
  checkout.billing_address.phone = ' +44 20 7946 0958 ';
  const payload = buildCustomerPayload(checkout.billing_address, checkout.shipping_address);
  assert.equal(payload.billing_address.state, 'Greater London');
  assert.equal(payload.shipping_address.state, 'Greater London');
  assert.equal(payload.billing_address.postcode, '');
  assert.equal(payload.billing_address.phone, '+44 20 7946 0958');
  assert.equal(payload.shipping_address.phone, '+44 20 7946 0958');
});

test('billing and separate shipping addresses submit their own canonical subdivision codes', () => {
  const { buildCustomerPayload } = checkoutModule();
  const { fallbackCountries, normalizeRegionCode } = require(join(__dirname, '../lib/countries.ts'));
  const countries = fallbackCountries();
  const checkout = rawCheckout();
  checkout.billing_address.country = 'CH';
  checkout.billing_address.state = normalizeRegionCode(countries, 'CH', 'Zürich');
  checkout.billing_address.postcode = '8001';
  checkout.shipping_address.country = 'US';
  checkout.shipping_address.state = normalizeRegionCode(countries, 'US', 'California');
  checkout.shipping_address.postcode = '90210';
  const payload = buildCustomerPayload(checkout.billing_address, checkout.shipping_address);
  assert.equal(payload.billing_address.state, 'ZH');
  assert.equal(payload.shipping_address.state, 'CA');
  assert.equal(payload.billing_address.phone, payload.shipping_address.phone);
});

test('country switching clears stale region and postcode and renders Woo-specific fields', () => {
  const source = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(source, /onChange\("country", event\.target\.value\);\s*onChange\("state", ""\);\s*onChange\("postcode", ""\);/);
  assert.match(source, /stateMode !== "none"/);
  assert.match(source, /required=\{stateRequired\}/);
  assert.match(source, /!postcodeHidden/);
  assert.match(source, /required=\{postcodeRequired\}/);
  assert.match(source, /shippingSame \? \{ \.\.\.billing, email: "" \} : shipping/);
  assert.doesNotMatch(source, /Update address and calculate shipping/i);
});

test('normalizes a typed Swiss canton name to the WooCommerce canton code', () => {
  const { fallbackCountries } = require(join(__dirname, '../lib/countries.ts'));
  const { normalizeRegionCode } = require(join(__dirname, '../lib/countries.ts'));
  const countries = fallbackCountries();
  assert.equal(normalizeRegionCode(countries, 'CH', 'ZURICH'), 'ZH');
  assert.equal(normalizeRegionCode(countries, 'CH', 'Zürich'), 'ZH');
  assert.equal(normalizeRegionCode(countries, 'CH', 'ZH'), 'ZH');
});

test('normalizes both upstream error and code fields to the internal checkout code', async () => {
  const { WooCheckoutClient } = checkoutModule();
  for (const [field, value] of [['error', 'legacy_woo_error'], ['code', 'current_woo_error']]) {
    const client = new WooCheckoutClient(async () => new Response(JSON.stringify({
      [field]: value,
      message: 'WooCommerce rejected checkout.',
    }), { status: 400 }));
    await assert.rejects(client.getCart(), (error) => {
      assert.equal(error.code, value);
      assert.equal(error.status, 400);
      return true;
    });
  }
});

test('turns nested Woo address validation into a safe, actionable region error', async () => {
  const { WooCheckoutClient } = checkoutModule();
  const client = new WooCheckoutClient(async () => new Response(JSON.stringify({
    code: 'rest_invalid_param',
    message: 'Invalid parameter(s): billing_address, shipping_address',
    data: {
      status: 400,
      details: {
        billing_address: { code: 'invalid_state', message: 'The provided state is not valid.', data: null },
        shipping_address: { code: 'invalid_state', message: 'The provided state is not valid.', data: null },
      },
    },
  }), { status: 400 }));
  await assert.rejects(client.getCart(), (error) => {
    assert.equal(error.code, 'invalid_state');
    assert.equal(error.message, 'Choose a valid region from the list.');
    return true;
  });
});

test('checkout diagnostics contain only allowlisted sanitized fields', () => {
  const { normalizeWooError, wooCheckoutLog } = require(join(__dirname, '../lib/woo-error.ts'));
  const normalized = normalizeWooError({
    error: 'woocommerce_bad_request',
    message: 'Email buyer@example.test phone +1 212 555 0100 token abcdefghijklmnopqrstuvwxyz123456',
    billing_address: { first_name: 'Private' },
    cart_token: 'secret-cart-token',
  }, 400);
  const log = wooCheckoutLog('request-123', 400, normalized, new Date('2026-10-14T10:00:00Z'));
  assert.deepEqual(Object.keys(log), [
    'request_id', 'timestamp', 'upstream_endpoint', 'http_status', 'woo_error_code', 'sanitized_message',
  ]);
  assert.equal(log.woo_error_code, 'woocommerce_bad_request');
  assert.doesNotMatch(JSON.stringify(log), /buyer@|212 555|abcdefghijklmnopqrstuvwxyz|billing|cart.token|secret/i);
  assert.match(log.sanitized_message, /\[redacted\]/);
});

test('accepts PayPal/WooCommerce HTTPS redirects and rejects open redirects', () => {
  const { extractPayPalRedirect } = checkoutModule();
  assert.match(extractPayPalRedirect({ payment_result: { redirect_url: 'https://www.paypal.com/checkoutnow?token=fake' } }), /^https:\/\/www\.paypal\.com/);
  assert.match(extractPayPalRedirect({ redirect_url: 'https://www.sandbox.paypal.com/checkoutnow?token=fake' }), /^https:\/\/www\.sandbox\.paypal\.com/);
  assert.match(extractPayPalRedirect({ payment_result: { redirect_url: 'https://lockcityclothes.com/?wc-ajax=ppc-return-url' } }), /^https:\/\/lockcityclothes\.com/);
  assert.match(extractPayPalRedirect({ payment_result: { redirect_url: 'https://commerce.lockcityclothes.com/?wc-ajax=ppc-return-url' } }), /^https:\/\/commerce\.lockcityclothes\.com/);
  assert.throws(() => extractPayPalRedirect({ payment_result: { redirect_url: 'https://evil.example/pay' } }), /unsafe/);
  assert.throws(() => extractPayPalRedirect({ payment_result: { redirect_url: 'https://commerce.lockcityclothes.com.evil.example/pay' } }), /unsafe/);
  assert.throws(() => extractPayPalRedirect({ payment_result: { redirect_url: 'http://paypal.com/pay' } }), /unsafe/);
});

test('server checkout accepts the trusted $32 preorder price and ignores affiliate data for totals', () => {
  const { buildPayPalCheckoutPayload } = checkoutModule();
  const payload = buildPayPalCheckoutPayload(preorderCheckout(), 'PAYPAL_WALLET', {
    affiliate_id: 'partner-7', affiliate_code: 'CITY7',
    referral_source: 'campaign', attributed_at: '2026-10-12T10:00:00.000Z',
  }, { salesEnabled: true, now: new Date('2026-11-12T12:00:00Z') });
  assert.equal(payload.expected_total, '3695');
  assert.deepEqual(payload.extensions['lock-city-preorder'], {
    affiliate_id: 'partner-7', affiliate_code: 'CITY7',
    referral_source: 'campaign', attributed_at: '2026-10-12T10:00:00.000Z',
  });
  assert.equal(JSON.stringify(payload).includes('preorderPrice'), false);
  assert.equal(JSON.stringify(payload).includes('3200'), false);
});

test('server checkout rejects price manipulation, coupons, mixed carts and closed sales', () => {
  const { assertPreorderCheckoutPolicies, buildPayPalCheckoutPayload } = checkoutModule();
  const { sanitizePreorderAttribution } = require(join(__dirname, '../lib/preorder.ts'));
  const open = { salesEnabled: true, now: new Date('2026-11-12T12:00:00Z') };
  const tampered = preorderCheckout();
  tampered.items[0].prices.price = '100';
  tampered.items[0].totals.line_subtotal = '100';
  tampered.items[0].totals.line_total = '100';
  assert.throws(() => assertPreorderCheckoutPolicies(tampered, undefined, open), /price could not be verified/);

  const coupon = preorderCheckout(); coupon.coupons = [{ code: 'VIP' }];
  assert.throws(() => assertPreorderCheckoutPolicies(coupon, undefined, open), /Promotional codes/);

  const mixed = preorderCheckout(); mixed.items.push(rawCheckout().items[0]); mixed.items_count = 2;
  assert.throws(() => assertPreorderCheckoutPolicies(mixed, undefined, open), /separate orders/);

  assert.equal(assertPreorderCheckoutPolicies(
    preorderCheckout(), undefined, { salesEnabled: true, now: new Date('2026-11-11T00:00:00Z') },
  ).length, 1);
  assert.throws(() => assertPreorderCheckoutPolicies(
    preorderCheckout(), undefined, { salesEnabled: false, now: new Date('2026-11-11T00:00:00Z') },
  ), /not open/);
  assert.deepEqual(assertPreorderCheckoutPolicies(
    preorderCheckout(), undefined, { salesEnabled: false, now: new Date('2026-11-23T00:00:00Z') },
  ), []);
  assert.throws(() => buildPayPalCheckoutPayload(
    preorderCheckout(), 'PAYPAL_WALLET', {},
    { salesEnabled: false, now: new Date('2026-11-12T12:00:00Z') },
  ), /not open/);
  assert.throws(() => sanitizePreorderAttribution({ affiliate_code: 'CITY7', price: 1 }), /Invalid/);
});

test('non-AW26 checkout remains unaffected before, during and after the AW26 window', () => {
  const { assertPreorderCheckoutPolicies } = checkoutModule();
  for (const timestamp of [
    '2026-11-10T23:59:59Z',
    '2026-11-11T00:00:00Z',
    '2026-11-22T23:59:59Z',
    '2026-11-23T00:00:00Z',
  ]) {
    assert.deepEqual(assertPreorderCheckoutPolicies(rawCheckout(), undefined, {
      salesEnabled: true,
      now: new Date(timestamp),
    }), []);
    assert.deepEqual(assertPreorderCheckoutPolicies(rawCheckout(), undefined, {
      salesEnabled: false,
      now: new Date(timestamp),
    }), []);
  }
});

test('excluded AW26 products cannot reach checkout', () => {
  const { assertPreorderCheckoutPolicies } = checkoutModule();
  const checkout = preorderCheckout();
  checkout.items[0].id = 3923;
  checkout.items[0].permalink = 'https://lockcityclothes.com/product/lc-code-strappy-crop-top/';
  assert.throws(() => assertPreorderCheckoutPolicies(
    checkout, undefined, { salesEnabled: true, now: new Date('2026-11-12T12:00:00Z') },
  ), /not available for pre-order/);
  checkout.items[0].id = 4102;
  assert.throws(() => assertPreorderCheckoutPolicies(
    checkout, undefined, { salesEnabled: true, now: new Date('2026-11-12T12:00:00Z') },
  ), /not available for pre-order/);
});

test('controlled checkout allowlist accepts only product 3915', () => {
  const { assertPreorderCheckoutPolicies } = checkoutModule();
  const options = {
    salesEnabled: true,
    allowedProductId: 3915,
    now: new Date('2026-11-12T12:00:00Z'),
  };
  assert.equal(assertPreorderCheckoutPolicies(preorderCheckout(), undefined, options).length, 1);
  assert.equal(assertPreorderCheckoutPolicies(preorderCheckout(), undefined, {
    ...options, now: new Date('2026-10-04T12:00:00Z'), allowOutsideWindow: true,
  }).length, 1);
  assert.throws(() => assertPreorderCheckoutPolicies(preorderCheckout(), undefined, {
    ...options, now: new Date('2026-10-04T12:00:00Z'), allowOutsideWindow: false,
  }), /not open/);
  const other = preorderCheckout();
  other.items[0].id = 3823;
  other.items[0].permalink = 'https://lockcityclothes.com/product/lc-code-quarter-zip-sweatshirt/';
  assert.throws(() => assertPreorderCheckoutPolicies(other, undefined, options), /controlled test/);
});

test('staging cart maps variation 3835 to canonical 4067 and stays closed by default', () => {
  const previousEnvironment = process.env.V2_ENVIRONMENT;
  const previousStore = process.env.WC_STORE_URL;
  try {
    process.env.V2_ENVIRONMENT = 'staging';
    process.env.WC_STORE_URL = 'https://pruebasv2.lockcityclothes.com';
    const { assertPreorderCheckoutPolicies, mapCheckoutCart } = checkoutModule();
    const checkout = stagingPreorderCheckout();
    const snapshot = mapCheckoutCart(checkout);
    assert.equal(snapshot.items[0].id, 3835);
    assert.equal(snapshot.items[0].variationId, 3835);
    assert.equal(snapshot.items[0].canonicalProductId, 4067);
    assert.equal(snapshot.items[0].size, '3XL');
    assert.equal(snapshot.items[0].price, 79);
    assert.equal(snapshot.items[0].regularPrice, 89);
    const { buildPreorderOrderMetadata } = require(join(__dirname, '../lib/preorder.ts'));
    const metadata = buildPreorderOrderMetadata(
      [snapshot.items[0].canonicalProductId], {}, new Date('2026-11-12T12:00:00Z'),
    );
    assert.equal(metadata.lock_city_order_type, 'PRE_ORDER');
    assert.equal(metadata.lock_city_campaign, 'AW26');
    assert.equal(metadata.lock_city_preorder_price, 79);
    assert.equal(metadata.lock_city_fulfillment_hold, true);
    assert.equal(metadata.lock_city_allow_cancellation, false);
    assert.equal(Object.keys(metadata).some((key) => /printful/i.test(key)), false);
    assert.throws(() => assertPreorderCheckoutPolicies(
      checkout, undefined, { salesEnabled: false, now: new Date('2026-11-12T12:00:00Z') },
    ), /not open/);
    assert.equal(assertPreorderCheckoutPolicies(checkout, undefined, {
      salesEnabled: true,
      allowedProductId: 4067,
      now: new Date('2026-11-12T12:00:00Z'),
    }).length, 1);

    const coupon = stagingPreorderCheckout(); coupon.coupons = [{ code: 'NOPE' }];
    assert.throws(() => assertPreorderCheckoutPolicies(coupon, undefined, {
      salesEnabled: true, allowedProductId: 4067, now: new Date('2026-11-12T12:00:00Z'),
    }), /Promotional codes/);

    const mixed = stagingPreorderCheckout(); mixed.items.push(rawCheckout().items[0]); mixed.items_count = 2;
    assert.throws(() => assertPreorderCheckoutPolicies(mixed, undefined, {
      salesEnabled: true, allowedProductId: 4067, now: new Date('2026-11-12T12:00:00Z'),
    }), /separate orders/);
  } finally {
    if (previousEnvironment === undefined) delete process.env.V2_ENVIRONMENT;
    else process.env.V2_ENVIRONMENT = previousEnvironment;
    if (previousStore === undefined) delete process.env.WC_STORE_URL;
    else process.env.WC_STORE_URL = previousStore;
  }
});

test('temporary controlled price accepts only 4070/L at 43.10 and leaves normal 4067 price at 79', () => {
  const { assertPreorderCheckoutPolicies } = checkoutModule();
  const keys = [
    'AW26_PREORDER_CONTROLLED_TEST_PRICE', 'VERCEL_ENV', 'SITE_URL', 'WC_STORE_URL',
    'AW26_PREORDER_SALES_ENABLED', 'AW26_PREORDER_TEST_MODE', 'AW26_PREORDER_TEST_PRODUCT_ID',
  ];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  try {
    Object.assign(process.env, {
      AW26_PREORDER_CONTROLLED_TEST_PRICE: 'true', VERCEL_ENV: 'production',
      SITE_URL: 'https://lockcityclothes.com', WC_STORE_URL: 'https://commerce.lockcityclothes.com',
      AW26_PREORDER_SALES_ENABLED: 'true', AW26_PREORDER_TEST_MODE: 'true',
      AW26_PREORDER_TEST_PRODUCT_ID: '4067',
    });
    const options = {
      salesEnabled: true, allowedProductId: 4067, now: new Date('2026-11-12T12:00:00Z'),
    };
    assert.doesNotThrow(() => assertPreorderCheckoutPolicies(controlledLargePreorderCheckout(), undefined, options));
    assert.throws(
      () => assertPreorderCheckoutPolicies(controlledLargePreorderCheckout({ variationId: 4068 }), undefined, options),
      /Only size L/,
    );
    process.env.AW26_PREORDER_CONTROLLED_TEST_PRICE = 'false';
    assert.throws(
      () => assertPreorderCheckoutPolicies(controlledLargePreorderCheckout(), undefined, options),
      /price could not be verified/,
    );
    assert.doesNotThrow(() => assertPreorderCheckoutPolicies(
      controlledLargePreorderCheckout({ unitPrice: '7900' }), undefined, options,
    ));
  } finally {
    for (const key of keys) {
      if (previous[key] === undefined) delete process.env[key];
      else process.env[key] = previous[key];
    }
  }
});

test('preorder metadata contains the trusted campaign fields and optional attribution', () => {
  const { buildPreorderOrderMetadata } = require(join(__dirname, '../lib/preorder.ts'));
  assert.deepEqual(buildPreorderOrderMetadata([3915], {
    affiliate_id: 'partner-7', affiliate_code: 'CITY7', referral_source: 'campaign',
    attributed_at: '2026-10-12T10:00:00.000Z', coupon: 'IGNORED',
  }, new Date('2026-11-12T12:00:00Z')), {
    lock_city_order_type: 'PRE_ORDER',
    lock_city_campaign: 'AW26',
    lock_city_preorder_start: '2026-11-11T00:00:00Z',
    lock_city_preorder_end: '2026-11-22T23:59:59Z',
    lock_city_preorder_price: 32,
    lock_city_fulfillment_hold: true,
    lock_city_allow_cancellation: false,
    lock_city_affiliate_id: 'partner-7',
    lock_city_affiliate_code: 'CITY7',
    lock_city_referral_source: 'campaign',
    lock_city_attributed_at: '2026-10-12T10:00:00.000Z',
  });
});

test('Woo checkout requests terminate with a recoverable timeout', async () => {
  const { WooCheckoutClient } = checkoutModule();
  const hangingFetch = (_input, init = {}) => new Promise((_resolve, reject) => {
    const signal = init.signal;
    if (!signal) return reject(new Error('Expected a bounded request signal'));
    if (signal.aborted) return reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const client = new WooCheckoutClient(hangingFetch, 15);
  const keepAlive = setTimeout(() => undefined, 100);
  try {
    await assert.rejects(client.getCart(), (error) => {
      assert.equal(error.name, 'CartApiError');
      assert.equal(error.status, 504);
      assert.equal(error.code, 'woocommerce_timeout');
      assert.match(error.message, /too long/i);
      return true;
    });
  } finally {
    clearTimeout(keepAlive);
  }
});

test('staging reCAPTCHA bridge targets only the stable staging frontend origin', () => {
  const plugin = readFileSync(join(
    __dirname,
    '../../wordpress/lock-city-aw26-preorder/lock-city-aw26-preorder.php',
  ), 'utf8');
  assert.match(plugin, /'pruebasv2\.lockcityclothes\.com' === strtolower\( \$home_host \)/);
  assert.match(plugin, /\? 'https:\/\/lock-city-staging\.vercel\.app'/);
  assert.match(plugin, /frame-ancestors " \. \$origin/);
  assert.match(plugin, /parent\.postMessage\(\{type:"lock-city-recaptcha"/);
});
