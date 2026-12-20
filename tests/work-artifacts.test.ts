import { test } from "node:test";
import assert from "node:assert/strict";
import { workFiles, workZip } from "../lib/work-artifacts.ts";

const file = (path: string, body = "") => ["```file:" + path, body, "```"].join("\n");
const sample = file("src/main.ts", "export const name = '❄';") + "\n" + file("README.md", "# Frost.it");

test("collects explicitly named files, preserving paths and UTF-8", () => {
  assert.deepEqual(workFiles(sample), [
    { path: "src/main.ts", body: "export const name = '❄';\n" },
    { path: "README.md", body: "# Frost.it\n" }
  ]);
  assert.deepEqual(workFiles("```sh\nrm example\n```"), []);
});

test("rejects unsafe paths, collisions, incomplete answers and oversized export", () => {
  for (const path of ["/etc/passwd", "../app.ts", "a/../b", "C:/data", "a\\b", ".env", "a/NUL.txt", "dir/file.", "a/.github/workflows/app.yml", "a/key.pem"]) {
    assert.equal(workZip(sample + "\n" + file(path)), null, path);
  }
  assert.equal(workZip(sample + "\n" + file("README.MD")), null);
  assert.equal(workZip(file("a") + "\n" + file("a/a.txt")), null);
  assert.equal(workZip(sample + "\n```file:unfinished.ts\nconst x = "), null);
  assert.equal(workZip(file("src/large.ts", "x".repeat(512_000))), null);
  assert.equal(workZip(Array.from({ length: 33 }, (_, i) => file(`src/a${i}.ts`)).join("\n")), null);
});

test("exports local and central ZIP entries with their exact bytes", () => {
  const bytes = workZip(sample)!;
  const view = new DataView(bytes.buffer);
  const read = new TextDecoder();
  const size = view.getUint32(18, true), nameLength = view.getUint16(26, true);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(read.decode(bytes.subarray(30, 30 + nameLength)), "src/main.ts");
  assert.equal(read.decode(bytes.subarray(30 + nameLength, 30 + nameLength + size)), "export const name = '❄';\n");
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50);
  assert.equal(view.getUint16(end + 10, true), 2);
  assert.equal(view.getUint32(view.getUint32(end + 16, true), true), 0x02014b50);
});
