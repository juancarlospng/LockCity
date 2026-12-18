import Link from "next/link";
import { cookies } from "next/headers";
import { CHECKOUT_RESULT_COOKIE, verifyCheckoutResult } from "@/lib/return-bridge-core";
import { OrderConfirmationCartSync } from "./OrderConfirmationCartSync";
import { FailedPaymentRecovery } from "./FailedPaymentRecovery";
import { pageMetadata } from "@/lib/seo";

export const dynamic = "force-dynamic";
export const metadata = pageMetadata({
  title: "Order confirmation",
  description: "Verify the current status of your Lock City order.",
  path: "/order-confirmation",
  noIndex: true,
});

export default async function OrderConfirmationPage() {
  const signed = (await cookies()).get(CHECKOUT_RESULT_COOKIE)?.value ?? "";
  const secret = process.env.CHECKOUT_RETURN_SECRET ?? "";
  const result = signed && secret ? await verifyCheckoutResult(signed, secret) : null;
  const paid = result?.verified === true && result.status === "paid";
  const pending = result?.verified === true && result.status === "pending";
  const failed = result?.verified === true && result.status === "failed";

  return (
    <div data-testid="order-confirmation-page" className="min-h-[75vh] px-4 pb-24 pt-36 sm:px-8 lg:px-12 lg:pt-44">
      {paid ? <OrderConfirmationCartSync /> : null}
      <p className="text-[10px] uppercase tracking-[0.3em] text-steel">Order status</p>
      <h1 className="mt-4 max-w-5xl font-display text-5xl uppercase leading-[0.9] text-bone sm:text-7xl lg:text-8xl">
        {paid ? "Order confirmed" : pending ? "Payment processing" : failed ? "Payment declined" : "Confirming your order"}
      </h1>
      <div className="mt-10 max-w-2xl border border-graphite bg-onyx p-6 sm:p-8">
        {paid ? (
          <>
            <p data-testid="verified-paid-status" className="text-sm leading-7 text-bone">
              Your payment and order have been confirmed.
            </p>
            <p className="mt-4 text-xs uppercase tracking-[0.2em] text-steel">Order {result.orderNumber}</p>
          </>
        ) : pending ? (
          <>
            <p data-testid="verified-pending-status" className="text-sm leading-7 text-bone">
              We received your order, but payment is still processing. Refresh this page in a moment.
            </p>
            <p className="mt-4 text-xs uppercase tracking-[0.2em] text-steel">Order {result.orderNumber}</p>
          </>
        ) : failed ? (
          <>
            <p data-testid="verified-failed-status" className="text-sm leading-7 text-bone">
              Your payment was declined and your card was not charged. You can restore your bag and try another card.
            </p>
            <p className="mt-4 text-xs uppercase tracking-[0.2em] text-steel">Order {result.orderNumber}</p>
            {result.retryItems?.length ? <FailedPaymentRecovery /> : (
              <Link href="/shop" className="mt-8 inline-block border border-bone px-6 py-3 text-[10px] uppercase tracking-[0.24em] text-bone">
                Return to shop
              </Link>
            )}
          </>
        ) : (
          <p data-testid="unverified-order-status" className="text-sm leading-7 text-bone">
            Your payment return is still being confirmed. Do not submit payment again. Check the status in a moment.
          </p>
        )}
        {!failed ? <Link href={paid ? "/shop" : "/order-confirmation"}
          className="mt-8 inline-block border border-bone px-6 py-3 text-[10px] uppercase tracking-[0.24em] text-bone transition-colors hover:bg-bone hover:text-bg">
          {paid ? "Continue shopping" : "Check status"}
        </Link> : null}
      </div>
    </div>
  );
}
