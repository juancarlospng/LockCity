import { expect, test, type Page, type Route } from "@playwright/test";

type Address = {
  first_name: string; last_name: string; address_1: string; address_2: string;
  city: string; state: string; postcode: string; country: string; email?: string; phone?: string;
};

const blankAddress: Address = {
  first_name: "", last_name: "", address_1: "", address_2: "", city: "", state: "",
  postcode: "", country: "US", email: "", phone: "",
};

function cart(address: Address = blankAddress, selected = false) {
  const hasAddress = Boolean(address.address_1 && address.city && address.country && address.postcode);
  const shipping = hasAddress ? "1000" : "0";
  return {
    items: [{
      key: "qa-item", id: 3745, quantity: 1, type: "simple", name: "Surf cap",
      permalink: "https://staging-commerce.invalid/product/surf-cap", sku: "QA-SURF-CAP",
      quantity_limits: { minimum: 1, maximum: 5, multiple_of: 1, editable: true },
      variation: [], images: [],
      prices: { price: "3500", regular_price: "3500", sale_price: "3500", currency_code: "USD", currency_minor_unit: 2 },
      totals: { line_subtotal: "3500", line_total: "3500", currency_code: "USD", currency_minor_unit: 2 },
    }],
    items_count: 1,
    needs_shipping: true,
    has_calculated_shipping: hasAddress,
    billing_address: address,
    shipping_address: { ...address, email: undefined },
    shipping_rates: hasAddress ? [{
      package_id: 0,
      destination: { ...address, email: undefined },
      shipping_rates: [{
        rate_id: "printful_shipping_STANDARD", method_id: "printful_shipping_STANDARD",
        instance_id: 0, name: "Standard", description: "", delivery_time: "5–12 business days",
        price: shipping, taxes: "0", currency_code: "USD", currency_minor_unit: 2, selected,
      }, {
        rate_id: "printful_shipping_EXPRESS", method_id: "printful_shipping_EXPRESS",
        instance_id: 0, name: "Express", description: "", delivery_time: "2–5 business days",
        price: "5900", taxes: "0", currency_code: "USD", currency_minor_unit: 2, selected: false,
      }],
    }] : [],
    totals: {
      total_items: "3500", total_items_tax: "0", total_shipping: shipping,
      total_shipping_tax: "0", total_tax: "0", total_price: hasAddress ? "4500" : "3500",
      currency_code: "USD", currency_minor_unit: 2,
    },
  };
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

async function installBaseRoutes(page: Page) {
  await page.route("**/store/data/countries", (route) => json(route, { error: "missing" }, 404));
  await page.route("**/store/cart", (route) => json(route, cart()));
  await page.route("**/store/cart/select-shipping-rate", async (route) => {
    const request = route.request().postDataJSON() as { rate_id: string };
    const current = cart((globalThis as typeof globalThis & { __qaAddress?: Address }).__qaAddress, true);
    current.shipping_rates[0].shipping_rates.forEach((rate) => { rate.selected = rate.rate_id === request.rate_id; });
    await json(route, current);
  });
  await page.route("**/checkout/prepare", (route) => {
    const request = route.request().postDataJSON() as { paymentMethod: "PAYPAL_STANDARD_CARD" | "PAYPAL_WALLET" };
    return json(route, {
      ready: true,
      payment_method: request.paymentMethod,
      gateway: request.paymentMethod === "PAYPAL_WALLET" ? "ppcp-gateway" : "ppcp-card-button-gateway",
      currency: "USD",
      expected_total: "4500",
      selected_shipping_rates: ["printful_shipping_STANDARD"],
      execution_enabled: true,
    });
  });
  await page.route("**/checkout/captcha-config", (route) => json(route, {
    frame_url: "http://127.0.0.1:3000/e2e-recaptcha",
    origin: "http://127.0.0.1:3000",
  }));
  await page.route("**/e2e-recaptcha**", (route) => route.fulfill({
    status: 200,
    contentType: "text/html",
    body: "<script>parent.postMessage({type:'lock-city-recaptcha',version:'v3',token:'qa-token-abcdefghijklmnopqrstuvwxyz'},location.origin)</script>",
  }));
}

async function fillCustomer(page: Page) {
  await page.locator('[name="email"]').fill("checkout-qa@example.invalid");
  await page.locator('[name="first_name"]').fill("Checkout");
  await page.locator('[name="last_name"]').fill("QA");
  await page.locator('[name="address_1"]').fill("350 5th Avenue");
  await page.locator('[name="city"]').fill("New York");
  await page.locator('[name="country"]').selectOption("US");
  await page.locator('[name="state"]').selectOption("NY");
  await page.locator('[name="postcode"]').fill("10118");
  await page.locator('[name="phone"]').fill("+1 212 555 0100");
}

test("coalesces rapid edits, serializes Woo updates and keeps the latest destination", async ({ page }) => {
  await installBaseRoutes(page);
  let active = 0;
  let maxActive = 0;
  const destinations: string[] = [];
  await page.route("**/store/cart/update-customer", async (route) => {
    active += 1;
    maxActive = Math.max(maxActive, active);
    const payload = route.request().postDataJSON() as { billing_address: Address };
    destinations.push(payload.billing_address.country);
    (globalThis as typeof globalThis & { __qaAddress?: Address }).__qaAddress = payload.billing_address;
    if (destinations.length === 1) await new Promise((resolve) => setTimeout(resolve, 1_100));
    active -= 1;
    await json(route, cart(payload.billing_address, true));
  });

  await page.goto("/checkout");
  await fillCustomer(page);
  await expect.poll(() => destinations.length).toBeGreaterThan(0);
  await page.locator('[name="country"]').selectOption("DE");
  await page.locator('[name="city"]').fill("Berlin");
  await page.locator('[name="postcode"]').fill("10117");
  await expect(page.getByTestId("automatic-shipping-status")).toContainText("up to date", { timeout: 15_000 });
  expect(destinations.at(-1)).toBe("DE");
  expect(maxActive).toBe(1);
  await expect(page.getByText("Standard", { exact: true })).toBeVisible();
  await expect(page.getByText("Express", { exact: true })).toBeVisible();
  await expect(page.getByRole("radio").first()).toBeChecked();
  const wallet = page.getByTestId("paypal-wallet-payment-method");
  await wallet.click();
  await expect(wallet).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("continue-to-secure-payment")).toBeEnabled();
});

