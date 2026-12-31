# FrostBox Telnyx — inbound owner pilot

This is an additive connector for the existing `frozengpt` Worker and /frostbox owner inbox, not a new service. It accepts signed SMS only from the configured allowlist and provides a read-only line check. It does not answer calls, send texts, route public messages, charge, train a model, or automatically call any AI. Existing Twilio, Inkbox, wallets, consensus and other routes are unchanged.

Configuration (production Worker secrets/settings, never in client code):
- `TELNYX_API_KEY`: existing server-side API key, needs phone-number read access for the status button. 
- `DINO_TELNYX_LINE`: the Telnyx phone number in E.164.
- `DINO_TELNYX_PUBLIC_KEY`: account webhook Ed25519 public key, standard base64, from Telnyx Keys & Credentials > Public Key.
- `DINO_TELNYX_SENDERS`: comma-separated exact E.164 numbers permitted to submit private texts. Do not include public or facility lines without explicit authorization.
- Existing FINUX_VAULT, OWNER_USER_IDS and (for multiple owners) DINO_OWNER_ID remain unchanged.

After the reviewed code is deployed, sign into finux and visit /frostbox. Select Check Telnyx number. It reports whether the configured number is found, active, and has messaging and voice assignments. This is not proof of live delivery. In Telnyx, use a messaging profile dedicated to this approved receiver, set the HTTP webhook to `https://frozengpt.finux.tech/api/dino/in/telnyx` (if this is the deployed origin) and associate it with the existing number. Verify one benign SMS from the allowed sender appears exactly once in the inbox and no auto-reply is sent. It can be reviewed and drafted using the same FrostWAIV-first owner workflow.

Do not enable the endpoint on a production number before deployment/verification. Carrier registration and explicit approved sending policy are required for outgoing US SMS. Real voice call handling is a subsequent separately verified integration.

Reference: https://developers.telnyx.com/docs/development/api-fundamentals/authentication/index ; https://support.telnyx.com/en/articles/4334722-how-to-leverage-webhooks ; https://developers.telnyx.com/api-reference/phone-number-configurations/list-phone-numbers .
