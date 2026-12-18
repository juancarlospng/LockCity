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

function orchestrator() { return require(join(__dirname, '../lib/checkout-orchestrator.ts')); }
function checkout() { return require(join(__dirname, '../lib/checkout-core.ts')); }

test('serializes cart mutations and continues after a rejected operation', async () => {
  const { CheckoutOperationQueue } = orchestrator();
  const queue = new CheckoutOperationQueue();
  const events = [];
  let releaseFirst;
  const firstGate = new Promise((resolve) => { releaseFirst = resolve; });
  const first = queue.run(async () => {
    events.push('first:start');
    await firstGate;
    events.push('first:end');
    throw new Error('expected failure');
  });
  const second = queue.run(async () => {
    events.push('second:start');
    events.push('second:end');
    return 'ok';
  });
  await Promise.resolve();
  assert.deepEqual(events, ['first:start']);
  releaseFirst();
  await assert.rejects(first, /expected failure/);
  assert.equal(await second, 'ok');
  assert.deepEqual(events, ['first:start', 'first:end', 'second:start', 'second:end']);
});

test('invalidates obsolete shipping and payment intents', () => {
  const { LatestCheckoutIntent } = orchestrator();
  const intents = new LatestCheckoutIntent();
  const first = intents.next();
  assert.equal(intents.isCurrent(first), true);
  const second = intents.next();
  assert.equal(intents.isCurrent(first), false);
  assert.equal(intents.isCurrent(second), true);
  intents.invalidate();
  assert.equal(intents.isCurrent(second), false);
});

test('bounds an unresponsive Woo request with a recoverable timeout', async () => {
  const { WooCheckoutClient } = checkout();
  const keepEventLoopAlive = setTimeout(() => undefined, 100);
  const client = new WooCheckoutClient((_input, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true });
  }), 10);
  try {
    await assert.rejects(client.getCart(), (error) => {
      assert.equal(error.status, 504);
      assert.equal(error.code, 'woocommerce_timeout');
      assert.match(error.message, /too long|try again/i);
      return true;
    });
  } finally {
    clearTimeout(keepEventLoopAlive);
  }
});

test('checkout exposes bounded, recoverable address and payment states', () => {
  const source = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(source, /pendingCustomerSyncRef/);
  assert.match(source, /latestCustomerFingerprintRef/);
  assert.match(source, /Try shipping again/);
  assert.match(source, /Try payment setup again/);
  assert.match(source, /preferredShippingRate/);
  assert.doesNotMatch(source, /customerUpdateAttemptRef/);
  assert.doesNotMatch(source, /mutationActive\.current/);
  assert.doesNotMatch(source, /preparationKeyRef\.current === preparationKey\) setBusy\(false\)/);
});

test('cart provider and checkout share one browser mutation queue', () => {
  const cart = readFileSync(join(__dirname, '../lib/cart.tsx'), 'utf8');
  const checkoutForm = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(cart, /checkoutOperationQueue\.run\(operation\)/);
  assert.match(checkoutForm, /checkoutOperationQueue\.run\(operation\)/);
  assert.match(cart, /lock-city-cart-changed/);
  assert.match(cart, /addEventListener\("lock-city-cart-changed", refreshAfterExternalMutation\)/);
  assert.match(cart, /removeEventListener\("lock-city-cart-changed", refreshAfterExternalMutation\)/);
  assert.match(checkoutForm, /lock-city-cart-changed/);
});

test('coupon errors stay local while unrelated cart failures remain global', () => {
  const cart = readFileSync(join(__dirname, '../lib/cart.tsx'), 'utf8');
  const promo = readFileSync(join(__dirname, '../components/PromoCodeForm.tsx'), 'utf8');
  assert.match(cart, /operation: \(\) => Promise<CartSnapshot>, exposeError = true/);
  assert.match(cart, /if \(exposeError\) setError\(cartErrorMessage\(cause\)\)/);
  assert.match(cart, /client\.applyCoupon\(code\), false/);
  assert.match(cart, /client\.removeCoupon\(code\), false/);
  assert.match(cart, /mutate\(\(\) => client\.updateItem\(key, qty\)\)/);
  assert.match(cart, /mutate\(\(\) => client\.removeItem\(key\)\)/);
  assert.match(promo, /setFailure\(cartErrorMessage\(cause\)\)/);
  assert.match(promo, /role="alert"/);
});
