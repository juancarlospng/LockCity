import { CartApiError, mapCart, type CartSnapshot } from "./cart-core";
import { fallbackCountries } from "./countries";
import type { Attribution } from "./attribution";
import {
  AW26_PREORDER_END,
  AW26_PREORDER_SALES_ENABLED,
  AW26_PREORDER_START,
  AW26_CONTROLLED_TEST_PRODUCT_ID,
  controlledTestPriceForVariation,
  controlledTestPriceModeEnabled,
  isExcludedPreorderCartItem,
  isPreorderCartItem,
  MIXED_CART_MESSAGE,
  PREORDER_CLOSED_MESSAGE,
  PREORDER_COUPON_MESSAGE,
  preorderForProduct,
  preorderProductIdForCartItem,
  sanitizePreorderAttribution,
} from "./preorder";

type Fetcher = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
type JsonRecord = Record<string, unknown>;

export interface CheckoutAddress {
  first_name: string;
  last_name: string;
  company?: string;
  address_1: string;
  address_2?: string;
  city: string;
  state: string;
  postcode: string;
  country: string;
  email?: string;
  phone?: string;
}

export interface CheckoutCustomerPayload {
  billing_address: CheckoutAddress;
  shipping_address: CheckoutAddress;
}

export interface ShippingRate {
  packageId: number;
  rateId: string;
  methodId: string;
  instanceId?: number;
  name: string;
  description?: string;
  deliveryTime?: string;
  price: number;
  taxes: number;
  currency: string;
  selected: boolean;
}

export interface ShippingPackage {
  packageId: number;
  destination: CheckoutAddress;
  rates: ShippingRate[];
}

export interface CheckoutSnapshot extends CartSnapshot {
  billingAddress: CheckoutAddress;
  shippingAddress: CheckoutAddress;
  needsShipping: boolean;
  hasCalculatedShipping: boolean;
  shippingPackages: ShippingPackage[];
  selectedShippingRates: ShippingRate[];
  itemTax: number;
  shipping: number;
  shippingTax: number;
  totalTax: number;
  expectedTotal: string;
}

export interface WooCountry {
  code: string;
  name: string;
  states: { code: string; name: string }[];
  stateMode: "select" | "text" | "none";
  stateRequired: boolean;
  postcodeRequired: boolean;
  postcodeHidden: boolean;
}

export const PAYPAL_PAYMENT_GATEWAYS = {
  PAYPAL_WALLET: "ppcp-gateway",
  PAYPAL_STANDARD_CARD: "ppcp-card-button-gateway",
} as const;

export type PayPalPaymentMethod = keyof typeof PAYPAL_PAYMENT_GATEWAYS;
export type PayPalGatewayId = (typeof PAYPAL_PAYMENT_GATEWAYS)[PayPalPaymentMethod];

export function parsePayPalPaymentMethod(value: unknown): PayPalPaymentMethod {
  if (value === "PAYPAL_WALLET" || value === "PAYPAL_STANDARD_CARD") return value;
  throw new CartApiError("The selected payment method is not allowed.", 400, "payment_method_not_allowed");
}

export function paypalGatewayForPaymentMethod(paymentMethod: PayPalPaymentMethod): PayPalGatewayId {
  return PAYPAL_PAYMENT_GATEWAYS[parsePayPalPaymentMethod(paymentMethod)];
}

export interface PayPalCheckoutPayload extends CheckoutCustomerPayload {
  payment_method: PayPalGatewayId;
  payment_data: { key: string; value: string }[];
  expected_total: string;
  extensions?: {
    "lock-city-preorder"?: Attribution;
    ppcp_recaptcha?: RecaptchaProof;
  };
}

export interface RecaptchaProof {
  token: string;
  version: "v2" | "v3";
}

export interface TimedRecaptchaProof {
  proof: RecaptchaProof;
  receivedAt: number;
}

export const RECAPTCHA_PROOF_MAX_AGE_MS = 90_000;

export interface PreorderValidationOptions {
  salesEnabled?: boolean;
  now?: Date;
  allowedProductId?: number;
  allowOutsideWindow?: boolean;
}

