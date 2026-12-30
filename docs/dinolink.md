# FrostBox for DinoLink

The Worker serves a private prompt inbox at `/frostbox` and `/dinolink`. The public home stays unchanged. Use the existing Finux host for the first check. On a separately hosted DinoLink domain, route only those paths, the two Dino assets, and `/api/dino/*` along with the same-origin Finux sign-in and session routes. Alternatively link from the waitlist to the Finux-hosted inbox. This change does not bind a domain, purchase a number, or reconfigure a carrier.

## Before connecting

1. Apply `db/0016_dinolink.sql` to the same D1 database as the app. The repository deploy job does not run migrations. Keep the original FINUX_VAULT. Use the existing OWNER_USER_IDS, with DINO_OWNER_ID set to one member if more than one exists.
2. Sign in at `/portal` on the same origin with the owner's sound key, then refresh FrostBox. Add a personal xAI key for private drafts or spoken answers. Use an available text model ID for DINO_VOICE_MODEL. The voice service uses a single short request per turn with no tools. A missing key leaves message taking available. The model never sees inbox entries other than the prompt selected for drafting.
3. Store credentials, allowlists, numbers and routing choices privately as Worker secrets. Use international E.164 numbers. Never copy secrets into a prompt, URL, PR, or browser script. Rotate any previously exposed credentials. A configured flag is not a successful connectivity test.
4. Test with synthetic events and a separate approved line before switching production traffic. Never assign two handlers to the same inbound event. Preserve the existing Grokbot voice route unless intentionally migrating. Check caller disclosure, consent, facility permission for automated assistance, speech processing, and any message taking before enabling voice.

## Phone

Configure DINO_TWILIO_SID, DINO_TWILIO_TOKEN, DINO_VOICE_LINE and DINO_VOICE_MODEL. Keep the incoming line separate from the owner's phone. Use POST for both Twilio callbacks and preserve the signed public URL exactly.

| Endpoint | Purpose |
| --- | --- |
| /api/dino/voice/incoming | Incoming voice webhook. DINO_DIRECT_FROM optionally permits one regular caller to reach the AI disclosure directly. DINO_GTL_FROM is reserved for the permitted facility line. |
| /api/dino/voice/status | Call completion callback. Clears context after disconnection. |
| /api/dino/in/sms | Inbound messages to DINO_LINE from a sender in DINO_SENDERS. No automatic SMS answer. |

For an approved free-call menu, set DINO_GTL_FREE_MENU to the exact announcement. The two recognized openings are “This is a free call” and “There is no charge for this call”, followed by “to accept this call press zero” or its equivalent single digit. The example is synthetic. The code tolerates up to two standalone requests to wait, checks recognition confidence of at least 0.90, and plays only the matched digit once. Silence, charges, missing confidence, extra instructions or a different announcement end the attempt. A real facility may have a different script or timing. Verify on an approved line. There is no call forwarding, recording command or third-party dialing.

DINO asks for consent before sending questions to xAI. Say “hold on” for a five-second pause, “leave a message” and then speak a note, or “goodbye”. The remaining call budget is bounded by turns and a five-minute callback deadline. Up to four recent turns are encrypted in D1 for continuity. The status callback clears context. Abandoned state expires for access and is swept on the next admitted call. Only an explicitly dictated note enters the inbox. Provider-side processing and retention are separate.

## Imports and alerts

- Subscribe Inkbox to `message.received`, `text.received` or `imessage.received` on `/api/dino/in/inkbox`. Use the identity signing key in DINO_INKBOX_SIGNING_KEY and comma-separated permitted addresses or phone numbers in DINO_SENDERS. The signature authenticates Inkbox delivery. Sender fields are routing filters and never authorize owner actions. Do not use an incoming-call action here.
- The Grokbot console requires owner access. No scraping or account sync occurs. For a server-side integration, POST one JSON object to `/api/dino/in/bridge` with an Authorization bearer value matching a random DINO_BRIDGE_TOKEN of at least 32 characters. This is a custom write-only adapter. It must be implemented by the source app or a trusted exporter. Do not put the token in a model prompt or the connector URL. Use a unique, stable event ID. For a manual upload, use an array of one to seven objects, up to 64 KiB. Source labels use the observed console order (Gemini, Grok, Claude, OpenAI, Meta Muse, Frozen AI, Liberty). They do not import credentials or select the draft provider.
- A prompt is limited to 2,000 characters. Clearing removes its encrypted content and keeps an event hash for retry suppression. The owner can request a private draft or read the prompt with a local voice. Drafts are transient.
- Alerts default off. Set DINO_LINE to the SMS-capable sending line, DINO_ALERT_TO to the verified owner's destination, and DINO_ALERTS to enabled only after approving SMS charges. Alerts contain no prompt text, coalesce for five minutes and are best effort. Accepted means the API accepted a request, not handset delivery.

Example manual file

```json
[
  {"id":"example-01","source":"Grokbot","slot":2,"text":"Explain a weekly study plan."},
  {"id":"example-02","source":"GTL","alias":"Demo","text":"Ask about visiting hours."}
]
```

## Verify and roll back

Run npm test with Node 24, npm run typecheck and npm run build. The voice tests use synthetic signed requests and mocked providers. Before release confirm the exact announcement, measured timing, audio, refusal and hangup behavior, inbox access and alert destination. Restore previous provider URLs first for rollback, disable alerts, remove new bindings, and roll back the Worker. Keep the additive tables and vault intact.

[Twilio Gather](https://www.twilio.com/docs/voice/twiml/gather) · [Twilio Play](https://www.twilio.com/docs/voice/twiml/play) · [Inkbox webhooks](https://inkbox.ai/docs/webhooks)
