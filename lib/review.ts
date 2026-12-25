import type { ProviderId } from "./plans.ts";

// These are team review roles only. They never confer account or tool permissions.
export const ADMIN_PROVIDERS: ProviderId[] = ["anthropic", "gemini"];
export const GEMINI_REVIEWER = "Gemini · Feminine Goddess ♊";
const eligible: ProviderId[] = ["anthropic", "gemini", "xai", "meta"];

// An older browser may still send GPT in its saved admin list. Keep the other
// choices, including an intentionally empty list, and never select a model to ask.
export function reviewAdmins(saved: unknown): ProviderId[] {
  if (!Array.isArray(saved)) return [...ADMIN_PROVIDERS];
  return eligible.filter(id => saved.includes(id) || (id === "gemini" && saved.includes("openai")));
}

// Count each responding provider once even if several of its models answered.
export function teamReviewers(answered: ProviderId[], saved: unknown) {
  const picked = reviewAdmins(saved);
  const available = [...new Set(answered)].filter(id => eligible.includes(id));
  const admins = available.filter(id => picked.includes(id));
  return { ids: admins.length ? admins : available, adminReview: admins.length > 0 };
}
