# Frosted internal fOTR review

This is a developer experiment. It adds no interface, listener, relay, RCS integration or automatic fallback. Existing OMEMO and SMS sessions are unchanged. This change has no external audit.

## Active change

Chat checks matching P-256 backup keys at import and before reuse. The local challenge never leaves the process. This checks consistency only. The short FR display ID is not peer authentication. FOTR1 remains a credential backup and must never be transmitted as a message. Preserve legacy SMS-only keys and their optional ML-DSA seed when combining backups. Keep recovery material separate from transport keys.

## Experimental interface

Call sealWaveMessage and openWaveMessage only with a session adapter that authenticates the peer, binds the exact context finux/fotr/message/1 and conversation identity inside authenticated session data, and enforces replay policy. No real adapter is enabled. The AES-GCM fixture is for automated tests only. Never use a passphrase, wallet seed, message text or waveform as a session key. The codec cannot tell arbitrary plaintext from ciphertext. It rejects known FOTR1 packets as a guardrail.

FMSG, byte 1, two-byte big-endian payload length, 16 through 8192 sealed bytes. PCM16 little endian mono 48 kHz, one 1 kHz cycle per bit, MSB first, inverted for one. The C functions only convert bytes. Authenticate decoded bytes before use. Each byte costs 768 bytes of PCM. Prefer the normal binary channel for internet delivery. Lossy voice encoding is unsupported.

## Validation and independent review

Run bash internal/fotr/run.sh in a full clone with Node 24, Python 3 and a C11 compiler. The native implementation is intended for a Swift bridging header. Test on actual iOS and Android devices before release. Compare both directions against the same fixtures, including old backups with non-ASCII passwords. Review Android WebView origin restrictions, identity changes, key storage, device revocation, sender verification, offline delivery, duplicate and reordered packets and downgrade handling. Check OMEMO device trust and the SMS protocol separately. Require two-device tests and an independent report before enabling a new transport. No post-quantum assurance is implied by this codec.

## Android releases

On the trusted release machine run bash internal/fotr/signing.sh chat init and repeat for sms. Use separate strong passwords and back up both PKCS12 files offline. Test recovery before release. To sign a reviewed build run bash internal/fotr/signing.sh chat sign reviewed.apk release.apk or substitute sms. Check the printed signer fingerprint against your offline record. Require an increased version code and verify an in-place update on a test device. Existing one-off test builds may need a data backup and clean install. The workflow still produces test builds unless permanent secrets are configured. Do not commit keys or pass them to unreviewed workflows.
