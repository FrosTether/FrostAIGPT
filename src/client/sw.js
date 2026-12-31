// Finux service worker: keeps the app shell available so the installed app
// opens instantly and shows a friendly page offline. It never caches /api/,
// so conversations, keys and files always come fresh from the server.
const CACHE = "frozengpt-__BUILD__";
const SHELL = ["/", "/app.js", "/app.css", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png", "/cookie", "/cookie.js", "/cookie.css", "/cookie-192.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("frozengpt-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// Android share sheet: Chrome posts shared text, links and files here. Keep them on
// this device in a small inbox cache, then open the app, which picks them up.
const INBOX = "finux-share-inbox";
async function takeShare(req) {
  const form = await req.formData();
  const inbox = await caches.open(INBOX);
  for (const k of await inbox.keys()) await inbox.delete(k);
  const text = ["share_title", "share_text", "share_url"].map((k) => String(form.get(k) ?? "").slice(0, 20000));
  const files = form.getAll("files").filter((f) => typeof f === "object" && f.size > 0).slice(0, 6);
  await Promise.all(files.map((f, i) => inbox.put(`/share-inbox/${i}`, new Response(f, { headers: { "content-type": f.type || "application/octet-stream", "x-name": encodeURIComponent(f.name || `shared-${i + 1}`) } }))));
  await inbox.put("/share-inbox/meta", new Response(JSON.stringify({ at: Date.now(), text, files: files.length })));
  return Response.redirect("/?shared=1", 303);
}
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method === "POST" && url.origin === location.origin && url.pathname === "/share-target") {
    e.respondWith(takeShare(e.request).catch(() => Response.redirect("/", 303)));
    return;
  }
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (e.request.mode === "navigate") {
    // Network first for the page, so updates show up right away; cached copy when offline.
    e.respondWith(fetch(e.request).catch(() => caches.match(url.pathname.startsWith("/cookie") ? "/cookie" : "/")));
    return;
  }
  if (SHELL.includes(url.pathname)) {
    // Stale-while-revalidate for the app's own files.
    e.respondWith(caches.open(CACHE).then(async (c) => {
      const hit = await c.match(url.pathname);
      const net = fetch(e.request).then((r) => { if (r.ok) c.put(url.pathname, r.clone()); return r; }).catch(() => hit);
      return hit || net;
    }));
  }
});
