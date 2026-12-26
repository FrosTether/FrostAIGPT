# Frost.me · developer preview

## Named password-protected Messenger file

In Chat or Meta before unlocking, choose **Create Qoin.me / Frost.me Opus file**. Enter a lowercase label and a unique password of at least 15 characters (prefer a random password of 20 or more). This exports your existing native messaging identity using the shared FOTR1 sound format, saved as a real .opus file (as a WAV before Android 10, which can't write Opus). Older WAV files still open. The encrypted payload includes the proposed label; the names are not registered by this step, and no spending key is made. The receive addresses, their separate spend file and the registration come from **My .frostchain link**; see FROSTCHAIN-NAMES.md. Choose local storage or a cloud document provider such as Google Drive in the Android file picker, if available. The app reopens the saved file to check bytes; this does not prove cloud synchronization. Keep a separate offline copy; never share your password or upload an unencrypted key. Recover on a new device using the existing restore flow; then open the file with the password to display its local aliases. Chat backup merging preserves the alias and allows a distinct old password. Existing SINE4 25-word files remain importable; they are a different format.


Frost.me.wav is a private messaging key, generated locally with a fresh random seed. The standalone generator is in tools/frost-me. It has no network dependencies. Keep the 25 words offline and separate. Do not use real wallets or send your private WAV to a contact or node.

1. In the signed key tool generate a test key, record the words, save the WAV and verify it.
2. Back up the existing SMS identity first. In the identity menu choose Link Frost.me WAV and confirm only if you intend to replace that identity. Prior sessions may require verification again.
3. While signed into XMPP in Frosted Chat, open the fOTR menu and link the same WAV locally. Compare the full FR code across apps. This associates a display identity with the local account. Verify OMEMO devices separately. No server-side account proof, inbox synchronization or phone directory is implied.
4. Phone is the original Silence SMS interface. Online tabs require a WAV matching the active first SIM identity on each new home activity, including after restart. This is a local UI gate. It does not encrypt WebView storage. Meta provides an external Messenger link or a configured gateway contact. A gateway may see plaintext. XMPP requires a modern WebView and uses full user@domain addresses.

## Wire format

Four-second SINE4 audio with separate FROSTME_SINE4_KEY_V1 and FROSTME_PHRASE_V1 domains. The PCM data is followed by RIFF chunk FS87 containing 4627 signature bytes plus a zero padding byte. The signed payload is ASCII FROSTME_SIGN_V1 followed by bytes 0 to 768051 inclusive, including the final RIFF size and FS87 chunk header. Use the original file. Transcoding strips required information. The existing Android FrostedMaster HKDF labels derive the Curve25519 and ML-DSA-87 identities. Legacy imports remain supported. File integrity is checked against a key derived from the recovered seed. Authenticate the sender separately.

## Optional node registry

Public .card files have a separate format and contain no private WAV, phone number or credentials. The self-asserted name is not authoritative. Only the optional registry maps an existing FrostQore name to its same-label Frost.me alias. No blockchain state changes are performed. A wallet must independently approve a detached ML-DSA-65 signature over the prepare output using context FROZEN_ME_BIND_V1. Never use a transfer signature or give wallet keys to this utility. The wallet signing UI is not supplied. Run registry.py --help with Python and cryptography 50. Test with python test_registry.py. Use a trusted local node and pin its network ID. Revision and expiry apply locally. There is no public lookup, global uniqueness or automatic trust. No credentials or private WAVs belong in the registry.

Experimental. No independent security audit. Test on separate devices before any deployment.