test("turns a Woo failure into a recoverable retry without losing the address", async ({ page }) => {
  await installBaseRoutes(page);
  let attempts = 0;
  await page.route("**/store/cart/update-customer", async (route) => {
    attempts += 1;
    const payload = route.request().postDataJSON() as { billing_address: Address };
    if (attempts === 1) {
      await json(route, { code: "woocommerce_temporarily_unavailable", message: "Temporary shipping failure." }, 500);
      return;
    }
    (globalThis as typeof globalThis & { __qaAddress?: Address }).__qaAddress = payload.billing_address;
    await json(route, cart(payload.billing_address, true));
  });

  await page.goto("/checkout");
  await fillCustomer(page);
  const retry = page.getByRole("button", { name: "Try shipping again" });
  await expect(retry).toBeVisible();
  await expect(page.locator('[name="postcode"]')).toHaveValue("10118");
  await retry.click();
  await expect(page.getByTestId("automatic-shipping-status")).toContainText("up to date");
  expect(attempts).toBe(2);
});

test("allows only one payment execution during rapid repeated clicks", async ({ page }) => {
  await installBaseRoutes(page);
  await page.route("**/store/cart/update-customer", async (route) => {
    const payload = route.request().postDataJSON() as { billing_address: Address };
    (globalThis as typeof globalThis & { __qaAddress?: Address }).__qaAddress = payload.billing_address;
    await json(route, cart(payload.billing_address, true));
  });
  let executions = 0;
  await page.route("**/checkout/execute", async (route) => {
    executions += 1;
    await new Promise((resolve) => setTimeout(resolve, 500));
    await json(route, { code: "qa_stop", message: "QA stopped before order creation." }, 409);
  });

  await page.goto("/checkout");
  await fillCustomer(page);
  const button = page.getByTestId("continue-to-secure-payment");
  await expect(button).toBeEnabled({ timeout: 15_000 });
  await button.evaluate((element: HTMLButtonElement) => {
    element.click();
    element.click();
    element.click();
  });
  await expect(page.getByText("We couldn’t update your bag. Please try again.", { exact: true })).toBeVisible();
  expect(executions).toBe(1);
});
