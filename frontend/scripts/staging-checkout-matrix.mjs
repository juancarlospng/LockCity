import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const deployment = process.env.CHECKOUT_PREVIEW_URL;
if (!deployment?.startsWith("https://")) {
  throw new Error("Set CHECKOUT_PREVIEW_URL to the approved Vercel Preview URL.");
}

const cookieJar = join(tmpdir(), `lock-city-checkout-qa-${process.pid}.cookies`);
const destinations = [
  { market: "CH", country: "CH", state: "ZH", postcode: "8001", city: "Zürich", address_1: "Museumstrasse 1" },
  { market: "US", country: "US", state: "NY", postcode: "10118", city: "New York", address_1: "350 5th Avenue" },
  { market: "DE", country: "DE", state: "", postcode: "10557", city: "Berlin", address_1: "Platz der Republik 1" },
  { market: "FR", country: "FR", state: "", postcode: "75007", city: "Paris", address_1: "5 Avenue Anatole France" },
  { market: "GB", country: "GB", state: "", postcode: "SW1A 0AA", city: "London", address_1: "Parliament Square" },
  { market: "ES", country: "ES", state: "VI", postcode: "01001", city: "Vitoria-Gasteiz", address_1: "Plaza de la Virgen Blanca 1" },
  { market: "CA", country: "CA", state: "ON", postcode: "M5H 2N2", city: "Toronto", address_1: "100 Queen Street West" },
  { market: "DO", country: "DO", state: "DO-32", postcode: "10101", city: "Santo Domingo", address_1: "Avenida George Washington 500" },
];
const marketFilter = new Set((process.env.CHECKOUT_MARKETS ?? "")
  .split(",").map((value) => value.trim().toUpperCase()).filter(Boolean));
const selectedDestinations = marketFilter.size > 0
  ? destinations.filter((destination) => marketFilter.has(destination.market))
  : destinations;

function request(path, { method = "GET", body } = {}) {
  const bodyPath = body === undefined
    ? null
    : join(tmpdir(), `lock-city-checkout-qa-${process.pid}-${crypto.randomUUID()}.json`);
  const args = [
    "vercel", "curl", path, "--deployment", deployment, "--",
    "--silent", "--show-error", "--cookie-jar", cookieJar, "--cookie", cookieJar,
    "--request", method, "--write-out", "__HTTP__:%{http_code}",
  ];
  if (body !== undefined) {
    writeFileSync(bodyPath, JSON.stringify(body), { encoding: "utf8", flag: "wx" });
    args.push("--header", "Content-Type:application/json", "--data-binary", `@${bodyPath}`);
  }
  const started = performance.now();
  let output;
  try {
    output = execFileSync("npx.cmd", args, {
      encoding: "utf8",
      maxBuffer: 8 * 1024 * 1024,
      shell: true,
    });
  } finally {
    if (bodyPath) rmSync(bodyPath, { force: true });
  }
  const elapsedMs = Math.round(performance.now() - started);
  const marker = output.lastIndexOf("__HTTP__:");
  if (marker < 0) throw new Error(`No HTTP status returned for ${path}`);
  const status = Number(output.slice(marker + "__HTTP__:".length).trim());
  const rawBody = output.slice(0, marker);
  const jsonStart = Math.min(
    ...[rawBody.indexOf("{"), rawBody.indexOf("[")].filter((index) => index >= 0),
  );
  const payload = jsonStart === Infinity ? null : JSON.parse(rawBody.slice(jsonStart));
  return { status, payload, elapsedMs };
}

function money(totals, name) {
  const raw = Number(totals?.[name] ?? 0);
  const unit = Number(totals?.currency_minor_unit ?? 2);
  return (raw / 10 ** unit).toFixed(unit);
}

