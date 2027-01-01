# Finux

A multi-model engineering workspace: GPT, Claude, Grok, Gemini and Meta Muse answer side by side in one conversation, with cross-review, team rooms and paste mode. People sign in with an **fOTR sound key**. Runs on Cloudflare Workers + D1.

## fOTR sound-key sign-in

fOTR (Fresh Off the Record, spec at fotr.finux.tech/protocol.json) encodes encrypted bytes as a 1000 Hz BPSK sine wave in a WAV file. Its demo throws the key away, so its WAV can't be recovered. FrozenGPT makes it a real identity:

1. **Create:** the browser makes an ECDSA P-256 key pair. The private key is locked with AES-256-GCM under a key derived from the user's passphrase (PBKDF2-SHA-256, 600,000 iterations, random salt). The locked packet is written as an fOTR waveform: the user's sound key `.wav`.
2. **Sign in, new device or recovery:** load the WAV and type the passphrase. The browser unlocks the key and signs a single-use server challenge bound to the site's host. The server checks the signature against the stored public key and sets an HttpOnly, SameSite=Strict session cookie.
3. **The server stores public keys only.** The account ID is `fk_` + the first 40 hex characters of SHA-256 of the public key.

Packet: `"FOTR" | v1 | kdf=1 | alg=1 | iterations u32 | salt[16] | nonce[12] | ciphertext+tag`, with the header bound as AES-GCM additional data. Code: `lib/fotr.ts`.

Losing the WAV or the passphrase means losing the account. The owner can let the person back in by approving a new sound key. **Not independently audited.**

## Plans (lib/plans.ts)

| | Free | Light ($5/mo) | Pro ($12.99/mo) | Owner |
|---|---|---|---|---|
| Models per question | 2 | 3 | 5 | 5 |
| Own API keys | ✓ | ✓ | ✓ | ✓ |
| Included usage on the owner's keys | none | $2.50 a month | $6.50 a month | unlimited |
| Cross-review | – | ✓ | ✓ | ✓ |
| Create team rooms | join only | 1 | 10 | unlimited |
| Questions/hour | 30 | 100 | 300 | unlimited |
| History | 30 days | 90 days | forever | forever |

Included usage is half of each plan's price rounded to the nearest cent, so every paid plan keeps a margin. It is off until the Worker has `INCLUDED_USAGE=on`, and it only covers models listed in `MODEL_PRICES`; anything else needs the person's own key. A person's own key is always used first. Included usage is paced fairly: by any day of the month a person can have used at most that day's share of their monthly amount, and any share they skip carries forward.

Each model call runs `siteAccess → roomAccess → resolvePlan → checkAsk → open → chooseKey → claim → ask → save → settle`, with providers in `Promise.allSettled`. One request UUID per question, reused on retries, so nothing is paid twice.

Payments: **Stripe only** (card subscriptions + customer portal). BTCPay code in `lib/payments.ts` is switched off in `src/app.ts` (`stripeOnly`) regardless of configuration.

## Files and GitHub

- **Attach** text and code files (up to 200,000 characters each) and screenshots (PNG, JPEG or WebP, shrunk on the device to under 1 MB), up to 6 files per question. You can drag them in, paste them, or pick them.
- Text files go to every model inside the question and stay in the conversation's context. Images go to every model with the question they were attached to; later turns see only `[Image attached earlier: name]`.
- **GitHub:** paste a link to a file in a public repo, and its text is attached the same way.
- Files are stored in D1 (`attachments`) and served at `/api/file/:id`, only to people who can see the room.
- PDFs aren't supported yet.

## Install and Android

FrozenGPT is an installable web app: it has a manifest, icons, a service worker that caches the app's own files (never `/api/`), and an Install button. To wrap it as a Play Store app (Trusted Web Activity), follow [docs/ANDROID.md](docs/ANDROID.md); the site's Android app link turns on when `ANDROID_PACKAGE` and `ANDROID_CERT_SHA256` are set.

## Configuration (Worker settings)

