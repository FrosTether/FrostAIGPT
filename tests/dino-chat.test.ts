import test from "node:test";
import assert from "node:assert/strict";
import { dinoChat, dinoChatRows } from "../lib/dino-chat.ts";
import { validate } from "../src/client/waiv-fit.mjs";

test("DINO small talk answers everyday conversation", () => {
  for (const q of ["hey", "Hello!", "how are you", "whats up", "tell me a joke", "Hey Dino, tell me a joke", "are you a robot?",
    "what can you do", "can we talk", "thanks", "good morning", "who made you?"]) assert.ok(dinoChat(q), q);
  assert.match(dinoChat("are you human?")!, /software/);
  assert.notEqual(dinoChat("tell me a joke", () => 0), dinoChat("tell me a joke", () => 0.99));
});
test("real questions stay a miss", () => {
  for (const q of ["Where is the picnic?", "How are you supposed to change a tire?", "What is the capital of Ohio?", "Write me a python script",
    "How do I thank my boss for a raise?", "What is your refund policy?", "Who made the first computer?", "How do I cook a burger?",
    "What is Bitcoin?", "what time is it", "Can you help me fix my car?", "Where are you allowed to park downtown?"]) assert.equal(dinoChat(q), null, q);
});
test("a crisis message always gets real help, never a joke", () => {
  for (const q of ["i want to die", "I want to kill myself", "dino i want to kill myself", "I'm suicidal", "i feel like dying", "I dont want to live anymore"])
    assert.match(dinoChat(q) ?? "", /988/, q);
});
test("small talk fits the lesson limits and the phone line", () => {
  assert.equal(validate(dinoChatRows).length, dinoChatRows.length);
  for (const r of dinoChatRows) assert.ok(r.a.length < 260, r.q);
});
