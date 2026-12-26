# Frozen Messenger · encrypted audio for Messenger

A message goes into a sound file that you send through Messenger, or anything else that takes audio. Everyone in between can play it; it sounds like a modem. Only the chosen recipient's Frosted identity opens it. The app never signs in to Facebook and never handles a Facebook password.

1. Both people tap **Meta > Share my audio address** and send each other that audio.
2. Each opens the other's with **Open audio from Messenger**, compares the fOTR ID in person or on a call, and saves the contact. Skipping the comparison lets Messenger swap in its own key.
3. **Send encrypted audio** makes a text or a voice message of up to 20 seconds. The recipient saves the audio from Messenger and opens it the same way.

## Which key opens it

The private keys are made from the Frosted identity seed, the same one a Frost.me or Qoin.me key sound gives, using the HKDF labels `frosted.audio.x25519` and `frosted.audio.mlkem768`. Restoring that identity on a new phone restores the audio keys. Linking a different identity changes the audio address, and contacts need the new one.

A Qoin wallet address is an ML-DSA-65 key. ML-DSA signs and cannot decrypt, so audio is locked to keys from the identity seed and not to the wallet address itself.

## Format

Layouts are in the comments of `FrostAudio.java` and `FrostAudioModem.java`. A fresh X25519 key and ML-KEM-768 both feed the message key, so an attacker needs to break both. AES-256-GCM seals the content, and the sender signs it with ML-DSA-87 for that one recipient. The sender's name is inside the sealed part.

The data is in the sound itself, not in file metadata, so it survives recompression. `tools/frostaudio/AudioTest.java` sends it through ffmpeg. AAC down to 32 kbps, including with everything above 4 kHz cut off, MP3 down to 48 kbps and Opus down to 24 kbps all open. Opus voice mode at 16 kbps does not, and neither does AAC at 32 kbps from an encoder that drops quiet bands instead of filling them with noise. Messenger's own processing has not been measured. A text takes about 45 seconds of audio, a 20-second voice message about 150.

The header carries a layout version. Version 1 is what app version 227 sends; version 2 is sturdier and takes about half as long again. The app sends 2 and reads both. Version 227 tells the user that version 2 audio came from a newer app. Never change an existing layout, because old recordings would stop opening.

## Limits

- No forward secrecy. Whoever gets the identity seed later can open every old recording. Phone chats use the ratchet instead.
- Messenger still sees who sends audio to whom, when, and how long it is, and can tell that it is Frosted audio.
- An old recording can be sent again. The app shows when each message was made.
- Playing the sound into a microphone is not supported.
- No independent security audit.
