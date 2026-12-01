"use client";

import Link from "next/link";
import { FormEvent, useRef, useState } from "react";

const SUCCESS = "Thank you for applying to the Lock City Affiliate Program. Your application has been received and will be reviewed by our team.";

type State = "idle" | "loading" | "success" | "error";

export function AffiliateApplicationForm() {
  const [state, setState] = useState<State>("idle");
  const [message, setMessage] = useState("");
  const key = useRef(crypto.randomUUID().replaceAll("-", ""));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    if (!data.get("instagram_url") && !data.get("tiktok_url") && !data.get("website_url")) {
      setState("error"); setMessage("Add at least one Instagram, TikTok or website URL."); return;
    }
    setState("loading"); setMessage("");
    const value = (name: string) => String(data.get(name) ?? "").trim();
    const payload = {
      full_name: value("full_name"), email: value("email"), country: value("country").toUpperCase(),
      instagram_url: value("instagram_url") || null, tiktok_url: value("tiktok_url") || null,
      website_url: value("website_url") || null,
      audience_size: value("audience_size") ? Number(value("audience_size")) : null,
      about: value("about") || null, motivation: value("motivation"),
      privacy_accepted: data.get("privacy_accepted") === "on", privacy_version: "2026-12-01",
      company: value("company"),
    };
    try {
      const response = await fetch("/affiliates/apply", {
        method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": key.current },
        body: JSON.stringify(payload), credentials: "same-origin",
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (body.error === "application_already_exists") throw new Error("An application already exists for this email.");
        if (response.status === 429) throw new Error("Too many attempts. Please try again later.");
        throw new Error("We could not submit your application. Please review the form and try again.");
      }
      setState("success"); setMessage(SUCCESS); form.reset();
    } catch (error) {
      setState("error"); setMessage(error instanceof Error ? error.message : "Application unavailable.");
    }
  }

  const field = "mt-2 w-full rounded-none border border-graphite bg-onyx px-4 py-3 text-sm text-bone outline-none transition-colors placeholder:text-steel/60 focus:border-bone";
  return (
    <form onSubmit={submit} className="grid gap-8" aria-busy={state === "loading"}>
      <div className="grid gap-6 sm:grid-cols-2">
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Full name *<input className={field} name="full_name" autoComplete="name" required minLength={2} maxLength={160} /></label>
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Email *<input className={field} name="email" type="email" autoComplete="email" required maxLength={254} /></label>
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Country code *<input className={field} name="country" autoComplete="country" required pattern="[A-Za-z]{2}" maxLength={2} placeholder="US" aria-describedby="country-help" /><span id="country-help" className="mt-2 block normal-case tracking-normal text-steel/70">Two-letter country code, for example US, GB or CH.</span></label>
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Audience size <span className="normal-case tracking-normal">(optional)</span><input className={field} name="audience_size" type="number" min={0} max={2000000000} inputMode="numeric" /></label>
      </div>
      <fieldset className="grid gap-6 border border-graphite p-4 sm:grid-cols-3 sm:p-6"><legend className="px-2 text-[10px] uppercase tracking-[0.2em] text-steel">Promotion channels — one required</legend>
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Instagram URL<input className={field} name="instagram_url" type="url" placeholder="https://instagram.com/..." maxLength={500} /></label>
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">TikTok URL<input className={field} name="tiktok_url" type="url" placeholder="https://tiktok.com/@..." maxLength={500} /></label>
        <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Website URL<input className={field} name="website_url" type="url" placeholder="https://..." maxLength={500} /></label>
      </fieldset>
      <label className="text-[10px] uppercase tracking-[0.2em] text-steel">About you<textarea className={`${field} min-h-28 resize-y`} name="about" maxLength={2000} /></label>
      <label className="text-[10px] uppercase tracking-[0.2em] text-steel">Why do you want to work with Lock City? *<textarea className={`${field} min-h-40 resize-y`} name="motivation" required minLength={20} maxLength={3000} /></label>
      <label className="hidden" aria-hidden="true">Company<input name="company" tabIndex={-1} autoComplete="off" /></label>
      <label className="flex items-start gap-3 text-xs leading-6 text-steel"><input className="mt-1 h-4 w-4 accent-white" name="privacy_accepted" type="checkbox" required /><span>I agree that Lock City may process my application information for affiliate-program review as described in the <Link className="text-bone underline underline-offset-4" href="/privacy">Privacy Policy</Link>. *</span></label>
      <button className="border border-bone bg-bone px-6 py-4 text-xs font-bold uppercase tracking-[0.24em] text-bg transition-colors hover:bg-transparent hover:text-bone disabled:cursor-wait disabled:opacity-50" disabled={state === "loading"} type="submit">{state === "loading" ? "Submitting…" : "Submit application"}</button>
      <p className={state === "error" ? "text-sm text-red-300" : "text-sm leading-7 text-bone"} role="status" aria-live="polite">{message}</p>
    </form>
  );
}
