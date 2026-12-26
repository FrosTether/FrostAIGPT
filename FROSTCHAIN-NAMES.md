# Frostchain names

One name, `name.frostchain`, that leads to a person's receive address and fOTR ID. The same name is meant to work as `name.qoin.me` and `name.frost.me` once those domains point at the site. The site is `server/frostchain-names`; the app opens it from **My .frostchain link**.

## Two files

| File | Holds | Where it may go |
| --- | --- | --- |
| `name.frost.wav`, the main file | Messaging identity, name, public receive address | Anywhere private. It can be recovered from a re-encoded copy. |
| `name.spend.opus` (a WAV in browsers that can't write Opus) | The spend key, and the address it belongs to | Offline only |

Each has its own password of 15 characters or more. There are no recovery words. The main file is an ordinary fOTR sound key with one more field, `frostchain: { v: 1, address }`, so the app restores it as before. The spend key is fresh randomness, never worked out from the identity, so losing the main file to someone does not lose the money.

The files are linked by the address. Its first half is the lock of the spend key and its second half is the hash of the messaging identity, so opening both shows whether they belong together, and the main file gives away nothing about the spend key.

## Address

97 characters starting with `fr`, laid out like a Wownero address: a two-byte prefix (8552), two 32-byte halves, a four-byte checksum, in Monero's base58. The prefix and checksum are its own. **It is not a Wownero address, and Wownero and Monero address code refuses it**, so nobody can send WOW to it by mistake.

The first half is the 32-byte Qoin owner lock from frost-wownero (`mqoin/docs/SINE4.md`): SHA3-256("QOIN_LOCK_V2" ‖ 0x0104 ‖ ML-DSA-87 public key). The second is SHA-256("FOTR_ID_V2" ‖ Curve25519 key ‖ ML-DSA-87 identity key), whose first 80 bits are the fOTR ID.

## Spend tape

296 seconds in 74 stretches of 4 seconds, then 4 seconds of plain tone that is the same for everyone. One stretch holds the spend key, sealed with AES-256-GCM, and the password decides which one. The others are random and sound the same.

The password is the lock. The hidden place adds almost nothing against someone who is guessing passwords. A file also can't make anyone wait for a moment in time, because whoever has a copy controls their own clock. A real four-second window needs nodes that each hold part of the key.

## Backups on music sites

The key is in the sound, so the main file opens after MP3, AAC and Opus re-encoding (`test.mjs` checks this with ffmpeg; no upload to SoundCloud itself has been tried). Whoever gets a copy can try passwords for as long as they like, and opening it lets them write messages as that person. Use a private track and a suggested password. Never upload the spend file.

## Registry

First come, first served, held by one server until Frostchain nodes run. One name per identity, permanent. Each entry is signed with the identity's ML-DSA-87 key and the signature is public, so entries can be checked and later moved to the chain. The server never receives a WAV, a password or a private key. The owner can take the page down; the name stays theirs.

## Not done

- No wallet opens the spend file yet, and Qoin's main network is not open. Only test Qoin should be sent to these addresses.
- `qoin.me` and `frost.me` are not connected.
- No independent security audit.

## Working on it

`cd server/frostchain-names && npm ci && npm test` (Node 24 and ffmpeg). `npm run build` writes `dist/worker.js`, which is committed so that what is deployed can be compared with the source; CI rebuilds it and fails if it differs.
