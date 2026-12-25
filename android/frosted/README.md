# Frosted (Android)

Frosted is a private messenger in the Frosted look (black glass, gold pills, serif gold wordmark).

- **Chats:** XMPP, like Pidgin, with OMEMO encryption on by default. OMEMO is the Signal Protocol's
  double ratchet for XMPP, so chats are end-to-end encrypted and work across your devices.
  Sign in with any XMPP account, or make one from the app if your server allows sign-up.
  The chat screen is [Converse.js](https://conversejs.org) 14 (MPL-2.0), bundled inside the app;
  OMEMO's crypto library loads from the app's own files.
- **fOTR sound keys:** tap **fOTR** in the header. *Save my sound key* seals your account login and a
  new fOTR identity (ECDSA P-256) into a sound file in fOTR's waveform (1000 Hz BPSK, 48 kHz), locked with
  your passphrase (PBKDF2-SHA256 600k + AES-256-GCM). *Sign in with sound key* opens it and signs you in.
  Your fOTR ID (FR-XXXX-XXXX, from the public key) shows in the header so friends can compare.
  Messages still use OMEMO's double ratchet, so every message has its own key.
- **Look:** a clean, Signal-style chat layout (rounded bubbles, yours in gold on the right) in Frosted colors.
- **Your Frosted ID:** once signed in, the header shows `@name · FR-XXXX-XXXX`, worked out from
  your account address so it's the same on every phone.
- **Facebook tab:** facebook.com opens in its own process with its own storage, sealed off from
  the chats, Chrome and the Facebook app. Ad and tracker requests are dropped, outside links skip
  Facebook's link tracker, third-party cookies are off, and **Wipe** signs out and deletes it all.
  You sign in on Facebook's own page; Frosted never sees your password.
  **Messages** opens facebook.com/messages; **Desktop view** works like Chrome's "Desktop site".

Frosted doesn't use Facebook's private chat protocol, so it can't put Messenger chats into the
XMPP list; Meta doesn't allow outside apps into those.

## Build

The "Frosted Android app" workflow builds `Frosted-<version>.apk` on every push to the
`frosted-android` branch (or from the Actions tab), and saves it to the `frosted-apk` branch.
Without the `FROSTED_KEYSTORE_B64` / `FROSTED_KEYSTORE_PASSWORD` secrets each build uses a
one-off key, so uninstall the old app before installing a new build.
