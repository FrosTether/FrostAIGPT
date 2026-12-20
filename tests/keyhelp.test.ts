import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanKey, detectProvider, explainKeyCheck } from "../lib/keyhelp.ts";

test("pasted keys are tidied: spaces, quotes, Bearer and NAME= prefixes", () => {
  assert.equal(cleanKey("  sk-ant-api03-abcDEF123456789012345\n"), "sk-ant-api03-abcDEF123456789012345");
  assert.equal(cleanKey('"AIzaSyA1234567890123456789012345678"'), "AIzaSyA1234567890123456789012345678");
  assert.equal(cleanKey("Bearer xai-1234567890abcdefghij"), "xai-1234567890abcdefghij");
  assert.equal(cleanKey("OPENAI_API_KEY=sk-proj-abcdefghijklmnop1234"), "sk-proj-abcdefghijklmnop1234");
  assert.equal(cleanKey(42), "");
});

test("providers are recognised from the key's prefix; unknown keys aren't guessed", () => {
  assert.equal(detectProvider("sk-ant-api03-abcDEF123456789012345"), "anthropic");
  assert.equal(detectProvider("sk-proj-abcdefghijklmnop1234"), "openai");
  assert.equal(detectProvider("sk-abcdefghijklmnopqrstuv"), "openai");
  assert.equal(detectProvider("AIzaSyA1234567890123456789012345678"), "gemini");
  assert.equal(detectProvider("xai-1234567890abcdefghij"), "xai");
  assert.equal(detectProvider("LLM|something-else"), null);
  assert.equal(detectProvider("sk-short"), null);
});

test("failed key checks become a plain next step and never repeat the key", () => {
  assert.match(explainKeyCheck("openai", { status: 401, message: "GPT: HTTP 401 Incorrect API key" }), /didn't accept that key.*platform\.openai\.com/);
  assert.match(explainKeyCheck("anthropic", { status: 429, message: "credit balance is too low" }), /credits/);
  assert.match(explainKeyCheck("gemini", { status: null, message: "timed out" }), /Try again/);
});