export interface CheckoutPreparation {
  ready: boolean;
  paymentMethod: PayPalPaymentMethod;
  gateway: PayPalGatewayId;
  currency: "USD";
  expectedTotal: string;
  selectedShippingRates: string[];
  executionEnabled: boolean;
}

const addressKeys = [
  "first_name", "last_name", "company", "address_1", "address_2",
  "city", "state", "postcode", "country", "email", "phone",
] as const;

function record(value: unknown): JsonRecord {
  return value && typeof value === "object" && !Array.isArray(value) ? value as JsonRecord : {};
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function amount(value: unknown, minorUnit: unknown): number {
  const raw = typeof value === "string" || typeof value === "number" ? Number(value) : 0;
  const decimals = Number.isInteger(Number(minorUnit)) ? Number(minorUnit) : 2;
  return Number.isFinite(raw) ? raw / 10 ** decimals : 0;
}

function sumMinorAmounts(value: unknown): number {
  if (typeof value === "string" || typeof value === "number") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (Array.isArray(value)) return value.reduce((sum, entry) => sum + sumMinorAmounts(entry), 0);
  if (value && typeof value === "object") {
    return Object.values(value as JsonRecord).reduce<number>((sum, entry) => sum + sumMinorAmounts(entry), 0);
  }
  return 0;
}

function mapAddress(value: unknown): CheckoutAddress {
  const source = record(value);
  const output = {} as Record<(typeof addressKeys)[number], string>;
  for (const key of addressKeys) output[key] = text(source[key]);
  return output;
}

const shippingDestinationKeys = ["country", "state", "postcode", "city", "address_1"] as const;

function normalizedDestinationField(key: (typeof shippingDestinationKeys)[number], value: string): string {
  const normalized = value.normalize("NFKC").trim().replace(/\s+/g, " ");
  if (key === "postcode") return normalized.replace(/\s+/g, "").toLocaleUpperCase();
  return normalized.toLocaleUpperCase();
}

export function hasCheckoutAddressLocation(address: CheckoutAddress): boolean {
  return shippingDestinationKeys.some((key) => address[key].trim().length > 0);
}

/**
 * Shipping prices are safe to render only when every Woo package declares the
 * same destination currently visible in the checkout form. This deliberately
 * fails closed for missing or partial package destinations so a previous
 * session's rates can never leak into a newly edited address.
 */
export function shippingRatesMatchAddress(checkout: CheckoutSnapshot, address: CheckoutAddress): boolean {
  if (!checkout.needsShipping) return true;
  if (!checkout.hasCalculatedShipping || checkout.shippingPackages.length === 0) return false;
  if (!hasCheckoutAddressLocation(address)) return false;
  return checkout.shippingPackages.every((pkg) => shippingDestinationKeys.every((key) => {
    const expected = normalizedDestinationField(key, address[key]);
    const actual = normalizedDestinationField(key, pkg.destination[key]);
    if (key === "country" || key === "city" || key === "address_1") {
      return expected.length > 0 && actual === expected;
    }
    return actual === expected;
  }));
}

function cleanField(value: unknown, label: string, max = 200): string {
  if (typeof value !== "string") throw new CartApiError(`${label} is invalid.`);
  const cleaned = value.trim();
  if (cleaned.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(cleaned)) {
    throw new CartApiError(`${label} is invalid.`);
  }
  return cleaned;
}

function validateAddress(address: CheckoutAddress, billing: boolean): CheckoutAddress {
  const normalized: CheckoutAddress = {
    first_name: cleanField(address.first_name, "First name", 80),
    last_name: cleanField(address.last_name, "Last name", 80),
    company: cleanField(address.company ?? "", "Company", 120),
    address_1: cleanField(address.address_1, "Address", 200),
    address_2: cleanField(address.address_2 ?? "", "Address line 2", 200),
    city: cleanField(address.city, "City", 100),
    state: cleanField(address.state, "Region", 100),
    postcode: cleanField(address.postcode, "Postal code", 30),
    country: cleanField(address.country, "Country", 2).toUpperCase(),
  };
  for (const [key, label] of [
    ["first_name", "First name"], ["last_name", "Last name"],
    ["address_1", "Address"], ["city", "City"], ["country", "Country"],
  ] as const) {
    if (!normalized[key]) throw new CartApiError(`${label} is required.`);
  }
  if (!/^[A-Z]{2}$/.test(normalized.country)) throw new CartApiError("Country is invalid.");
  const phone = cleanField(address.phone ?? "", "Phone", 40);
  if (billing && !phone) {
    throw new CartApiError("Phone is required.", 400, "phone_required");
  }
  if (phone) normalized.phone = phone;
  if (billing) {
    const email = cleanField(address.email ?? "", "Email", 254).toLowerCase();
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new CartApiError("A valid email is required.");
    normalized.email = email;
  }
  return normalized;
}

export function buildCustomerPayload(
  billingAddress: CheckoutAddress,
  shippingAddress: CheckoutAddress,
): CheckoutCustomerPayload {
  const billing = validateAddress(billingAddress, true);
  const shipping = validateAddress(shippingAddress, false);
  if (!shipping.phone && billing.phone) shipping.phone = billing.phone;
  return {
    billing_address: billing,
    shipping_address: shipping,
  };
}

export function mapCheckoutCart(raw: unknown): CheckoutSnapshot {
  const base = mapCart(raw);
  const cart = record(raw);
  const totals = record(cart.totals);
  const minorUnit = totals.currency_minor_unit;
  const currency = text(totals.currency_code) || base.currency;
  const packages = Array.isArray(cart.shipping_rates) ? cart.shipping_rates : [];
  const shippingPackages = packages.flatMap((entry, index): ShippingPackage[] => {
    const pkg = record(entry);
    const packageId = Number(pkg.package_id ?? index);
    const rates = Array.isArray(pkg.shipping_rates) ? pkg.shipping_rates : [];
    return [{
      packageId,
      destination: mapAddress(pkg.destination),
      rates: rates.flatMap((candidate): ShippingRate[] => {
        const rate = record(candidate);
        const rateId = text(rate.rate_id);
        const methodId = text(rate.method_id);
        if (!rateId || !methodId) return [];
        const rateMinorUnit = rate.currency_minor_unit ?? minorUnit;
        const instanceId = Number(rate.instance_id);
        return [{
          packageId,
          rateId,
          methodId,
          instanceId: Number.isInteger(instanceId) ? instanceId : undefined,
          name: text(rate.name) || methodId,
          description: text(rate.description) || undefined,
          deliveryTime: text(rate.delivery_time) || undefined,
          price: amount(rate.price, rateMinorUnit),
          taxes: amount(sumMinorAmounts(rate.taxes), rateMinorUnit),
          currency: text(rate.currency_code) || currency,
          selected: rate.selected === true,
        }];
      }),
    }];
  });
  const expectedTotal = text(totals.total_price);
  if (!/^\d+$/.test(expectedTotal)) throw new CartApiError("WooCommerce returned an invalid checkout total.");
  return {
    ...base,
    billingAddress: mapAddress(cart.billing_address),
    shippingAddress: mapAddress(cart.shipping_address),
    needsShipping: cart.needs_shipping === true,
    hasCalculatedShipping: cart.has_calculated_shipping === true,
    shippingPackages,
    selectedShippingRates: shippingPackages.flatMap((pkg) => pkg.rates.filter((rate) => rate.selected)),
    itemTax: amount(totals.total_items_tax, minorUnit),
    shipping: amount(totals.total_shipping, minorUnit),
    shippingTax: amount(totals.total_shipping_tax, minorUnit),
    totalTax: amount(totals.total_tax, minorUnit),
    expectedTotal,
  };
}

export function buildPayPalCheckoutPayload(
  rawCart: unknown,
  paymentMethod: PayPalPaymentMethod,
  attribution: Attribution = {},
  preorderOptions?: PreorderValidationOptions,
  recaptcha?: RecaptchaProof,
): PayPalCheckoutPayload {
  const cart = record(rawCart);
  const snapshot = mapCheckoutCart(rawCart);
  const preorderItems = assertPreorderCheckoutPolicies(rawCart, snapshot, preorderOptions);
  if (snapshot.items.length === 0) throw new CartApiError("The WooCommerce cart is empty.");
  if (snapshot.currency !== "USD") throw new CartApiError("This checkout only accepts WooCommerce totals in USD.");
  if (snapshot.needsShipping) {
    if (!snapshot.hasCalculatedShipping) throw new CartApiError("Calculate shipping before continuing.");
    if (snapshot.selectedShippingRates.length !== snapshot.shippingPackages.length) {
      throw new CartApiError("Select a WooCommerce shipping rate for every package.");
    }
  }
  const addresses = buildCustomerPayload(mapAddress(cart.billing_address), mapAddress(cart.shipping_address));
  const payload: PayPalCheckoutPayload = {
    ...addresses,
    payment_method: paypalGatewayForPaymentMethod(paymentMethod),
    payment_data: [],
    expected_total: snapshot.expectedTotal,
  };
  if (preorderItems.length > 0) {
    payload.extensions = { "lock-city-preorder": sanitizePreorderAttribution(attribution) };
  }
  if (recaptcha) {
    const proof = sanitizeRecaptchaProof(recaptcha);
    payload.extensions = { ...payload.extensions, ppcp_recaptcha: proof };
  }
  return payload;
}

export function sanitizeRecaptchaProof(value: unknown): RecaptchaProof {
  const source = record(value);
  const token = text(source.token).trim();
  const version = source.version;
  if ((version !== "v2" && version !== "v3") || token.length < 20 || token.length > 4096
      || /[\u0000-\u001f\u007f]/.test(token)) {
    throw new CartApiError("Complete the CAPTCHA verification before continuing.", 400, "recaptcha_required");
  }
  return { token, version };
}

export function requireFreshRecaptchaProof(
  value: TimedRecaptchaProof | undefined,
  now = Date.now(),
): RecaptchaProof {
  if (!value) {
    throw new CartApiError(
      "Complete the security verification before continuing.",
      400,
      "recaptcha_required",
    );
  }
  const age = now - value.receivedAt;
  if (!Number.isFinite(value.receivedAt) || age < 0 || age > RECAPTCHA_PROOF_MAX_AGE_MS) {
    throw new CartApiError(
      "The security verification expired. Complete it again.",
      400,
      "recaptcha_expired",
    );
  }
  return sanitizeRecaptchaProof(value.proof);
}

export function assertPreorderCheckoutPolicies(
  rawCart: unknown,
  snapshot = mapCheckoutCart(rawCart),
  options: PreorderValidationOptions = {},
): CartSnapshot["items"] {
  const source = record(rawCart);
  if (snapshot.items.some(isExcludedPreorderCartItem)) {
    throw new CartApiError("This AW26 product is not available for pre-order.", 409, "preorder_product_excluded");
  }
  const validationNow = options.now ?? new Date();
  const preorderItems = snapshot.items.filter((item) => isPreorderCartItem(item, validationNow));
  if (preorderItems.length === 0) return [];
  const hasPreorder = snapshot.items.some((item) => isPreorderCartItem(item, validationNow));
  const hasInStock = snapshot.items.some((item) => !isPreorderCartItem(item, validationNow));
  if (hasPreorder && hasInStock) throw new CartApiError(MIXED_CART_MESSAGE, 409, "mixed_cart_not_allowed");
  if (options.allowedProductId !== undefined && preorderItems.some(
    (item) => preorderProductIdForCartItem(item) !== options.allowedProductId,
  )) {
    throw new CartApiError("This AW26 product is not available for the controlled test.", 409, "preorder_product_not_allowed");
  }
  const salesEnabled = options.salesEnabled ?? AW26_PREORDER_SALES_ENABLED;
  const now = validationNow.getTime();
  const insideWindow = Number.isFinite(now)
    && now >= Date.parse(AW26_PREORDER_START) && now <= Date.parse(AW26_PREORDER_END);
  if (!salesEnabled || (!insideWindow && options.allowOutsideWindow !== true)) {
    throw new CartApiError(PREORDER_CLOSED_MESSAGE, 409, "preorder_sales_closed");
  }
  const coupons = Array.isArray(source.coupons) ? source.coupons : [];
  if (hasPreorder && coupons.length > 0) {
    throw new CartApiError(PREORDER_COUPON_MESSAGE, 409, "preorder_coupon_not_allowed");
  }
  for (const item of preorderItems) {
    const productId = preorderProductIdForCartItem(item);
    const config = preorderForProduct(productId, salesEnabled, validationNow);
    const controlledPrice = controlledTestPriceForVariation(productId, item.variationId);
    if (controlledTestPriceModeEnabled() && productId === AW26_CONTROLLED_TEST_PRODUCT_ID
        && controlledPrice === undefined) {
      throw new CartApiError(
        "Only size L is available during this controlled test.",
        409,
        "controlled_test_variation_not_allowed",
      );
    }
    const expectedUnitPrice = controlledPrice ?? config?.preorderPrice;
    const expectedLine = expectedUnitPrice !== undefined ? expectedUnitPrice * item.qty : Number.NaN;
    if (!config || item.currency !== "USD"
        || Math.abs(item.regularPrice - config.regularPrice) > 0.001
        || expectedUnitPrice === undefined
        || Math.abs(item.price - expectedUnitPrice) > 0.001
        || Math.abs(item.subtotal - expectedLine) > 0.001
        || Math.abs(item.total - expectedLine) > 0.001) {
      throw new CartApiError("The pre-order price could not be verified.", 409, "preorder_price_mismatch");
    }
  }
  return preorderItems;
}

function readableError(payload: unknown, fallback: string): { message: string; code?: string } {
  const body = record(payload);
  const data = record(body.data);
  const details = record(data.details);
  const addressDetails = [record(details.billing_address), record(details.shipping_address)]
    .find((detail) => typeof detail.code === "string" || typeof detail.message === "string");
  const nestedCode = text(addressDetails?.code);
  if (nestedCode === "invalid_state") {
    return { message: "Choose a valid region from the list.", code: nestedCode };
  }
  if (nestedCode === "invalid_postcode") {
    return { message: "Enter a valid postal code for this address.", code: nestedCode };
  }
  if (nestedCode === "invalid_phone" || nestedCode === "phone_required") {
    return { message: "Enter a valid phone number.", code: nestedCode };
  }
  if (body.code === "rest_invalid_param" && Object.keys(details).length > 0) {
    return { message: "Check the address fields and try again.", code: "invalid_address" };
  }
  const raw = typeof body.message === "string" ? body.message : fallback;
  const message = raw.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/\s+/g, " ").trim();
  const upstreamCode = typeof body.code === "string" ? body.code : body.error;
  return { message: message || fallback, code: typeof upstreamCode === "string" ? upstreamCode : undefined };
}

