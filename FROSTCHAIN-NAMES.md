# Frostchain names

One name, `name.frostchain`, that leads to a person's Wownero address, Qoin address and fOTR ID. The same name is meant to work as `name.qoin.me` and `name.frost.me` once those domains point at the site. The site is `server/frostchain-names`; the app opens it from **My .frostchain link**.

## Two files

| File | Holds | Where it may go |
| --- | --- | --- |
| `name.wallet.opus`, the main file | Messaging identity, name, both public receive addresses, and the wallet part below | Anywhere private. It can be recovered from a re-encoded copy. |
| `name.spend.opus` | The Wownero spend key, the Qoin spend key, and the addresses they belong to | Offline only |

Both are real Opus files. Whatever makes one (this page, or the app on Android 10 and later) reads the key back out of it before offering it, and gives a WAV holding the same key if that fails. Every reader takes both.

The page locks both with one passkey, so there is nothing to type (`site/passkey.js`). The passkey's WebAuthn PRF extension makes a different secret for each file, and that secret takes the password's place in the file format. Opening the wallet file never makes the spend file's secret. People can choose two passwords of 15 characters or more instead, and files made that way keep opening. The app can't use a passkey yet, so it only opens files that have a password.

A file opens with one key. A spare passkey therefore gets its own copy of each file, with the same name, addresses and keys inside. Old copies still open the old way, so this adds a way in and doesn't cancel one. Losing every passkey loses the files. There are no recovery words.

## The backup

With a passkey, the page backs up by itself when files are made or the wallet file is saved, and a name can't be taken without a backup. The site keeps one AES-256 zip per passkey, about 40 KB (`site/backup.js`, `backup.js`, `zip.js`). It holds the wallet file's contents and the spend file's tape, which is still locked with its own secret.

- **The zip's password** is random and new for every backup and every restore. It is sealed with a key made from the passkey, so the server can't open the zip. The old zip and password are overwritten together.
- **Finding it** takes a second secret from the same passkey. The server stores only that secret's hash, so it doesn't know whose backup is whose.
- **It doesn't replace the passkey.** Someone who loses every passkey can't open the backup either. Files locked with typed passwords aren't backed up.
- **The server is one place.** The saved files keep working without it. The main file is an ordinary fOTR sound key with one more field, `frostchain: { v: 1, address, wownero }`, so the app restores it as before. The spend keys are fresh randomness, never worked out from the identity, so losing the main file to someone does not lose the money. They are also separate from the messaging keys, and the app never holds them.

The files are linked by the Qoin address. Its first half is the lock of the spend key and its second half is the hash of the messaging identity, so opening both shows whether they belong together, and the main file gives away nothing about the spend key.

## Wallet part

`wallet: { v: 1, viewKey, made, contacts, note }` is what turns the main file into a wallet, the way `wallet.dat` is for other coins, except that the spend key stays in the spend file:

- `viewKey` lets a Wownero wallet watch the address. It is checked against the address each time a file is opened. Whoever opens the main file can therefore see what Wownero arrives.
- `made` tells a wallet how far back to look. The page turns it into a block height that is some months early on purpose, since starting late would hide money.
- `contacts` and `note` are the things no wallet can work out again from keys. The whole file is capped at 4,500 bytes of JSON, about 40 seconds of sound.

The page writes setup files for `wownero-wallet-cli --generate-from-json`: watch-only from the main file alone, and one that can spend once the spend file is open as well. `.github/workflows/frostchain-wallet-check.yml` loads both kinds in Wownero's own v0.11.3.0 wallet, offline, with throwaway keys, and compares the address. The page itself has no connection to the Wownero network, so it shows no balance and sends nothing. Payment proofs, subaddresses and transaction notes made in a Wownero wallet stay in that wallet's own files.

The app shows the addresses and carries the wallet part along, encrypted, so saving the file again does not lose it. `name.frost.opus` files from before the wallet part still open, and the spend file adds what is missing.

Until Frostchain nodes run, `name.frostchain` is looked up at `me.finux.tech/name`, which returns the addresses with the owner's signature.

## Wownero address

A standard main network address that starts with `Wo` (prefix 4146), so any Wownero wallet can pay it. The spend key is 64 random bytes reduced to a scalar, and the view key is Keccak-256 of the spend key, reduced, which is how Wownero's own wallet does it. So the spend key alone restores the wallet: **Open a spend file** on the page shows it, for `--generate-from-spend-key` or a "restore from keys" screen.

`address-vectors.json` holds three keys whose view keys and addresses were worked out by the separate Rust `wownero` library (0.1.2). No payment has been sent to one of these addresses or spent from it yet.

## Qoin address

97 characters starting with `fr`, laid out like a Wownero address: a two-byte prefix (8552), two 32-byte halves, a four-byte checksum, in Monero's base58. The prefix and checksum are its own. **It is not a Wownero address, and Wownero and Monero address code refuses it**, so nobody can send WOW to it by mistake.

The first half is the 32-byte Qoin owner lock from frost-wownero (`mqoin/docs/SINE4.md`): SHA3-256("QOIN_LOCK_V2" ‖ 0x0104 ‖ ML-DSA-87 public key). The second is SHA-256("FOTR_ID_V2" ‖ Curve25519 key ‖ ML-DSA-87 identity key), whose first 80 bits are the fOTR ID.

## Spend tape

296 seconds in 74 stretches of 4 seconds, then 4 seconds of plain tone that is the same for everyone. One stretch holds the spend keys, sealed with AES-256-GCM, and the password decides which one. The others are random and sound the same.

The password is the lock. The hidden place adds almost nothing against someone who is guessing passwords. A file also can't make anyone wait for a moment in time, because whoever has a copy controls their own clock. A real four-second window needs nodes that each hold part of the key.

## Backups on music sites

The key is in the sound, so the main file opens after MP3, AAC and Opus re-encoding (`test.mjs` checks this with ffmpeg; no upload to SoundCloud itself has been tried). Whoever gets a copy can try passwords for as long as they like, and opening it lets them write messages as that person. Use a private track and a suggested password. Never upload the spend file.

## Registry

First come, first served, held by one server until Frostchain nodes run. One name per identity, permanent. Each entry is signed with the identity's ML-DSA-87 key and the signature is public (it covers the Wownero address too), so entries can be checked and later moved to the chain. The server never receives a sound file, a password or a private key. The owner can take the page down; the name stays theirs.

## Not done

- No Qoin wallet opens the spend file yet, and Qoin's main network is not open. Only test Qoin should be sent to the Qoin address. No Wownero wallet opens the file directly either; the page shows the key to type in.
- A name made before Wownero addresses were added has none until its owner makes a new pair.
- `qoin.me` and `frost.me` are not connected.
- No independent security audit.

## Working on it

`cd server/frostchain-names && npm ci && npm test` (Node 24 and ffmpeg). `npm run build` writes `dist/worker.js`, which is committed so that what is deployed can be compared with the source; CI rebuilds it and fails if it differs.
