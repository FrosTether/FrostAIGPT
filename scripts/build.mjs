// Bundles the browser app and the Worker into dist/worker.js.
import { build } from "esbuild";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";

const root = new URL("..", import.meta.url).pathname;
const client = await build({ entryPoints: [root + "src/client/main.ts"], bundle: true, format: "iife", target: "es2022", minify: true, write: false });
const css = readFileSync(root + "src/client/app.css", "utf8");
const cookieClient = await build({ entryPoints: [root + "src/client/cookie.ts"], bundle: true, format: "iife", target: "es2022", minify: true, write: false });
const buildId = createHash("sha256").update(client.outputFiles[0].text + css + cookieClient.outputFiles[0].text).digest("hex").slice(0, 12);
const icon = (n) => readFileSync(root + `src/client/icons/${n}`).toString("base64");
const nodeFile = (name) => readFileSync(root + "node/" + name, "utf8");
const local = await build({ entryPoints: [root + "node/main.ts"], platform: "node", format: "esm",
  target: "node24", write: false, bundle: true, banner: { js: "/*\n" + nodeFile("LICENSE") + "\n*/" } });
const virtuals = {
  "virtual:local": JSON.stringify({
    "/amber": readFileSync(root + "src/client/amber.html", "utf8"),
    "/amber.js": readFileSync(root + "src/client/amber.js", "utf8"),
    "/qoinweaver": readFileSync(root + "src/client/qoinweaver.html", "utf8"),
    "/qoinweaver.css": readFileSync(root + "src/client/qoinweaver.css", "utf8"),
    "/qoinweaver.js": readFileSync(root + "src/client/qoinweaver.js", "utf8"),
    "/qoinweaver/core.mjs": readFileSync(root + "src/client/qoinweaver/core.mjs", "utf8"),
    "/qoinweaver/worker.mjs": readFileSync(root + "src/client/qoinweaver/worker.mjs", "utf8"),
    "/local": nodeFile("index.html"),
    "/local/frostit.mjs": local.outputFiles[0].text,
    "/local/Modelfile": nodeFile("Modelfile"),
    "/local/README.md": nodeFile("README.md"),
    "/local/LICENSE": nodeFile("LICENSE"),
  }),
  "virtual:html": readFileSync(root + "src/client/index.html", "utf8"),
  "virtual:css": css,
  "virtual:js": client.outputFiles[0].text,
  "virtual:sw": readFileSync(root + "src/client/sw.js", "utf8").replace("__BUILD__", buildId),
  "virtual:manifest": readFileSync(root + "src/client/manifest.webmanifest", "utf8"),
  "virtual:cookie": JSON.stringify({
    html: readFileSync(root + "src/client/cookie.html", "utf8"),
    js: cookieClient.outputFiles[0].text,
    css: readFileSync(root + "src/client/cookie.css", "utf8"),
  }),
  "virtual:icons": JSON.stringify({
    "/icon-192.png": icon("icon-192.png"), "/icon-512.png": icon("icon-512.png"),
    "/icon-maskable-512.png": icon("icon-maskable-512.png"), "/apple-touch-icon.png": icon("apple-touch-icon.png"),
    "/cookie-192.png": icon("cookie-192.png"), "/cookie-512.png": icon("cookie-512.png"), "/cookie-maskable-512.png": icon("cookie-maskable-512.png"),
  }),
};
mkdirSync(root + "dist", { recursive: true });
await build({
  entryPoints: [root + "src/worker.ts"], bundle: true, format: "esm", target: "es2022", minify: true,
  outfile: root + "dist/worker.js",
  plugins: [{ name: "virtual", setup(b) {
    b.onResolve({ filter: /^virtual:/ }, (a) => ({ path: a.path, namespace: "virtual" }));
    b.onLoad({ filter: /.*/, namespace: "virtual" }, (a) => ({ contents: virtuals[a.path], loader: "text" }));
  } }],
});
writeFileSync(root + "dist/client.js", virtuals["virtual:js"]);
console.log("built dist/worker.js", readFileSync(root + "dist/worker.js").length, "bytes");
