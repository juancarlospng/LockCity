"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { cartErrorMessage } from "@/lib/cart-core";
import {
  buildCustomerPayload,
  hasCheckoutAddressLocation,
  RECAPTCHA_PROOF_MAX_AGE_MS,
  requireFreshRecaptchaProof,
  shippingRatesMatchAddress,
  WooCheckoutClient,
  type CheckoutAddress,
  type CheckoutCustomerPayload,
  type CheckoutPreparation,
  type CheckoutSnapshot,
  type PayPalPaymentMethod,
  type RecaptchaProof,
  type TimedRecaptchaProof,
  type WooCountry,
} from "@/lib/checkout-core";
import { checkoutOperationQueue, LatestCheckoutIntent } from "@/lib/checkout-orchestrator";
import { CheckoutRecaptcha } from "@/components/CheckoutRecaptcha";
import { checkoutHrefForEnvironment } from "@/lib/staging-aw26";
import { formatPrice } from "@/lib/utils";
import { isPreorderCartItem } from "@/lib/preorder";
import { getAttribution } from "@/lib/attribution";
import { normalizeRegionCode } from "@/lib/countries";
import { PromoCodeForm } from "@/components/PromoCodeForm";

const blankAddress = (country = "US"): CheckoutAddress => ({
  first_name: "", last_name: "", company: "", address_1: "", address_2: "",
  city: "", state: "", postcode: "", country, email: "", phone: "",
});

type AddressKey = keyof CheckoutAddress;
type CheckoutPhase = "idle" | "refreshing_cart" | "syncing_address" | "selecting_shipping" | "preparing_payment" | "executing_payment";
type PendingCustomerSync = { fingerprint: string; payload: CheckoutCustomerPayload };

function sameDeliveryAddress(billing: CheckoutAddress, shipping: CheckoutAddress): boolean {
  return ["first_name", "last_name", "company", "address_1", "address_2", "city", "state", "postcode", "country"]
    .every((key) => (billing[key as AddressKey] ?? "").trim().toLocaleLowerCase()
      === (shipping[key as AddressKey] ?? "").trim().toLocaleLowerCase());
}

function customerFingerprint(billing: CheckoutAddress, shipping: CheckoutAddress): string {
  return JSON.stringify([billing, shipping].map((address) => [
    address.first_name, address.last_name, address.address_1, address.address_2 ?? "",
    address.city, address.state, address.postcode, address.country,
    address.email ?? "", address.phone ?? "",
  ].map((value) => value.trim())));
}

function normalizeAddressRegion(address: CheckoutAddress, countries: WooCountry[]): CheckoutAddress {
  return { ...address, state: normalizeRegionCode(countries, address.country, address.state) };
}

function ensureKnownRegion(address: CheckoutAddress, countries: WooCountry[], label: string): void {
  const country = countries.find((entry) => entry.code === address.country);
  if (!country) throw new Error(`Choose a valid ${label} country.`);
  const state = address.state.trim();
  if (country.stateMode === "select") {
    if (country.stateRequired && !state) throw new Error(`Choose a ${label} region.`);
    if (state && !country.states.some((entry) => entry.code === state)) {
      throw new Error(`Choose a valid ${label} region from the list.`);
    }
  } else if (country.stateMode === "text" && country.stateRequired && !state) {
    throw new Error(`Enter a ${label} region.`);
  }
  if (country.postcodeRequired && !address.postcode.trim()) {
    throw new Error(`Enter a ${label} postal code.`);
  }
}

function selectedShippingIsReady(checkout: CheckoutSnapshot): boolean {
  if (!checkout.needsShipping) return true;
  return checkout.shippingPackages.length > 0
    && checkout.shippingPackages.every((pkg) => pkg.rates.some((rate) => rate.selected));
}

function preferredShippingRate(rates: CheckoutSnapshot["shippingPackages"][number]["rates"]) {
  const standard = rates.find((rate) => /standard|economy/i.test(`${rate.methodId} ${rate.rateId} ${rate.name}`));
  return standard ?? rates.reduce((best, candidate) => (
    candidate.price + candidate.taxes < best.price + best.taxes ? candidate : best
  ));
}

function VisaMark() {
  return (
    <svg viewBox="0 0 64 22" role="img" aria-label="Visa" className="h-[22px] w-16" data-testid="visa-logo">
      <rect width="64" height="22" rx="2" fill="#fff" />
      <text x="32" y="15.5" textAnchor="middle" fill="#1434CB" fontFamily="Arial, sans-serif" fontSize="13" fontStyle="italic" fontWeight="700">VISA</text>
    </svg>
  );
}

