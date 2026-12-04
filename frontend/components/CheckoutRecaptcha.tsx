"use client";

import { useEffect, useState } from "react";
import type { RecaptchaProof } from "@/lib/checkout-core";

type Config = { frame_url: string; origin: string };

export function CheckoutRecaptcha({
  version,
  refreshKey,
  onProof,
}: {
  version: "v2" | "v3";
  refreshKey: number;
  onProof: (proof?: RecaptchaProof) => void;
}) {
  const [config, setConfig] = useState<Config>();
  const [error, setError] = useState<string>();

  useEffect(() => {
    let active = true;
    fetch("/checkout/captcha-config", { cache: "no-store", credentials: "same-origin" })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        return response.json() as Promise<Config>;
      })
      .then((value) => { if (active) setConfig(value); })
      .catch(() => { if (active) setError("Human verification is temporarily unavailable."); });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    onProof(undefined);
    if (!config) return;
    const receive = (event: MessageEvent) => {
      if (event.origin !== config.origin || !event.data || typeof event.data !== "object") return;
      const data = event.data as Record<string, unknown>;
      if (data.type === "lock-city-recaptcha-error") {
        setError("Human verification could not be completed.");
        return;
      }
      if (data.type !== "lock-city-recaptcha" || data.version !== version || typeof data.token !== "string") return;
      const token = data.token.trim();
      if (token.length < 20 || token.length > 4096 || /[\u0000-\u001f\u007f]/.test(token)) return;
      setError(undefined);
      onProof({ token, version });
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [config, onProof, refreshKey, version]);

  if (error) return <p role="alert" className="text-xs text-bone">{error}</p>;
  if (!config) return <p className="text-xs text-steel">Preparing human verification…</p>;
  const frame = new URL(config.frame_url);
  frame.searchParams.set("version", version);
  frame.searchParams.set("refresh", String(refreshKey));
  return (
    <iframe
      key={`${version}-${refreshKey}`}
      src={frame.toString()}
      title="Human verification"
      sandbox="allow-scripts allow-same-origin"
      className={version === "v2" ? "h-[96px] w-full border-0" : "h-[72px] w-full border-0"}
    />
  );
}