| Name | Kind | Notes |
|---|---|---|
| `DB` | D1 binding | migrations in `db/` (0001–0017, applied in order; 0017 lets the usage ledger record Groq) |
| `FINUX_VAULT` | secret | 32-byte hex; encrypts saved API keys. Never regenerate it. |
| `OWNER_USER_IDS` | var | comma-separated `fk_…` account IDs |
| `MODEL_PRICES` | var | JSON, cents per million tokens: `{"openai:<model>":[in,out]}` |
| `INCLUDED_USAGE` | var, optional | `on` lets Light and Pro spend their included usage on the owner's keys (priced models only) |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY`, `META_API_KEY`, `GROQ_API_KEY` | secrets, optional | owner only; customers always use their own keys |
| `STRIPE_WEBHOOK_SECRET` | secret | required for either Stripe mode |
| `STRIPE_PAYMENT_LINK`, `STRIPE_PAYMENT_LINK_ID` | vars | Pro buy.stripe.com URL and its matching plink_ identifier |
| `STRIPE_PORTAL_LINK` | var | Stripe portal login URL for Payment Link customers |
| `STRIPE_SECRET_KEY`, `STRIPE_PRICE_PRO` | secret and var | optional API checkout mode takes precedence when both are set |
| `PUBLIC_URL` | var | e.g. `https://frozengpt.finux.tech` |
| `ANDROID_PACKAGE`, `ANDROID_CERT_SHA256` | vars, optional | turn on `/.well-known/assetlinks.json` for the Android app |
| `ANDROID_COOKIE_CERT_SHA256` | var, optional | adds Cookie's Android app (`tech.finux.cookie`) to the same file |
| `GITHUB_TOKEN` | secret, optional | owner source panel: fine-grained token for this repo only (Contents and Pull requests read/write, Checks read) |
| `SOURCE_REPO`, `SOURCE_BRANCH` | vars, optional | default `FrosTether/FrostAIGPT` and `main` |
| `FROZEN_AI_URL` | var, optional | https base of the real Frozen AI server (OpenAI-compatible, e.g. `https://ai.finux.tech/v1`). Unset: the stand-in router |
| `FROZEN_AI_KEY`, `FROZEN_AI_MODEL` | secret and var, optional | that server's secret, and its model name (default `frozen-ai`) |
| `GEMINI_PLANNER_KEY` | secret, optional | a Gemini key that plans Auto for people who haven't connected their own Gemini key. The owner pays for those planning calls. Unset: only people with their own Gemini key get Gemini's plan |
| `GEMINI_PLANNER_MODEL` | var, optional | Gemini model that plans when the person hasn't picked one (default `gemini-2.5-flash`) |

Send `checkout.session.completed`, `checkout.session.async_payment_succeeded` and `customer.subscription.*` events to `POST /api/billing/webhook/stripe`. Use the same Stripe mode for all settings. The Payment Link flow requires a paid USD subscription at the plan price in `lib/plans.ts` (Light $5, Pro $12.99 a month) with the account reference and a signed subscription period. Coupons and free trials are unsupported in this flow. Configure the customer portal before collecting payments. Apply migrations through 0007 or later before releasing the Worker. Verify the link ID and URL belong to the same monthly price. Configure the signed endpoint and portal before setting the link ID. A redirect alone never grants access.

## Gemini, the planner

In **Auto**, Gemini decides the plan and the token budget for each question (`lib/gemini-plan.ts`). It doesn't answer. It picks which connected AIs answer (within the plan's limit), how many reply tokens each gets (128 to 4,096), how much of the earlier chat is sent (none, short, normal or long), whether two answers get merged, and a short plan the answering AIs follow. Gemini runs on the person's own Gemini key, the owner's `GEMINI_API_KEY` on the owner plan, or `GEMINI_PLANNER_KEY` when set. With no key, or if Gemini fails or takes over 8 seconds, Auto falls back to Frozen AI's routing below.

## Frozen AI, the engine

