import test from "node:test";
import assert from "node:assert/strict";
import { askLocal, signalBridge } from "../node/bridge.ts";

test("local inference uses loopback only and never follows redirects", async () => {
  const reply = await askLocal("hi", async (url, init) => {
    assert.equal(url, "http://127.0.0.1:11434/api/chat");
    assert.equal(init?.redirect, "error");
    assert.equal(new Headers(init?.headers).has("authorization"), false);
    const body = JSON.parse(String(init?.body));
    assert.equal(body.model, "frostit:latest");
    assert.deepEqual(body.messages, [{ role: "user", content: "hi" }]);
    return Response.json({ message: { content: "hello" } });
  });
  assert.equal(reply, "hello");
  await assert.rejects(askLocal("hello", async () => new Response("error", { status: 500 })));
});

test("Signal accepts only an allowlisted direct text command and deduplicates delivery", async () => {
  const sender = crypto.randomUUID();
  const calls: string[] = [];
  const receive = signalBridge(sender, async (s) => { calls.push(s); return "answer"; });
  const line = (data = {}, sourceUuid = sender) => JSON.stringify({ method: "receive", params: {
    envelope: { sourceUuid, timestamp: 1, dataMessage: { message: "!frost hello", ...data } }
  } });
  assert.throws(() => signalBridge(""));
  for (const other of ["invalid", "null", line({},crypto.randomUUID()), line({ groupInfo: {} }),
    line({ message: "hello" }), line({ attachments: [{}] })]) assert.equal(await receive(other), undefined);
  assert.deepEqual((await receive(line()))?.params, { recipient: [sender], message: "answer" });
  assert.equal(await receive(line()), undefined);
  assert.deepEqual(calls, ["hello"]);
  const failure = signalBridge(sender, async () => { throw new Error(sender); });
  assert.ok(!(await failure(line()))!.params.message.includes(sender));
});
