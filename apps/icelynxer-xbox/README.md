# QOINrig · IceLynxer Xbox observer

This additive overlay adds the **same browser-tested IceLynxer** visual to the
existing FrostLink Xbox UWP application archive. The old button that merely
printed a hard-coded "SPV genesis" hash is replaced with actual bounded,
read-only status requests from an explicitly selected IceLynx observer.

The native app validates the reported network against known zero-value
OM-REHEARSAL or QOIN-RC candidate identifiers, rejects redirects, malformed
responses and unknown production networks, and hands the bounded JSON report
to the packaged UI without evaluating it as code. An HTTPS endpoint is
preferred; an explicitly entered literal private LAN address can be read over
HTTP but is clearly unauthenticated. The UI never promotes that remote
observer's claim to independent local validation.

The existing package ID, signing workflow, Deacon files, and wallet identities
are preserved. The internal PR build uses an ephemeral CI certificate only;
no release or install claim is made. A full Xbox validator or local Frozen AI
model runner requires a compatible native UWP build and actual Xbox verification.
The Ubuntu QOINrig uses the real local Qore node, public sample-only worker
(optional pinned local model), and independently replaying IceLynx viewer.
