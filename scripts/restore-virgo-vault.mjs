// Single-use production recovery. Cloudflare copies the opaque secret internally.
// Only the vault comes from the release serving the last successful key save.
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import assert from "node:assert/strict";

const base = "8b6f113e03436893c5fb0dc866403398dfbb0613";
const versions = "/workers/workers/frozengpt/versions";
const deployments = "/workers/scripts/frozengpt/deployments";
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
class Stop extends Error {}
function check(condition, reason) { if (!condition) throw new Stop(reason); }

function identify(rows, prefix, message) {
  const hits = rows.filter(v => uuid.test(v.id) && v.id.startsWith(prefix + "-"));
  check(hits.length === 1 && hits[0].annotations?.["workers/message"] === message, "Version history changed");
  return hits[0];
}
function active(history) {
  const list = history.deployments.slice().sort((a,b) => Date.parse(b.created_on) - Date.parse(a.created_on));
  const traffic = list[0]?.versions;
  check(traffic?.length === 1 && traffic[0].percentage === 100, "Unexpected traffic split");
  return traffic[0].version_id;
}
function verifyBindings(v) {
  check(v.bindings?.some(b => b.name === "FINUX_VAULT" && b.type === "secret_text"), "Expected vault binding unavailable");
}
function plan(current, previous, code) {
  verifyBindings(current);
  verifyBindings(previous);
  check(current.bindings.some(b => b.name === "DB" && b.type === "d1"), "D1 binding unavailable");
  check(current.compatibility_date === "2025-12-01" && !current.assets && !current.migration_tag && !current.containers?.length,
    "Worker configuration changed");
  const config = {};
  for (const field of ["compatibility_date","compatibility_flags","limits","placement","usage_model","cache_options"]) {
    if (current[field] != null) config[field] = current[field];
  }
  return {
    ...config,
    annotations: { "workers/message": "Virgo: recover vault from last successful save release" },
    main_module: current.main_module,
    modules: [{ name: current.main_module, content_type: "application/javascript+module", content_base64: code }],
    bindings: current.bindings.map(({name}) => ({
      type: "inherit", name, version_id: name === "FINUX_VAULT" ? previous.id : current.id,
    })),
  };
}
function sameBindings(a, b) {
  const normalize = v => v.bindings.map(binding => binding.type === "secret_text"
    ? { name: binding.name, type: binding.type } : binding).sort((a,b) => a.name.localeCompare(b.name));
  return isDeepStrictEqual(normalize(a), normalize(b));
}

async function restore(api, code) {
  const rows = await api(versions + "?per_page=60");
  const live = identify(rows, "d5b6c197", "Virgo: restore prior vault binding and verify key storage");
  const prior = identify(rows, "969548f1", "FAM 5d5996c");
  // Two dashboard edits followed the last recorded save at 06:12:57 UTC.
  const first = rows.find(v => v.id.startsWith("3f59577d-"));
  const second = rows.find(v => v.id.startsWith("3b50404e-"));
  check(first && second && prior.number < first.number && first.number < second.number && second.number < live.number &&
    rows.every(v => v.number <= live.number), "Unexpected version sequence");
  const current = await api(versions + "/" + live.id);
  const previous = await api(versions + "/" + prior.id);
  check(current.id === live.id && previous.id === prior.id && !!current.main_module, "Unexpected Worker version");
  const body = plan(current, previous, code);
  check(active(await api(deployments)) === live.id, "Active version changed");
  if (process.argv[2] !== "--self-test") console.log("Verified current and recovery releases. Rollback target: " + live.id);
  const created = await api(versions, body);
  check(uuid.test(created.id) && created.id !== live.id && created.id !== prior.id, "Unexpected upload result");
  const candidate = await api(versions + "/" + created.id);
  check(candidate.id === created.id && candidate.main_module === current.main_module &&
    candidate.compatibility_date === current.compatibility_date && sameBindings(current, candidate),
    "Candidate settings differ. Traffic unchanged");
  check(active(await api(deployments)) === live.id, "Concurrent deployment. Stopped");
  await api(deployments, { strategy: "percentage", versions: [{ version_id: created.id, percentage: 100 }],
    annotations: { "workers/message": "Virgo vault recovery" } });
  check(active(await api(deployments)) === created.id, "Verify traffic in Cloudflare");
  if (process.argv[2] !== "--self-test") console.log("Restored vault release active. Running live checks.");
}

async function production() {
  const { CLOUDFLARE_ACCOUNT_ID: account, CLOUDFLARE_API_TOKEN: token, GITHUB_EVENT_NAME, GITHUB_REF, GITHUB_REPOSITORY, GITHUB_EVENT_PATH } = process.env;
  check(GITHUB_EVENT_NAME === "push" && GITHUB_REF === "refs/heads/main" && GITHUB_REPOSITORY === "FrosTether/FrostAIGPT" &&
    JSON.parse(readFileSync(GITHUB_EVENT_PATH, "utf8")).before === base, "Not the intended release");
  check(/^[a-f0-9]{32}$/.test(account) && token, "Missing production credentials");
  const api = async (path, body) => {
    const response = await fetch("https://api.cloudflare.com/client/v4/accounts/" + account + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(30000),
      headers: { authorization: "Bearer " + token, "content-type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || !data.success) {
      const code = Number(data.errors?.[0]?.code) || 0;
      throw new Stop("Cloudflare " + (body ? "write" : "read") + " failed, HTTP " + response.status + ", code " + code);
    }
    return data.result;
  };
  await restore(api, readFileSync("dist/worker.js").toString("base64"));
}

async function test() {
  const make = (prefix,number,message) => ({ id: prefix + "-0000-0000-0000-000000000000", number,
    annotations: { "workers/message": message }, compatibility_date: "2025-12-01", main_module: "worker.js",
    bindings: [{name:"DB",type:"d1",id:"fixture"},{name:"FINUX_VAULT",type:"secret_text"},{name:"OTHER",type:"secret_text"}] });
  const previous = make("969548f1",1,"FAM 5d5996c"), change = make("3f59577d",2,"change");
  const current = make("d5b6c197",6,"Virgo: restore prior vault binding and verify key storage"), next = make("aaaaaaaa",7,"candidate");
  const history = [current,make("3b50404e",5,"change"),change,previous];
  let traffic = current.id, writes = 0;
  const api = async (path, body) => {
    if (path.includes("?")) return history;
    if (body) writes++;
    if (path === deployments) {
      if (body) traffic = body.versions[0].version_id;
      return {deployments:[{versions:[{version_id:traffic,percentage:100}]}]};
    }
    if (path === versions) {
      assert.deepEqual(body.bindings.map(b => [b.type,b.version_id]), [["inherit",current.id],["inherit",previous.id],["inherit",current.id]]);
      return next;
    }
    return [...history,next].find(v => path.endsWith(v.id));
  };
  await restore(api,"sample");
  assert.equal(traffic,next.id);
  await assert.rejects(restore(api,"sample"), /Active version changed/);
  traffic = current.id;
  history.unshift(next);
  await assert.rejects(restore(api,"sample"), /sequence/);
  history.shift();
  previous.bindings = [];
  await assert.rejects(restore(api,"sample"), /binding unavailable/);
  assert.equal(writes,2);
  console.log("Offline vault recovery simulation passed");
}
if (process.argv[2] === "--self-test") await test();
else await production().catch(e => { console.error(e instanceof Stop ? e.message : "Recovery interrupted. Inspect Cloudflare deployments before retrying."); process.exitCode = 1; });
