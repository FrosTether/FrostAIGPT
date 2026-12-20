// SPDX-License-Identifier: MIT
// No route to a hosted provider. Only the local Ollama model receives text.
export async function askLocal(question: string, transport: typeof fetch = fetch): Promise<string> {
  if (!question.trim() || question.length > 4000) throw new Error("Use 1 to 4000 characters.");
  const response = await transport("http://127.0.0.1:11434/api/chat", {
    method: "POST", redirect: "error", signal: AbortSignal.timeout(120_000),
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ model: "frostit:latest", stream: false, options: { num_predict: 512 },
      messages: [{ role: "user", content: question.trim() }] }),
  });
  if (!response.ok) throw new Error("Local model unavailable.");
  const data = await response.json();
  if (typeof data?.message?.content !== "string" || !data.message.content.trim()) throw new Error("No response.");
  return data.message.content.trim();
}

export function signalBridge(sender: string, ask = askLocal) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(sender)) throw new Error("Set FROST_SIGNAL_SENDER to one trusted Signal UUID.");
  const recent = new Set<number>();
  return async (line: string) => {
    if (line.length > 64000) return;
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const envelope = event?.params?.envelope;
    const msg = envelope?.dataMessage;
    if (event?.method !== "receive" || envelope?.sourceUuid !== sender ||
        !Number.isSafeInteger(envelope.timestamp) || recent.has(envelope.timestamp) ||
        msg?.groupInfo || msg?.groupId || msg?.groupV2 || msg?.storyContext ||
        msg?.attachments?.length || typeof msg?.message !== "string") return;
    const question = /^!frost\s+([\s\S]+)$/i.exec(msg.message)?.[1].trim();
    if (!question || question.length > 4000) return;
    recent.add(envelope.timestamp);
    if (recent.size > 512) recent.delete(recent.values().next().value!);
    let message;
    try { message = await ask(question); }
    catch { message = "Frost.it Local could not answer. Check Ollama on the node."; }
    return { jsonrpc: "2.0", id: crypto.randomUUID(), method: "send", params: { recipient: [sender], message: message.slice(0, 3500) } };
  };
}
