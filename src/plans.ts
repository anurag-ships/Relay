/* Plans on a hosted Relay. Self-hosted copies and the operator's own account have no limits.
   Prices are shown on /pricing; payment happens at RELAY_CHECKOUT_URL (a payment link) when set. */

export type Plan = "free" | "pro";

export const PRICING = {
  pro: { monthly: 29, yearly: 290 },
  founding: { monthly: 19, seats: 20 },
} as const;

/** What a free account can't do. Everything else is the same on both plans. */
export const FREE_LIMITS = {
  /** Forms with lead tracking (status, notes, follow-ups). */
  leadForms: 1,
} as const;

/** One line for each paid feature, used in refusals and on the pricing page. */
export const PRO_FEATURES = {
  leadForms: "lead tracking on more than one form",
  alerts: "email alerts for new leads",
  addLead: "adding leads from DMs, calls and referrals",
  badge: "forms without the \"Made with Relay\" badge",
} as const;
