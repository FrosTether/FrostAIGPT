# Qoin.me key format

Qoin.me makes the one master key for Finux services. It adds no new format: the key is the
mQoin **SINE4 v3 key sound** (`FrosTether/frost-wownero`, branch `mqoin/listener-app`,
`mqoin/docs/SINE4.md`), and each service makes its own key from it with the Frosted master-key
rule (`FROSTED-MASTER-KEY.md` on branch `frosted-sms`).

## The key sound

- 4.000 s, 48 kHz stereo 16-bit WAV (768 KB). It opens with the solfeggio tone the owner picked
  (174 to 963 Hz), then 38 slots of three sine tones carrying 53 bytes and a 4-byte SHA3 check.
  The right channel repeats each tone 40 Hz higher (a binaural beat); readers use the left.
- The 53 bytes: tone index, 16-byte random salt, the 32-byte seed XOR Argon2id(phrase, salt,
  t 3, 64 MiB, p 1), and a 4-byte check so a wrong phrase is refused.
- The phrase is 25 words (24 random BIP-39 words, 264 bits, plus a check word). Qoin.me makes it;
  people never choose it. The sound alone opens nothing.
- Users don't have to write the words down: by default Qoin.me puts them in a backup file locked
  with a password the user picks (below). Writing the words on paper is an option.

## The backup file (`qoin-me-backup.json`)

The user saves it wherever they like; the phone's save screen offers Google Drive. It holds the
25 words and the key sound's 53 bytes, so it can bring back the whole key, including the sound.

    { "format": "qoinme-backup-1", "app": "Qoin.me", "address": <wallet address>,
      "kdf": { "name": "argon2id", "t": 3, "m": 65536, "p": 1, "dkLen": 32 },
      "salt": <16 bytes, base64>, "iv": <12 bytes, base64>,
      "sealed": AES-256-GCM(key = Argon2id(password, salt), aad = format ‖ address,
                            plaintext = {"phrase": <25 words>, "key": <53 bytes, hex>}) }

The password must be 12+ characters. File + password = the whole key, so the password is what
guards a copy kept in the cloud; the file alone opens nothing. Same idea and cost as the mQoin
FrostHum Drive backup (`mqoin/web/drive.js`), but saved through the phone's own save screen, so
Qoin.me needs no internet access and no Google sign-in of its own.
- The seed comes from the phone's random generator. The tone only labels the key.

## How each service gets its key

The 32-byte seed is never stored or sent. Each service derives its own key:

    key = HKDF-SHA256(ikm = seed, salt = "FROSTED_MASTER_V1", info = <label>, length)

| Service | Label | Key | Status |
| --- | --- | --- | --- |
| mQoin, My.Qoin, qoin.me wallet | none, the seed itself | ML-DSA-87 (FIPS 204) wallet, address SHA3-256("QOIN_LOCK_V2" ‖ 0x0104 ‖ public key) | built (mQoin) |
| Frosted, Frosted SMS | `frosted.identity` | clamped Curve25519 identity; fOTR ID = FR- + first 40 bits of SHA-256(0x05 ‖ public key) | built (Frosted 1.3, Frosted SMS frosted6) |
| Frosted, quantum-resistant ID | `frosted.identity.pq` | reserved: 32-byte ML-DSA-87 seed for a post-quantum Frosted ID | not built (Frosted work) |
| qoin.me names | `qoin.me.name` | reserved | not built |
| LibreTY / FrozenGPT sign-in | `libregpt.login` | reserved | not built |

HKDF is one-way, so a key leaked from one service tells nothing about the seed or the others.

Quantum resistance: the wallet key is ML-DSA-87 and the lock is Argon2id with SHA3 checks, all
believed safe against quantum computers. The Frosted identity is Curve25519, which is not; Frosted
SMS adds ML-KEM-768 to each conversation, and the label `frosted.identity.pq` is set aside for a
post-quantum Frosted ID made from the same key sound.

## Test vectors

Seed 32 × 0x07: wallet address `f53555218a42f622aed4c128ec16acc3f863233f8bf8744433cff1d1cb568f90`,
fOTR ID `FR-YXSH-TN26`. `web/qoin-me/test.mjs` checks both; a key sound made by Qoin.me was also
opened by Frosted's Java reader (`Sine4.java`, `FrostedMaster.java`) with the same fOTR ID.
