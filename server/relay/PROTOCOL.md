# Frosted relay, protocol 1

Carries sealed messages between phones, one to one and in PIN rooms. It replaces XMPP. There are no accounts, names or numbers: a phone is known by the public key it signs with. **Not deployed yet.**

Test: `npm ci --ignore-scripts && npm test` in this folder. The tests run in Cloudflare's own runtime. `tools/relay/relay-test.mjs` runs the app's Java code against the same relay.

## What the relay can and can't see

It can't see messages, profiles, room names, PINs or room codes. Apps must seal those before sending them, and must never fall back to sending readable text. The relay can't check that they did.

It does see:
- Which phone keys are in a room, who sends to that room, and when. For direct messages it sees the receiving phone and which permission token was used, but no sender.
- Message sizes and visitors' internet addresses. Addresses are used for rate limits and are not stored.

Messages are deleted once the phone confirms them, or when they expire. Cloudflare can restore a Durable Object to any point in the last 30 days, so whoever controls the Cloudflare account could still recover the *sealed* copy for that long. Protection for old messages has to come from destroying keys on the phones.

## Signing

A phone's id is the SHA-256 (64 hex digits) of its P-256 public key in SubjectPublicKeyInfo form. A signature is SHA256withECDSA, DER, base64, over these lines joined with `\n`:

| For | Lines |
|---|---|
| A request | `frosted-relay-v1`, method, host, path, time, SHA-256 of the body in hex |
| The live connection | `frosted-relay-v1`, `SOCKET`, host, phone id, challenge |

Signed requests carry `x-frosted-key` (the public key, base64), `x-frosted-time` (milliseconds) and `x-frosted-signature`. The clock may be five minutes off.

## Tokens: who may write to a phone

A token is 32 random bytes in hex. The phone makes one for each contact and each room, tells the relay its SHA-256, and gives the token itself to that contact inside a sealed message or an invitation. Removing a token blocks that contact at once and deletes what they had waiting. A wrong token and an unknown phone get the same answer.

| Request | Signed | Does |
|---|---|---|
| `POST /v1/tokens` `{add, remove}` | yes | Lists of token hashes. The first call enrols the phone. |
| `POST /v1/send/{phone}` | no | Body: the sealed message. `authorization: Bearer <token>`, `x-frosted-id` (32 hex, reuse it when retrying), `x-frosted-ttl` (seconds). |
| `GET /v1/socket/{phone}` | in the connection | WebSocket, below. |
| `POST /v1/pull` `{ack}` | yes | Confirms messages and returns the next ones, for background checks without a connection. |
| `PUT /v1/profile` | yes | Body: the sealed profile, social links and Spots. |
| `GET /v1/profile/{phone}` | no | `authorization: Bearer <token>` |
| `DELETE /v1/device` | yes | Deletes the queue, tokens and profile. |

With `x-frosted-ttl: 0` a message is passed on only if the phone is connected right now, and never stored. Use it for typing and online status. The answer doesn't say whether the phone was connected. Delivery and read receipts are ordinary sealed messages between the apps.

## The live connection

1. The relay sends `{type:"challenge", challenge}`.
2. The phone answers `{type:"auth", key, signature}` within 30 seconds.
3. The relay sends `{type:"ready", enrolled}` and then messages: `{type, seq, id, via, room, sender, at, data}`. `data` is base64, `via` is the hash of the token that was used, and `room` and `sender` are set for rooms only.
4. The phone sends `{type:"ack", seq:[…]}` after it has stored a message. Unconfirmed messages come again. At most 32 are on their way at once.

Send `ping` to keep the line open; the answer is `pong`. A phone has one connection, and a new one closes the old (4004). Other close codes: 4000 too slow, 4001 not this phone, 4002 bad message, 4003 deleted. A retry sent after the first copy was confirmed arrives again, so apps must ignore ids they have already seen.

## Rooms

| Request (all signed) | Who | Does |
|---|---|---|
| `PUT /v1/rooms/{id}` `{proofHash, card, token}` | anyone | Creates the room. |
| `POST /v1/rooms/{id}/join` `{proof, token}` | anyone with the code and PIN | Returns `{card, revision, members}`. |
| `GET /v1/rooms/{id}` | members | The same view. |
| `POST /v1/rooms/{id}/send` | members | As `/v1/send`. `missed` says how many members' queues couldn't take it. |
| `PATCH /v1/rooms/{id}` `{proofHash, card, remove}` | owner | Changes the PIN, the card, or removes someone. |
| `POST /v1/rooms/{id}/leave` | members | The longest-standing member becomes owner if the owner leaves. |
| `DELETE /v1/rooms/{id}` | owner | Closes the room. |

`token` must already be registered with `/v1/tokens`. Members get `type:"event"` messages from the relay with readable JSON: `joined`, `left`, `removed`, `changed`, `closed`. People who join later don't get earlier messages.

Someone removed knows the old PIN and key and could come back with a new phone key, so apps should change the PIN and the room key in the same `PATCH`.

### Room codes

The code is 16 random bytes. Everything else is worked out on the phone:

```
derive(key, label) = HKDF-SHA256(key, no salt, "frosted-room-v1 " + label, 32 bytes)
room id   = first 16 bytes of derive(code, "id")
stretched = scrypt(PIN, salt = code, N = 32768, r = 8, p = 1, 32 bytes)
proof     = derive(stretched, "proof")      sent when joining
proofHash = SHA-256 of the proof's hex text  sent when creating
card key  = derive(stretched, "card")       never sent; seals the room's name and current room key
```

The relay never gets the code, so it can't work out the PIN from the proof. Someone who has the code but not the PIN gets five tries, then waits 15 minutes, doubling with every five more up to a day. If someone with the code also controlled the relay, they could guess a short PIN offline, so share the code privately. A lock also holds back people with the right PIN, until it ends or the owner sets a new PIN.

### What goes through a room

`src/org/smssecure/smssecure/relay/RoomSeal.java` seals room messages with AES-256-GCM under the room key, bound to the room and message id. Inside is the writer's public key and signature, so nobody else in the room, nor the relay, can write in their name. The room key changes only when someone is removed; until then, a stolen key opens every message in the room. The code is written as 26 letters and digits in groups of four.

## Limits

| | |
|---|---|
| Message | 256 KB, waits up to 14 days |
| Queue | 1,000 messages or 16 MB for each phone |
| Profile / room card | 64 KB / 16 KB |
| Tokens / room members | 1,024 / 64 |
| Rate | 240 messages a minute for each token, 120 for each room member, 600 requests and 5 new rooms for each visitor |
| Unused | Queues and rooms are deleted after 180 days |

Errors are `{error}` with, where it helps, `retryAfter` in seconds or `triesLeft`.

## Not here yet

- Nothing wakes a closed app; it has to stay connected or check with `/v1/pull`.
- Linked devices: each has its own key and queue already, but the app has to send to each one.
- Files larger than one message.