function MastercardMark() {
  return (
    <svg viewBox="0 0 64 22" role="img" aria-label="Mastercard" className="h-[22px] w-16" data-testid="mastercard-logo">
      <rect width="64" height="22" rx="2" fill="#fff" />
      <circle cx="28" cy="11" r="7" fill="#EB001B" />
      <circle cx="36" cy="11" r="7" fill="#F79E1B" fillOpacity="0.92" />
    </svg>
  );
}

function CheckoutInput({
  label, name, value, onChange, required = false, type = "text", autoComplete,
}: {
  label: string;
  name: AddressKey;
  value: string;
  onChange: (name: AddressKey, value: string) => void;
  required?: boolean;
  type?: string;
  autoComplete?: string;
}) {
  return (
    <label className="block text-[10px] uppercase tracking-[0.2em] text-steel">
      {label}{required ? " *" : ""}
      <input
        name={name}
        value={value}
        type={type}
        required={required}
        autoComplete={autoComplete}
        onChange={(event) => onChange(name, event.target.value)}
        className="mt-2 w-full border border-graphite bg-bg px-4 py-3 text-sm normal-case tracking-normal text-bone outline-none transition-colors focus:border-bone"
      />
    </label>
  );
}

function AddressFields({
  value, onChange, countries, billing,
}: {
  value: CheckoutAddress;
  onChange: (name: AddressKey, value: string) => void;
  countries: WooCountry[];
  billing: boolean;
}) {
  const country = countries.find((entry) => entry.code === value.country);
  const states = country?.states ?? [];
  const stateMode = country?.stateMode ?? "text";
  const stateRequired = country?.stateRequired ?? true;
  const postcodeRequired = country?.postcodeRequired ?? true;
  const postcodeHidden = country?.postcodeHidden ?? false;
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      {billing ? (
        <div className="sm:col-span-2">
          <CheckoutInput label="Email" name="email" value={value.email ?? ""} onChange={onChange}
            required type="email" autoComplete="email" />
        </div>
      ) : null}
      <CheckoutInput label="First name" name="first_name" value={value.first_name} onChange={onChange}
        required autoComplete={billing ? "billing given-name" : "shipping given-name"} />
      <CheckoutInput label="Last name" name="last_name" value={value.last_name} onChange={onChange}
        required autoComplete={billing ? "billing family-name" : "shipping family-name"} />
      <div className="sm:col-span-2">
        <CheckoutInput label="Address" name="address_1" value={value.address_1} onChange={onChange}
          required autoComplete={billing ? "billing street-address" : "shipping street-address"} />
      </div>
      <div className="sm:col-span-2">
        <CheckoutInput label="Apartment / suite (optional)" name="address_2" value={value.address_2 ?? ""} onChange={onChange}
          autoComplete={billing ? "billing address-line2" : "shipping address-line2"} />
      </div>
      <CheckoutInput label="City" name="city" value={value.city} onChange={onChange}
        required autoComplete={billing ? "billing address-level2" : "shipping address-level2"} />
      <label className="block text-[10px] uppercase tracking-[0.2em] text-steel">
        Country *
        <select name="country" required value={value.country}
          autoComplete={billing ? "billing country" : "shipping country"} onChange={(event) => {
          onChange("country", event.target.value);
          onChange("state", "");
          onChange("postcode", "");
        }} className="mt-2 w-full border border-graphite bg-bg px-4 py-3 text-sm normal-case tracking-normal text-bone outline-none focus:border-bone">
          {countries.map((entry) => <option key={entry.code} value={entry.code}>{entry.name}</option>)}
        </select>
      </label>
      {stateMode !== "none" ? (
        <label className="block text-[10px] uppercase tracking-[0.2em] text-steel">
          Region{stateRequired ? " *" : ""}
          {stateMode === "select" ? (
            <select name="state" required={stateRequired} value={value.state}
              autoComplete={billing ? "billing address-level1" : "shipping address-level1"}
              onChange={(event) => onChange("state", event.target.value)}
              className="mt-2 w-full border border-graphite bg-bg px-4 py-3 text-sm normal-case tracking-normal text-bone outline-none focus:border-bone">
              <option value="">Select region</option>
              {states.map((entry) => <option key={entry.code} value={entry.code}>{entry.name}</option>)}
            </select>
          ) : (
            <input name="state" required={stateRequired} value={value.state}
            autoComplete={billing ? "billing address-level1" : "shipping address-level1"}
            onChange={(event) => onChange("state", event.target.value)}
              className="mt-2 w-full border border-graphite bg-bg px-4 py-3 text-sm normal-case tracking-normal text-bone outline-none focus:border-bone" />
          )}
        </label>
      ) : null}
      {!postcodeHidden ? (
        <CheckoutInput label={`Postal code${postcodeRequired ? "" : " (optional)"}`} name="postcode"
          value={value.postcode} onChange={onChange} required={postcodeRequired}
          autoComplete={billing ? "billing postal-code" : "shipping postal-code"} />
      ) : null}
      {billing ? (
        <div className="sm:col-span-2">
          <CheckoutInput label="Phone" name="phone" value={value.phone ?? ""}
            onChange={onChange} required type="tel" autoComplete="billing tel" />
          {!value.phone?.trim() ? <p className="mt-2 text-xs normal-case tracking-normal text-bone" role="alert">Phone is required.</p> : null}
        </div>
      ) : null}
    </div>
  );
}

