// Run the real bundle against an isolated in-memory database and fake catalogs.
import test from "node:test";
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { database } from "./database.ts";
import { createSoundKey, b64 } from "../lib/fotr.ts";
import { sha256Hex } from "../lib/access.ts";
import worker from "../dist/worker.js";
import { frostNoise, wav } from "./frost-noise-sounds.ts";

test("Virgo Ask, FI settings and account switch back into FrostBox on a narrow screen", async t => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/google-chrome" });
  t.after(() => browser.close());
  const { db, raw } = database();
  const pass = crypto.randomUUID();
  const owner = await createSoundKey(pass, 100000);
  const random = () => crypto.randomUUID().replaceAll("-", "").repeat(2);
  const env = { DB: db, OWNER_USER_IDS: owner.userId + ",other", DINO_OWNER_ID: owner.userId,
    FINUX_VAULT: random(), OPENAI_API_KEY: random(), ANTHROPIC_API_KEY: random() };
  const origin = "https://virgo.invalid", session = random();
  const addUser = raw.prepare("INSERT INTO users(id,public_key,name,status,created) VALUES (?,?,?,'active',?)");
  addUser.run(owner.userId, b64(owner.publicKeySpki), "Owner", Date.now());
  addUser.run("other","unused","Other",Date.now());
  raw.prepare("INSERT INTO sessions VALUES (?,?,?,?)").run(await sha256Hex(session), "other", Date.now(), Date.now()+600000);
  const page = await browser.newPage({ viewport:{width:360,height:800}, isMobile:true, hasTouch:true, serviceWorkers:"block" });
  page.setDefaultTimeout(8000);
  await page.context().addCookies([{name:"fz_session",value:session,url:origin,secure:true,httpOnly:true}]);
  const errors = [];
  page.on("pageerror", e => errors.push(e.name));
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  globalThis.fetch = async () => { throw Error("External transport disabled"); };
  let accessChallenge = false;
  let dropLoginCookie = true;
  let adminReturn;
  await page.route("**/*", async route => {
    const r = route.request(), u = new URL(r.url());
    if (u.origin !== origin) return route.abort();
    if (accessChallenge && u.pathname === "/api/admin/source/status") {
      return route.fulfill({status:302, headers:{location:"https://access.invalid/login"}});
    }
    if (u.pathname.startsWith("/api/models/")) {
      const family = u.pathname.endsWith("openai") ? "gpt-" : "claude-";
      return route.fulfill({json:{models:Array.from({length:10},(_,i)=>family+(i+1))}});
    }
    const headers = await r.allHeaders();
    if (r.isNavigationRequest()) headers["sec-fetch-mode"] = "navigate";
    const response = await worker.fetch(new Request(r.url(), {method:r.method(),headers,body:r.postDataBuffer()}),env);
    // Playwright only routes the first URL in a redirect chain. Inspect and
    // follow the Worker redirect in two steps so .invalid stays offline.
    if (r.isNavigationRequest() && u.pathname === "/api/admin/source/status") {
      adminReturn = [response.status, response.headers.get("location"), await response.text()];
      return route.fulfill({ status:200, contentType:"text/html", body:"<p>Checking return</p>" });
    }
    const outgoing = Object.fromEntries(response.headers);
    if (dropLoginCookie && u.pathname === "/api/auth/login") delete outgoing["set-cookie"];
    return route.fulfill({status:response.status,headers:outgoing,body:Buffer.from(await response.arrayBuffer())});
  });
  await page.goto(origin + "/api/fi/v1/");
  await page.getByRole("heading", {name:"Connect DINO"}).waitFor();
  const link = page.getByRole("link", {name:"Open FI settings"});
  assert.equal(await link.getAttribute("href"), "https://virgo.finux.tech/chat#fi");
  await page.locator(".fi-guide summary").click();
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  // Replay the guide destination on our isolated host.
  await page.goto(origin + "/chat#fi");
  await page.getByRole("button", {name:"Test DINO"}).click();
  await page.getByText("DINO answered from a local lesson.").waitFor();
  assert.ok(!(await page.locator(".fi-card").innerText()).includes("fi_v1_"));
  await page.goto(origin + "/frostbox");
  await page.getByText(`frozengpt-soundkey-${owner.userId.slice(3,11)}.wav`).waitFor();
  await page.getByText("Switch account", {exact:true}).click();
  await page.locator('input[type=file]').setInputFiles({ name:"test.wav", mimeType:"audio/wav", buffer:Buffer.from(owner.wav) });
  // The browser can keep the old cookie or have none after accepting a valid key.
  for (const message of ["still using another account", "session didn’t persist"]) {
    await page.locator('input[type=password]').fill(pass);
    await page.getByText("Unlock and sign in").click();
    await page.getByText(message).waitFor();
    assert.equal(page.url(), origin + "/");
    await page.context().clearCookies();
  }
  dropLoginCookie = false;
  await page.context().addCookies([{name:"fz_session",value:session,url:origin,secure:true,httpOnly:true}]);
  await page.locator('input[type=password]').fill(pass);
  await page.getByText("Unlock and sign in").click();
  await page.locator("#private").waitFor();
  assert.equal(page.url(), origin + "/frostbox");
  await page.locator("#login").click();
  await page.getByText("Who are you?", {exact:true}).click();
  await page.locator(".send").click();
  await page.locator(".answer").getByText(/I’m DINO/).waitFor();
  await page.getByLabel("Add files and more").click();
  await page.getByText("Check a WAV for FrostNoise").click();
  await page.locator('dialog input[type=file]').setInputFiles({ name:"noise.wav", mimeType:"audio/wav", buffer:Buffer.from(wav([frostNoise(5, 48000 * 4)])) });
  await page.getByText("Yes, this matches FrostNoise").waitFor();
  assert.ok(await page.locator("dialog").evaluate(el => el.scrollWidth <= el.clientWidth+1));
  if (process.env.SHOT) await page.screenshot({ path: process.env.SHOT });
  await page.evaluate(() => document.querySelector("dialog").close());
  await page.locator("#model-pill").click();
  await page.locator(".virgo-list button").nth(11).waitFor();
  assert.equal(await page.locator(".virgo-list button").count(), 12);
  const fits = async () => assert.ok(await page.locator("dialog").evaluate(el => el.scrollWidth <= el.clientWidth+1));
  await fits();
  await page.locator(".virgo-list button").nth(2).click();
  assert.match(await page.locator("#model-names").innerText(), /GPT · gpt-/);
  await page.locator("#btn-menu").click();
  await page.locator("#btn-settings").click();
  await page.locator(".fi-card summary").click();
  await fits();
  await page.getByText("Ask DINO", {exact:true}).click();
  assert.match(await page.locator("#model-names").innerText(), /DINO/);
  env.GITHUB_TOKEN = random();
  accessChallenge = true;
  await page.goto(origin+"/admin");
  const proceed = page.getByText("Continue through Cloudflare Access");
  await proceed.waitFor();
  accessChallenge = false;
  await proceed.click();
  await page.getByText("Checking return").waitFor();
  assert.deepEqual(adminReturn, [303, "/admin", ""]);
  await page.goto(origin + adminReturn[1]);
  await page.getByText("Retry GitHub").waitFor();
  await page.getByText("FrostBox",{exact:true}).click();
  await page.locator("#private").waitFor();
  assert.deepEqual(errors, []);
});
