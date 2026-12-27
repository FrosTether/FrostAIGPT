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
  // The current product deliberately gates model picking to paid plans. Verify
  // the Free gate instead of expecting paid team controls on a new account.
  await page.getByRole("heading", { name: "Plans" }).waitFor();
  await page.locator(".close").click();
  const member = raw.prepare("SELECT id FROM users WHERE name=?").get("Phone");
  raw.prepare("INSERT INTO subscriptions(user_id,plan,status,current_period_end,updated) VALUES (?,?,?,?,?)")
    .run(member.id,"pro","active",Date.now()+600_000,Date.now());
  // Fixture-only entitlement; production payment logic is untouched.
  await page.reload();
  await page.locator("#prompt").waitFor();
  await page.locator("#prompt").fill("draft");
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
  const hash = "#eu/" + "a".repeat(64);
  await page.goto("https://test.invalid/amber" + hash);
  assert.equal(page.url(), "https://test.invalid/amber");
  assert.equal(await page.locator("#open").getAttribute("href"), "https://signal.me/" + hash);
  await page.locator("#contact").fill("https://example.com/" + hash);
  assert.equal(await page.locator("#open").getAttribute("href"), null);
  await page.locator("#draft").fill("hello");
  await page.locator("#clear").click();
  assert.equal(await page.locator("#draft").inputValue(), "");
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

test("Owner opens compute panel and runs a bounded public signed probe on bundled mobile UI", async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium" });
  t.after(() => browser.close());
  const { db, raw } = database();
  const { createPrivateKey, createPublicKey, sign } = await import("node:crypto");
  const key = createPrivateKey({key:Buffer.concat([Buffer.from("302e020100300506032b657004220420","hex"),Buffer.alloc(32,0x61)]),type:"pkcs8",format:"der"});
  const pubkey = createPublicKey(key).export({type:"spki",format:"der"}).subarray(-32).toString("hex");
  const id = Buffer.from(await crypto.subtle.digest("SHA-256",Buffer.from(pubkey,"hex"))).toString("hex").slice(0,24);
  const origin="https://worker.example.com", model="Qwen2.5-0.5B-Instruct", modelHash="a".repeat(64);
  const owner="fk_"+"a".repeat(40), session="f".repeat(64);
  raw.prepare("INSERT INTO users (id,public_key,name,status,created) VALUES (?,?,?,?,?)").run(owner,"test-key","Owner","active",Date.now());
  raw.prepare("INSERT INTO sessions(token_hash,user_id,created,expires) VALUES (?,?,?,?)").run(await sha256Hex(session),owner,Date.now(),Date.now()+600_000);
  const env={DB:db,FINUX_VAULT:"1".repeat(64),OWNER_USER_IDS:owner,FROZEN_WORKER_PINS:JSON.stringify([{origin,pubkey_hex:pubkey,model_name:model,model_sha256:modelHash}])};
  const signed=body=>({...body,signature:sign(null,Buffer.from("{"+Object.keys(body).sort().map(k=>JSON.stringify(k)+":"+JSON.stringify(body[k])).join(",")+"}"),key).toString("hex")});
  const common={worker_id:id,pubkey_hex:pubkey,model_name:model,model_sha256:modelHash,network:"OM-REHEARSAL",node_tip:null,proof_level:"self_attested"};
  const originalFetch=globalThis.fetch;
  const outgoing=[];
  globalThis.fetch=async(url,init={})=>{
    assert.equal(init.redirect,"manual");
    assert.ok([origin+"/v1/worker/manifest",origin+"/v1/worker/sample"].includes(url));
    outgoing.push(url);
    if(url.endsWith("/manifest"))return Response.json(signed({...common,kind:"frozen-worker-manifest-v1",endpoint:"http://127.0.0.1:8723",tier:"public",price_qoin_per_1k_tokens:0,issued_at:Math.floor(Date.now()/1000)}));
    const b=JSON.parse(init.body); assert.deepEqual(Object.keys(b),["nonce"]);
    const prompt="Repeat exactly the following string, without quotes or spaces:\n"+b.nonce;
    return Response.json({receipt:signed({...common,kind:"frozen-inference-receipt-v1",count_method:"estimated_input_chars_and_output_stream_pieces",receipt_id:"rcpt-"+b.nonce.slice(0,16),request_id:b.nonce,input_tokens:Math.floor(prompt.length/4),output_tokens:18,prompt_sha256:await sha256Hex(prompt),output_sha256:await sha256Hex(b.nonce),timestamp:Math.floor(Date.now()/1000)})});
  };
  t.after(()=>{globalThis.fetch=originalFetch;});
  const ctx=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:"block"});
  await ctx.addCookies([{name:"fz_session",value:session,url:"https://test.invalid",secure:true,httpOnly:true,sameSite:"Strict"}]);
  const page=await ctx.newPage(); page.setDefaultTimeout(5000);
  await page.route("**/*",async route=>{
    const r=route.request();
    if(new URL(r.url()).origin!=="https://test.invalid")return route.abort();
    const res=await worker.fetch(new Request(r.url(),{method:r.method(),headers:await r.allHeaders(),body:r.postDataBuffer()}),env);
    await route.fulfill({status:res.status,headers:Object.fromEntries(res.headers),body:Buffer.from(await res.arrayBuffer())});
  });
  await page.goto("https://test.invalid/portal");
  await page.getByRole("button",{name:"People and invites"}).click();
  await page.getByRole("button",{name:"Compute workers"}).click();
  await page.getByRole("heading",{name:"Frozen Intelligence · Compute workers"}).waitFor();
  await page.getByText(/Private workers: unverified — disabled/).waitFor();
  await page.getByRole("button",{name:"Run public compute sample"}).click();
  await page.getByText(/1\/1 samples passed/).waitFor();
  assert.deepEqual(outgoing,[origin+"/v1/worker/manifest",origin+"/v1/worker/sample"]);
  assert.equal(await page.getByRole("button",{name:"Run public compute sample"}).isDisabled(),true);
  assert.equal(await page.locator("dialog").evaluate(el=>el.scrollWidth-el.clientWidth)<=1,true);
});
