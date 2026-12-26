# Phone directory

Lets someone register the phone number they hold and be found by it in Chat. The app texts a six-digit code through this Cloudflare Worker, and the Worker links the number to their phone's Qore address, written as `<64 hex digits>@qore`. Friends can then invite that number to a room.

- Numbers are stored only as a keyed hash. The Worker sees a number while it texts or looks it up, and the texting service sees it too.
- Only registered people can look numbers up, one at a time, 100 a day. No contact list is uploaded.
- Each registration belongs to one phone. The app makes a key in Android's keystore that can't be copied out, and the Worker refuses requests that key didn't sign. This does the job of an IMEI, which Android doesn't let apps like this read. The Worker can't tell whether a key sits in secure hardware, so it doesn't claim to.
- Registering a number on another phone replaces the earlier one. People who found the number before are warned the next time they look it up.
- The number is proved. The Qore address is whatever that phone's app sent, signed with the phone's own key.
- Codes last 10 minutes and allow 5 tries. Texts are limited per number, per visitor and for the whole service (`MAX_TEXTS_PER_DAY`).

Test: `node --test server/phone-directory/test.mjs`

## Switching it on

1. `wrangler d1 create frosted-directory`, and paste the id into `wrangler.toml`.
2. `wrangler d1 execute frosted-directory --remote --file schema.sql`
3. Set `SMS_PROVIDER` in `wrangler.toml`:
   - `smsgate`: codes go out from an Android phone running [SMS Gateway for Android](https://sms-gate.app). Secrets: `SMSGATE_USER`, `SMSGATE_PASSWORD`. That service's cloud server relays the text, so it can see the number and code unless you run your own and set `SMSGATE_URL`.
   - `twilio`: paid Twilio Verify, set to six-digit codes. Secrets: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SID`.
4. `wrangler secret put PEPPER` with at least 32 random characters, and the secrets above. Changing `PEPPER` later forgets every registration.
5. Deploy, and point `frosted-directory.finux.tech` at the Worker (the address in `FrozenRooms.java`). `/v1/status` then says `"ready":true`.
