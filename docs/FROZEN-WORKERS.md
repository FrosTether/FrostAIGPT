# Frozen Intelligence: Phase 1 public compute worker pool

This is deliberately **off-chain**, zero value, and disabled by default. No
chat, person identifier, wallet key, provider key, vault, billing data, model
training, or block/consensus operation is part of the probe. A worker's
Ed25519 signature is a statement by a pinned operator, not hardware
attestation or proof that model weights were actually executed. The gateway
verifies a fresh known-answer sample, not full useful computation.

## Operator configuration

1. Start a separately reviewed Frozen AI sample-only worker with an independently
   checked local model and file-hash pin:
   `frozen serve --worker --worker-sample --model-file /path/model.gguf --model-name <actual-model-id> --local http://127.0.0.1:8723/v1 --host 127.0.0.1 --port 8724`.
   The local model API must support streaming OpenAI-compatible completions. This
   separate process does not load user vaults, accept chat or connect to upstream models.
2. Confirm the worker's Ed25519 public key, operator and model SHA-256 through
   a trusted out-of-band channel. The worker stays loopback-only. An operator
   can provision an HTTPS relay limited to the manifest and sample endpoints,
   with authentication/rate limits appropriate to their network. Never expose
   the regular chat/vault or model backend. Do not follow a URL in a manifest.
3. Apply the additive D1 migration `db/0016_worker_pool.sql` before enabling
   the feature. Set `FROZEN_WORKER_PINS` in the **owner-controlled** Worker
   configuration to an array of objects of this shape (example only):
   `[{"origin":"https://worker.example.com","pubkey_hex":"<64 lower hex>","model_name":"<actual-model-id>","model_sha256":"<64 lower hex>"}]`.
   The pin is a public key, not a private key. Do not provide access to the
   regular chat endpoint. A missing/invalid list disables compute. Up to 16
   separately pinned HTTPS origins are supported. No private tier is accepted.
4. Owner opens **Admin → Compute workers → Run public compute sample**. First
   it verifies the signed manifest then requests a fresh 128-bit random nonce
   challenge. The worker returns a signed receipt binding both exact prompt
   and expected response hashes, model/key pins, network and fresh timestamp.
   Incorrect, stale, malformed or redirected responses are rejected. The
   private/enclave badge remains “Unverified — disabled.”
5. Optional: after a successful controlled probe, configure a Cloudflare cron
   trigger and set `FROZEN_WORKER_AUTO=yes` to dispatch one synthetic sample per
   event. No cron is installed by this source patch; omission of that setting
   stays disabled. The same shared reservation, pin verification and cooldown
   apply to manual and scheduled probes.

## Learning and limits

One probe is in flight across gateway instances. A worker has a 60-second
cooldown; timeout is at most 60 seconds. Recent attempts are persisted in D1
without prompt/response text, user identity or tokens. A sample is valid only
for this request's unique nonce, not reusable across attempts. Latest 16
samples per candidate, at most 24 hours old. New model or key pin starts with
fresh reputation. The gateway uses its own round-trip clock and an EWMA
failure/latency penalty to compare operators, explores under-sampled workers,
then selects the highest-scoring eligible worker with oldest-first refresh.
Latency shown is the mean of recent successful attempts; verified sample
characters per second is **not** actual model tokens/s. Signed stream-piece throughput is displayed as a self-attested estimate,
not an actual token rate. These counts are bounded and never used for scoring or compensation.

No network reward or minting calls. A consistent signed worker node-tip claim can be displayed to the owner; it is self-reported;
chain sync/PoW health remains unverified unless separately observed against an
independent trusted chain source. No private or training jobs are dispatched;
they need an independently designed, audited attestation and useful-work
verification policy. Existing LibreTY user roles, billing and private feedback
are untouched. Do not deploy until the operator relay, D1 migration and pinned
worker are independently verified. Existing `FROZEN_AI_URL` behavior is unchanged.

For internal integration verification only, the two loopback check scripts under
`scripts/` exercise one pinned public model, or two separately started local
worker identities, without a production URL. The two-worker harness measures
three fresh samples each and injects a controlled transport outage to confirm
that the unhealthy candidate is down-ranked and another runs. The loopback
test adapter is never part of the production Worker.

An operator may optionally start the sample worker with `--worker-node-port`
pointing at an existing loopback OM-REHEARSAL node. This reads only the fixed
status RPC against the pinned v3 rehearsal network. A wrong/missing/malformed
node status produces no signed claim. Matching signed manifest and receipt
tips may be shown to the owner as a **self-attested tip claim**, never a
verified peer, nonempty chain, PoW result, stake, or reward.
