"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import {
  clearMetaCookies,
  readMarketingConsent,
  writeMarketingConsent,
  type MarketingConsent as ConsentChoice,
} from "@/lib/marketing-consent";

type MetaPixelFunction = ((...args: unknown[]) => void) & {
  callMethod?: (...args: unknown[]) => void;
  queue?: unknown[][];
  loaded?: boolean;
  version?: string;
  push?: MetaPixelFunction;
};

declare global {
  interface Window {
    fbq?: MetaPixelFunction;
    _fbq?: MetaPixelFunction;
    __lcMetaInitialized?: boolean;
    dataLayer?: Array<Record<string, unknown> | unknown[]>;
  }
}

function updateGoogleConsent(granted: boolean) {
  window.dataLayer = window.dataLayer || [];
  window.dataLayer.push([
    "consent",
    "update",
    {
      ad_storage: granted ? "granted" : "denied",
      ad_user_data: granted ? "granted" : "denied",
      ad_personalization: granted ? "granted" : "denied",
      analytics_storage: granted ? "granted" : "denied",
    },
  ]);
}

function initializeMetaPixel(pixelId: string) {
  if (!pixelId || window.__lcMetaInitialized) return;

  if (!window.fbq) {
    const fbq: MetaPixelFunction = function (...args: unknown[]) {
      if (fbq.callMethod) fbq.callMethod(...args);
      else (fbq.queue = fbq.queue || []).push(args);
    };
    fbq.push = fbq;
    fbq.loaded = true;
    fbq.version = "2.0";
    fbq.queue = [];
    window.fbq = fbq;
    window._fbq = fbq;
  }

  window.fbq("consent", "grant");
  window.fbq("init", pixelId);
  window.fbq("track", "PageView");
  window.__lcMetaInitialized = true;

  if (!document.querySelector('script[data-lock-city-meta-pixel="true"]')) {
    const script = document.createElement("script");
    script.async = true;
    script.src = "https://connect.facebook.net/en_US/fbevents.js";
    script.dataset.lockCityMetaPixel = "true";
    document.head.appendChild(script);
  }
}

export function MarketingConsent({ metaPixelId }: { metaPixelId?: string }) {
  const [choice, setChoice] = useState<ConsentChoice>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const stored = readMarketingConsent();
    setChoice(stored);
    setReady(true);

    if (stored === "marketing") {
      updateGoogleConsent(true);
      if (metaPixelId) initializeMetaPixel(metaPixelId);
    } else {
      updateGoogleConsent(false);
    }
  }, [metaPixelId]);

  function choose(nextChoice: Exclude<ConsentChoice, null>) {
    writeMarketingConsent(nextChoice);
    setChoice(nextChoice);
    setSettingsOpen(false);

    const granted = nextChoice === "marketing";
    updateGoogleConsent(granted);
    if (granted && metaPixelId) {
      initializeMetaPixel(metaPixelId);
    } else {
      window.fbq?.("consent", "revoke");
      clearMetaCookies();
    }
  }

  if (!ready) return null;

  const showDialog = choice === null || settingsOpen;

  return (
    <>
      {showDialog ? (
        <section
          aria-label="Cookie preferences"
          className="fixed inset-x-3 bottom-3 z-[200] border border-white/20 bg-[#0a0a0a] p-5 text-bone shadow-2xl sm:left-auto sm:max-w-xl"
        >
          <p className="font-display text-2xl uppercase tracking-wide">Your privacy, your choice</p>
          <p className="mt-2 max-w-lg font-mono text-xs leading-5 text-bone/70">
            We use necessary cookies to run the store. With your permission, Meta marketing cookies help us measure ads and improve campaigns.
          </p>
          <p className="mt-2 font-mono text-[10px] uppercase tracking-[0.16em] text-bone/50">
            You can change this choice at any time. <Link className="underline" href="/privacy">Privacy policy</Link>
          </p>
          <div className="mt-5 flex flex-col gap-2 sm:flex-row sm:justify-end">
            <button
              type="button"
              onClick={() => choose("necessary")}
              className="border border-white/30 px-5 py-3 font-mono text-xs uppercase tracking-[0.18em] text-white hover:border-white"
            >
              Only necessary
            </button>
            <button
              type="button"
              onClick={() => choose("marketing")}
              className="border border-white bg-white px-5 py-3 font-mono text-xs uppercase tracking-[0.18em] text-black hover:bg-bone"
            >
              Accept cookies
            </button>
          </div>
        </section>
      ) : (
        <button
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="fixed bottom-3 left-3 z-[190] border border-white/20 bg-[#0a0a0a] px-3 py-2 font-mono text-[9px] uppercase tracking-[0.15em] text-bone/70 hover:text-white"
        >
          Cookie settings
        </button>
      )}
    </>
  );
}
