"use client";

import { useState, type FormEvent } from "react";
import { cartErrorMessage } from "@/lib/cart-core";

export function PromoCodeForm({
  inputId,
  couponCodes,
  disabled,
  couponsAllowed,
  onApply,
  onRemove,
}: {
  inputId: string;
  couponCodes: string[];
  disabled: boolean;
  couponsAllowed: boolean;
  onApply: (code: string) => Promise<void>;
  onRemove: (code: string) => Promise<void>;
}) {
  const [code, setCode] = useState("");
  const [message, setMessage] = useState<string>();
  const [failure, setFailure] = useState<string>();

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setMessage(undefined);
    setFailure(undefined);
    try {
      await onApply(code);
      setCode("");
      setMessage("Promo code applied.");
    } catch (cause) {
      setFailure(cartErrorMessage(cause));
    }
  };

  const remove = async (couponCode: string) => {
    setMessage(undefined);
    setFailure(undefined);
    try {
      await onRemove(couponCode);
      setMessage("Promo code removed.");
    } catch (cause) {
      setFailure(cartErrorMessage(cause));
    }
  };

  return (
    <section className="border-t border-graphite pt-4" aria-labelledby={`${inputId}-label`}>
      <p id={`${inputId}-label`} className="text-[10px] uppercase tracking-[0.22em] text-steel">Promo code</p>
      {couponsAllowed ? (
        <form onSubmit={submit} className="mt-3 flex gap-2" data-testid="promo-code-form">
          <label className="sr-only" htmlFor={inputId}>Promo code</label>
          <input id={inputId} name="promo-code" value={code} maxLength={100}
            autoComplete="off" spellCheck={false} disabled={disabled}
            onChange={(event) => setCode(event.target.value)} placeholder="Enter code"
            className="min-w-0 flex-1 border border-graphite bg-bg px-3 py-3 text-xs uppercase tracking-[0.12em] text-bone outline-none placeholder:normal-case placeholder:tracking-normal placeholder:text-steel focus:border-bone disabled:cursor-not-allowed disabled:text-steel" />
          <button type="submit" disabled={disabled || !code.trim()}
            className="border border-bone px-4 py-3 text-[10px] uppercase tracking-[0.18em] text-bone transition-colors hover:bg-bone hover:text-bg disabled:cursor-not-allowed disabled:border-graphite disabled:text-steel">
            Apply
          </button>
        </form>
      ) : (
        <p className="mt-2 text-xs leading-5 text-steel" data-testid="promo-code-preorder-disabled">
          Promotional codes do not apply to pre-order items.
        </p>
      )}
      {couponCodes.length > 0 ? (
        <ul className="mt-3 space-y-2" aria-label="Applied promo codes">
          {couponCodes.map((couponCode) => (
            <li key={couponCode} className="flex items-center justify-between gap-3 text-xs text-bone" data-testid={`applied-promo-${couponCode}`}>
              <span className="break-all uppercase tracking-[0.12em]">{couponCode}</span>
              <button type="button" disabled={disabled} onClick={() => void remove(couponCode)}
                className="shrink-0 text-[9px] uppercase tracking-[0.18em] text-steel underline underline-offset-4 hover:text-bone disabled:cursor-not-allowed disabled:text-graphite">
                Remove
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {message ? <p className="mt-2 text-xs text-steel" role="status">{message}</p> : null}
      {failure ? <p className="mt-2 text-xs text-bone" role="alert">{failure}</p> : null}
    </section>
  );
}
