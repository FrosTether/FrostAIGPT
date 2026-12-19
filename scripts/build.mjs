// Bundles the browser app and the Worker into dist/worker.js.
import { build } from "esbuild";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";

const root = new URL("..", import.meta.url).pathname;
const client = await build({ entryPoints: [root + "src/client/main.ts"], bundle: true, format: "iife", target: "es2022", minify: true, write: false });
const virtuals = {
  "virtual:html": readFileSync(root + "src/client/index.html", "utf8"),
  "virtual:css": readFileSync(root + "src/client/app.css", "utf8"),
  "virtual:js": client.outputFiles[0].text,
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
