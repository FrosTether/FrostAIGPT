# Frozen Messenger • chat preview

After unlocking your local identity, Chat opens Converse. Sign into an XMPP account or use Backup to restore one. New chat opens a conversation by address. Check the OMEMO device list before sending. Phone remains the existing optional SMS/MMS client. Carrier SMS by itself is plaintext.

## Two-device Quantum trial

1. Use disposable Frosted identities and distinct XMPP accounts on two devices. Do not grant SMS permission. Keep both online with a single active client per account.
2. In Account, choose Share my FrostOpus key. Send the original .opus as a file. Each person imports the other file under Import FrostOpus key. Compare all eight groups of the public key safety code over an independent trusted channel before saving. No private WAV or wallet key should be sent.
3. Open Quantum and choose New Quantum chat. Pick the verified contact and enter their XMPP address. Check the displayed address and code before sending. Open Quantum on the receiver and reply from the matching thread.
4. Confirm the same conversation survives switching to Phone and back. Check wrong recipient, changed signature, replay, sign-out and offline handling. Verify the regular chat and SMS logs contain no Quantum plaintext. Check Lock online tabs clears the session.

## Scope

FrostOpus wraps the existing signed public FrostAudio address only during setup or replacement. Reverify after changes. This is a separate payload from the phone MMS handshake. The native composer seals direct messages using existing Frosted X25519, ML-KEM-768, AES-GCM and ML-DSA-87 code. Kind 3 includes the two bare XMPP addresses inside the authenticated content. Neither the private identity nor the Quantum composer text enters JavaScript. Incoming packets must pass existing contact signature verification and address, time and replay checks. Account metadata and traffic timing remain visible to the provider.

Experimental online transport. Each direct thread keeps at most 50 messages in memory. Lock, process exit, switching to a gateway or reloading the client can clear history. XMPP servers may drop these extensions. Submission does not confirm delivery. Devices need synchronized clocks. No offline queue, push, forward secrecy for this mode or protection against later compromise of the recipient seed. This does not upgrade regular OMEMO, SMS or Meta traffic. No security audit.

The UI borrows verified-contact and separate secure-session concepts from SMSecure and DekuSMS. Neither project's incompatible wire format, server, SMS forwarding, nor external account credentials are imported. No Signal service or CryptoNote network dependency.
