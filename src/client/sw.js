// FrozenGPT service worker: keeps the app shell available so the installed app
// opens instantly and shows a friendly page offline. It never caches /api/,
// so conversations, keys and files always come fresh from the server.
const CACHE = "frozengpt-__BUILD__";
const SHELL = ["/", "/app.js", "/app.css", "/manifest.webmanifest", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  if (e.request.mode === "navigate") {
    // Network first for the page, so updates show up right away; cached copy when offline.
    e.respondWith(fetch(e.request).catch(() => caches.match("/")));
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
