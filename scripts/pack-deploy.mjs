// Packs dist/worker.js into a SQL file for D1's import endpoint, so the bundle can be
// moved to Cloudflare byte-for-byte, and prints its MD5 (import etag) and SHA-256.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
const s = readFileSync(new URL("../dist/worker.js", import.meta.url), "utf8");
let sql = "CREATE TABLE IF NOT EXISTS deploy_blob (part INTEGER PRIMARY KEY, data TEXT NOT NULL);\nDELETE FROM deploy_blob;\n";
for (let i = 0, n = 0; i < s.length; i += 20000, n++) sql += `INSERT INTO deploy_blob (part, data) VALUES (${n}, '${s.slice(i, i + 20000).replaceAll("'", "''")}');\n`;
const out = process.argv[2] ?? "deploy.sql";
writeFileSync(out, sql);
console.log(JSON.stringify({ file: out, md5: createHash("md5").update(sql).digest("hex"), sha256: createHash("sha256").update(s).digest("hex"), bytes: s.length }));
