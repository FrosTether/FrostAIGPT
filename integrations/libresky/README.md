# LibreSky for FrostBox

This is the server adapter for the FrostBox chat and default voice persona. Existing Twilio numbers, webhook routing, facility prompts, speech engines and saved caller profiles stay under the host's control. This code does not call anyone.

## Set up the two model buttons

1. Apply the FrostAIGPT changes to a review branch. Apply db/0016_libresky.sql to the target D1 database before deploying the updated LibreTY Worker and client together. Sign in as the owner at the existing LibreTY address. Under **Connect your AIs → LibreSky · FrostBox keys**, choose one connected model provider. Check the model name and cost before creating a 30-day grant. Copy it once into the FrostBox server secret FROSTBOX_GPT_KEY. Replace or revoke it on the same screen. No pasted session cookie is required. Only an owner can issue keys. One key per owner, 20 attempts per UTC hour, one provider per request, no retries. This uses your provider credit separately from LibreTY's chat ledger.
2. Follow LIBRESKY.md in the frozen-ai change to start your local model and expose the single protected route over HTTPS. Use the same dedicated FROSTBOX_AI_KEY on that server and in FrostBox. Set FROSTBOX_AI_URL in FrostBox to the model server's HTTPS origin without /v1. Do not use a vault passphrase, personal login, Inkbox key or a public demo endpoint.
3. Import libresky.mjs in the **server** of the actual Grok Build FrostBox project. Keep all secrets out of browser code. Use the existing authenticated console for admin tests. Allow only authorized users and restrict call duration, concurrent use and costs before connecting paid models. Use readiness(process.env) for the two setup labels. These are configuration checks only. Mark each route verified only after a successful authenticated test response.

## Grok Build integration

Use one session per call or independent chat. Map the two existing button values to frozen-ai and frozengpt. Keep other models' existing adapters. Read the profile only after the caller is identified. Store a style only when that user requests it. Never save raw speech, private messages or call transcripts as training examples here.

```js
import { session, readiness } from "./libresky.mjs";
const labels = readiness(process.env);
const call = session(process.env, verifiedProfile?.style ?? "salvador");
const { name, greeting, system } = call.persona();
// Pass greeting to the current TTS engine once, after the ordinary call setup.
// With the other five providers use call.persona().system as their persona.
// On each authorized Frozen request use the same per-call session.
const reply = await call.answer(selectedModel, currentText);
```

Apply Salvador to the default assistant greeting and prompt together, including the old default Luna branch if present. Keep explicit saved choices and the separate Lunic override intact. Switching style by voice on the Frozen routes accepts “switch to Luna”, “switch to Salvador”, “switch to teacher”, “speak plainly” and “reset my style”. For an explicit menu selection call select("plain") or select("salvador") on that session. Each call starts fresh by default. No model weights change. A voice persona does not replace the underlying TTS voice.

## Acceptance

Run node --test integrations/libresky/test.mjs and node --test tests/app.test.ts in FrostAIGPT. Run the frozen-ai tests as described there. Use the signed-in simulator to test each model separately, a style switch and another fresh call. Verify the Twilio number and inbound webhook in the owner console before reporting any live phone number. Do not use automatic group fan-out. Check the owner console's existing retention settings separately.
