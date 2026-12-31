// Helpers that make adding an AI API key simple: tidy up whatever was pasted,
// tell which provider a key belongs to from its prefix, and turn a failed
// check into a plain next step. Shared by the browser app and the Worker.

import type { ProviderId } from "./plans.ts";

/** Where each provider hands out API keys, and the one thing people trip on. */
export const KEY_GUIDE: Record<ProviderId, { label: string; site: string; url: string; note: string; prefix: string }> = {
  anthropic: { label: "Claude", site: "console.anthropic.com", url: "https://console.anthropic.com/settings/keys", note: "Anthropic needs credits on the account before the key answers. Add them under Billing.", prefix: "sk-ant-" },
  openai: { label: "GPT", site: "platform.openai.com", url: "https://platform.openai.com/api-keys", note: "OpenAI needs a payment method or credits under Billing before the key answers.", prefix: "sk-" },
  gemini: { label: "Gemini", site: "aistudio.google.com", url: "https://aistudio.google.com/apikey", note: "Sign in with your Google account and press Create API key.", prefix: "AIza" },
  xai: { label: "Grok", site: "console.x.ai", url: "https://console.x.ai/", note: "Open API Keys in the xAI console. xAI may ask you to add credits first.", prefix: "xai-" },
  meta: { label: "Muse", site: "dev.meta.ai", url: "https://dev.meta.ai/", note: "Create a key in Meta's developer console.", prefix: "" },
  groq: { label: "Groq", site: "console.groq.com", url: "https://console.groq.com/keys", note: "Sign in and press Create API Key. Groq runs Meta's Llama and other open models very fast, and has a free tier.", prefix: "gsk_" },
  deepseek: { label: "DeepSeek", site: "platform.deepseek.com", url: "https://platform.deepseek.com/api_keys", note: "DeepSeek needs a small top-up before the key answers.", prefix: "" },
  github: { label: "Copilot", site: "github.com", url: "https://github.com/settings/personal-access-tokens/new", note: "Make a fine-grained GitHub token with the Models permission. It runs the models behind Copilot.", prefix: "github_pat_" },
  mistral: { label: "Mistral", site: "console.mistral.ai", url: "https://console.mistral.ai/api-keys", note: "Open API Keys in Mistral's console and create one.", prefix: "" },
};

/**
 * Tidy a pasted key: drop spaces and line breaks, wrapping quotes or backticks,
 * a leading "Bearer ", and an "OPENAI_API_KEY=" style name in front of it.
 */
export function cleanKey(raw: unknown): string {
  let k = typeof raw === "string" ? raw : "";
  k = k.replace(/\s+/g, "");
  k = k.replace(/^[A-Z][A-Z0-9_]*=/, "");
  k = k.replace(/^["'`]+|["'`;,]+$/g, "");
  k = k.replace(/^Bearer/i, "");
  return k;
}

/** Which provider a key is for, from its prefix. null when it can't tell. */
export function detectProvider(key: string): ProviderId | null {
  if (/^sk-ant-/.test(key)) return "anthropic";
  if (/^xai-/.test(key)) return "xai";
  if (/^gsk_[A-Za-z0-9]{20,}$/.test(key)) return "groq";
  if (/^AIza[0-9A-Za-z_-]{20,}$/.test(key)) return "gemini";
  if (/^sk-(proj-|svcacct-|admin-)?[A-Za-z0-9_-]{16,}$/.test(key)) return "openai";
  return null;
}

/** A plain reason a key check failed, and what to do about it. Never includes the key. */
export function explainKeyCheck(provider: ProviderId, e: { status?: number | null; message?: string }): string {
  const g = KEY_GUIDE[provider];
  const raw = String(e.message ?? "");
  if (e.status === 401 || e.status === 403) {
    return `${g.label} didn't accept that key. Copy it again from ${g.site}, making sure you get all of it, and paste it here.`;
  }
  if (e.status === 429 || /credit|quota|billing|balance/i.test(raw)) {
    return `${g.label} knows the key but the account can't use it yet. ${g.note}`;
  }
  if (/timed out|network/i.test(raw)) return `Couldn't reach ${g.label} just now. Try again in a minute.`;
  return `${g.label} didn't accept that key. Check you copied the whole key from ${g.site} and try again.`;
}