Frozen AI is the engine under **Auto**, the default system. It isn't a model you pick. For each question it:

1. **Picks the AIs.** The browser sends every ticked AI the person has connected (`mode: "frozen"`). Frozen AI sends easy questions to one and harder ones (code, critique, long questions, Build) to two, never more than the plan allows, and never an AI without a key on that account.
2. **Merges the answers.** When two or more answer, it writes one answer from the best parts of each, shown first as **❄ Frozen AI** with the separate answers in the other tabs.
3. **Learns from 👍 and 👎.** Each person's votes move which AI it picks for that kind of question (writing, code, visual, critique, ideas, general). Votes are sealed per person in `frozen_learn` (AES-GCM under `FINUX_VAULT`, migration 0015) and never pooled. `GET /api/frozen` shows what it learned, `DELETE /api/frozen` forgets it.

Until the real model (FrosTether/frozen-ai) is online, a **stand-in** does this: routing uses the question's kind and the person's votes (free, no AI call), and the first AI it picked writes the merged answer on the person's own key (one extra call). Set `FROZEN_AI_URL` to the real server and both steps go to it, falling back to the stand-in if it's down. Code: `lib/frozen.ts`.

### The AIs Auto can pick

Six AIs, each on the person's own key: Claude, GPT, **Grok** (xAI), Gemini, **Muse** (Meta's own models) and **Groq** (very fast hosted open models, Meta's **Llama** first, then gpt-oss). Groq keys start `gsk_` and come from console.groq.com/keys.

Auto, rebuilt Dec 30 (`lib/frozen.ts`, used by both Gemini's plan and Frozen AI's routing):

- **Profiles.** Each AI has a short "good at" line and a speed (`PROFILES`). Gemini's planner and the real Frozen AI router both see them.
- **Quick lane.** A short plain question (chat or ideas, 280 characters or less, no code, files or Build) goes to Groq first. A person's 👎 on Groq for that kind of question can still move it back.
- **Second opinion from another company.** When two AIs answer, the second is from a different family (Muse and Llama on Groq count as Meta; gpt-oss on Groq counts as OpenAI).
- **Skip failing AIs.** An AI whose last two calls on that account in the last 15 minutes both failed (bad key, no credits) is left out, unless it's the only one. Retrying the same question still goes to the same AIs.

On **Free**, Auto is the only system. Choosing the AIs yourself (one on its own, side by side, chains, Runner) is part of Light and Pro (`pickModels` in `lib/plans.ts`). FrostWAIV on its own, Cookie and the MCP tool are unchanged.

## Cookie, the personal assistant

Cookie is a personal assistant on the same accounts, sound keys and AI keys: `/cookie` on every address, and `/` on `cookie.finux.tech` once that address points at this Worker (`lib/cookie.ts`, `COOKIE_HOSTS`).

- **Today:** what's due, what's coming up, to-dos, and **My day**, a short summary from your AIs.
- **Talk:** type or speak (Chrome on Android). Cookie asks the first AI you have a key for, Gemini first, and keeps its own chat history (room `cookie`, not in LibreTY's chat list). Saying "remind me…", "note…" or "that's done" saves or finishes items: the AI ends its reply with `[[remind|time|text]]`-style lines, which the server reads (`parseActions`), saves to your own list only, and the page hides.
- **Lists:** reminders, to-dos and notes in D1 (`cookie_items`, migration 0010). Reminders ring while Cookie is open; **Add to calendar** gives a calendar file so the phone alerts when it's closed.
- **Android:** `android/cookie` and the **Cookie Android app** workflow build `tech.finux.cookie`, with an extra entry for Android's assist action, so Cookie can be picked under Settings > Apps > Default apps > Digital assistant app. Holding the home button then opens Cookie listening. Run it after Cookie is live (Bubblewrap downloads its icons), and set `ANDROID_COOKIE_CERT_SHA256` to hide Chrome's address bar.
- Apply migration 0010 before releasing a Worker with Cookie.

## User portal and owner admin panel

- **Portal** (`/portal`, and `/` on menthol.finux.tech once that address points at this Worker): account ID, plan and billing, usage this hour, API keys and team rooms on one page. `/chat` opens the chat on the portal's address. The portal host list is in `lib/portal.ts`.
- **Admin panel** (`/admin`, owner only): shows what's live and the latest FAM runs, lists open pull requests with their checks, and lets the owner edit files in the browser. Edits never touch the live site directly: **Propose change** commits them to a new `admin/…` branch and opens a pull request, FAM tests it, and **Merge** (only when every check passed, at the exact commit shown) squash-merges it into `main`, which deploys it.
- Reading needs the owner's session. Proposing, merging and closing also need a fresh sound-key signature (the admin unlock), good for 15 minutes on that session only. Files under `.github/` can't be changed from the panel. Code: `lib/source.ts`, tests: `tests/source.test.ts`.

## Develop

```
npm install
npm test        # tests: freemium modules, fOTR, and the Worker's routes against SQLite
npm run test:mobile  # set CHROMIUM_PATH if Chromium is outside /usr/bin
npm run typecheck
npm run build   # dist/worker.js
```

## Not verified yet

- Live calls to OpenAI, Anthropic, xAI, Gemini and Meta Model API (tests use recorded response shapes).
- Live Stripe checkout and webhooks (no Stripe account connected).
- GitHub write access and deploy requests are listed as Pro features but aren't built yet.

## Use FrozenGPT inside ChatGPT (or Claude)

FrozenGPT is also a remote MCP server at `https://frozengpt.finux.tech/mcp` with OAuth 2.1 sign-in
(dynamic client registration, PKCE S256). In ChatGPT on the web: chatgpt.com/plugins → + → Add custom MCP server,
enter that URL, choose OAuth, then Create as a plugin. ChatGPT opens FrozenGPT; sign in with your sound key and tap Allow.
Then type @ in a ChatGPT chat and pick FrozenGPT.
Tools: `ask_frozengpt` (asks your own AIs with your own keys; `ai` = auto, team, claude, gpt, grok, gemini, muse)
and `recent_frozengpt_answers`. Tokens are HMAC-signed with FINUX_VAULT (1 h access, 30 day refresh). Migration 0006 adds grant tracking. Previously issued app tokens require reconnecting. Rotation and revocation leave browser sessions and sound keys separate.

## Claude plugin

Install Finux in Claude Code in one step:

```
/plugin install finux --marketplace FrosTether/frostaigpt
```

On older Claude Code: `/plugin marketplace add FrosTether/FrostAIGPT`, then `/plugin install finux@finux`.

Then run `/mcp`, pick `finux` and sign in with your sound key. The plugin (`plugins/finux`) holds only the public MCP link `https://frozengpt.finux.tech/mcp`, a how-to skill and the `/finux:ask-team` command. In Claude.ai or the Claude app, add the same link under Settings > Connectors > Add custom connector.

## Run an independent node

See [Frost.it Local](node/README.md) for the standalone open-weight model recipe and optional direct-message Signal bridge. The Worker serves the guide and client files under `/local`. It has no access to your Signal account or local model.

## API governor

Open the drawer to select Auto, Save or Full. Auto uses 18,000 characters of prior history for chat and 48,000 for heavier requests. Save, or Auto at 80% of the hourly limit, uses 6,000. The prior history allowance scales down with the square root of the provider count. The current question, its attachments and the current chain or review are added outside that allowance. Provider-specific context limits still apply. Full restores the previous 60-post window and 2,000 output-token cap. These settings manage request size, not a guaranteed monetary limit. History remains in D1.

## License

Finux / FrozenGPT is free software under the GNU Affero General Public License v3.0 or later (see LICENSE).
If you run a modified version as a network service, the AGPL requires you to offer your users its full source code.
Copyright (C) 2026 Jacob T. Frost (FrosTether). The names Finux, FrozenGPT, Frost.it and FrostQoin are not licensed for use by others.
