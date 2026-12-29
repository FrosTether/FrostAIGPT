// Real bundled UI and Worker, in-memory D1. Intercept every request, including
// navigations, so these tests never visit production or send a provider call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { database } from "./database.ts";
import { sha256Hex } from "../lib/access.ts";
import worker from "../dist/worker.js";

test("mobile registration, room isolation, drawer, settings and sign-out", async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  t.after(() => browser.close());
  const { db, raw } = database();
  const invite = "d".repeat(48);
  raw.prepare("INSERT INTO invites (token_hash,created_by,expires) VALUES (?,?,?)").run(await sha256Hex(invite), "creator", Date.now()+600000);
  const env = { DB: db, FINUX_VAULT: "1".repeat(64) };
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true, serviceWorkers: "block" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.name));
  page.on("console", (msg) => { if (msg.text().includes("Content Security Policy")) errors.push("CSP"); });
  await page.route("**/*", async (route) => {
    const r = route.request();
    if (new URL(r.url()).origin !== "https://test.invalid") return route.abort();
    const response = await worker.fetch(new Request(r.url(), { method: r.method(), headers: await r.allHeaders(), body: r.postDataBuffer() }), env);
    await route.fulfill({ status: response.status, headers: Object.fromEntries(response.headers), body: Buffer.from(await response.arrayBuffer()) });
  });
  const fits = async (selector = "html") => {
    const overflow = await page.locator(selector).evaluate((el) => el.scrollWidth - el.clientWidth);
    assert.ok(overflow <= 1, selector + " overflows horizontally by " + overflow);
  };
  await page.addInitScript(() => localStorage.setItem("fz_admins", '["openai","anthropic"]'));
  await page.goto("https://test.invalid/?upgrade=1#invite=" + invite);
  await page.getByPlaceholder("What should people see?").fill("Phone");
  const pass = crypto.randomUUID();
  for (const field of await page.locator('input[type="password"]').all()) await field.fill(pass);
  await fits();
  await page.getByText("Create my sound key").click();
  await page.locator("a[download]").waitFor();
  await fits();
  const wait = page.waitForEvent("download");
  await page.locator("a[download]").click();
  const wav = await (await wait).path();
  await page.getByText("I saved it, continue").click();
  await page.getByRole("heading", { name: "Plans" }).waitFor();
  await fits("dialog");
  await page.locator(".close").click();
  await page.locator("#btn-menu").click();
  await page.locator("#btn-governor").click();
  await page.getByText("Save · shorter context and replies").click();
  assert.match(await page.locator("#btn-governor").textContent(), /SAVE/);
  const prompt = page.locator("#prompt");
  await prompt.fill("draft");
  await page.locator(".plus").click();
  await page.locator(".menu").waitFor();
  await page.locator("#model-pill").click();
  await page.getByText("Side by side", { exact: true }).last().click();
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("fz_admins"))), ["anthropic", "gemini"]);
  await page.getByText(/Admin review by Claude and Gemini · Feminine Goddess ♊/).waitFor();
  assert.equal(await page.locator(".prov header").filter({ hasText: "GPT" }).locator(".admin-toggle").count(), 0);
  assert.equal(await page.locator(".prov header").filter({ hasText: "Gemini" }).locator(".admin-toggle.on").count(), 1);
  await fits("dialog");
  await page.getByText("Pass-off chain", { exact: true }).last().click();
  await fits("dialog");
  await page.locator(".close").click();
  await page.locator('input[type=file]').setInputFiles({ name: "private.txt", mimeType: "text/plain", buffer: Buffer.from("local") });
  await page.locator("#chips .chip").waitFor();
  await page.locator("#btn-menu").click();
  await page.locator("#btn-easy").click();
  assert.equal(await prompt.inputValue(), "draft");
  await fits();
  await page.locator("#btn-new").click();
  assert.equal(await prompt.inputValue(), "");
  assert.equal(await page.locator("#chips .chip").count(), 0);
  for (const [width, height] of [[320,568], [390,844], [667,375]]) {
    await page.setViewportSize({ width, height });
    await page.locator("#btn-menu").click();
    await fits("#drawer");
    await page.locator("#btn-out").scrollIntoViewIfNeeded();
    assert.ok(await page.locator("#btn-out").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight+1));
    await page.keyboard.press("Escape");
    assert.equal(await page.locator("#drawer").isVisible(), false);
    await fits();
  }
  await page.locator("#btn-menu").click();
  await page.locator("#btn-out").click();
  await page.getByText("Unlock and sign in").waitFor();
  await page.locator("input[type=file]").setInputFiles(wav);
  await page.locator("input[type=password]").fill(pass);
  await page.getByText("Unlock and sign in").click();
  await prompt.waitFor();
  assert.equal(await page.locator("#chips .chip").count(), 0);
  await fits();
  assert.deepEqual(errors, []);
});

test("local assistant and Signal downloads are public, static and independent of Worker secrets", async () => {
  const get = (path) => worker.fetch(new Request("https://test.invalid/local" + path), {});
  assert.match(await (await get("")).text(), /Frost.it Local/);
  assert.match(await (await get("/Modelfile")).text(), /FROM qwen2.5:1.5b/);
  const script = await get("/frostit.mjs");
  assert.match(script.headers.get("content-disposition"), /attachment/);
  const code = await script.text();
  assert.match(code, /signal-cli/);
  assert.doesNotMatch(code, /FINUX_VAULT|STRIPE_SECRET|OPENAI_API_KEY/);
  assert.equal((await get("/.env")).status, 404);
});
