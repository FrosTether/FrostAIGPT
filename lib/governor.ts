import type { Turn } from "./providers.ts";

export interface Demand {
  mode?: unknown;
  build: boolean;
  files: boolean;
  providers: number;
  pressure: number;
}

// A lossy projection for the outgoing request only. Keep complete exchanges,
// the current question and its files. Never rewrite the saved conversation.
export function govern(history: Turn[], d: Demand) {
  const current = history.at(-1)!;
  const full = d.mode === "full";
  const heavy = d.build || d.files || current.text.length > 600 ||
    /\b(code|implement|write|debug|analyze|detailed|explain|compare|review|generate|design)\b/i.test(current.text);
  const saving = d.mode === "save" || d.pressure >= 0.8;
  const level = full ? "full" : saving ? "save" : heavy ? "boost" : "balanced";
  const output = full || d.build ? 2000 : saving ? (heavy ? 1200 : 512) : heavy ? 2000 : 1024;
  const allowance = full ? Infinity : Math.floor((saving ? 6000 : heavy ? 48000 : 18000) / Math.sqrt(d.providers));
  const size = (turn: Turn) => turn.text.length + (turn.author?.length ?? 0) + 8;
  let start = history.length - 1;
  let used = 0;
  for (let i = start - 1; i >= 0; i--) {
    used += size(history[i]);
    if (used > allowance) break;
    if (full || history[i].role === "user") start = i;
  }
  const dropped = history.slice(0, start);
  return { history: history.slice(start), stats: { level, output, omitted: start,
    omittedChars: dropped.reduce((n, t) => n + t.text.length, 0) } };
}
