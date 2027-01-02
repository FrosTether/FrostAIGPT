# Virgo 2027

Open [Virgo](https://virgo.finux.tech/) with your existing account. DINO is the first selection on the first visit after the upgrade. Ask “Who are you?” for a built-in lesson.

Tap the model name at the top to choose a single model. The quick picker includes DINO and up to 11 distinct provider and model pairs from connected catalogs. The list starts with one per provider, then cycles through additional versions. Availability depends on the account, provider catalogs and plan. Choosing a model does not submit a question. Existing Team, Runner and Auto limits still apply.

DINO matches the current question to starter or uploaded FrostWAIV lessons on the Worker. It cannot reason beyond those lessons. A miss stays on the Worker. Virgo saves in-app chat to the current room. When you later choose an outside provider, recent room context can go to that provider. Start a new chat to keep those conversations separate.

## FI v1 for trusted clients

Open the [FI setup guide](https://virgo.finux.tech/api/fi/v1) or go straight to [FI settings](https://virgo.finux.tech/chat#fi). Sign in with your existing sound key. Choose **Test DINO** to send “Who are you?” through the FI API without copying a token. This check uses a temporary bearer token and leaves chat history unchanged.

The old address `https://frozengpt.finux.tech/api/fi/v1` still works. Each address has its own browser session and FI tokens. When switching, sign in on the new address and get a fresh token there. Admin tools remain on the original address behind Cloudflare Access.

From the menu, open **Connect your AIs · FI API → Frozen Intelligence → FI API for other apps**. Use **Copy 5-minute FI token** in a trusted environment. Paste the token only into your FI client’s bearer credential field. Never paste a sound key, account ID or FI token into another provider’s form. The temporary credential expires with its issuing session or after five minutes, whichever comes first.

| Client setting | Value |
| --- | --- |
| Base URL | `https://virgo.finux.tech/api/fi/v1` |
| Model | `dino` |
| Authentication | Bearer token |
| Streaming | Off |

A public `GET` or `HEAD` at the exact base URL, with or without the trailing slash, needs no token. Browsers requesting HTML get the setup guide. Other clients get JSON with the local base URL, preferred address, model and setup link. This describes the API configuration. Use the signed-in test to verify DINO can answer.

Use `GET /models` for discovery, `GET /status` for engine information and `POST /chat/completions` for a single text answer. For example, send the following JSON body.

```json
{"model":"dino","messages":[{"role":"user","content":"What is Virgo?"}],"stream":false}
```

Read `choices[0].message.content` and `fi.matched`. This subset of Chat Completions uses only the final user text. It does not support tools, streaming, files, token budgeting or multi-turn reasoning. External FI requests never write to chat history or invoke paid models. A client with an FI token can query the shared site lessons. Keep private material out of those lessons.

## FrostBox

[FrostBox](https://virgo.finux.tech/frostbox) uses the same Virgo session on this host. **Switch account** returns to the inbox after sign-in with the designated owner's existing key. The original WAV passphrase unlocks the file locally. DINO has no separate password. If the page reports an owner configuration error, the operator must verify the Worker’s designated inbox owner is on the existing owner list. Changing the owner does not transfer encrypted inbox records.
