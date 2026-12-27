// Internal integration check against a separately started sample-only worker.
// Uses an explicitly supplied local port; all outgoing requests remain on
// loopback. No production identity, credentials, model weights or data copied.
import assert from "node:assert/strict";
import { database } from "../tests/database.ts";
import { probeWorker, workerPool } from "../lib/worker-pool.ts";
const port = Number(process.argv[2]);
const expectedHash = process.argv[3];
const expectedTip = process.argv[4];
if (expectedTip !== undefined && !/^[a-f0-9]{64}$/.test(expectedTip)) throw new Error("invalid expected local node tip");
if (!Number.isInteger(port) || port < 1024 || port > 65535 || !/^[a-f0-9]{64}$/.test(expectedHash ?? "")) {
  throw new Error("expected: worker port and independently pinned model SHA256");
}
const local = "http://127.0.0.1:" + port;
const origin = "https://loopback.example.com";
const manifest = await (await fetch(local + "/v1/worker/manifest",{redirect:"manual"})).json();
assert.equal(manifest.model_sha256,expectedHash);
if (expectedTip !== undefined) assert.equal(manifest.node_tip, expectedTip);
const config = JSON.stringify([{origin,pubkey_hex:manifest.pubkey_hex,model_name:manifest.model_name,model_sha256:expectedHash}]);
const {db}=database();
const f = (url, init) => {
  // A local-only test transport adapter, never used by production Worker.
  assert.ok([origin+"/v1/worker/manifest",origin+"/v1/worker/sample"].includes(url));
  return fetch(local+new URL(url).pathname,init);
};
for(let i=0;i<3;i++){
  const result=await probeWorker(db,config,f,Date.now);
  console.log(JSON.stringify({probe:i+1,...result}));
  if(i!==2) await new Promise(r=>setTimeout(r,61_000));
}
const status=await workerPool(db,config,Date.now());
const c=status.candidates[0];
console.log(JSON.stringify({model:c.model, samples:c.samples,passed:c.passed,latencyMs:c.latencyMs,ready:c.ready,score:c.score,reportedPiecesPerSecond:c.reportedPiecesPerSecond,claimedTip:c.claimedTip,nodeHealth:c.nodeHealth,privateStatus:status.privateStatus,trainingEnabled:status.trainingEnabled,proofLevel:c.proofLevel}));
assert.equal(c.samples,3);
assert.equal(c.passed,3);
assert.equal(c.ready,true);
assert.equal(status.trainingEnabled,false);
assert.equal(c.nodeHealth,"unverified");
if (expectedTip !== undefined) assert.equal(c.claimedTip, expectedTip);
