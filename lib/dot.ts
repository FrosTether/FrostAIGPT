// Project roles describe the work. Each brief has a single recipient.
export const DOT_TEAM = [
  { id: "openai", project: "Frost.it", name: "DoT (GPT)",
    brief: "Check the Frost.it integration. Propose the smallest change and tests for mobile, routing and retries." },
  { id: "gemini", project: "FrostQore", name: "Gemini ♊",
    brief: "Check the FrostQore Rust build and consensus tests. Identify the first failing step and propose a fix that preserves the ledger and network rules." },
  { id: "xai", project: "Finux", name: "Grok",
    brief: "Check the Finux Linux build and packaging. Identify missing dependencies and give a reproducible smoke test." },
] as const;

export type DotRole = typeof DOT_TEAM[number];

export function dotLabel(role: DotRole) {
  return `${role.name} · ${role.project}`;
}

export function dotInstructions(role: DotRole) {
  return `You are ${role.name} working on ${role.project}. Work only on that project. ` +
    "Use the evidence in this brief. Separate verified results from proposed steps. " +
    "If you need source or logs, identify exactly what is missing. Never request secrets. " +
    "Do not claim to have compiled, tested or deployed anything without execution evidence.";
}
