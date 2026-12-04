"use client";

/**
 * All browser-side Woo cart mutations share this queue. Woo rotates Cart-Token
 * headers on responses, so overlapping mutations can otherwise race and leave
 * the browser on an older cart session. Web Locks extends the same guarantee to
 * other tabs when the browser supports it.
 */
export class CheckoutOperationQueue {
  private tail: Promise<void> = Promise.resolve();

  run<T>(operation: () => Promise<T>): Promise<T> {
    const execute = () => this.withBrowserLock(operation);
    const result = this.tail.then(execute, execute);
    this.tail = result.then(() => undefined, () => undefined);
    return result;
  }

  private async withBrowserLock<T>(operation: () => Promise<T>): Promise<T> {
    if (typeof navigator !== "undefined" && navigator.locks) {
      return navigator.locks.request("lock-city-woocommerce-cart", { mode: "exclusive" }, operation);
    }
    return operation();
  }
}

export const checkoutOperationQueue = new CheckoutOperationQueue();

export class LatestCheckoutIntent {
  private value = 0;

  next(): number {
    this.value += 1;
    return this.value;
  }

  invalidate(): void {
    this.value += 1;
  }

  isCurrent(candidate: number): boolean {
    return candidate === this.value;
  }
}

export function timeoutSignal(milliseconds: number): AbortSignal {
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) {
    throw new TypeError("A positive timeout is required.");
  }
  return AbortSignal.timeout(milliseconds);
}
