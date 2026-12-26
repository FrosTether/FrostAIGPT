# Frozen Messenger (formerly Frosted SMS)

Frosted SMS is a fork of [Silence](https://silence.im) 0.15.16 (GPL-3.0), taken from its last public
GitHub copy (SilenceIM/Silence, Aug 2020). It stays under the GPL-3.0 (see LICENSE).

Silence's own copies of some libraries lived at git.silence.dev, which is gone, so:

- EventBus, jobmanager, libpastelog and libsignal-protocol come from Maven Central (see build.gradle).
- `src/info/guardianproject`, `src/org/iilab`, `src/org/torproject`: TrustedIntents 0.2 by the Guardian
  Project (LGPL-2.1), copied from guardianproject/TrustedIntents.
- `src/com/amulyakhare/textdrawable`: TextDrawable by Amulya Khare (MIT).
- `src/com/takisoft/colorpicker`: a small replacement written for Frosted SMS, covering only the color
  picker calls Silence makes (the original takisoft library no longer downloads).

## fOTR sound keys

Settings > your identity key screen has **Save fOTR sound key** and **Restore from fOTR sound key**.
The identity key pair is sealed with a passphrase (PBKDF2-HMAC-SHA256, 600,000 rounds, AES-256-GCM)
and written as an fOTR waveform WAV (48 kHz, 1000 Hz BPSK, 48 samples per bit), the same file format
Frosted uses (`src/org/smssecure/smssecure/crypto/FotrSoundKey.java`). The screen also shows your
fOTR ID (FR-XXXX-XXXX, from SHA-256 of your public identity key). Texts keep using the Signal
Protocol's per-message keys.

## Post-quantum key exchange (Frosted SMS 0.15.16-frosted4)

- The SMS key exchange is hybrid: Curve25519 (as in Silence) plus ML-KEM-768 (FIPS 203),
  from BouncyCastle `bcprov-jdk15to18` 1.80 (MIT-style Bouncy Castle licence).
- The initiate carries an ML-KEM public key signed with the identity key; the reply carries the
  ML-KEM ciphertext. Both go in extra protobuf fields (20, 21, 22) that Silence ignores, so a
  Frosted SMS user can still start a classic session with a Silence user.
- `FrostedRatchetingSession` is libsignal-protocol-java 2.8.1's symmetric session setup (GPL-3.0)
  with the ML-KEM secret appended to the Curve25519 secrets, as Signal's PQXDH does.
- `tools/pqtest/PqTest.java` is a desktop test of all four cases (Frosted↔Frosted hybrid,
  Frosted↔Silence classic both ways, Silence↔Silence) and a forged-key rejection.
- Key exchange texts: about 2 SMS parts each way when both phones reach the Frosted key server
  (server/keys-worker), which holds the big ML-KEM parts for 7 days by their SHA-256 reference.
  Without the internet they go in the texts instead: about 13 (start) and 12 (reply).

## Master key and Frosted look (0.15.16-frosted6)

- "Use my mQoin key sound" makes the identity key from the mQoin SINE4 v3 key sound and its 25-word
  phrase (see FROSTED-MASTER-KEY.md). `res/raw/bip39_english.txt` is the BIP-39 English word list
  (MIT, from @scure/bip39 as vendored in mQoin). Argon2id and SHA3 come from BouncyCastle.
- The dark theme follows Deacon's Frosted site: near-black with gold corner glows, a black bar with
  a gold line, serif gold titles, gold send button.
