// Public production checks. Never send credentials or print response bodies.
import { setTimeout as sleep } from "node:timers/promises";

const site = "https://frozengpt.finux.tech";
const checks = [
  ["/manifest.webmanifest", 200, "application/manifest+json", m => {
    const manifest = JSON.parse(m);
    return manifest.short_name === "Virgo" && manifest.share_target?.action === "/share-target";
  }],
  ["/", 200, "text/html", html => /<title>Virgo<\/title>/i.test(html)],
  ["/frostbox", 200, "text/html", html => html.includes("next=frostbox")],
  ...["fi/v1/models", "dino/inbox", "admin/source/status"].map(route =>
    ["/api/" + route, 401, "application/json", body => !!JSON.parse(body).error]),
];

async function verify([path, expected, accept, matches]) {
  const headers = { accept, "cache-control": "no-cache" };
  if (path.startsWith("/api/")) headers["x-finux"] = "build";
  try {
    const res = await fetch(site + path, { headers, redirect: "manual", signal: AbortSignal.timeout(10000) });
    // Cloudflare Access may challenge the admin route before the Worker sees it.
    // Validate the login destination without following it or logging signed URLs.
    if (path === "/api/admin/source/status" && res.status === 302) {
      const login = new URL(res.headers.get("location"));
      const valid = login.protocol === "https:" && login.hostname.endsWith(".cloudflareaccess.com") &&
        login.pathname === "/cdn-cgi/access/login/frozengpt.finux.tech" &&
        login.searchParams.get("redirect_url") === path;
      console.log(path, "HTTP 302", valid ? "Cloudflare Access challenge OK" : "unexpected redirect");
      return valid;
    }
    const statusOK = res.status === expected;
    const valid = statusOK && matches(await res.text());
    console.log(path, "HTTP", res.status, valid ? "OK" : statusOK ? "unexpected response" : "expected " + expected);
    return valid;
  } catch (e) {
    console.error(path, e.name);
    return false;
  }
}

for (let attempt = 1; attempt <= 5; attempt++) {
  const result = await Promise.all(checks.map(verify));
  if (result.every(Boolean)) break;
  if (attempt === 5) throw Error("Virgo production checks failed. See the named routes above.");
  await sleep(8000);
}
