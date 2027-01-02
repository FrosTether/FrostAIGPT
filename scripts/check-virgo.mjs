// Public production checks. Never send credentials or print response bodies.
import { setTimeout as sleep } from "node:timers/promises";

const virgo = "https://virgo.finux.tech";
const legacy = "https://frozengpt.finux.tech";
const root = "/api/fi/v1";
const checks = [
  ["/health/keys", 200, "application/json", body => JSON.parse(body).ok === true],
  ["/manifest.webmanifest", 200, "application/manifest+json", m => {
    const manifest = JSON.parse(m);
    return manifest.short_name === "Virgo" && manifest.share_target?.action === "/share-target";
  }],
  ["/", 200, "text/html", html => /<title>Virgo\b/i.test(html) && html.includes('rel="canonical" href="https://virgo.finux.tech/"')],
  ["/about", 200, "text/html", html => /<h1>/i.test(html) && html.includes("application/ld+json")],
  ["/robots.txt", 200, "text/plain", txt => txt.includes("Sitemap: https://virgo.finux.tech/sitemap.xml")],
  ["/sitemap.xml", 200, "application/xml", xml => xml.includes("<loc>https://virgo.finux.tech/about</loc>")],
  ["/frostbox", 200, "text/html", html => html.includes("next=frostbox")],
  [root, 200, "application/json", (body, site) => {
    const data = JSON.parse(body);
    return data.model === "dino" && data.base_url === site + root && data.preferred_base_url === virgo + root;
  }],
  [root + "/", 200, "text/html", html => html.includes(virgo + "/chat#fi") && html.includes(virgo + root)],
  [root + "/status", 401, "application/json", body => JSON.parse(body).error?.type === "authentication_error"],
  ...["fi/v1/models", "dino/inbox", "admin/source/status"].map(route =>
    ["/api/" + route, 401, "application/json", body => !!JSON.parse(body).error, true]),
];

async function verify(site, [path, expected, accept, matches, appRequest]) {
  const headers = { accept, "cache-control": "no-cache" };
  if (appRequest) headers["x-finux"] = "build";
  if (site === virgo && path === "/api/admin/source/status") expected = 403;
  try {
    const res = await fetch(site + path, { headers, redirect: "manual", signal: AbortSignal.timeout(10000) });
    // Cloudflare Access may challenge the admin route before the Worker sees it.
    // Validate the login destination without following it or logging signed URLs.
    if (site === legacy && path === "/api/admin/source/status" && res.status === 302) {
      const login = new URL(res.headers.get("location"));
      const valid = login.protocol === "https:" && login.hostname.endsWith(".cloudflareaccess.com") &&
        login.pathname === "/cdn-cgi/access/login/frozengpt.finux.tech" &&
        login.searchParams.get("redirect_url") === path;
      console.log(site + path, "HTTP 302", valid ? "Cloudflare Access challenge OK" : "unexpected redirect");
      return valid;
    }
    const statusOK = res.status === expected;
    const valid = statusOK && matches(await res.text(), site);
    console.log(site + path, "HTTP", res.status, valid ? "OK" : statusOK ? "unexpected response" : "expected " + expected);
    return valid;
  } catch (e) {
    console.error(site + path, e.name);
    return false;
  }
}

for (let attempt = 1; attempt <= 5; attempt++) {
  const result = await Promise.all([virgo, legacy].flatMap(site => checks.map(check => verify(site, check))));
  if (result.every(Boolean)) break;
  if (attempt === 5) throw Error("Virgo production checks failed. See the named routes above.");
  await sleep(8000);
}
