import { test } from "node:test";
import assert from "node:assert/strict";
import { ADAPTERS, ask } from "../lib/providers.ts";
import { ENV_KEY } from "../lib/billing.ts";
import { KEY_GUIDE } from "../lib/keyhelp.ts";

test("Groq, DeepSeek, Copilot (GitHub Models) and Mistral use OpenAI-style chat with the person's key", async () => {
  const urls: Record<string, string> = {
    groq: "https://api.groq.com/openai/v1/chat/completions",
    deepseek: "https://api.deepseek.com/chat/completions",
    github: "https://models.github.ai/inference/chat/completions",
    mistral: "https://api.mistral.ai/v1/chat/completions",
  };
  for (const id of ["groq", "deepseek", "github", "mistral"] as const) {
    assert.ok(ENV_KEY[id] && KEY_GUIDE[id]);
    let seen: any;
    const fetchImpl = (async (url: string, init: any) => {
      seen = { url, auth: init.headers.authorization, body: JSON.parse(init.body) };
      return Response.json({ model: "m1", choices: [{ message: { content: `${id} says hi` } }], usage: { prompt_tokens: 3, completion_tokens: 4 } });
    }) as any;
    const r = await ask(id, `key-${id}-12345678`, { model: "m1", system: "sys", history: [{ role: "user", text: "hi" }], maxOutputTokens: 50 }, { fetchImpl });
    assert.equal(seen.url, urls[id]);
    assert.equal(seen.auth, `Bearer key-${id}-12345678`);
    assert.deepEqual(seen.body.messages, [{ role: "system", content: "sys" }, { role: "user", content: "hi" }]);
    assert.deepEqual([r.text, r.inputTokens, r.outputTokens], [`${id} says hi`, 3, 4]);
  }
  assert.equal(ADAPTERS.github.label, "Copilot");
  assert.equal(ADAPTERS.github.listModels("t").url, "https://models.github.ai/catalog/models");
  assert.deepEqual(ADAPTERS.github.parseModels([{ id: "openai/gpt-4.1" }]), ["openai/gpt-4.1"]);
});
