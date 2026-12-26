// Packs the site into one file, dist/worker.js.
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const at = (name) => fileURLToPath(new URL(name, import.meta.url));
const common = { bundle: true, format: 'esm', target: 'es2022', minify: true, legalComments: 'inline', nodePaths: [at('./node_modules')] };
const page = async (file) => (await build({ ...common, entryPoints: [at(file)], write: false })).outputFiles[0].text;
const files = { 'maker.js': await page('./site/maker.js'), 'copy.js': await page('./site/copy.js'), 'google.js': await page('./site/google.js') };

await build({
  ...common, entryPoints: [at('./entry.js')], outfile: at('./dist/worker.js'),
  loader: { '.html': 'text', '.css': 'text' },
  define: { MAKER_JS: JSON.stringify(files['maker.js']), COPY_JS: JSON.stringify(files['copy.js']), GOOGLE_JS: JSON.stringify(files['google.js']) },
});
