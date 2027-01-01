// Freemium plans and entitlements for Finux Build.
// The owner (Jacob) is exempt from every plan limit. Everyone else is on
// "free" unless an active paid subscription row says otherwise.

export type PlanId = "free" | "light" | "pro" | "owner";
export type PaidPlanId = "light" | "pro";
export type ProviderId = "openai" | "anthropic" | "xai" | "gemini" | "meta" | "groq" | "deepseek" | "github" | "mistral";

export interface Plan {
  id: PlanId;
  label: string;
  /** Monthly price in US cents; 0 for free. Used by the plan picker and payment checks. */
  priceCents: number;
  /** Owner-paid model budget per calendar month, in US cents. 0 = BYO keys only. */
  sponsoredCentsPerMonth: number;
  /** How many providers one question may fan out to. */
  maxProvidersPerAsk: number;
  crossReview: boolean;
  /** Team rooms this user may create (joining an invited room is always allowed). */
  maxOwnedTeamRooms: number;
  githubRead: boolean;
  githubWrite: boolean;
  /** May request deployments; production deploys still need owner approval. */
  deployments: boolean;
  asksPerHour: number;
  /** Days of history kept for export/search; null = unlimited. */
  historyDays: number | null;
  /** May make images with their own Gemini, GPT or Grok key. */
  images: boolean;
  /** May choose the AIs (one on its own, side by side, chains, Runner). Without it, Frozen AI picks (Jacob, Dec 25). */
  pickModels: boolean;
}

// Base prices follow a UBI formula (Jacob, Dec 20). Each uses a fixed
// share of a reference monthly universal basic income. Change the UBI amount
// or a share here, then remake the matching Stripe Payment Link at the new price.
export const UBI_MONTHLY_CENTS = 100_000; // $1,000 a month
export const UBI_SHARE: Record<PaidPlanId, number> = { light: 0.005, pro: 0.013 };
export function ubiPriceCents(plan: PaidPlanId, ubiCents = UBI_MONTHLY_CENTS): number {
  return Math.round(ubiCents * UBI_SHARE[plan]);
}

export const PLANS: Record<PlanId, Plan> = {
  free: {
    id: "free",
    label: "Free",
    priceCents: 0,
    sponsoredCentsPerMonth: 0,
    maxProvidersPerAsk: 2,
    crossReview: false,
    maxOwnedTeamRooms: 0,
    githubRead: true,
    githubWrite: false,
    deployments: false,
    asksPerHour: 30,
    historyDays: 30,
    images: false,
    pickModels: false,
  },
  // Light (Jacob, Dec 20): a cheaper step up from Free. Still bring-your-own-key.
  light: {
    id: "light",
    label: "Light",
    priceCents: ubiPriceCents("light"), // $5.00: 0.5% of the UBI
    // Included usage on the owner's keys: half the price, so each plan keeps a margin.
    sponsoredCentsPerMonth: 250,
    maxProvidersPerAsk: 3,
    crossReview: true,
    maxOwnedTeamRooms: 1,
    githubRead: true,
    githubWrite: false,
    deployments: false,
    asksPerHour: 100,
    historyDays: 90,
    images: false,
    pickModels: true,
  },
  pro: {
    id: "pro",
    label: "Pro",
    // The monthly Stripe Pro link is one cent below the $13 UBI reference.
    priceCents: ubiPriceCents("pro") - 1,
    // Included usage on the owner's keys (Jacob, Dec 28): half the price rounded to the nearest cent.
    // Only spent when INCLUDED_USAGE is "on" and the model has a MODEL_PRICES entry.
    sponsoredCentsPerMonth: 650,
    maxProvidersPerAsk: 5,
    crossReview: true,
    maxOwnedTeamRooms: 10,
    githubRead: true,
    githubWrite: true,
    deployments: true,
    asksPerHour: 300,
    historyDays: null,
    images: true,
    pickModels: true,
  },
  owner: {
    id: "owner",
    label: "Owner",
    priceCents: 0,
    sponsoredCentsPerMonth: Number.POSITIVE_INFINITY,
    maxProvidersPerAsk: 5,
    crossReview: true,
    maxOwnedTeamRooms: Number.POSITIVE_INFINITY,
    githubRead: true,
    githubWrite: true,
    deployments: true,
    asksPerHour: Number.POSITIVE_INFINITY,
    historyDays: null,
    images: true,
    pickModels: true,
  },
};

export interface Subscription {
  plan: "free" | PaidPlanId;
  status: "active" | "trialing" | "past_due" | "canceled";
  currentPeriodEnd: number; // unix ms
}

/** OWNER_USER_IDS is a comma-separated env var of auth user IDs. */
export function ownerIds(env: { OWNER_USER_IDS?: string }): Set<string> {
  return new Set(
    (env.OWNER_USER_IDS ?? "").split(",").map((s) => s.trim()).filter(Boolean),
  );
}

export function resolvePlan(
  userId: string,
  env: { OWNER_USER_IDS?: string },
  sub: Subscription | null,
  now = Date.now(),
): Plan {
  if (ownerIds(env).has(userId)) return PLANS.owner;
  if (
    sub &&
    (sub.plan === "pro" || sub.plan === "light") &&
    (sub.status === "active" || sub.status === "trialing") &&
    sub.currentPeriodEnd > now
  ) {
    return PLANS[sub.plan];
  }
  return PLANS.free;
}

export type Gate =
  | { ok: true }
  | { ok: false; code: "upgrade_required" | "limit_reached"; message: string };

export function checkAsk(
  plan: Plan,
  providers: ProviderId[],
  opts: { crossReview?: boolean; asksInLastHour: number },
): Gate {
  if (providers.length === 0) return { ok: false, code: "limit_reached", message: "Pick at least one model." };
  if (providers.length > plan.maxProvidersPerAsk) {
    return { ok: false, code: "upgrade_required", message: `${plan.label} allows ${plan.maxProvidersPerAsk} models per question.` };
  }
  if (opts.crossReview && !plan.crossReview) {
    return { ok: false, code: "upgrade_required", message: "Cross-review is a Pro feature." };
  }
  if (opts.asksInLastHour >= plan.asksPerHour) {
    return { ok: false, code: "limit_reached", message: "Hourly question limit reached. Try again later." };
  }
  return { ok: true };
}

export function checkFeature(plan: Plan, feature: "githubWrite" | "deployments" | "createTeamRoom", ownedTeamRooms = 0): Gate {
  if (feature === "createTeamRoom") {
    return ownedTeamRooms < plan.maxOwnedTeamRooms
      ? { ok: true }
      : { ok: false, code: "upgrade_required", message: "Creating team rooms is a Pro feature." };
  }
  return plan[feature]
    ? { ok: true }
    : { ok: false, code: "upgrade_required", message: `${feature === "githubWrite" ? "GitHub write access" : "Deployments"} need Pro.` };
}
