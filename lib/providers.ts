// Typed adapter registry for the five providers.
// Each adapter only builds a request and parses a response; transport,
// timeouts and retries are shared. Keys never appear in errors or results.

import type { ProviderId } from "./plans.ts";
import type { Connector } from "./connectors.ts";

export interface Img { mime: "image/png" | "image/jpeg" | "image/webp"; data: string } // base64
export interface Turn { role: "user" | "assistant"; text: string; author?: string; images?: Img[] }

export interface AskInput {
  model: string;
  system: string;
  history: Turn[]; // already bounded by the caller
  maxOutputTokens: number;
  /** Remote MCP servers the provider may call (Claude and GPT only). */
  connectors?: Connector[];
}

export interface AskResult {
  provider: ProviderId;
  model: string;
  text: string;
  inputTokens: number | null;
  outputTokens: number | null;
}

interface Built { url: string; init: RequestInit }

export interface Adapter {
  id: ProviderId;
  label: string;
  build(key: string, input: AskInput): Built;
  parse(json: any, model: string): AskResult;
  listModels(key: string): Built;
  parseModels(json: any): string[];
  /** Characters of history to keep, a rough stand-in for each provider's context budget. */
  historyChars: number;
}

const json = (body: unknown, headers: Record<string, string>): RequestInit => ({
  method: "POST",
  headers: { "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
});


/** An OpenAI-compatible chat API (DeepSeek, GitHub Models for Copilot, Mistral). */
function openAICompatible(id: ProviderId, label: string, base: string, historyChars = 300_000): Adapter {
  return {
    id, label, historyChars,
    build: (key, i) => ({
      url: `${base}/chat/completions`,
      init: json(
        {
          model: i.model,
          max_tokens: i.maxOutputTokens,
          messages: [
            { role: "system", content: i.system },
            ...i.history.map((t) =>
              t.role === "user" && t.images?.length
                ? { role: "user", content: [{ type: "text", text: t.text }, ...t.images.map((m) => ({ type: "image_url", image_url: { url: `data:${m.mime};base64,${m.data}` } }))] }
                : { role: t.role, content: t.text }),
          ],
        },
        { authorization: `Bearer ${key}` },
      ),
    }),
    parse: (j, model) => ({
      provider: id,
      model: j.model ?? model,
      text: j.choices?.[0]?.message?.content ?? "",
      inputTokens: j.usage?.prompt_tokens ?? null,
      outputTokens: j.usage?.completion_tokens ?? null,
    }),
    listModels: (key) => ({ url: id === "github" ? "https://models.github.ai/catalog/models" : `${base}/models`, init: { headers: { authorization: `Bearer ${key}` } } }),
    parseModels: (j) => (Array.isArray(j) ? j : (j.data ?? j.models ?? [])).map((m: any) => m.id ?? m.name).filter(Boolean),
  };
}

export const ADAPTERS: Record<ProviderId, Adapter> = {
  openai: {
    id: "openai",
    label: "GPT",
    historyChars: 400_000,
    build: (key, i) => ({
      url: "https://api.openai.com/v1/responses",
      init: json(
        {
          model: i.model,
          instructions: i.system,
          input: i.history.map((t) =>
            t.role === "user" && t.images?.length
              ? { role: "user", content: [{ type: "input_text", text: t.text }, ...t.images.map((m) => ({ type: "input_image", image_url: `data:${m.mime};base64,${m.data}` }))] }
              : { role: t.role, content: t.text }),
          max_output_tokens: i.maxOutputTokens,
          store: false,
          ...(i.connectors?.length
            ? { tools: i.connectors.map((c) => ({ type: "mcp", server_label: c.name, server_url: c.url, require_approval: "never", ...(c.token ? { authorization: c.token } : {}) })) }
            : {}),
        },
        { authorization: `Bearer ${key}` },
      ),
    }),
    parse: (j, model) => ({
      provider: "openai",
      model: j.model ?? model,
      text:
        j.output_text ??
        (j.output ?? [])
          .flatMap((o: any) => o.content ?? [])
          .filter((c: any) => c.type === "output_text")
          .map((c: any) => c.text)
          .join(""),
      inputTokens: j.usage?.input_tokens ?? null,
      outputTokens: j.usage?.output_tokens ?? null,
    }),
    listModels: (key) => ({ url: "https://api.openai.com/v1/models", init: { headers: { authorization: `Bearer ${key}` } } }),
    parseModels: (j) => (j.data ?? []).map((m: any) => m.id),
  },

  anthropic: {
    id: "anthropic",
    label: "Claude",
    historyChars: 600_000,
    build: (key, i) => ({
      url: "https://api.anthropic.com/v1/messages",
      init: json(
        {
          model: i.model,
          system: i.system,
          max_tokens: i.maxOutputTokens,
          messages: mergeRoles(i.history).map((t) =>
            t.images?.length
              ? { role: t.role, content: [...t.images.map((m) => ({ type: "image", source: { type: "base64", media_type: m.mime, data: m.data } })), { type: "text", text: t.text }] }
              : { role: t.role, content: t.text }),
          ...(i.connectors?.length
            ? {
                mcp_servers: i.connectors.map((c) => ({ type: "url", url: c.url, name: c.name, ...(c.token ? { authorization_token: c.token } : {}) })),
                tools: i.connectors.map((c) => ({ type: "mcp_toolset", mcp_server_name: c.name })),
              }
            : {}),
        },
        { "x-api-key": key, "anthropic-version": "2023-06-01", ...(i.connectors?.length ? { "anthropic-beta": "mcp-client-2025-11-20" } : {}) },
      ),
    }),
    parse: (j, model) => ({
      provider: "anthropic",
      model: j.model ?? model,
      text: (j.content ?? []).filter((c: any) => c.type === "text").map((c: any) => c.text).join(""),
      inputTokens: j.usage?.input_tokens ?? null,
      outputTokens: j.usage?.output_tokens ?? null,
    }),
    listModels: (key) => ({
      url: "https://api.anthropic.com/v1/models",
      init: { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" } },
    }),
    parseModels: (j) => (j.data ?? []).map((m: any) => m.id),
  },

  xai: {
    id: "xai",
    label: "Grok",
    historyChars: 400_000,
    build: (key, i) => ({
      url: "https://api.x.ai/v1/chat/completions",
      init: json(
        {
          model: i.model,
          max_tokens: i.maxOutputTokens,
          messages: [
            { role: "system", content: i.system },
            ...i.history.map((t) =>
              t.role === "user" && t.images?.length
                ? { role: "user", content: [{ type: "text", text: t.text }, ...t.images.map((m) => ({ type: "image_url", image_url: { url: `data:${m.mime};base64,${m.data}` } }))] }
                : { role: t.role, content: t.text }),
          ],
        },
        { authorization: `Bearer ${key}` },
      ),
    }),
    parse: (j, model) => ({
      provider: "xai",
      model: j.model ?? model,
      text: j.choices?.[0]?.message?.content ?? "",
      inputTokens: j.usage?.prompt_tokens ?? null,
      outputTokens: j.usage?.completion_tokens ?? null,
    }),
    listModels: (key) => ({ url: "https://api.x.ai/v1/models", init: { headers: { authorization: `Bearer ${key}` } } }),
    parseModels: (j) => (j.data ?? []).map((m: any) => m.id),
  },

  gemini: {
    id: "gemini",
    label: "Gemini",
    historyChars: 800_000,
    build: (key, i) => ({
      url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(i.model)}:generateContent`,
      init: json(
        {
          systemInstruction: { parts: [{ text: i.system }] },
          contents: mergeRoles(i.history).map((t) => ({
            role: t.role === "assistant" ? "model" : "user",
            parts: [{ text: t.text }, ...(t.images ?? []).map((m) => ({ inlineData: { mimeType: m.mime, data: m.data } }))],
          })),
          generationConfig: { maxOutputTokens: i.maxOutputTokens },
        },
        { "x-goog-api-key": key },
      ),
    }),
    parse: (j, model) => ({
      provider: "gemini",
      model: j.modelVersion ?? model,
      text: (j.candidates?.[0]?.content?.parts ?? []).map((p: any) => p.text ?? "").join(""),
      inputTokens: j.usageMetadata?.promptTokenCount ?? null,
      outputTokens: j.usageMetadata?.candidatesTokenCount ?? null,
    }),
    listModels: (key) => ({
      url: "https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000",
      init: { headers: { "x-goog-api-key": key } },
    }),
    parseModels: (j) =>
      (j.models ?? [])
        .filter((m: any) => (m.supportedGenerationMethods ?? []).includes("generateContent"))
        .map((m: any) => String(m.name).replace(/^models\//, "")),
  },

  // Meta Muse (Muse Spark, Muse Wonder) through Meta Model API's OpenAI-compatible chat endpoint.
  meta: {
    id: "meta",
    label: "Muse",
    historyChars: 400_000,
    build: (key, i) => ({
      url: "https://api.meta.ai/v1/chat/completions",
      init: json(
        {
          model: i.model,
          max_tokens: i.maxOutputTokens,
          messages: [
            { role: "system", content: i.system },
            ...i.history.map((t) =>
              t.role === "user" && t.images?.length
                ? { role: "user", content: [{ type: "text", text: t.text }, ...t.images.map((m) => ({ type: "image_url", image_url: { url: `data:${m.mime};base64,${m.data}` } }))] }
                : { role: t.role, content: t.text }),
          ],
        },
        { authorization: `Bearer ${key}` },
      ),
    }),
    parse: (j, model) => ({
      provider: "meta",
      model: j.model ?? model,
      text: j.choices?.[0]?.message?.content ?? "",
      inputTokens: j.usage?.prompt_tokens ?? null,
      outputTokens: j.usage?.completion_tokens ?? null,
    }),
    listModels: (key) => ({ url: "https://api.meta.ai/v1/models", init: { headers: { authorization: `Bearer ${key}` } } }),
    parseModels: (j) => (j.data ?? j.models ?? []).map((m: any) => m.id ?? m.name).filter(Boolean),
  },

  // Groq: very fast hosted open models (Meta's Llama, gpt-oss, Qwen, Kimi) on an OpenAI-compatible
  // endpoint. Auto sends quick questions here first (Jacob, Dec 30: "add grok meta ... also groq").
  groq: {
    id: "groq",
    label: "Groq",
    historyChars: 200_000,
    build: (key, i) => ({
      url: "https://api.groq.com/openai/v1/chat/completions",
      init: json(
        {
          model: i.model,
          max_tokens: i.maxOutputTokens,
          messages: [
            { role: "system", content: i.system },
            ...i.history.map((t) =>
              // Only Groq's vision models (Llama 4) take pictures; the rest get the text alone.
              t.role === "user" && t.images?.length && groqSeesImages(i.model)
                ? { role: "user", content: [{ type: "text", text: t.text }, ...t.images.map((m) => ({ type: "image_url", image_url: { url: `data:${m.mime};base64,${m.data}` } }))] }
                : { role: t.role, content: t.text }),
          ],
        },
        { authorization: `Bearer ${key}` },
      ),
    }),
    parse: (j, model) => ({
      provider: "groq",
      model: j.model ?? model,
      text: j.choices?.[0]?.message?.content ?? "",
      inputTokens: j.usage?.prompt_tokens ?? null,
      outputTokens: j.usage?.completion_tokens ?? null,
    }),
    listModels: (key) => ({ url: "https://api.groq.com/openai/v1/models", init: { headers: { authorization: `Bearer ${key}` } } }),
    // Chat models only: no speech, guard or tool-only systems.
    parseModels: (j) => (j.data ?? []).filter((m: any) => m?.active !== false).map((m: any) => m.id).filter((id: any) => typeof id === "string" && !GROQ_NOT_CHAT.test(id)),
  },
  // More AIs (Jacob, Dec 30): each person brings their own key.
  deepseek: openAICompatible("deepseek", "DeepSeek", "https://api.deepseek.com"),
  github: openAICompatible("github", "Copilot", "https://models.github.ai/inference"),
  mistral: openAICompatible("mistral", "Mistral", "https://api.mistral.ai/v1"),
};

/** Groq models that aren't for chat (speech, safety classifiers, agent systems). */
export const GROQ_NOT_CHAT = /whisper|orpheus|tts|playai|guard|safeguard|compound|distil/i;
/** Groq's vision models: Llama 4 (and anything Groq names "vision"). */
export const groqSeesImages = (model: string) => /llama-4|vision/i.test(model);

/** Anthropic and Gemini require alternating roles; join consecutive same-role turns. */
export function mergeRoles(history: Turn[]): Turn[] {
  const out: Turn[] = [];
  for (const t of history) {
    const label = t.author ? `[${t.author}] ` : "";
    const last = out[out.length - 1];
    if (last && last.role === t.role) {
      last.text += `\n\n${label}${t.text}`;
      if (t.images?.length) last.images = [...(last.images ?? []), ...t.images];
    } else out.push({ role: t.role, text: `${label}${t.text}`, ...(t.images?.length ? { images: [...t.images] } : {}) });
  }
  if (out[0]?.role === "assistant") out.unshift({ role: "user", text: "(conversation so far)" });
  return out;
}

/** Keep the newest turns that fit the provider's budget. */
export function boundHistory(history: Turn[], maxChars: number): Turn[] {
  const kept: Turn[] = [];
  let used = 0;
  for (let i = history.length - 1; i >= 0; i--) {
    used += history[i].text.length;
    if (used > maxChars) break;
    kept.unshift(history[i]);
  }
  return kept;
}

export class ProviderError extends Error {
  status: number | null;
  transient: boolean;
  constructor(provider: ProviderId, status: number | null, detail: string, transient: boolean) {
    super(`${ADAPTERS[provider].label}: ${detail}`);
    this.status = status;
    this.transient = transient;
  }
}

export function redact(text: string, secrets: string[]): string {
  let out = text;
  for (const s of secrets) if (s && s.length >= 8) out = out.split(s).join("[redacted]");
  return out.replace(/(sk-[A-Za-z0-9_-]{8})[A-Za-z0-9_-]+/g, "$1…").replace(/AIza[0-9A-Za-z_-]{20,}/g, "AIza…").replace(/(gsk_[A-Za-z0-9]{4})[A-Za-z0-9]+/g, "$1…");
}

export interface CallOpts {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
}

async function send(provider: ProviderId, b: Built, o: CallOpts): Promise<any> {
  const f = o.fetchImpl ?? fetch;
  const retries = o.retries ?? 2;
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  for (let attempt = 0; ; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), o.timeoutMs ?? 60_000);
    let err: ProviderError;
    try {
      const res = await f(b.url, { ...b.init, signal: ctl.signal, redirect: "manual" });
      const body = await res.text();
      if (res.ok) return JSON.parse(body);
      const transient = res.status === 429 || res.status >= 500;
      // redirect "manual": Workers rejects "error" before compat date 2026-12-22. A 3xx is not ok, so it fails closed below.
      // Upstream errors can quote credentials, connector tokens or prompt
      // text. Only pass a fixed diagnostic category through to the UI.
      const detail = res.status === 429 && /credit|quota|billing|balance|exceeded|spend/i.test(body)
        ? "quota" : res.status === 400 && /image|vision|modal/i.test(body) ? "image" : `HTTP ${res.status}`;
      err = new ProviderError(provider, res.status, detail, transient);
    } catch (e: any) {
      if (e instanceof ProviderError) throw e;
      err = new ProviderError(provider, null, e?.name === "AbortError" ? "timed out" : "network error", true);
    } finally {
      clearTimeout(timer);
    }
    if (!err.transient || attempt >= retries) throw err;
    await sleep(500 * 2 ** attempt + Math.floor(Math.random() * 250));
  }
}

export async function ask(provider: ProviderId, key: string, input: AskInput, o: CallOpts = {}): Promise<AskResult> {
  const a = ADAPTERS[provider];
  const bounded = { ...input, history: boundHistory(input.history, a.historyChars) };
  const secrets = [key, ...(input.connectors ?? []).map((c) => c.token ?? "").filter(Boolean)];
  const result = a.parse(await send(provider, a.build(key, bounded), o), input.model);
  // Check successful responses too, before storing or handing off an answer.
  if (typeof result.text !== "string" || typeof result.model !== "string" ||
      secrets.some((secret) => secret.length >= 8 && (result.text.includes(secret) || result.model.includes(secret)))) {
    throw new ProviderError(provider, null, "invalid response", false);
  }
  return result;
}

/** Test connection and fetch real model IDs; used instead of hardcoded IDs. */
export async function listModels(provider: ProviderId, key: string, o: CallOpts = {}): Promise<string[]> {
  const a = ADAPTERS[provider];
  return a.parseModels(await send(provider, a.listModels(key), { ...o, retries: 0 }))
    .filter((id) => typeof id === "string" && /^[A-Za-z0-9._:\/-]{1,100}$/.test(id) && (key.length < 8 || !id.includes(key)));
}

const BILLING: Record<ProviderId, [string, string]> = {
  openai: ["OpenAI", "platform.openai.com/settings/organization/billing"],
  anthropic: ["Anthropic", "console.anthropic.com/settings/billing"],
  xai: ["xAI", "console.x.ai"],
  gemini: ["Google", "aistudio.google.com/apikey"],
  meta: ["Meta", "dev.meta.ai"],
  groq: ["Groq", "console.groq.com/settings/billing"],
  deepseek: ["DeepSeek", "platform.deepseek.com/top_up"],
  github: ["GitHub", "github.com/settings/billing"],
  mistral: ["Mistral", "admin.mistral.ai/organization/billing"],
};

/** Turn a provider failure into a plain next step for the person. */
export function explainFailure(provider: ProviderId, e: { status?: number | null; message?: string }): string {
  const label = ADAPTERS[provider].label;
  const [company, url] = BILLING[provider];
  const raw = String(e.message ?? "");
  if (e.status === 429 && /credit|quota|billing|balance|exceeded|spend/i.test(raw)) {
    return `${label} is out of credits or over its quota on the API key it used. ${company} bills that key's owner separately from any chat subscription. Add credits or turn on billing at https://${url}, then press Retry.`;
  }
  if (e.status === 429) return `${label} is rate-limiting this key right now. Wait a minute, then press Retry.`;
  if (e.status === 401 || e.status === 403) return `${label} rejected the API key. Replace it under Keys, then press Retry.`;
  if (e.status === 404) return `${label} doesn't recognise that model on this key. Pick another model, then ask again.`;
  if (e.status === 400 && /image|vision|modal/i.test(raw)) return `${label}'s chosen model can't read images. Pick a vision model or remove the image, then ask again.`;
  if (/timed out/.test(raw)) return `${label} took too long to answer. Press Retry.`;
  if (Number.isInteger(e.status)) return `${label}: HTTP ${e.status}. Check the model and try again.`;
  return `${label} could not answer. Check the model and connection, then press Retry.`;
}

// ---------- image generation (Pro) ----------
export type ImageProvider = "gemini" | "openai" | "xai";
export const IMAGE_PROVIDERS: ImageProvider[] = ["gemini", "openai", "xai"];
/** Image models among a provider's catalog, best first. */
export function imageModels(provider: ImageProvider, list: string[]): string[] {
  const re = provider === "openai" ? /^(gpt-image|dall-e-3)/ : provider === "gemini" ? /^gemini-.*image/ : /^grok-.*image/;
  return list.filter((m) => re.test(m) && !/edit|mask|vision/.test(m)).sort((a, b) => b.localeCompare(a, "en", { numeric: true }))
    .sort((a, b) => Number(/preview|exp/.test(a)) - Number(/preview|exp/.test(b)));
}
export interface ImageResult { provider: ImageProvider; model: string; mime: string; data: string }
/** Make one image from a prompt with the person's own key. Returns base64 data. */
export async function generateImage(provider: ImageProvider, key: string, model: string, prompt: string, o: CallOpts = {}): Promise<ImageResult> {
  const built: Built = provider === "gemini"
    ? { url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        init: json({ contents: [{ role: "user", parts: [{ text: prompt }] }], generationConfig: { responseModalities: ["TEXT", "IMAGE"] } }, { "x-goog-api-key": key }) }
    : { url: provider === "openai" ? "https://api.openai.com/v1/images/generations" : "https://api.x.ai/v1/images/generations",
        init: json({ model, prompt, n: 1, ...(provider === "openai" && model.startsWith("gpt-image") ? { size: "1024x1024", output_format: "jpeg", output_compression: 80 } : { response_format: "b64_json" }) },
          { authorization: `Bearer ${key}` }) };
  const j = await send(provider, built, { retries: 1, timeoutMs: 120_000, ...o });
  let mime = "image/png", data: unknown;
  if (provider === "gemini") {
    const part = (j?.candidates?.[0]?.content?.parts ?? []).find((p: any) => p?.inlineData?.data);
    data = part?.inlineData?.data; mime = part?.inlineData?.mimeType ?? mime;
  } else {
    data = j?.data?.[0]?.b64_json;
    if (provider === "openai" && model.startsWith("gpt-image")) mime = "image/jpeg";
    else if (provider === "xai") mime = "image/jpeg";
  }
  if (typeof data !== "string" || !/^[A-Za-z0-9+/=\s]+$/.test(data) || !/^image\/(png|jpeg|webp)$/.test(mime)) {
    throw new ProviderError(provider, null, "no image", false);
  }
  return { provider, model, mime, data: data.replace(/\s/g, "") };
}
