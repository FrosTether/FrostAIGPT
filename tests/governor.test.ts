import { test } from "node:test";
import assert from "node:assert/strict";
import { govern } from "../lib/governor.ts";
const history = Array.from({length: 51}, (_, i) => ({
  role: i % 2 ? "assistant" as const : "user" as const,
  text: i === 50 ? "hello" : "a".repeat(1000),
}));
const demand = { providers: 1, pressure: 0, build: false, files: false };
test("governor throttles near hourly limit and with more providers, boosts builds, preserves full mode", () => {
  const auto = govern(history, demand);
  const busy = govern(history, { ...demand, pressure: 0.81 });
  const team = govern(history, { ...demand, providers: 5 });
  const build = govern(history, { ...demand, build: true });
  assert.ok(busy.stats.output < auto.stats.output && busy.stats.omitted > auto.stats.omitted);
  assert.ok(team.stats.omitted > auto.stats.omitted);
  assert.ok(build.stats.omitted < auto.stats.omitted);
  assert.equal(build.stats.output, 2000);
  assert.deepEqual(govern(history, { ...demand, mode: "full", pressure: 1 }).history, history);
  assert.equal(history.length, 51);
  assert.equal(auto.history[0].role, "user");
  const file = { role: "user" as const, text: "file".repeat(20000) };
  assert.equal(govern([...history, file], { ...demand, files: true, mode: "save" }).history.at(-1), file);
});
