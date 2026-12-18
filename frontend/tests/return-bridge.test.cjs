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

function bridgeModule() { return require(join(__dirname, '../lib/return-bridge-core.ts')); }

test('server verification is signed, time-limited and rejects tampering', async () => {
  const { parseBridgeVerification, signCheckoutResult, verifyCheckoutResult } = bridgeModule();
  const now = Date.now();
  const secret = 'test-only-secret-with-at-least-32-characters';
  const result = parseBridgeVerification({
    verified: true, status: 'paid', order_number: 'LC-123',
    purchased_items: [{ id: 3745, quantity: 1 }],
  }, now);
  const signed = await signCheckoutResult(result, secret);
  assert.deepEqual(await verifyCheckoutResult(signed, secret, now + 1000), result);
  assert.equal(await verifyCheckoutResult(`${signed}x`, secret, now + 1000), null);
  assert.equal(await verifyCheckoutResult(signed, secret, now + 11 * 60_000), null);
});

test('a browser value cannot declare payment success without verified server data', () => {
  const { parseBridgeVerification } = bridgeModule();
  assert.throws(() => parseBridgeVerification({ verified: false, status: 'paid', order_number: '1' }), /Invalid/);
  assert.throws(() => parseBridgeVerification({ verified: true, status: 'paid', order_number: '../secret' }), /Invalid/);
});

test('checkout attempts are opaque and paid lines preserve later cart additions', () => {
  const { newCheckoutAttemptToken, validCheckoutAttemptToken, cartItemsAfterPurchase } = bridgeModule();
  const token = newCheckoutAttemptToken();
  assert.equal(token.length, 43);
  assert.equal(validCheckoutAttemptToken(token), true);
  assert.equal(validCheckoutAttemptToken(`${token}x`), false);
  assert.deepEqual(cartItemsAfterPurchase({
    items: [{ id: 3745, quantity: 3 }, { id: 3699, quantity: 1 }],
  }, [{ id: 3745, quantity: 1 }]), [
    { id: 3745, quantity: 2 }, { id: 3699, quantity: 1 },
  ]);
});

test('a verified failed result carries only bounded retry cart data', async () => {
  const { parseBridgeVerification, signCheckoutResult, verifyCheckoutResult } = bridgeModule();
  const now = Date.now();
  const secret = 'test-only-secret-with-at-least-32-characters';
  const result = parseBridgeVerification({
    verified: true, status: 'failed', order_number: '4133',
    retry_items: [{ id: 3699, quantity: 1 }], retry_coupons: ['affiliate-test'],
  }, now);
  const signed = await signCheckoutResult(result, secret);
  assert.deepEqual(await verifyCheckoutResult(signed, secret, now + 1000), result);
  assert.throws(() => parseBridgeVerification({
    verified: true, status: 'failed', order_number: '4133', retry_items: [{ id: -1, quantity: 1 }],
  }), /Invalid/);
  assert.throws(() => parseBridgeVerification({
    verified: true, status: 'paid', order_number: '4133', retry_items: [{ id: 3699, quantity: 1 }],
  }), /Invalid/);
});

test('paid cart finalization receipt is repeatable', async () => {
  const { checkoutFinalizationReceipt, wooCartIsEmpty, wooCartMatchesRetry } = bridgeModule();
  const signed = 'opaque.signed-result';
  const first = await checkoutFinalizationReceipt(signed);
  assert.equal(first, await checkoutFinalizationReceipt(signed));
  assert.notEqual(first, await checkoutFinalizationReceipt(`${signed}x`));
  assert.equal(wooCartIsEmpty({ items: [], items_count: 0 }), true);
  assert.equal(wooCartIsEmpty({ items: [{ key: 'old' }], items_count: 1 }), false);
  assert.equal(wooCartIsEmpty(null), false);
  assert.equal(wooCartMatchesRetry({ items: [{ id: 3699, quantity: 1 }] }, [{ id: 3699, quantity: 1 }]), true);
  assert.equal(wooCartMatchesRetry({ items: [{ id: 3699, quantity: 2 }] }, [{ id: 3699, quantity: 1 }]), false);
  assert.equal(wooCartMatchesRetry({ items: [] }, [{ id: 3699, quantity: 1 }]), false);
});

