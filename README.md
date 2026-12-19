# FrozenGPT (Finux Build Pro)

A multi-model engineering workspace: GPT, Claude, Grok and Gemini answer side by side in one conversation, with cross-review, team rooms and paste mode. People sign in with an **fOTR sound key**. Runs on Cloudflare Workers + D1.

## fOTR sound-key sign-in

fOTR (Fresh Off the Record, spec at fotr.finux.tech/protocol.json) encodes encrypted bytes as a 1000 Hz BPSK sine wave in a WAV file. Its demo throws the key away, so its WAV can't be recovered. FrozenGPT makes it a real identity:

1. **Create:** the browser makes an ECDSA P-256 key pair. The private key is locked with AES-256-GCM under a key derived from the user's passphrase (PBKDF2-SHA-256, 600,000 iterations, random salt). The locked packet is written as an fOTR waveform: the user's sound key `.wav`.
2. **Sign in, new device or recovery:** load the WAV and type the passphrase. The browser unlocks the key and signs a single-use server challenge bound to the site's host. The server checks the signature against the stored public key and sets an HttpOnly, SameSite=Strict session cookie.
3. **The server stores public keys only.** The account ID is `fk_` + the first 40 hex characters of SHA-256 of the public key.

Packet: `"FOTR" | v1 | kdf=1 | alg=1 | iterations u32 | salt[16] | nonce[12] | ciphertext+tag`, with the header bound as AES-GCM additional data. Code: `lib/fotr.ts`.

Losing the WAV or the passphrase means losing the account. The owner can let the person back in by approving a new sound key. **Not independently audited.**

## Plans (lib/plans.ts)

| | Free | Pro ($10/mo) | Owner |
|---|---|---|---|
| Models per question | 2 | 4 | 4 |
| Own API keys | ✓ | ✓ | ✓ |
| Included usage (server keys) | none | $5/mo hard cap, priced models only | unlimited |
| Cross-review | – | ✓ | ✓ |
| Create team rooms | join only | 10 | unlimited |
| Questions/hour | 30 | 300 | unlimited |
| History | 30 days | forever | forever |

Each model call runs `siteAccess → roomAccess → resolvePlan → checkAsk → open → chooseKey → claim → ask → save → settle`, with providers in `Promise.allSettled`. One request UUID per question, reused on retries, so nothing is paid twice.

Payments: **Stripe only** (card subscriptions + customer portal). BTCPay code in `lib/payments.ts` is switched off in `src/app.ts` (`stripeOnly`) regardless of configuration.

## Configuration (Worker settings)

| Name | Kind | Notes |
|---|---|---|
| `DB` | D1 binding | migrations in `db/` (0001, 0002, 0003, applied in order) |
| `FINUX_VAULT` | secret | 32-byte hex; encrypts saved API keys. Never regenerate it. |
| `OWNER_USER_IDS` | var | comma-separated `fk_…` account IDs |
| `MODEL_PRICES` | var | JSON, cents per million tokens: `{"openai:<model>":[in,out]}` |
| `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `XAI_API_KEY`, `GEMINI_API_KEY` | secrets, optional | used by the owner, and by Pro only for priced models |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `STRIPE_PRICE_PRO` | secrets | card payments stay off until all three are set |
| `PUBLIC_URL` | var | e.g. `https://frozengpt.finux.tech` |

Stripe webhook: `POST /api/billing/webhook/stripe` (events `customer.subscription.*`).

## Develop

```
npm install
npm test        # 44 tests: 26 freemium modules + fOTR + the Worker's routes against SQLite
npm run typecheck
npm run build   # dist/worker.js
```

## Not verified yet

- Live calls to OpenAI, Anthropic, xAI and Gemini (tests use recorded response shapes).
- Live Stripe checkout and webhooks (no Stripe account connected).
- GitHub write access and deploy requests are listed as Pro features but aren't built yet.
