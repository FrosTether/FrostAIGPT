// Frozen Intelligence v1. Both the Virgo composer and FI clients use DINO's
// local lesson engine. This module has no provider, inbox or network access.
export const FI_ROOT = "/api/fi/v1";
export const FI_MODEL = "dino";
export const FI_LABEL = "Frozen Intelligence · DINO";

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
