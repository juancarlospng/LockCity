"use client";

import { useState } from "react";

export function FailedPaymentRecovery() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const recover = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const response = await fetch("/order-confirmation/recover", {
        method: "POST",
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) throw new Error("We could not restore your bag. Please return to the shop.");
      window.location.assign("/checkout?payment=failed");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "We could not restore your bag.");
      setBusy(false);
    }
  };

  return (
    <>
      <button type="button" onClick={recover} disabled={busy}
        className="mt-8 inline-block border border-bone px-6 py-3 text-[10px] uppercase tracking-[0.24em] text-bone transition-colors hover:bg-bone hover:text-bg disabled:cursor-wait disabled:opacity-60">
        {busy ? "Restoring bag…" : "Try another card"}
      </button>
      <p aria-live="polite" className="mt-4 text-xs leading-6 text-red-300">{error}</p>
    </>
  );
}
