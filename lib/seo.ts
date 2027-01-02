// Search engine basics for Virgo: robots.txt, sitemap.xml and a public page that says what Virgo is.
// The same app answers on several Finux addresses. Search engines are pointed at one of them
// (VIRGO_ORIGIN) so the copies count as one site instead of competing with each other.
import { VIRGO_ORIGIN } from "./portal.ts";

export const CANONICAL_ORIGIN = VIRGO_ORIGIN;

/** Public pages worth listing. Signed-in views (/chat, /portal, /admin) and the API stay out. */
export const SITEMAP_PATHS = ["/", "/about"];

export const SEO_TITLE = "Virgo · Ask GPT, Claude, Gemini and Grok side by side";
export const SEO_DESCRIPTION =
  "Virgo is an open source AI workspace from Finux. Ask several AI models at once, compare and cross-check their answers, share team rooms, and sign in with a sound key instead of a password. Free to start.";

export function robotsTxt(): string {
  return [
    "User-agent: *",
    "Allow: /",
    "Disallow: /api/",
    "Disallow: /admin",
    "Disallow: /card/",
    "Disallow: /share-target",
    "",
    `Sitemap: ${CANONICAL_ORIGIN}/sitemap.xml`,
    "",
  ].join("\n");
}

export function sitemapXml(): string {
  const urls = SITEMAP_PATHS.map((p) => `  <url><loc>${CANONICAL_ORIGIN}${p}</loc></url>`).join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls}\n</urlset>\n`;
}

/** Structured data so search engines know Virgo is a web app from Finux. */
export function structuredData(): string {
  return JSON.stringify({
    "@context": "https://schema.org",
    "@type": "WebApplication",
    name: "Virgo",
    url: CANONICAL_ORIGIN + "/",
    description: SEO_DESCRIPTION,
    applicationCategory: "ProductivityApplication",
    operatingSystem: "Any (web browser), Android",
    isAccessibleForFree: true,
    offers: { "@type": "Offer", price: "0", priceCurrency: "USD", description: "Free plan" },
    license: "https://www.gnu.org/licenses/agpl-3.0.html",
    codeRepository: "https://github.com/FrosTether/FrostAIGPT",
    publisher: { "@type": "Organization", name: "Finux", url: "https://finux.tech/" },
  }).replace(/</g, "\\u003c");
}

export const ABOUT_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

/** The public page: readable without JavaScript or an account, large type, high contrast. */
export function aboutPage(): string {
  const url = CANONICAL_ORIGIN + "/about";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${SEO_TITLE}</title>
<meta name="description" content="${SEO_DESCRIPTION}">
<link rel="canonical" href="${url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Virgo by Finux">
<meta property="og:title" content="${SEO_TITLE}">
<meta property="og:description" content="${SEO_DESCRIPTION}">
<meta property="og:url" content="${url}">
<meta property="og:image" content="${CANONICAL_ORIGIN}/icon-512.png">
<meta name="twitter:card" content="summary">
<meta name="twitter:title" content="${SEO_TITLE}">
<meta name="twitter:description" content="${SEO_DESCRIPTION}">
<meta name="twitter:image" content="${CANONICAL_ORIGIN}/icon-512.png">
<link rel="icon" href="/icon-192.png" type="image/png">
<script type="application/ld+json">${structuredData()}</script>
<style>
  :root { color-scheme: light; }
  body { margin: 0; background: #fff; color: #111; font: 20px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  main { max-width: 860px; margin: 0 auto; padding: 32px 22px 64px; }
  h1 { font-size: 2.4em; line-height: 1.15; margin: .4em 0 .3em; }
  h2 { font-size: 1.5em; margin: 1.6em 0 .4em; }
  p, li { max-width: 40em; }
  ul { padding-left: 1.2em; }
  li { margin: .45em 0; }
  .logo { font-size: 1.3em; font-weight: 800; }
  .cta { display: inline-block; margin: 18px 12px 0 0; padding: 16px 28px; border-radius: 12px; font-weight: 700; font-size: 1.1em; text-decoration: none; }
  .go { background: #0b57d0; color: #fff; }
  .alt { border: 3px solid #0b57d0; color: #0b57d0; }
  a { color: #0b57d0; }
  footer { margin-top: 48px; padding-top: 20px; border-top: 2px solid #ddd; font-size: .9em; color: #333; }
</style>
</head>
<body>
<main>
<div class="logo">♍︎ Virgo</div>
<h1>Ask GPT, Claude, Gemini and Grok at the same time</h1>
<p>Virgo is an open source AI workspace from Finux. Type one question and get answers from several AI models side by side, so you can compare them, catch mistakes and keep the best one.</p>
<a class="cta go" href="/">Open Virgo free</a>
<a class="cta alt" href="https://github.com/FrosTether/FrostAIGPT">See the source code</a>

<h2>What you can do with Virgo</h2>
<ul>
  <li><strong>Several AIs, one chat:</strong> GPT, Claude, Gemini, Grok, Meta Muse and Groq answer in the same conversation.</li>
  <li><strong>Auto mode:</strong> Virgo picks the right models for each question and merges their answers.</li>
  <li><strong>Cross-review:</strong> have one model check another model's answer before you trust it.</li>
  <li><strong>Team rooms:</strong> share a conversation with your team and work on it together.</li>
  <li><strong>Files and code:</strong> attach text, code and screenshots, or paste a link to a file in a public GitHub repo.</li>
  <li><strong>Your own keys:</strong> connect your own OpenAI, Anthropic, Google, xAI, Meta or Groq key, and your key is always used first.</li>
  <li><strong>Installable app:</strong> add Virgo to your phone or desktop home screen like a normal app.</li>
</ul>

<h2>Sign in without a password</h2>
<p>Virgo uses an fOTR sound key: a small audio file plus a passphrase that only you know. The server stores public keys only, so there is no password database to leak.</p>

<h2>DINO and Frozen Intelligence</h2>
<p>DINO is Virgo's own built-in assistant. It answers from Virgo's lessons on the server and never calls a paid model. Developers can reach it through the FI API.</p>

<h2>Free to start</h2>
<p>The free plan lets you ask more than one model per question with your own keys. Paid plans add more models per question, cross-review, more team rooms and longer history.</p>
<a class="cta go" href="/">Start with Virgo</a>

<footer>
  <p>Virgo is made by <a href="https://finux.tech/">Finux</a> and is open source under the AGPL-3.0 license.</p>
</footer>
</main>
</body>
</html>
`;
}
