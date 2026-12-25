# Frosted master key

One 4-second sine-wave key sound is the master key for Frosted apps: the mQoin **SINE4 v3 key
sound** (`frost-wownero`, `mqoin/docs/SINE4.md`), unlocked with its 25-word phrase.

Inside it is a 32-byte seed. mQoin uses the seed itself as its ML-DSA-87 wallet key. Every other
app makes its own key from the seed, and never stores or sends the seed:

    key = HKDF-SHA256(ikm = seed, salt = "FROSTED_MASTER_V1", info = <app label>, length)

Because HKDF is one-way, a key leaked from one app tells an attacker nothing about the seed, the
wallet or any other app's key. Only the key sound together with its phrase opens everything, so
those two are what to guard.

| Label | Used by | Key |
| --- | --- | --- |
| `frosted.identity` | Frosted SMS (identity key), Frosted (fOTR ID) | 32 bytes, clamped, Curve25519 |
| `qoin.me.name` | reserved for qoin.me addresses | not built yet |
| `libregpt.login` | reserved for LibreTY / FrozenGPT sign-in | not built yet |

The fOTR ID is `FR-XXXX-XXXX` from the first 40 bits of SHA-256 of the Curve25519 public key
(with its 0x05 type byte), so the same key sound shows the same fOTR ID in both Frosted apps.

Test: seed 32 × 0x07 gives the fOTR ID `FR-YXSH-TN26`.

Code: `src/org/smssecure/smssecure/crypto/Sine4.java` (a read-only port of `mqoin/web/sine4.js`:
decode, phrase check, Argon2id unlock) and `FrostedMaster.java`.
