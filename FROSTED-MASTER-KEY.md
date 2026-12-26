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
| `frosted.identity.mldsa87` | Frosted SMS and Frosted: quantum-resistant identity | 32-byte ML-DSA-87 seed (FIPS 204 keygen) |
| `qoin.me.name` | unused: receive addresses have their own random spend key, see FROSTCHAIN-NAMES.md | not used |
| `libregpt.login` | reserved for LibreTY / FrozenGPT sign-in | not built yet |

The fOTR ID (v2, quantum-resistant) is `FR-XXXX-XXXX-XXXX-XXXX`: the first 80 bits of
SHA-256("FOTR_ID_V2" ‖ Curve25519 identity key (33 bytes with 0x05) ‖ ML-DSA-87 public key (2592 bytes)),
in the alphabet `23456789ABCDEFGHJKLMNPQRSTUVWXYZ`. The same key sound gives the same fOTR ID in both apps.
Every secure chat start that goes through the Frosted key server is signed with the ML-DSA-87 key
(transcript "FROSTED_PQ_AUTH_V1" ‖ role ‖ sequence ‖ base key ‖ ratchet key ‖ identity key ‖ ML-KEM part),
and the other side checks it, so faking someone's fOTR ID would mean breaking ML-DSA-87 too.
The old 40-bit ID (Curve25519 key only) is still shown for contacts on older builds.

Code: `src/org/smssecure/smssecure/crypto/Sine4.java` (a read-only port of `mqoin/web/sine4.js`:
decode, phrase check, Argon2id unlock) and `FrostedMaster.java`.

Test: seed 32 × 0x07 gives the fOTR ID `FR-ABJS-539B-ZKAW-DS4D` (old 40-bit form: `FR-YXSH-TN26`).
