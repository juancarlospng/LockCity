import { expect, test, type Route } from "@playwright/test";

function cart(couponCodes: string[] = [], discount = 0) {
  return {
    items: [{
      key: "coupon-item", id: 3745, quantity: 1, type: "simple", name: "Surf cap",
      permalink: "https://staging-commerce.invalid/product/surf-cap", sku: "QA-SURF-CAP",
      quantity_limits: { minimum: 1, maximum: 5, multiple_of: 1, editable: true },
      variation: [], images: [],
      prices: { price: "3500", regular_price: "3500", sale_price: "3500", currency_code: "USD", currency_minor_unit: 2 },
      totals: { line_subtotal: "3500", line_total: String(3500 - discount), currency_code: "USD", currency_minor_unit: 2 },
    }],
    items_count: 1,
    coupons: couponCodes.map((code) => ({ code })),
    needs_shipping: true,
    has_calculated_shipping: false,
    billing_address: {},
    shipping_address: {},
    shipping_rates: [],
    totals: {
      total_items: "3500", total_items_tax: "0", total_discount: String(discount),
      total_shipping: "0", total_shipping_tax: "0", total_tax: "0",
      total_price: String(3500 - discount), currency_code: "USD", currency_minor_unit: 2,
    },
  };
}

async function json(route: Route, body: unknown, status = 200) {
  await route.fulfill({ status, contentType: "application/json", body: JSON.stringify(body) });
}

test("keeps coupon failures beside the promo field and preserves global cart errors", async ({ page }) => {
  let current = cart();
  let applyRequests = 0;
  let removeRequests = 0;
  let failRemoval = true;

  await page.route("**/store/cart", (route) => json(route, current));
  await page.route("**/store/cart/apply-coupon", async (route) => {
    applyRequests += 1;
    const { code } = route.request().postDataJSON() as { code: string };
    if (code === "MISSING") return json(route, { code: "woocommerce_rest_coupon_does_not_exist", message: "Promo code does not exist." }, 400);
    if (code === "EXPIRED") return json(route, { code: "woocommerce_rest_coupon_expired", message: "Promo code has expired." }, 400);
    if (code === "NOT-ELIGIBLE") return json(route, { code: "woocommerce_rest_coupon_not_applicable", message: "Promo code does not apply to this bag." }, 400);
    current = cart([code], 500);
    return json(route, current);
  });
  await page.route("**/store/cart/remove-coupon", async (route) => {
    removeRequests += 1;
    if (failRemoval) {
      failRemoval = false;
      return json(route, { code: "woocommerce_temporarily_unavailable", message: "Temporary coupon failure." }, 500);
    }
    current = cart();
    return json(route, current);
  });
  await page.route("**/store/cart/update-item", (route) => json(route, {
    code: "woocommerce_temporarily_unavailable", message: "Temporary cart failure.",
  }, 500));

  await page.goto("/checkout");
  const acceptCookies = page.getByRole("button", { name: "Accept cookies" });
  if (await acceptCookies.isVisible()) await acceptCookies.click();
  await page.getByTestId("nav-cart-trigger").click();
  const drawer = page.getByTestId("cart-drawer");
  const promoSection = drawer.locator('section[aria-labelledby="cart-promo-code-input-label"]');
  const input = drawer.getByRole("textbox", { name: "Promo code" });
  const apply = drawer.getByRole("button", { name: "Apply" });

  for (const [code, message] of [
    ["MISSING", "This promo code is invalid or unavailable."],
    ["EXPIRED", "This promo code is invalid or unavailable."],
    ["NOT-ELIGIBLE", "This promo code is invalid or unavailable."],
  ]) {
    await input.fill(code);
    await apply.click();
    await expect(promoSection.getByRole("alert")).toHaveText(message);
    await expect(drawer.getByRole("alert")).toHaveCount(1);
  }

  await input.fill("VALID10");
  await apply.click();
  await expect(drawer.getByTestId("applied-promo-VALID10")).toBeVisible();
  await expect(promoSection.getByRole("alert")).toHaveCount(0);
  await expect(drawer.getByTestId("cart-subtotal")).toContainText(/US\$35(?:\.00)?/);
  await expect(drawer.getByTestId("cart-discount")).toContainText(/US\$5(?:\.00)?/);
  await expect(drawer.getByTestId("cart-total")).toContainText(/US\$30(?:\.00)?/);

  await promoSection.getByRole("button", { name: "Remove" }).click();
  await expect(promoSection.getByRole("alert")).toHaveText("This promo code is invalid or unavailable.");
  await expect(drawer.getByRole("alert")).toHaveCount(1);
  await expect(drawer.getByTestId("applied-promo-VALID10")).toBeVisible();

  await promoSection.getByRole("button", { name: "Remove" }).click();
  await expect(drawer.getByTestId("applied-promo-VALID10")).toHaveCount(0);
  await expect(drawer.getByTestId("cart-discount")).toHaveCount(0);
  await expect(drawer.getByTestId("cart-total")).toContainText(/US\$35(?:\.00)?/);
  expect(applyRequests).toBe(4);
  expect(removeRequests).toBe(2);

  await drawer.getByTestId("cart-qty-plus-coupon-item").click();
  await expect(promoSection.getByRole("alert")).toHaveCount(0);
  await expect(drawer.getByRole("alert")).toHaveCount(1);
  await expect(drawer.getByRole("alert")).toContainText("We couldn’t update your bag");
});