export function CheckoutForm() {
  const client = useMemo(() => new WooCheckoutClient(), []);
  const searchParams = useSearchParams();
  const [checkout, setCheckout] = useState<CheckoutSnapshot>();
  const [countries, setCountries] = useState<WooCountry[]>([]);
  const [billing, setBilling] = useState<CheckoutAddress>(blankAddress());
  const [shipping, setShipping] = useState<CheckoutAddress>(blankAddress());
  const [shippingSame, setShippingSame] = useState(true);
  const [error, setError] = useState<string>();
  const [phase, setPhase] = useState<CheckoutPhase>("idle");
  const [prepared, setPrepared] = useState<CheckoutPreparation>();
  const [recaptcha, setRecaptcha] = useState<TimedRecaptchaProof>();
  const [recaptchaRefreshKey, setRecaptchaRefreshKey] = useState(0);
  const [paymentMethod, setPaymentMethod] = useState<PayPalPaymentMethod>("PAYPAL_STANDARD_CARD");
  const [syncedCustomerFingerprint, setSyncedCustomerFingerprint] = useState<string>();
  const operationIdRef = useRef(0);
  const paymentExecutionActive = useRef(false);
  const pendingCustomerSyncRef = useRef<PendingCustomerSync | undefined>(undefined);
  const customerSyncDrainActiveRef = useRef(false);
  const failedCustomerFingerprintRef = useRef<string | undefined>(undefined);
  const scheduledCustomerFingerprintRef = useRef<string | undefined>(undefined);
  const latestCustomerFingerprintRef = useRef("");
  const preparationIntentRef = useRef(new LatestCheckoutIntent());
  const preparationAttemptKeyRef = useRef<string | undefined>(undefined);
  const autoSelectedRateRef = useRef<string | undefined>(undefined);
  const freshSessionStarted = useRef(false);
  const delivery = shippingSame ? { ...billing, email: "" } : shipping;
  const currentCustomerFingerprint = customerFingerprint(billing, delivery);
  latestCustomerFingerprintRef.current = currentCustomerFingerprint;

  const resetRecaptcha = useCallback(() => {
    setRecaptcha(undefined);
    setRecaptchaRefreshKey((current) => current + 1);
  }, []);
  const receiveRecaptchaProof = useCallback((proof?: RecaptchaProof) => {
    setRecaptcha(proof ? { proof, receivedAt: Date.now() } : undefined);
  }, []);

  const invalidatePaymentPreparation = useCallback(() => {
    preparationIntentRef.current.invalidate();
    preparationAttemptKeyRef.current = undefined;
    setPrepared(undefined);
  }, []);

  useEffect(() => {
    if (!recaptcha) return;
    const remaining = recaptcha.receivedAt + RECAPTCHA_PROOF_MAX_AGE_MS - Date.now();
    if (remaining <= 0) {
      resetRecaptcha();
      return;
    }
    const timer = window.setTimeout(resetRecaptcha, remaining);
    return () => window.clearTimeout(timer);
  }, [recaptcha, resetRecaptcha]);

  useEffect(() => {
    let active = true;
    const start = async () => {
      if (searchParams.get("fresh") === "1" && !freshSessionStarted.current) {
        freshSessionStarted.current = true;
        if (checkoutHrefForEnvironment() === "/checkout?fresh=1") {
          await client.startFreshSession();
        }
        window.history.replaceState(null, "", "/checkout");
      }
      return Promise.all([client.getCart(), client.getCountries()]);
    };
    start().then(([cart, countryList]) => {
      if (!active) return;
      setCheckout(cart);
      setCountries(countryList);
      const normalizedBilling = normalizeAddressRegion(cart.billingAddress, countryList);
      const normalizedShipping = normalizeAddressRegion(cart.shippingAddress, countryList);
      const hasStoredBilling = hasCheckoutAddressLocation(normalizedBilling)
        || Boolean(normalizedBilling.email || normalizedBilling.phone);
      const hasStoredShipping = hasCheckoutAddressLocation(normalizedShipping);
      if (hasStoredBilling) setBilling(normalizedBilling);
      if (hasStoredShipping) {
        setShipping(normalizedShipping);
        setShippingSame(sameDeliveryAddress(normalizedBilling, normalizedShipping));
      }
      if (hasStoredBilling && hasStoredShipping) {
        setSyncedCustomerFingerprint(customerFingerprint(normalizedBilling, normalizedShipping));
      } else {
        setSyncedCustomerFingerprint(undefined);
      }
    }).catch((cause) => active && setError(cartErrorMessage(cause)));
    return () => { active = false; };
  }, [client, searchParams]);

  const runOperation = useCallback(async <T,>(nextPhase: CheckoutPhase, operation: () => Promise<T>): Promise<T> => {
    const operationId = ++operationIdRef.current;
    setPhase(nextPhase);
    try {
      return await checkoutOperationQueue.run(operation);
    } finally {
      if (operationIdRef.current === operationId) setPhase("idle");
    }
  }, []);

  useEffect(() => {
    const refreshAfterCartChange = () => {
      invalidatePaymentPreparation();
      resetRecaptcha();
      void runOperation("refreshing_cart", () => client.getCart())
        .then(setCheckout)
        .catch((cause) => setError(cartErrorMessage(cause)));
    };
    window.addEventListener("lock-city-cart-changed", refreshAfterCartChange);
    return () => window.removeEventListener("lock-city-cart-changed", refreshAfterCartChange);
  }, [client, invalidatePaymentPreparation, resetRecaptcha, runOperation]);

  const drainCustomerSync = useCallback(async () => {
    if (customerSyncDrainActiveRef.current) return;
    customerSyncDrainActiveRef.current = true;
    try {
      while (pendingCustomerSyncRef.current) {
        const pending = pendingCustomerSyncRef.current;
        pendingCustomerSyncRef.current = undefined;
        resetRecaptcha();
        invalidatePaymentPreparation();
        setError(undefined);
        autoSelectedRateRef.current = undefined;
        try {
          const next = await runOperation("syncing_address", () => client.updateCustomer(pending.payload));
          if (latestCustomerFingerprintRef.current === pending.fingerprint) {
            failedCustomerFingerprintRef.current = undefined;
            setCheckout(next);
            setSyncedCustomerFingerprint(pending.fingerprint);
          }
        } catch (cause) {
          if (latestCustomerFingerprintRef.current === pending.fingerprint) {
            failedCustomerFingerprintRef.current = pending.fingerprint;
            setError(cartErrorMessage(cause));
          }
        }
      }
    } finally {
      customerSyncDrainActiveRef.current = false;
    }
  }, [client, invalidatePaymentPreparation, resetRecaptcha, runOperation]);

  const requestCustomerSync = useCallback((pending: PendingCustomerSync) => {
    pendingCustomerSyncRef.current = pending;
    void drainCustomerSync();
  }, [drainCustomerSync]);

  const mutate = useCallback(async (
    operation: () => Promise<CheckoutSnapshot>,
    onSuccess?: (next: CheckoutSnapshot) => void,
  ) => {
    resetRecaptcha();
    invalidatePaymentPreparation();
    setError(undefined);
    try {
      const next = await runOperation("selecting_shipping", operation);
      setCheckout(next);
      onSuccess?.(next);
    } catch (cause) {
      setError(cartErrorMessage(cause));
    }
  }, [invalidatePaymentPreparation, resetRecaptcha, runOperation]);

  const updateCoupon = useCallback(async (operation: () => Promise<CheckoutSnapshot>) => {
    setError(undefined);
    resetRecaptcha();
    invalidatePaymentPreparation();
    try {
      const next = await runOperation("refreshing_cart", operation);
      setCheckout(next);
      window.dispatchEvent(new CustomEvent("lock-city-cart-changed"));
    } catch (cause) {
      setError(cartErrorMessage(cause));
      throw cause;
    }
  }, [invalidatePaymentPreparation, resetRecaptcha, runOperation]);

  const changeBilling = (name: AddressKey, value: string) => {
    resetRecaptcha();
    invalidatePaymentPreparation();
    failedCustomerFingerprintRef.current = undefined;
    setBilling((current) => ({ ...current, [name]: value }));
  };
  const changeShipping = (name: AddressKey, value: string) => {
    resetRecaptcha();
    invalidatePaymentPreparation();
    failedCustomerFingerprintRef.current = undefined;
    setShipping((current) => ({ ...current, [name]: value }));
  };
  const phoneMissing = !billing.phone?.trim();

  const validateCurrentAddresses = () => {
    const delivery = shippingSame ? { ...billing, email: "" } : shipping;
    ensureKnownRegion(billing, countries, "billing");
    ensureKnownRegion(delivery, countries, "shipping");
    return buildCustomerPayload(billing, delivery);
  };

  const continueToSecurePayment = async () => {
    if (!prepared?.executionEnabled || paymentExecutionActive.current || phase !== "idle") return;
    paymentExecutionActive.current = true;
    setError(undefined);
    try {
      validateCurrentAddresses();
      if (prepared.expectedTotal !== checkout?.expectedTotal) {
        throw new Error("The checkout total changed. Please review it before continuing.");
      }
      const proof = requireFreshRecaptchaProof(recaptcha);
      resetRecaptcha();
      const redirect = await runOperation(
        "executing_payment",
        () => client.executePayPal(paymentMethod, getAttribution(), proof),
      );
      window.location.assign(redirect);
    }
    catch (cause) {
      setError(cartErrorMessage(cause));
      paymentExecutionActive.current = false;
    }
  };

  let addressesReady = false;
  try {
    ensureKnownRegion(billing, countries, "billing");
    ensureKnownRegion(delivery, countries, "shipping");
    buildCustomerPayload(billing, delivery);
    addressesReady = countries.length > 0;
  } catch {
    addressesReady = false;
  }
  const customerSynced = syncedCustomerFingerprint === currentCustomerFingerprint;
  const shippingDestinationMatches = checkout ? shippingRatesMatchAddress(checkout, delivery) : false;
  const shippingRatesVisible = addressesReady && customerSynced && Boolean(checkout)
    && (shippingDestinationMatches || (checkout!.hasCalculatedShipping && checkout!.shippingPackages.length === 0));
  const shippingReady = checkout ? shippingRatesVisible && selectedShippingIsReady(checkout) : false;
  const shippingUnavailable = shippingRatesVisible && checkout?.needsShipping === true
    && checkout.shippingPackages.length === 0;
  const customerSyncFailed = failedCustomerFingerprintRef.current === currentCustomerFingerprint;
  const busy = phase !== "idle";
  const preparationKey = checkout
    ? `${currentCustomerFingerprint}|${checkout.expectedTotal}|${checkout.selectedShippingRates.map((rate) => rate.rateId).join(",")}`
    : "";
  const paymentPreparationFailed = Boolean(error) && phase === "idle" && !prepared && shippingReady
    && preparationAttemptKeyRef.current === preparationKey;

  useEffect(() => {
    if (!checkout || !addressesReady || customerSynced || customerSyncFailed
        || scheduledCustomerFingerprintRef.current === currentCustomerFingerprint) return;
    const timer = window.setTimeout(() => {
      try {
        ensureKnownRegion(billing, countries, "billing");
        ensureKnownRegion(delivery, countries, "shipping");
        const payload = buildCustomerPayload(billing, delivery);
        scheduledCustomerFingerprintRef.current = currentCustomerFingerprint;
        autoSelectedRateRef.current = undefined;
        requestCustomerSync({ fingerprint: currentCustomerFingerprint, payload });
      } catch (cause) {
        setError(cartErrorMessage(cause));
      }
    }, 850);
    return () => window.clearTimeout(timer);
  }, [addressesReady, billing, checkout, countries, customerSyncFailed, customerSynced, currentCustomerFingerprint, delivery, requestCustomerSync]);

  useEffect(() => {
    if (!checkout || phase === "executing_payment" || !shippingRatesVisible) return;
    const packageWithoutSelection = checkout.shippingPackages.find(
      (pkg) => pkg.rates.length > 0 && !pkg.rates.some((rate) => rate.selected),
    );
    if (!packageWithoutSelection) return;
    const rate = preferredShippingRate(packageWithoutSelection.rates);
    const selectionKey = `${packageWithoutSelection.packageId}:${rate.rateId}`;
    if (autoSelectedRateRef.current === selectionKey) return;
    autoSelectedRateRef.current = selectionKey;
    void mutate(() => client.selectShippingRate(packageWithoutSelection.packageId, rate.rateId));
  }, [checkout, client, mutate, phase, shippingRatesVisible]);

  useEffect(() => {
    if (!checkout || prepared || !addressesReady || !customerSynced || !shippingReady
        || phase === "syncing_address" || phase === "selecting_shipping" || phase === "executing_payment") return;
    if (preparationAttemptKeyRef.current === preparationKey) return;
    preparationAttemptKeyRef.current = preparationKey;
    const intent = preparationIntentRef.current.next();
    setError(undefined);
    void runOperation("preparing_payment", () => client.preparePayPal(paymentMethod))
      .then((result) => {
        if (preparationIntentRef.current.isCurrent(intent)
            && preparationAttemptKeyRef.current === preparationKey) setPrepared(result);
      })
      .catch((cause) => {
        if (preparationIntentRef.current.isCurrent(intent)
            && preparationAttemptKeyRef.current === preparationKey) {
          setError(cartErrorMessage(cause));
        }
      });
  }, [addressesReady, checkout, client, customerSynced, paymentMethod, phase, preparationKey, prepared, runOperation, shippingReady]);

  if (!checkout && !error) return <p className="mt-16 text-xs uppercase tracking-[0.2em] text-steel">Loading checkout…</p>;
  if (!checkout) return <p className="mt-16 text-sm text-bone" role="alert">{error}</p>;
  if (checkout.items.length === 0) return (
    <div className="mt-12 border border-graphite bg-onyx p-6 sm:mt-16 sm:p-8">
      <p className="font-display text-3xl uppercase text-bone sm:text-4xl">Your bag is empty</p>
      <Link href="/shop" className="mt-5 inline-block border border-bone px-6 py-3 text-[10px] uppercase tracking-[0.24em] sm:mt-6">Shop products</Link>
    </div>
  );
  const hasPreorder = checkout.items.some((item) => isPreorderCartItem(item));

  return (
    <div className="mt-12 grid gap-10 lg:grid-cols-[minmax(0,1fr)_420px]">
      <form onSubmit={(event) => event.preventDefault()} className="space-y-10" data-testid="checkout-address-form">
        {searchParams.get("payment") === "cancelled" ? (
          <div role="status" data-testid="paypal-cancelled" className="border border-bone px-5 py-4 text-sm text-bone">
            PayPal was cancelled. The order is not marked as paid. You can review the checkout and try again later.
          </div>
        ) : null}
        {searchParams.get("payment") === "failed" ? (
          <div role="status" data-testid="card-declined-recovery" className="border border-bone px-5 py-4 text-sm text-bone">
            Your bag was restored. Review the current total and try another card.
          </div>
        ) : null}
        <section className="border border-graphite bg-onyx p-5 sm:p-8">
          <p className="mb-6 text-[10px] uppercase tracking-[0.28em] text-steel">Billing details</p>
          <AddressFields value={billing} onChange={changeBilling} countries={countries} billing />
        </section>
        <section className="border border-graphite bg-onyx p-5 sm:p-8">
          <div className="mb-6 flex flex-wrap items-center justify-between gap-4">
            <p className="text-[10px] uppercase tracking-[0.28em] text-steel">Shipping address</p>
            <label className="flex items-center gap-3 text-[10px] uppercase tracking-[0.16em] text-steel">
              <input type="checkbox" checked={shippingSame} onChange={(event) => {
                resetRecaptcha();
                invalidatePaymentPreparation();
                failedCustomerFingerprintRef.current = undefined;
                setShippingSame(event.target.checked);
              }} />
              Same as billing
            </label>
          </div>
          {!shippingSame ? <AddressFields value={shipping} onChange={changeShipping} countries={countries} billing={false} /> : (
            <p className="text-sm leading-7 text-steel">Your billing address will also be used for delivery.</p>
          )}
          <p className="mt-6 text-xs text-steel" role="status" data-testid="automatic-shipping-status">
            {!addressesReady
              ? "Enter shipping address to calculate delivery."
              : phase === "syncing_address"
                ? "Calculating shipping…"
                : customerSyncFailed
                  ? "We couldn't update delivery. Your cart and address are still here."
                : shippingRatesVisible
                  ? shippingUnavailable
                    ? "Shipping is unavailable for this destination."
                    : "Address saved. Shipping is up to date."
                  : "Waiting to update your address…"}
          </p>
          {error ? <p role="alert" className="mt-4 border border-graphite px-5 py-4 text-sm text-bone">{error}</p> : null}
          {customerSyncFailed ? (
            <button type="button" onClick={() => {
              failedCustomerFingerprintRef.current = undefined;
              scheduledCustomerFingerprintRef.current = undefined;
              setError(undefined);
            }} className="mt-4 border border-bone px-4 py-3 text-[10px] uppercase tracking-[0.18em] text-bone">
              Try shipping again
            </button>
          ) : null}
        </section>

        {!shippingRatesVisible ? (
          <section className="border border-graphite bg-onyx p-5 sm:p-8" data-testid="shipping-rates-suspended">
            <p className="mb-3 text-[10px] uppercase tracking-[0.28em] text-steel">Shipping method</p>
            <p className="text-sm text-bone" role="status">
              {customerSyncFailed ? "Delivery could not be calculated. Try again above." : "Enter shipping address to calculate delivery."}
            </p>
          </section>
        ) : shippingUnavailable ? (
          <section className="border border-graphite bg-onyx p-5 sm:p-8" data-testid="shipping-unavailable">
            <p className="mb-3 text-[10px] uppercase tracking-[0.28em] text-steel">Shipping method</p>
            <p className="text-sm text-bone" role="status">We do not currently have a delivery option for this address.</p>
          </section>
        ) : checkout.shippingPackages.map((pkg) => (
          <section key={pkg.packageId} className="border border-graphite bg-onyx p-5 sm:p-8" data-testid={`shipping-package-${pkg.packageId}`}>
            <p className="mb-5 text-[10px] uppercase tracking-[0.28em] text-steel">Shipping method</p>
            {pkg.rates.length === 0 ? <p className="text-sm text-bone">Shipping is currently unavailable for this destination.</p> : (
              <div className="space-y-3">
                {pkg.rates.length === 1 ? pkg.rates.map((rate) => (
                  <div key={rate.rateId} data-testid="single-shipping-rate"
                    className="flex items-start justify-between gap-4 border border-bone p-4 text-sm text-bone">
                    <span>
                      <span className="block">{rate.name}</span>
                      {rate.deliveryTime ? <span className="mt-1 block text-xs text-steel">{rate.deliveryTime}</span> : null}
                      <span className="mt-1 block text-[10px] uppercase tracking-[0.14em] text-steel">
                        {rate.selected ? "Selected automatically" : "Selecting automatically…"}
                      </span>
                    </span>
                    <span>{formatPrice(rate.price + rate.taxes, rate.currency)}</span>
                  </div>
                )) : pkg.rates.map((rate) => (
                  <label key={rate.rateId} className="flex cursor-pointer items-start justify-between gap-4 border border-graphite p-4 text-sm text-bone has-[:checked]:border-bone">
                    <span className="flex gap-3">
                      <input type="radio" name={`shipping-${pkg.packageId}`} checked={rate.selected} disabled={busy}
                        onChange={() => void mutate(() => client.selectShippingRate(pkg.packageId, rate.rateId))} />
                      <span>
                        <span className="block">{rate.name}</span>
                        {rate.deliveryTime ? <span className="mt-1 block text-xs text-steel">{rate.deliveryTime}</span> : null}
                      </span>
                    </span>
                    <span>{formatPrice(rate.price + rate.taxes, rate.currency)}</span>
                  </label>
                ))}
              </div>
            )}
          </section>
        ))}
      </form>

      <aside className="h-fit border border-graphite bg-onyx p-5 lg:sticky lg:top-28 sm:p-8" aria-label="Order summary">
        <p className="text-[10px] uppercase tracking-[0.28em] text-steel">Order summary</p>
        {hasPreorder ? (
          <div data-testid="preorder-checkout-notice" className="mt-5 border border-graphite p-4 text-xs leading-5 text-steel">
            <p className="font-bold uppercase tracking-[0.2em] text-bone">Pre-order — AW26</p>
            <p className="mt-2">Payment is collected in full when the order is placed.</p>
            <p>Shipping timing will be communicated once production timing is confirmed.</p>
            <p>Promotional codes do not apply to pre-order items.</p>
          </div>
        ) : null}
        <ul className="mt-5 divide-y divide-graphite">
          {checkout.items.map((item) => (
            <li key={item.key} className="flex items-start justify-between gap-5 py-4">
              <div>
                <p className="text-sm uppercase text-bone">{item.name} × {item.qty}</p>
                {item.attributes.length ? <p className="mt-1 text-[10px] uppercase tracking-[0.15em] text-steel">
                  {item.attributes.map((attribute) => `${attribute.name}: ${attribute.value}`).join(" · ")}
                </p> : null}
              </div>
              <span className="text-right text-sm text-bone">
                {isPreorderCartItem(item) ? (
                  <span className="mb-1 block text-[9px] uppercase tracking-[0.14em] text-steel" data-testid={`checkout-access-price-${item.key}`}>
                    Access Price
                  </span>
                ) : null}
                {formatPrice(item.total, item.currency)}
              </span>
            </li>
          ))}
        </ul>
        <div className="mt-5">
          <PromoCodeForm inputId="checkout-promo-code-input" couponCodes={checkout.couponCodes} disabled={busy}
            couponsAllowed={!hasPreorder}
            onApply={(code) => updateCoupon(() => client.applyCoupon(code))}
            onRemove={(code) => updateCoupon(() => client.removeCoupon(code))} />
        </div>
        <dl className="mt-5 space-y-3 border-t border-graphite pt-5 text-xs uppercase tracking-[0.14em]">
          <div className="flex justify-between"><dt className="text-steel">Subtotal</dt><dd>{formatPrice(checkout.subtotal, checkout.currency)}</dd></div>
          {checkout.discount > 0 ? (
            <div className="flex justify-between" data-testid="checkout-discount"><dt className="text-steel">Discounts</dt><dd>−{formatPrice(checkout.discount, checkout.currency)}</dd></div>
          ) : null}
          <div className="flex justify-between"><dt className="text-steel">Shipping</dt><dd>{shippingRatesVisible ? formatPrice(checkout.shipping, checkout.currency) : "—"}</dd></div>
          <div className="flex justify-between"><dt className="text-steel">Taxes</dt><dd>{shippingRatesVisible ? formatPrice(checkout.totalTax, checkout.currency) : "—"}</dd></div>
          <div className="flex justify-between border-t border-graphite pt-4 text-sm"><dt>Total</dt><dd data-testid="checkout-total">{shippingRatesVisible ? formatPrice(checkout.total, checkout.currency) : "—"}</dd></div>
          <div className="flex justify-between text-[10px]"><dt className="text-steel">Currency</dt><dd data-testid="checkout-currency">{checkout.currency}</dd></div>
        </dl>
        <section className="mt-7" aria-labelledby="payment-method-label">
          <p id="payment-method-label" className="text-[10px] uppercase tracking-[0.28em] text-steel">Payment method</p>
          <div className="mt-3 grid gap-3">
            <button type="button" onClick={() => {
              resetRecaptcha();
              invalidatePaymentPreparation();
              setPaymentMethod("PAYPAL_STANDARD_CARD");
            }} className={`flex flex-wrap items-center justify-between gap-3 border p-4 text-xs uppercase tracking-[0.16em] text-bone ${paymentMethod === "PAYPAL_STANDARD_CARD" ? "border-bone" : "border-graphite"}`}
              data-testid="default-card-payment-method" aria-pressed={paymentMethod === "PAYPAL_STANDARD_CARD"}>
              <span>Credit or Debit Card</span>
              <span className="flex items-center gap-2" aria-label="Accepted cards">
                <VisaMark />
                <MastercardMark />
              </span>
            </button>
            <button type="button" onClick={() => {
              resetRecaptcha();
              invalidatePaymentPreparation();
              setPaymentMethod("PAYPAL_WALLET");
            }} className={`flex items-center justify-between gap-3 border p-4 text-xs uppercase tracking-[0.16em] text-bone ${paymentMethod === "PAYPAL_WALLET" ? "border-bone" : "border-graphite"}`}
              data-testid="paypal-wallet-payment-method" aria-pressed={paymentMethod === "PAYPAL_WALLET"}>
              <span>PayPal Wallet</span>
              <span className="normal-case tracking-normal">PayPal</span>
            </button>
          </div>
          <p className="mt-3 text-xs text-steel">Secure payment</p>
          {prepared?.executionEnabled ? (
            <div className="mt-4" data-testid="standard-card-security-verification">
              <CheckoutRecaptcha
                version="v3"
                refreshKey={recaptchaRefreshKey}
                onProof={receiveRecaptchaProof}
              />
            </div>
          ) : null}
        </section>
        <button type="button"
          disabled={busy || phoneMissing || !addressesReady || !customerSynced || !shippingReady || !prepared?.executionEnabled || !recaptcha}
          onClick={() => void continueToSecurePayment()}
          data-testid="continue-to-secure-payment"
          className="mt-7 w-full border border-bone bg-bone px-5 py-4 text-[10px] font-bold uppercase tracking-[0.18em] text-bg transition-colors hover:bg-transparent hover:text-bone disabled:cursor-not-allowed disabled:border-graphite disabled:bg-transparent disabled:text-steel sm:px-6 sm:tracking-[0.24em]">
          {busy ? "Checking checkout…" : "Continue to secure payment"}
        </button>
        {!busy && addressesReady && customerSynced && !shippingReady && !shippingUnavailable ? (
          <p className="mt-3 text-xs text-steel" role="status" data-testid="shipping-selection-status">
            Selecting the best shipping option automatically…
          </p>
        ) : null}
        {phase === "preparing_payment" ? (
          <p className="mt-3 text-xs text-steel" role="status" data-testid="payment-preparation-status">
            Preparing secure payment…
          </p>
        ) : null}
        {paymentPreparationFailed ? (
          <button type="button" onClick={() => {
            preparationAttemptKeyRef.current = undefined;
            setError(undefined);
          }} className="mt-3 border border-bone px-4 py-3 text-[10px] uppercase tracking-[0.18em] text-bone">
            Try payment setup again
          </button>
        ) : null}
        {!busy && prepared?.executionEnabled && !recaptcha ? (
          <p className="mt-3 text-xs text-steel" role="status" data-testid="security-verification-status">
            Completing the security check…
          </p>
        ) : null}
        {!customerSynced && addressesReady ? (
          <p className="mt-3 text-xs text-steel" role="status">Shipping is updating automatically.</p>
        ) : null}
        {prepared && !prepared.executionEnabled ? (
          <p data-testid="checkout-execution-closed" className="mt-3 text-xs text-steel" role="status">
            Checkout is temporarily unavailable. No order or payment has been created.
          </p>
        ) : null}
        <p className="mt-6 text-[10px] leading-5 tracking-[0.08em] text-steel">
          By placing your order, you agree to our <Link className="text-bone underline underline-offset-4" href="/terms">Terms &amp; Conditions</Link> and acknowledge our <Link className="text-bone underline underline-offset-4" href="/privacy">Privacy Policy</Link>.
        </p>
        <nav aria-label="Checkout policies" className="mt-3 flex flex-wrap gap-x-4 gap-y-2 text-[10px] uppercase tracking-[0.14em] text-steel">
          <Link className="hover:text-bone" href="/shipping">Shipping Policy</Link>
          <Link className="hover:text-bone" href="/returns">Returns &amp; Refunds</Link>
        </nav>
      </aside>
    </div>
  );
}