function summarizeCart(market, response) {
  const cart = response.payload ?? {};
  const packages = Array.isArray(cart.shipping_rates) ? cart.shipping_rates : [];
  const rates = packages.flatMap((pkg) => (Array.isArray(pkg.shipping_rates) ? pkg.shipping_rates : []).map((rate) => ({
    id: rate.rate_id,
    name: rate.name,
    selected: rate.selected === true,
    cost: money({ ...cart.totals, price: rate.price }, "price"),
    tax: Array.isArray(rate.taxes)
      ? (rate.taxes.reduce((sum, value) => sum + Number(value || 0), 0) / 10 ** Number(rate.currency_minor_unit ?? 2)).toFixed(Number(rate.currency_minor_unit ?? 2))
      : "0.00",
    delivery_time: rate.delivery_time || "",
  })));
  return {
    market,
    http: response.status,
    elapsed_ms: response.elapsedMs,
    error: response.status >= 400 ? {
      code: typeof cart.code === "string" ? cart.code : "unknown",
      message: typeof cart.message === "string"
        ? cart.message.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim()
        : "WooCommerce rejected the address.",
    } : undefined,
    destination: {
      country: cart.shipping_address?.country,
      state: cart.shipping_address?.state,
      postcode: cart.shipping_address?.postcode,
      city: cart.shipping_address?.city,
    },
    calculated: cart.has_calculated_shipping === true,
    packages: packages.length,
    rates,
    subtotal: money(cart.totals, "total_items"),
    discount: money(cart.totals, "total_discount"),
    shipping: money(cart.totals, "total_shipping"),
    tax: money(cart.totals, "total_tax"),
    total: money(cart.totals, "total_price"),
    currency: cart.totals?.currency_code,
  };
}

const results = [];
const coupon = { apply_status: null, applied: false, remove_status: null, removed: false };
const paymentPreparation = {};
let cleanup = { attempted: false, status: null };
try {
  const initial = request("/store/cart");
  if (initial.status !== 200) throw new Error(`Initial cart read failed (${initial.status})`);
  request("/store/cart/items", { method: "DELETE" });
  const added = request("/store/cart/add-item", { method: "POST", body: { id: 3745, quantity: 1 } });
  if (![200, 201].includes(added.status) || added.payload?.items_count !== 1) {
    throw new Error(`Could not create the isolated staging cart (${added.status})`);
  }

  for (const destination of selectedDestinations) {
    const address = {
      first_name: "Checkout",
      last_name: "QA",
      company: "",
      address_1: destination.address_1,
      address_2: "",
      city: destination.city,
      state: destination.state,
      postcode: destination.postcode,
      country: destination.country,
      email: "checkout.qa@lockcityclothes.com",
      phone: "+12025550123",
    };
    const response = request("/store/cart/update-customer", {
      method: "POST",
      body: { billing_address: address, shipping_address: address },
    });
    results.push(summarizeCart(destination.market, response));
  }
  for (const paymentMethod of ["PAYPAL_WALLET", "PAYPAL_STANDARD_CARD"]) {
    const prepared = request("/checkout/prepare", { method: "POST", body: { paymentMethod } });
    paymentPreparation[paymentMethod] = {
      http: prepared.status,
      ready: prepared.payload?.ready === true,
      gateway: prepared.payload?.gateway,
      execution_enabled: prepared.payload?.execution_enabled === true,
      currency: prepared.payload?.currency,
    };
  }
  const couponApplied = request("/store/cart/apply-coupon", {
    method: "POST", body: { code: "affiliate-test" },
  });
  coupon.apply_status = couponApplied.status;
  coupon.applied = Array.isArray(couponApplied.payload?.coupons)
    && couponApplied.payload.coupons.some((entry) => entry?.code === "affiliate-test");
  const couponRemoved = request("/store/cart/remove-coupon", {
    method: "POST", body: { code: "affiliate-test" },
  });
  coupon.remove_status = couponRemoved.status;
  coupon.removed = Array.isArray(couponRemoved.payload?.coupons)
    && !couponRemoved.payload.coupons.some((entry) => entry?.code === "affiliate-test");
} finally {
  cleanup.attempted = true;
  try { cleanup.status = request("/store/cart/items", { method: "DELETE" }).status; }
  catch { cleanup.status = "failed"; }
  rmSync(cookieJar, { force: true });
}

console.log(JSON.stringify({ deployment, product_id: 3745, quantity: 1, results, payment_preparation: paymentPreparation, coupon, cleanup }, null, 2));
