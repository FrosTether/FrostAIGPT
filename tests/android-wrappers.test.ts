import { test } from "node:test";
import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";

test("Android wrappers have distinct package IDs and launch pages", () => {
  const manifests = globSync("android/**/twa-manifest.json").sort();
  assert.ok(manifests.length, "Expected Android web app manifests");
  const owners = new Map<string, string>();
  for (const path of manifests) {
    const { packageId, host, startUrl } = JSON.parse(readFileSync(path, "utf8"));
    for (const value of [packageId, host, startUrl]) {
      assert.ok(typeof value === "string" && value.trim(), "Missing wrapper identity in " + path);
    }
    const url = new URL(startUrl, "https://" + host);
    // Source attribution and a trailing slash do not make a new app.
    url.searchParams.delete("source");
    url.searchParams.sort();
    url.pathname = url.pathname.replace(/\/+$/, "") || "/";
    for (const id of [packageId, url.href]) {
      assert.ok(!owners.has(id), path + " duplicates " + owners.get(id) + " (" + id + "). Update the existing wrapper or document an intentional variant in this test.");
      owners.set(id, path);
    }
  }
});
