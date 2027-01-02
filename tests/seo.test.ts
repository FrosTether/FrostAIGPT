// Search engine files and the public About page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handle } from "../src/app.ts";
import { readFileSync } from "node:fs";

const assets = { html: "<html>app</html>", js: "/*js*/", css: "/*css*/" };
const get = (host: string, path: string) =>
  handle(new Request(`https://${host}${path}`), { DB: database().db } as any, assets);

test("robots.txt points every address at Virgo's sitemap and keeps the API out", async () => {
  for (const host of ["virgo.finux.tech", "libregpt.finux.tech"]) {
    const res = await get(host, "/robots.txt");
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type")!, /^text\/plain/);
    const body = await res.text();
    assert.match(body, /^Sitemap: https:\/\/virgo\.finux\.tech\/sitemap\.xml$/m);
    assert.match(body, /^Disallow: \/api\/$/m);
    assert.match(body, /^Disallow: \/admin$/m);
  }
});

test("sitemap lists only public pages on the main address", async () => {
  const res = await get("libregpt.finux.tech", "/sitemap.xml");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-type")!, /^application\/xml/);
  const locs = [...(await res.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, ["https://virgo.finux.tech/", "https://virgo.finux.tech/about"]);
});

test("About page is readable without JavaScript and names its canonical address", async () => {
  const res = await get("libregpt.finux.tech", "/about");
  assert.equal(res.status, 200);
  assert.match(res.headers.get("content-security-policy")!, /default-src 'none'/);
  assert.doesNotMatch(res.headers.get("content-security-policy")!, /script-src/);
  const html = await res.text();
  assert.match(html, /<link rel="canonical" href="https:\/\/virgo\.finux\.tech\/about">/);
  assert.match(html, /<h1>[^<]+<\/h1>/);
  const ld = /<script type="application\/ld\+json">([^<]+)<\/script>/.exec(html);
  assert.ok(ld);
  assert.equal(JSON.parse(ld![1]!)["@type"], "WebApplication");
  assert.equal((await get("virgo.finux.tech", "/about/")).status, 200);
});

test("app shell has a canonical link, social tags and a no-JavaScript summary", () => {
  const html = readFileSync(new URL("../src/client/index.html", import.meta.url), "utf8");
  assert.match(html, /<link rel="canonical" href="https:\/\/virgo\.finux\.tech\/">/);
  assert.match(html, /<meta property="og:title"/);
  assert.match(html, /<noscript>[\s\S]*href="\/about"/);
  assert.match(html, /<title>Virgo\b/);
});
