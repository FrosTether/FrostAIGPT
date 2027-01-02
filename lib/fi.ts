// Frozen Intelligence v1. Both the Virgo composer and FI clients use DINO's
// local lesson engine. This module has no provider, inbox or network access.
import { VIRGO_ORIGIN } from "./portal.ts";
export const FI_ROOT = "/api/fi/v1";
export const FI_MODEL = "dino";
export const FI_LABEL = "Frozen Intelligence · DINO";

// Public, static instructions only. The actual FI operations still need a grant or session.
export function fiDiscovery(origin: string, tokenSeconds: number) {
  return {
    name: "Frozen Intelligence", version: "v1", model: FI_MODEL, streaming: false,
    base_url: origin + FI_ROOT, preferred_base_url: VIRGO_ORIGIN + FI_ROOT,
    authentication: { type: "Bearer", expires_in: tokenSeconds, setup_url: origin + "/chat#fi" },
    endpoints: { models: "/models", status: "/status", chat_completions: "/chat/completions" },
  };
}

// Only constants go into the markup. No request headers, query strings or account data.
export const FI_GUIDE = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Connect DINO · Virgo</title>
<link rel="stylesheet" href="/app.css"><link rel="icon" href="/icon-192.png">
</head><body><main class="fi-guide">
  <header><a class="logo" href="${VIRGO_ORIGIN}/"><b>♍︎</b> Virgo</a><span>Frozen Intelligence · 2027</span></header>
  <h1>Connect DINO</h1>
  <p>Use DINO in your chat app. It answers from FrostWAIV lessons on Virgo and never sends your question to a paid model.</p>
  <section aria-label="Client settings">
    <h2>Base URL</h2>
    <code>${VIRGO_ORIGIN}${FI_ROOT}</code>
    <dl><div><dt>Model</dt><dd>${FI_MODEL}</dd></div><div><dt>Streaming</dt><dd>Off</dd></div><div><dt>Auth</dt><dd>Bearer</dd></div></dl>
  </section>
  <p>Sign in and choose <strong>Test DINO</strong>. To connect your app, select <strong>Copy 5-minute FI token</strong> and paste it into the app’s private token field.</p>
  <a class="fi-setup" href="${VIRGO_ORIGIN}/chat#fi">Open FI settings <span aria-hidden="true">→</span></a>
  <details><summary>API requests</summary>
    <p>Append each path to the base URL. Include your bearer token with every request.</p>
    <code>GET /models</code><code>GET /status</code><code>POST /chat/completions</code>
    <pre><code>{"model":"${FI_MODEL}","stream":false,"messages":[{"role":"user","content":"Who are you?"}]}</code></pre>
  </details>
</main></body></html>`;

export async function fiAnswer(lookup: (prompt: string) => Promise<string | null>, prompt: string) {
  const text = await lookup(prompt);
  return { matched: !!text, text: text || "I don’t have a lesson for that yet. Try another question or choose a connected model in Virgo." };
}

type Reply = (status: number, data: unknown) => Response;
export async function fiRequest(req: Request, now: number, json: Reply, lookup: (prompt: string) => Promise<string | null>) {
  const path = new URL(req.url).pathname.slice(FI_ROOT.length);
  const fail = (status: number, message: string) => json(status, { error: { message, type: status >= 500 ? "server_error" : "invalid_request_error" } });
  const model = { id: FI_MODEL, object: "model", created: 0, owned_by: "finux" };
  if (path === "/models" && req.method === "GET") return json(200, { object: "list", data: [model] });
  if (path === "/status" && req.method === "GET") return json(200, { model: FI_MODEL, engine: "FrostWAIV", external: false });
  if (path !== "/chat/completions") return fail(404, "Unknown FI endpoint.");
  if (req.method !== "POST") return fail(405, "Use POST.");
  const reader = req.body?.getReader();
  if (!reader) return fail(400, "Supply a JSON request.");
  const decoder = new TextDecoder();
  let input = "", size = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    size += part.value.byteLength;
    if (size > 100_000) {
      void reader.cancel().catch(() => {});
      return fail(413, "FI requests are limited to 100 KB.");
    }
    input += decoder.decode(part.value, { stream: true });
  }
  let b;
  try { b = JSON.parse(input + decoder.decode()); } catch { return fail(400, "Invalid JSON."); }
  if (b?.model !== FI_MODEL) return fail(400, "Choose the dino model.");
  if (b.stream || b.tools || b.functions || b.response_format || (b.n !== undefined && b.n !== 1)) {
    return fail(400, "FI supports one non-streaming text answer.");
  }
  if (!Array.isArray(b.messages) || b.messages.length > 64 || b.messages.some((m: any) =>
      !["system", "user", "assistant", "developer"].includes(m?.role) || typeof m.content !== "string")) {
    return fail(400, "Supply text messages.");
  }
  const last = b.messages.at(-1);
  if (last?.role !== "user" || !last.content.trim() || last.content.length > 20_000) {
    return fail(400, "End with a user question of up to 20,000 characters.");
  }
  try {
    const answer = await fiAnswer(lookup, last.content.trim());
    return json(200, {
      id: "chatcmpl-" + crypto.randomUUID(), object: "chat.completion", created: Math.floor(now / 1000), model: FI_MODEL,
      choices: [{ index: 0, message: { role: "assistant", content: answer.text }, finish_reason: "stop" }],
      fi: { engine: "FrostWAIV", matched: answer.matched, external: false },
    });
  } catch { return fail(503, "The lesson service is unavailable. No external model was called."); }
}
