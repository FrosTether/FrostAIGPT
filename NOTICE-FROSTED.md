# Frosted SMS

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
