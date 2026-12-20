// Android share sheet: the manifest's share target, the service worker inbox it fills,
// and the server's fallback when no service worker is running.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { handle } from "../src/app.ts";

const root = new URL("../", import.meta.url);
const read = (p: string) => readFileSync(new URL(p, root), "utf8");

test("manifest and Android app both register the same POST share target with files", () => {
  const web = JSON.parse(read("src/client/manifest.webmanifest")).share_target;
  const twa = JSON.parse(read("android/twa-manifest.json")).shareTarget;
  assert.deepEqual(twa, web);
  assert.equal(web.action, "/share-target");
  assert.equal(web.method, "POST");
  assert.equal(web.enctype, "multipart/form-data");
  assert.deepEqual([web.params.title, web.params.text, web.params.url], ["share_title", "share_text", "share_url"]);
  assert.equal(web.params.files[0].name, "files");
  assert.ok(web.params.files[0].accept.includes("image/png"));
});

function fakeCaches() {
  const stores = new Map<string, Map<string, Response>>();
  const open = async (name: string) => {
    if (!stores.has(name)) stores.set(name, new Map());
    const m = stores.get(name)!;
    return {
      put: async (k: string, r: Response) => { m.set(k, r); },
      match: async (k: string) => m.get(k)?.clone(),
      keys: async () => [...m.keys()],
      delete: async (k: string) => m.delete(k),
      addAll: async () => {},
    };
  };
  return { stores, api: { open, keys: async () => [...stores.keys()], delete: async (n: string) => stores.delete(n), match: async () => undefined } };
}

test("service worker keeps shared text and files in a device inbox and opens the app", async () => {
  const listeners: Record<string, (e: any) => void> = {};
  const c = fakeCaches();
  const self = { addEventListener: (t: string, f: any) => { listeners[t] = f; }, skipWaiting: () => {}, clients: { claim: () => {} } };
  const location = new URL("https://frozengpt.finux.tech/sw.js");
  const redirect = (u: string, s: number) => new Response(null, { status: s, headers: { location: u } });
  const R = class extends Response { static redirect = redirect; };
  new Function("self", "caches", "location", "Response", "fetch", read("src/client/sw.js"))(self, c.api, location, R, () => { throw new Error("no network"); });

  const form = new FormData();
  form.set("share_title", "Look");
  form.set("share_text", "check this screenshot");
  form.append("files", new File([new Uint8Array([137, 80, 78, 71])], "shot.png", { type: "image/png" }));
  form.append("files", new File(["print(1)\n"], "a b.py", { type: "text/x-python" }));
  let reply: Promise<Response> | undefined;
  listeners.fetch({ request: new Request("https://frozengpt.finux.tech/share-target", { method: "POST", body: form }), respondWith: (p: Promise<Response>) => { reply = p; } });
  const res = await reply!;
  assert.equal(res.status, 303);
  assert.equal(res.headers.get("location"), "/?shared=1");
  const inbox = c.stores.get("finux-share-inbox")!;
  const meta = await inbox.get("/share-inbox/meta")!.clone().json();
  assert.deepEqual(meta.text, ["Look", "check this screenshot", ""]);
  assert.equal(meta.files, 2);
  const f1 = inbox.get("/share-inbox/1")!;
  assert.equal(decodeURIComponent(f1.headers.get("x-name")!), "a b.py");
  assert.equal(await f1.clone().text(), "print(1)\n");
  assert.equal(inbox.get("/share-inbox/0")!.headers.get("content-type"), "image/png");

  // API calls and other origins are left alone.
  let touched = false;
  listeners.fetch({ request: new Request("https://frozengpt.finux.tech/api/ask", { method: "POST", body: "{}" }), respondWith: () => { touched = true; } });
  assert.equal(touched, false);
});

test("server fallback keeps shared text, drops files, and opens the app", async () => {
  const form = new FormData();
  form.set("share_text", "hello from Android");
  form.set("share_url", "https://example.com/a?b=1");
  form.append("files", new File(["x"], "x.txt", { type: "text/plain" }));
  const res = await handle(new Request("https://frozengpt.finux.tech/share-target", { method: "POST", body: form }), {} as any, { html: "", js: "", css: "" }, {});
  assert.equal(res.status, 303);
  const to = new URL(res.headers.get("location")!, "https://frozengpt.finux.tech");
  assert.equal(to.pathname, "/");
  assert.equal(to.searchParams.get("share_text"), "hello from Android");
  assert.equal(to.searchParams.get("share_url"), "https://example.com/a?b=1");
  assert.equal(to.searchParams.has("files"), false);
  const empty = await handle(new Request("https://frozengpt.finux.tech/share-target", { method: "POST", body: "junk" }), {} as any, { html: "", js: "", css: "" }, {});
  assert.equal(empty.headers.get("location"), "/");
});

test("Android 'Open with': the web manifest and the Android app list the same files, on the main address", () => {
  const web = JSON.parse(read("src/client/manifest.webmanifest")).file_handlers;
  const twa = JSON.parse(read("android/twa-manifest.json"));
  assert.equal(web.length, 1);
  assert.equal(web[0].action, "/?open=file");
  for (const t of ["audio/wav", "application/json", "text/plain"]) assert.ok(web[0].accept[t], t);
  assert.equal(twa.host, "libregpt.finux.tech");
  assert.equal(twa.fileHandlers[0].actionUrl, "https://libregpt.finux.tech/?open=file");
  for (const t of Object.keys(web[0].accept)) assert.ok(twa.fileHandlers[0].mimeTypes.includes(t), t);
});

test("Frost.It's Android app opens cia.finux.tech as its own app", () => {
  const m = JSON.parse(readFileSync(new URL("../android/frostit/twa-manifest.json", import.meta.url), "utf8"));
  assert.equal(m.packageId, "tech.finux.frostit");
  assert.equal(m.host, "cia.finux.tech");
  assert.equal(m.launcherName, "Frost.It");
  assert.equal(new URL(m.webManifestUrl).host, "cia.finux.tech");
  assert.equal(new URL(m.fullScopeUrl).host, "cia.finux.tech");
});