export function extractPayPalRedirect(payload: unknown): string {
  const response = record(payload);
  const paymentResult = record(response.payment_result);
  const candidate = text(paymentResult.redirect_url) || text(response.redirect_url);
  let redirect: URL;
  try { redirect = new URL(candidate); }
  catch { throw new CartApiError("WooCommerce did not return a valid PayPal redirect."); }
  const host = redirect.hostname.toLowerCase();
  const allowed = host === "paypal.com"
    || host.endsWith(".paypal.com")
    || host === "lockcityclothes.com"
    || host === "commerce.lockcityclothes.com";
  if (redirect.protocol !== "https:" || !allowed || redirect.username || redirect.password) {
    throw new CartApiError("WooCommerce returned an unsafe PayPal redirect.");
  }
  return redirect.toString();
}

export function parsePreparation(payload: unknown, expectedMethod: PayPalPaymentMethod): CheckoutPreparation {
  const source = record(payload);
  const gateway = paypalGatewayForPaymentMethod(expectedMethod);
  if (source.ready !== true || source.payment_method !== expectedMethod
      || source.gateway !== gateway || source.currency !== "USD") {
    throw new CartApiError("Checkout preparation returned an invalid response.");
  }
  const expectedTotal = text(source.expected_total);
  if (!/^\d+$/.test(expectedTotal)) throw new CartApiError("Checkout preparation returned an invalid total.");
  const selected = Array.isArray(source.selected_shipping_rates)
    ? source.selected_shipping_rates.filter((entry): entry is string => typeof entry === "string")
    : [];
  return {
    ready: true,
    paymentMethod: expectedMethod,
    gateway,
    currency: "USD",
    expectedTotal,
    selectedShippingRates: selected,
    executionEnabled: source.execution_enabled === true,
  };
}