test('cancel flow returns only a non-sensitive cancellation state', () => {
  const { cancelCheckoutUrl } = bridgeModule();
  const url = new URL(cancelCheckoutUrl('https://lock-city.vercel.app'));
  assert.equal(url.pathname, '/checkout');
  assert.deepEqual([...url.searchParams.entries()], [['payment', 'cancelled']]);
  const checkout = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(checkout, /PayPal was cancelled\. The order is not marked as paid/);
  assert.doesNotMatch(checkout, /payment.*cancelled[\s\S]{0,500}clearCart/);
  const plugin = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(plugin, /is_object\( \$paypal \).*is_array\( \$paypal->experience_context \)/s);
  assert.match(plugin, /\$paypal->experience_context\['cancel_url'\] = \$cancel_url/);
  assert.match(plugin, /woocommerce_api_lock_city_v2_cancel/);
});

test('WordPress bridge keeps keys server-side and validates payment before V2 success', () => {
  const source = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(source, /woocommerce_get_return_url/);
  assert.match(source, /template_redirect/);
  assert.match(source, /is_wc_endpoint_url\( 'order-received' \)/);
  assert.match(source, /ppcp_create_order_request_body_data/);
  assert.match(source, /\$order->is_paid\(\)/);
  assert.match(source, /hash_equals\( \$order->get_order_key\(\)/);
  assert.match(source, /method="post"/);
  assert.doesNotMatch(source, /order_key=.*order-confirmation/);
  assert.doesNotMatch(source, /order_id=.*order-confirmation/);
  assert.match(source, /lc_v2_redeemed_key\( \$code \)/);
  assert.match(source, /lc_v2_is_verified_result\( \$redeemed \)/);
  assert.match(source, /set_transient\( \$redeemed_key, \$result, 5 \* MINUTE_IN_SECONDS \)/);
  assert.ok(source.lastIndexOf('lc_v2_verified_order_result( $record )') < source.lastIndexOf('delete_transient( $key )'));
});

test('checkout result redemption retries only transient transport or server failures', () => {
  const middleware = readFileSync(join(__dirname, '../middleware.ts'), 'utf8');
  assert.match(middleware, /for \(let attempt = 0; attempt < 2; attempt \+= 1\)/);
  assert.match(middleware, /response\.ok \|\| response\.status < 500/);
  assert.match(middleware, /bridgeRequest\(endpoint, \{ code: bridgeCode \}, bridgeSecret\)/);
  assert.match(middleware, /checkout-reconcile/);
  assert.match(middleware, /upstream_status: response\.status/);
  assert.doesNotMatch(middleware, /attempt < 3/);
});

test('WordPress bridge restores the enabled Standard Card gateway only during the PayPal return', () => {
  const source = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(source, /Version: 0\.3\.6/);
  assert.match(source, /function lc_v2_is_allowed_paypal_gateway/);
  assert.match(source, /array\( 'ppcp-gateway', 'ppcp-card-button-gateway' \)/);
  assert.match(source, /function lc_v2_is_paypal_return_workaround_request\(\): bool/);
  assert.match(source, /https:\/\/pruebasv2\.lockcityclothes\.com/);
  assert.match(source, /https:\/\/commerce\.lockcityclothes\.com/);
  assert.match(source, /\$home_url === \$site_url/);
  assert.match(source, /woocommerce_available_payment_gateways/);
  assert.match(source, /isset\( \$available_gateways\['ppcp-card-button-gateway'\] \)/);
  assert.match(source, /\$all_gateways\['ppcp-card-button-gateway'\]/);
  assert.match(source, /'yes' !== \(string\) \$card_gateway->enabled/);
  assert.match(source, /999/);
  assert.doesNotMatch(source, /update_option\([^\n]*ppcp-card-button-gateway/);
});

test('PayPal failure recovery is scoped to the exact allowlisted return request', () => {
  const source = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(source, /function lc_v2_failed_order_from_return_token\(\): \?WC_Order[\s\S]*! lc_v2_is_paypal_return_workaround_request\(\)/);
  assert.match(source, /'woocommerce_order_status_failed'[\s\S]*! lc_v2_is_paypal_return_workaround_request\(\)/);
  assert.match(source, /'ppcp_return_url_error_args'[\s\S]*! lc_v2_is_paypal_return_workaround_request\(\)/);
  assert.match(source, /'wp_redirect'[\s\S]*! lc_v2_is_paypal_return_workaround_request\(\)/);
  assert.match(source, /home_url\( '\/\?wc-api=lock_city_v2_complete' \)/);
  assert.doesNotMatch(source, /wp_redirect\(\s*\$_(?:GET|POST|REQUEST)/);
});

test('declined Standard Card returns through a verified bridge and restores only its Woo cart lines', () => {
  const plugin = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  const route = readFileSync(join(__dirname, '../app/order-confirmation/recover/route.ts'), 'utf8');
  const page = readFileSync(join(__dirname, '../app/order-confirmation/page.tsx'), 'utf8');
  assert.match(plugin, /woocommerce_order_status_failed/);
  assert.match(plugin, /ppcp_return_url_error_args/);
  assert.match(plugin, /function lc_v2_current_bridge_code\(\): string/);
  assert.match(plugin, /function lc_v2_failed_order_from_return_token\(\): \?WC_Order/);
  assert.match(plugin, /'_ppcp_paypal_order_id'/);
  assert.doesNotMatch(plugin, /'status'\s*=> array\( 'failed' \)/);
  assert.match(plugin, /\$order->has_status\( 'failed' \)/);
  assert.match(plugin, /'ppcp-card-button-gateway' === \$order->get_payment_method\(\)/);
  assert.match(plugin, /\$order = lc_v2_failed_order_from_return_token\(\)/);
  assert.match(plugin, /\$GLOBALS\['lc_v2_bridge_code'\] = \$code/);
  assert.match(plugin, /\$request_code[\s\S]{0,240}\$_COOKIE\['lc_v2_bridge'\]/);
  assert.match(plugin, /'lc_v2_payment'\] = 'failed'/);
  assert.match(plugin, /add_filter\(\s*'wp_redirect'/);
  assert.match(plugin, /wp_parse_url\( \$location, PHP_URL_QUERY \)/);
  assert.match(plugin, /home_url\( '\/\?wc-api=lock_city_v2_complete' \)/);
  assert.match(plugin, /lc_v2_failed_retry_items/);
  assert.match(route, /result\.status !== "failed"/);
  assert.match(route, /wooCartIsEmpty\(initial\)/);
  assert.match(route, /wooCartMatchesRetry\(initial, result\.retryItems\)/);
  assert.match(route, /createCheckoutRetrySession\(result\.retryItems, result\.retryCoupons\)/);
  assert.match(route, /name: WC_CART_COOKIE/);
  assert.match(route, /repeated: true/);
  assert.match(page, /Payment declined/);
  assert.match(page, /<FailedPaymentRecovery \/>/);
  const checkout = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(checkout, /card-declined-recovery/);
  assert.match(checkout, /Your bag was restored/);
  assert.match(checkout, /searchParams\.get\("fresh"\) === "1"[\s\S]{0,160}client\.startFreshSession\(\)/);
  const wooServer = readFileSync(join(__dirname, '../lib/woocommerce-server.ts'), 'utf8');
  assert.match(wooServer, /process\.env\.VERCEL_ENV !== "preview"/);
  assert.match(wooServer, /store\.origin === "https:\/\/pruebasv2\.lockcityclothes\.com"/);
});

test('paid cart cleanup requires the signed result, rotates sessions and is idempotent', () => {
  const route = readFileSync(join(__dirname, '../app/order-confirmation/finalize/route.ts'), 'utf8');
  const page = readFileSync(join(__dirname, '../app/order-confirmation/page.tsx'), 'utf8');
  const sync = readFileSync(join(__dirname, '../app/order-confirmation/OrderConfirmationCartSync.tsx'), 'utf8');
  assert.match(route, /verifyCheckoutResult\(signed, secret\)/);
  assert.match(route, /result\.status !== "paid"/);
  assert.match(route, /cartItemsAfterPurchase\(cart, result\.purchasedItems\)/);
  assert.match(route, /createPostCheckoutSession\(remainingItems\)/);
  assert.match(route, /name: WC_CART_COOKIE/);
  assert.doesNotMatch(route, /wooStoreRequest\("cart\/items", token, \{ method: "DELETE" \}\)/);
  assert.match(route, /repeated: true/);
  assert.match(page, /paid \? <OrderConfirmationCartSync \/> : null/);
  assert.match(sync, /return refreshCart\(\)/);
});

test('paid reconciliation binds an HttpOnly browser capability to Woo', () => {
  const execute = readFileSync(join(__dirname, '../app/checkout/execute/route.ts'), 'utf8');
  const middleware = readFileSync(join(__dirname, '../middleware.ts'), 'utf8');
  const plugin = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(execute, /newCheckoutAttemptToken\(\)/);
  assert.match(execute, /"lock-city-return": \{ attempt_token: attemptToken \}/);
  assert.match(execute, /name: CHECKOUT_ATTEMPT_COOKIE/);
  assert.match(middleware, /request\.cookies\.get\(CHECKOUT_ATTEMPT_COOKIE\)/);
  assert.match(middleware, /checkout-reconcile/);
  assert.match(plugin, /woocommerce_store_api_register_endpoint_data/);
  assert.match(plugin, /'_lock_city_checkout_attempt_hash'/);
  assert.match(plugin, /hash\( 'sha256', \$token \)/);
  assert.match(plugin, /'\/checkout-reconcile'/);
  assert.match(plugin, /lc_v2_order_result\( \$orders\[0\] \)/);
  assert.match(plugin, /'purchased_items'/);
  assert.doesNotMatch(plugin, /update_meta_data\([^\n]*attempt_token/);
});

test('checkout protects the PayPal handoff from a double click', () => {
  const source = readFileSync(join(__dirname, '../components/CheckoutForm.tsx'), 'utf8');
  assert.match(source, /paymentExecutionActive\.current/);
  assert.match(source, /if \(!prepared\?\.executionEnabled \|\| paymentExecutionActive\.current \|\| phase !== "idle"\) return/);
  assert.match(source, /runOperation\([\s\S]{0,200}"executing_payment"[\s\S]{0,200}client\.executePayPal\(paymentMethod, getAttribution\(\), proof\)/);
  assert.match(source, /disabled=\{busy \|\| phoneMissing/);
});

test('WordPress bridge secret settings are admin-only, nonce-protected and never prefilled', () => {
  const source = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(source, /get_option\( 'lc_v2_bridge_secret'/);
  assert.match(source, /current_user_can\( 'manage_options' \)/);
  assert.match(source, /check_admin_referer\( 'lc_v2_save_bridge_settings' \)/);
  assert.match(source, /type="password"/);
  assert.match(source, /autocomplete="new-password"/);
  assert.match(source, /add_option\( 'lc_v2_bridge_secret', \$secret, '', false \)/);
  assert.doesNotMatch(source, /value="<\?php echo[^\n]*bridge_secret/);
});

test('WordPress bridge keeps Production constant precedence and allowlists frontend handoff URLs', () => {
  const source = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  const constantCheck = source.indexOf("defined( 'LOCK_CITY_V2_BRIDGE_SECRET' )");
  const optionRead = source.indexOf("get_option( 'lc_v2_bridge_secret'", constantCheck);
  assert.ok(constantCheck >= 0 && optionRead > constantCheck);
  assert.match(source, /'pruebasv2\.lockcityclothes\.com' === \$wp_host && strlen\( \$option \) >= 32/);
  assert.match(source, /return '' !== \$constant \? \$constant : \$option/);
  assert.match(source, /pruebasv2\.lockcityclothes\.com/);
  assert.match(source, /'https' === strtolower\( \(string\) \$parts\['scheme'\] \)/);
  assert.match(source, /lock-city-staging\.vercel\.app/);
  assert.match(source, /lockcityclothes\.com/);
  assert.match(source, /empty\( \$parts\['user'\] \)/);
  assert.match(source, /empty\( \$parts\['pass'\] \)/);
  assert.match(source, /empty\( \$parts\['query'\] \)/);
  assert.match(source, /empty\( \$parts\['fragment'\] \)/);
});

test('generic Store API proxy blocks a direct checkout POST', () => {
  const source = readFileSync(join(__dirname, '../app/store/[...path]/route.ts'), 'utf8');
  assert.match(source, /path\[0\] === "checkout" && req\.method !== "GET"/);
  assert.match(source, /checkout_execution_disabled/);
});

test('production checkout keeps gateway execution explicitly environment-gated', () => {
  const server = readFileSync(join(__dirname, '../lib/woocommerce-server.ts'), 'utf8');
  const page = readFileSync(join(__dirname, '../app/checkout/page.tsx'), 'utf8');
  const plugin = readFileSync(join(__dirname, '../../wordpress/lock-city-v2-return-bridge/lock-city-v2-return-bridge.php'), 'utf8');
  assert.match(server, /PAYPAL_CARD_EXECUTION_ENABLED/);
  assert.match(server, /PAYPAL_WALLET_EXECUTION_ENABLED/);
  assert.match(server, /store\.protocol === "https:"/);
  assert.doesNotMatch(`${server}\n${page}\n${plugin}`, /localhost/i);
});
