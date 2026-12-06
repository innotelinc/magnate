"use client";

import { useState } from "react";
import Link from "next/link";
import { CheckIcon, SparklesIcon } from "./icons";

export interface PublicPlan {
  id: number;
  name: string;
  slug: string;
  description: string | null;
  priceMonthlyCents: number;
  priceYearlyCents: number;
  features: string[];
  highlighted: boolean;
  // Carried by `planPublic()`. The catalogue grid reads these to quote a plan
  // in the unit it is sold in (`$3 per session`) instead of its zero monthly
  // figure, and to label an add-on that belongs to another product's funnel.
  service?: string;
  billingUnit?: string;
  pricePerUnitCents?: number;
  perUnit?: boolean;
  addon?: boolean;
  active?: boolean;
  /** The voice agents the plan includes (0 = offered as the add-on). */
  agentsIncluded?: number;
  /** What each additional agent costs per month, in cents. */
  agentAddonCents?: number;
  /** Whether the plan's agents may run under time conditions. */
  timeConditions?: boolean;
}

export default function PricingSection({
  plans,
  refCode: refCodeProp,
}: {
  plans: PublicPlan[];
  refCode?: string | null;
}) {
  const [yearly, setYearly] = useState(true);
  const refQuery = refCodeProp
    ? `&ref=${encodeURIComponent(refCodeProp)}`
    : "";

  return (
    <section id="pricing" className="relative scroll-mt-20 py-24">
      <div className="mx-auto max-w-6xl px-4 sm:px-6">
        <div className="mx-auto max-w-2xl text-center">
          <span className="inline-flex items-center gap-1.5 rounded-full border border-zinc-950/10 bg-black/[0.04] px-3 py-1 text-xs font-medium text-brand-600 dark:border-white/10 dark:bg-white/[0.04] dark:text-brand-300">
            <SparklesIcon className="h-3.5 w-3.5" />
            Simple pricing
          </span>
          <h2 className="mt-5 text-4xl font-bold tracking-tight sm:text-5xl">
            One subscription.{" "}
            <span className="text-gradient">Everything on demand.</span>
          </h2>
          <p className="mt-4 text-lg text-zinc-600 dark:text-zinc-400">
            Every service prices itself. Pick the one you want, pay securely
            with Stripe, and cancel anytime.
          </p>
        </div>

        {/* Toggle — only meaningful when the platform itself has plans. */}
        {plans.length > 0 && (
        <div className="mt-10 flex items-center justify-center gap-4">
          <span
            className={`text-sm font-medium transition-colors ${
              yearly
                ? "text-zinc-600 dark:text-zinc-500"
                : "text-zinc-950 dark:text-white"
            }`}
          >
            Monthly
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={yearly}
            aria-label="Toggle yearly billing"
            onClick={() => setYearly((v) => !v)}
            className="relative h-8 w-14 rounded-full border border-zinc-950/15 bg-black/[0.06] transition-colors hover:border-zinc-950/30 dark:border-white/10 dark:bg-white/[0.06] dark:hover:border-white/20"
          >
            <span
              className={`absolute top-1 h-6 w-6 rounded-full bg-brand-500 shadow transition-all duration-300 ${
                yearly ? "left-7" : "left-1"
              }`}
            />
          </button>
          <span
            className={`text-sm font-medium transition-colors ${
              yearly
                ? "text-zinc-950 dark:text-white"
                : "text-zinc-600 dark:text-zinc-500"
            }`}
          >
            Yearly
          </span>
          {yearly && (
            <span className="hidden rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-semibold text-emerald-600 ring-1 ring-emerald-500/30 sm:block dark:bg-emerald-400/10 dark:text-emerald-300 dark:ring-emerald-400/30">
              2 months free
            </span>
          )}
        </div>
        )}

        {/* Cards */}
        <div className="mt-12 grid gap-6 md:grid-cols-2 lg:grid-cols-3">
          {plans.length === 0 && (
            <div className="glass rounded-3xl p-8 text-center md:col-span-2 lg:col-span-3">
              <h3 className="text-xl font-semibold">
                No shared catalog — every service prices itself
              </h3>
              <p className="mx-auto mt-2 max-w-xl text-sm text-zinc-600 dark:text-zinc-400">
                Magnate bills each Innotel service on that service&apos;s own
                subscribe page, so you never pay for a bundle you don&apos;t
                use. Pick a service, see exactly what it costs, and check out
                with the one account you already have.
              </p>
              <Link
                href="https://subscribe.innotel.us"
                className="mt-6 inline-flex rounded-full bg-brand-600 px-6 py-3 text-sm font-semibold text-white shadow-lg shadow-brand-600/30 transition-all hover:brightness-110"
              >
                Browse every service
              </Link>
            </div>
          )}
          {plans.map((plan, i) => {
            const priceCents = yearly
              ? plan.priceYearlyCents
              : plan.priceMonthlyCents;
            const price = priceCents / 100;
            return (
              <div
                key={plan.id}
                style={{ animationDelay: `${i * 90}ms` }}
                className={`animate-fade-up relative flex flex-col rounded-3xl p-7 transition-all duration-300 ${
                  plan.highlighted
                    ? "bg-brand-600/[0.08] md:-translate-y-2 md:hover:-translate-y-4"
                    : "glass hover:-translate-y-2 hover:border-zinc-950/25 dark:hover:border-white/20"
                }`}
              >
                {plan.highlighted && (
                  <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-brand-600 px-3 py-1 text-xs font-bold uppercase tracking-wide text-white shadow-lg shadow-brand-600/40">
                    Most popular
                  </span>
                )}

                <h3 className="text-xl font-semibold">{plan.name}</h3>
                {plan.description && (
                  <p className="mt-1.5 text-sm text-zinc-600 dark:text-zinc-400">
                    {plan.description}
                  </p>
                )}

                {!!plan.agentsIncluded && (
                  <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">
                    {plan.agentsIncluded === 1
                      ? "1 AI voice agent included"
                      : `${plan.agentsIncluded} AI voice agents included`}
                    <span className="font-normal text-zinc-600 dark:text-zinc-400">
                      {" "}·{" "}
                      {plan.agentAddonCents
                        ? `extra agents $${(plan.agentAddonCents / 100).toFixed(0)}/mo each`
                        : "extra agents free"}
                    </span>
                  </p>
                )}
                {plan.addon && (
                  <p className="mt-2 text-sm font-medium text-emerald-700 dark:text-emerald-300">
                    Per agent — more agents handle more calls at once
                  </p>
                )}
                {!!plan.timeConditions && (
                  <p className="mt-1 text-xs text-zinc-600 dark:text-zinc-400">
                    Time conditions included — the agent answers inside the
                    hours you set.
                  </p>
                )}

                <div className="mt-6 flex items-baseline gap-1.5">
                  <span className="text-5xl font-bold tracking-tight">
                    ${price % 1 === 0 ? price.toFixed(0) : price.toFixed(2)}
                  </span>
                  <span className="text-sm text-zinc-600 dark:text-zinc-500">
                    / {yearly ? "year" : "month"}
                  </span>
                </div>
                {yearly && (
                  <p className="mt-1 text-xs text-emerald-600 dark:text-emerald-300">
                    Save {Math.round((1 - plan.priceYearlyCents / (plan.priceMonthlyCents * 12)) * 100)}% vs monthly
                  </p>
                )}

                <ul className="mt-7 flex-1 space-y-3">
                  {plan.features.map((feature) => (
                    <li key={feature} className="flex items-start gap-2.5 text-sm text-zinc-800 dark:text-zinc-300">
                      <span className="mt-0.5 flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-600 dark:bg-emerald-400/15 dark:text-emerald-300">
                        <CheckIcon className="h-3 w-3" />
                      </span>
                      {feature}
                    </li>
                  ))}
                </ul>

                <Link
                  href={`/signup?plan=${plan.slug}&interval=${yearly ? "year" : "month"}${refQuery}`}
                  className={`mt-8 rounded-xl py-3 text-center text-sm font-semibold transition-all duration-300 ${
                    plan.highlighted
                      ? "bg-brand-600 text-white shadow-lg shadow-brand-600/30 hover:shadow-brand-600/50 hover:brightness-110"
                      : "border border-zinc-950/15 bg-black/[0.04] text-zinc-950 hover:border-zinc-950/30 hover:bg-black/[0.06] dark:border-white/15 dark:bg-white/[0.04] dark:text-white dark:hover:border-white/30 dark:hover:bg-white/[0.08]"
                  }`}
                >
                  Choose {plan.name}
                </Link>
              </div>
            );
          })}
        </div>

        <p className="mt-8 text-center text-sm text-zinc-600 dark:text-zinc-500">
          <span className="inline-flex items-center gap-1.5">
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" className="h-4 w-4">
              <rect x="2" y="5" width="20" height="14" rx="2.5" />
              <path d="M2 10h20" />
            </svg>
            Secure checkout powered by Stripe. Your credentials are generated
            and shown once after payment.
          </span>
        </p>
      </div>
    </section>
  );
}