export class WooCheckoutClient {
  constructor(
    private readonly fetcher: Fetcher = (input, init) => fetch(input, init),
    private readonly requestTimeoutMs = 20_000,
  ) {}

  async startFreshSession(): Promise<void> {
    const response = await this.fetcher("/checkout/fresh-session", {
      method: "POST", credentials: "same-origin", cache: "no-store",
      signal: AbortSignal.timeout(this.requestTimeoutMs),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      const error = readableError(payload, `Could not start a fresh checkout session (${response.status}).`);
      throw new CartApiError(error.message, response.status, error.code);
    }
  }

  private async request(method: string, path: string, body?: unknown): Promise<unknown> {
    let response: Response;
    try {
      response = await this.fetcher(path, {
        method,
        credentials: "include",
        cache: "no-store",
        headers: body === undefined ? undefined : { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.requestTimeoutMs),
      });
    } catch (error) {
      const timedOut = error instanceof DOMException
        && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new CartApiError(timedOut
        ? "WooCommerce took too long to respond. Your cart is safe; try again."
        : "Could not reach WooCommerce.", timedOut ? 504 : 502, timedOut ? "woocommerce_timeout" : "network");
    }
    const payload = response.status === 204 ? null : await response.json().catch(() => null);
    if (!response.ok) {
      const error = readableError(payload, `WooCommerce rejected the checkout request (${response.status}).`);
      throw new CartApiError(error.message, response.status, error.code);
    }
    return payload;
  }

  async getCart(): Promise<CheckoutSnapshot> {
    return mapCheckoutCart(await this.request("GET", "/store/cart"));
  }

  async getCountries(): Promise<WooCountry[]> {
    const officialCountries = fallbackCountries();
    let raw: unknown;
    try { raw = await this.request("GET", "/store/data/countries"); }
    catch (error) {
      if (error instanceof CartApiError && error.status === 404) return fallbackCountries();
      throw error;
    }
    if (!Array.isArray(raw)) throw new CartApiError("WooCommerce returned invalid country data.");
    const remoteByCode = new Map(raw.flatMap((entry): [string, { name: string; states: { code: string; name: string }[] }][] => {
      const country = record(entry);
      const code = text(country.code).toUpperCase();
      const name = text(country.name);
      if (!/^[A-Z]{2}$/.test(code) || !name) return [];
      const states = Array.isArray(country.states) ? country.states.flatMap((item): { code: string; name: string }[] => {
        const state = record(item);
        const stateCode = text(state.code);
        const stateName = text(state.name);
        return stateCode && stateName ? [{ code: stateCode, name: stateName }] : [];
      }) : [];
      return [[code, { name, states }]];
    }));
    return officialCountries.map((official) => {
      const remote = remoteByCode.get(official.code);
      return {
        ...official,
        name: remote?.name ?? official.name,
        states: remote?.states.length ? remote.states : official.states,
      };
    });
  }

  async updateCustomer(payload: CheckoutCustomerPayload): Promise<CheckoutSnapshot> {
    return mapCheckoutCart(await this.request("POST", "/store/cart/update-customer", payload));
  }

  async selectShippingRate(packageId: number, rateId: string): Promise<CheckoutSnapshot> {
    if (!Number.isInteger(packageId) || packageId < 0 || !rateId) throw new CartApiError("The shipping rate is invalid.");
    return mapCheckoutCart(await this.request("POST", "/store/cart/select-shipping-rate", {
      package_id: packageId,
      rate_id: rateId,
    }));
  }

  async preparePayPal(paymentMethod: PayPalPaymentMethod): Promise<CheckoutPreparation> {
    return parsePreparation(await this.request("POST", "/checkout/prepare", { paymentMethod }), paymentMethod);
  }

  async executePayPal(
    paymentMethod: PayPalPaymentMethod,
    attribution: Attribution = {},
    recaptcha?: RecaptchaProof,
  ): Promise<string> {
    const body: Record<string, unknown> = {
      paymentMethod,
      attribution: sanitizePreorderAttribution(attribution),
    };
    body.recaptcha = sanitizeRecaptchaProof(recaptcha);
    return extractPayPalRedirect(await this.request("POST", "/checkout/execute", {
      ...body,
    }));
  }
}
