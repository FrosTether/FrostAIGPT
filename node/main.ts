// SPDX-License-Identifier: MIT
import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
import { askLocal, signalBridge } from "./bridge.ts";

async function signal() {
  const account = process.env.FROST_SIGNAL_ACCOUNT ?? "";
  const receive = signalBridge(process.env.FROST_SIGNAL_SENDER ?? "");
  if (!/^\+[1-9]\d{6,14}$/.test(account)) throw new Error("Missing dedicated account.");
  // Keep signal-cli on private pipes. Never publish a JSON-RPC port.
  const cli = spawn("signal-cli", ["-a", account, "jsonRpc"], { stdio: ["pipe", "pipe", "ignore"] });
  cli.on("error", () => { console.error("Cannot start signal-cli."); process.exitCode = 1; });
  cli.stdin.on("error", () => { process.exitCode = 1; });
  cli.on("exit", (code) => { if (code) process.exitCode = 1; });
  try {
    for await (const line of createInterface({ input: cli.stdout })) {
      const reply = await receive(line);
      if (reply && cli.stdin.writable) cli.stdin.write(JSON.stringify(reply) + "\n");
    }
  } finally { cli.kill(); }
}

async function chat() {
  const lines = createInterface({ input: process.stdin });
  if (process.stdin.isTTY) console.log("Frost.it Local · Ask one question per line. Ctrl+D exits.");
  for await (const question of lines) {
    if (!question.trim()) continue;
    try { process.stdout.write((await askLocal(question)) + "\n"); }
    catch { console.error("Check your local model and use 1–4000 characters."); process.exitCode = 1; }
  }
}
try {
  if (process.argv[2] === "--signal") await signal();
  else await chat();
} catch {
  console.error("Check the Signal account, sender UUID and local dependencies.");
  process.exitCode = 1;
}
