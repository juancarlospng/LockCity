export const NORMAL_CART_COOKIE = "lc_wc_cart_token";
export const CONTROLLED_CART_COOKIE = "lc_wc_cart_token_controlled_4067";
export const CONTROLLED_CART_DEPLOYMENT_COOKIE = "lc_wc_cart_deployment_controlled_4067";

type Environment = Record<string, string | undefined>;
type CookieReader = { get(name: string): { value: string } | undefined };

export interface CartSessionSelection {
  mode: "normal" | "controlled" | "invalid";
  cookieName: string;
  cartToken?: string;
  deploymentCookieName?: string;
  deploymentKey?: string;
}

function exactHttpsOrigin(value: string | undefined, expected: string): boolean {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.origin === expected
      && (url.pathname === "/" || url.pathname === "")
      && url.search === ""
      && url.hash === ""
      && url.username === ""
      && url.password === "";
  } catch {
    return false;
  }
}

/** Exact, fail-closed guard for the single-product production validation window. */
export function controlledProductionCartRequested(env: Environment = process.env): boolean {
  return env.VERCEL_ENV === "production"
    && exactHttpsOrigin(env.SITE_URL, "https://lockcityclothes.com")
    && exactHttpsOrigin(env.WC_STORE_URL, "https://commerce.lockcityclothes.com")
    && env.AW26_PREORDER_SALES_ENABLED === "true"
    && env.AW26_PREORDER_TEST_MODE === "true"
    && env.AW26_PREORDER_TEST_PRODUCT_ID === "4067";
}

function deploymentKey(env: Environment): string | undefined {
  const candidate = (env.VERCEL_DEPLOYMENT_ID || env.VERCEL_URL || "").trim();
  return candidate && candidate.length <= 255 && /^[A-Za-z0-9._-]+$/.test(candidate)
    ? candidate
    : undefined;
}

/**
 * Selects an isolated HttpOnly cart namespace for a controlled deployment.
 * A token is reusable only inside the same Vercel deployment. The normal cart
 * cookie is never read, overwritten, or deleted while controlled mode is on.
 */
export function selectCartSession(
  cookies: CookieReader,
  env: Environment = process.env,
): CartSessionSelection {
  if (!controlledProductionCartRequested(env)) {
    return {
      mode: "normal",
      cookieName: NORMAL_CART_COOKIE,
      cartToken: cookies.get(NORMAL_CART_COOKIE)?.value,
    };
  }

  const currentDeployment = deploymentKey(env);
  if (!currentDeployment) {
    return { mode: "invalid", cookieName: CONTROLLED_CART_COOKIE };
  }
  const matchingDeployment = cookies.get(CONTROLLED_CART_DEPLOYMENT_COOKIE)?.value === currentDeployment;
  return {
    mode: "controlled",
    cookieName: CONTROLLED_CART_COOKIE,
    cartToken: matchingDeployment ? cookies.get(CONTROLLED_CART_COOKIE)?.value : undefined,
    deploymentCookieName: CONTROLLED_CART_DEPLOYMENT_COOKIE,
    deploymentKey: currentDeployment,
  };
}

