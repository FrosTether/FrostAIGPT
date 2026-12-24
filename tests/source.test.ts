// Owner source panel and user portal: owner-only access, the sound-key unlock, and the
// GitHub calls behind "propose" and "merge", against a fake GitHub.
import { test } from "node:test";
import assert from "node:assert/strict";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";
import { createSoundKey, challengeMessage, sign, b64, type Identity } from "../lib/fotr.ts";
import { safePath, checksState, checkUnlock, unlockToken } from "../lib/source.ts";

const HOST = "frozengpt.finux.tech";
const REPO = "FrosTether/FrostAIGPT";
const TOKEN = "github_pat_test_token_never_shown";
const VAULT = "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff";
const assets = { html: "<html>app</html>", js: "/*js*/", css: "/*css*/" };
const sha = (n: number) => n.toString(16).padStart(40, "0");

// ----- a small fake of the GitHub REST endpoints the panel uses -----
function fakeGitHub() {
  let next = 100;
  const files = new Map<string, { sha: string; mode: string; content: string }>([
    ["src/app.ts", { sha: sha(1), mode: "100644", content: "export const x = 1;\n" }],
    ["scripts/build.mjs", { sha: sha(2), mode: "100755", content: "console.log(1)\n" }],
    [".github/workflows/fam.yml", { sha: sha(3), mode: "100644", content: "name: FAM\n" }],
  ]);
  const state = { head: sha(50), pulls: [] as any[], checks: new Map<string, { status: string; conclusion: string | null }[]>(), trees: [] as any[], commits: [] as any[], refs: [] as string[], merged: [] as any[], deleted: [] as string[], auth: [] as string[] };
  const f = (async (url: string, init: any = {}) => {
    const method = init.method ?? "GET";
    state.auth.push(init.headers?.authorization ?? "");
    const u = new URL(url);
    assert.equal(u.hostname, "api.github.com");
    const p = u.pathname.replace(`/repos/${REPO}`, "");
    const body = init.body ? JSON.parse(init.body) : null;
    const j = (v: unknown, s = 200) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
    if (method === "GET" && p === "/commits/main") return j({ sha: state.head, html_url: "https://github.com/x/commit/1", commit: { message: "Deploy\n\nbody", committer: { date: "2026-12-20T00:00:00Z" } } });
    if (method === "GET" && p === "/actions/runs") return j({ workflow_runs: [{ id: 1, name: "FAM (Frost Action Model)", status: "completed", conclusion: "success", head_sha: state.head, event: "push", created_at: "2026-12-20T00:00:00Z", html_url: "https://github.com/x/actions/runs/1" }] });
    if (method === "GET" && p === "/pulls") return j(state.pulls.filter((x) => x.state === "open"));
    let m = p.match(/^\/commits\/([0-9a-f]{40})\/check-runs$/);
    if (m) return j({ check_runs: state.checks.get(m[1]) ?? [] });
    if (method === "GET" && (p === "/git/trees/main" || p === `/git/trees/tree-${state.head}`)) {
      return j({ sha: `tree-${state.head}`, truncated: false, tree: [...files].map(([path, v]) => ({ path, type: "blob", sha: v.sha, mode: v.mode, size: v.content.length })) });
    }
    m = p.match(/^\/contents\/(.+)$/);
    if (method === "GET" && m) {
      const path = decodeURIComponent(m[1]);
      const v = files.get(path);
      if (!v) return j({ message: "Not Found" }, 404);
      return j({ type: "file", path, sha: v.sha, size: v.content.length, content: btoa(v.content) });
    }
    if (method === "GET" && p === "/git/ref/heads/main") return j({ object: { sha: state.head } });
    if (method === "GET" && p === `/git/commits/${state.head}`) return j({ tree: { sha: `tree-${state.head}` } });
    if (method === "POST" && p === "/git/trees") { state.trees.push(body); return j({ sha: "newtree" }, 201); }
    if (method === "POST" && p === "/git/commits") { state.commits.push(body); return j({ sha: sha(next++) }, 201); }
    if (method === "POST" && p === "/git/refs") { state.refs.push(body.ref); return j({ ref: body.ref }, 201); }
    if (method === "POST" && p === "/pulls") {
      const n = state.pulls.length + 1;
      const headSha = sha(next - 1); // the commit just made
      const pr = { number: n, title: body.title, html_url: `https://github.com/${REPO}/pull/${n}`, state: "open", draft: false, created_at: "x", base: { ref: body.base }, head: { ref: body.head, sha: headSha, repo: { full_name: REPO } }, body: body.body };
      state.pulls.push(pr);
      return j(pr, 201);
    }
    m = p.match(/^\/pulls\/(\d+)(\/merge)?$/);
    if (m) {
      const pr = state.pulls.find((x) => x.number === Number(m![1]));
      if (!pr) return j({ message: "Not Found" }, 404);
      if (method === "GET") return j(pr);
      if (method === "PUT" && m[2]) { pr.state = "closed"; state.merged.push({ n: pr.number, ...body }); return j({ merged: true, sha: sha(999) }); }
      if (method === "PATCH") { pr.state = body.state; return j(pr); }
    }
    m = p.match(/^\/git\/refs\/heads\/(.+)$/);
    if (method === "DELETE" && m) { state.deleted.push(decodeURIComponent(m[1])); return new Response(null, { status: 204 }); }
    return j({ message: `unhandled ${method} ${p}` }, 404);
  }) as unknown as typeof fetch;
  return { f, state, files };
}

class Browser {
  jar = new Map<string, string>();
  env: Env; deps: any;
  constructor(env: Env, deps: any) { this.env = env; this.deps = deps; }
  async req(path: string, opts: { method?: string; body?: unknown; host?: string } = {}) {
    const cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const res = await handle(new Request(`https://${opts.host ?? HOST}${path}`, {
      method: opts.method ?? (opts.body !== undefined ? "POST" : "GET"),
      headers: { "x-finux": "build", ...(cookie ? { cookie } : {}) },
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    }), this.env, assets, this.deps);
    const sc = res.headers.get("set-cookie");
    if (sc) { const [kv] = sc.split(";"); const [k, ...v] = kv.split("="); if (v.join("=")) this.jar.set(k, v.join("=")); else this.jar.delete(k); }
    const text = await res.text();
    let json: any = null; try { json = JSON.parse(text); } catch {}
    return { status: res.status, json, text, res };
  }
  async signUp(id: Identity, name: string, invite = "") {
    const ch = (await this.req("/api/auth/challenge", { body: { purpose: "register" } })).json;
    const signature = await sign(id.signingKey, challengeMessage("register", ch.challengeId, ch.nonce, HOST));
    return this.req("/api/auth/register", { body: { challengeId: ch.challengeId, publicKey: b64(id.publicKeySpki), signature, name, invite } });
  }
  async unlock(id: Identity) {
    const ch = (await this.req("/api/auth/challenge", { body: { purpose: "admin" } })).json;
    const signature = await sign(id.signingKey, challengeMessage("admin", ch.challengeId, ch.nonce, HOST));
    return this.req("/api/admin/unlock", { body: { challengeId: ch.challengeId, signature } });
  }
}

const keys: Identity[] = [];
async function key(i: number) {
  while (keys.length <= i) keys.push(await createSoundKey(`source test passphrase ${keys.length}!`, 100_000));
  return keys[i];
}
async function setup(extra: Partial<Env> = {}) {
  const owner = await key(0);
  const gh = fakeGitHub();
  const env: Env = { DB: database().db, FINUX_VAULT: VAULT, OWNER_USER_IDS: owner.userId, GITHUB_TOKEN: TOKEN, ...extra };
  const deps = { fetchImpl: gh.f };
  const ob = new Browser(env, deps);
  assert.equal((await ob.signUp(owner, "Jacob")).status, 200);
  return { env, deps, gh, ob, owner };
}

test("source panel paths: .github and odd paths are refused", () => {
  assert.equal(safePath("src/app.ts"), "src/app.ts");
  for (const bad of [".github/workflows/fam.yml", "../x", "a/../b", "/etc/passwd", "a//b", "a b.ts", "", "x/"]) assert.equal(safePath(bad), null, bad);
  assert.equal(checksState([]), "none");
  assert.equal(checksState([{ status: "in_progress", conclusion: null }]), "pending");
  assert.equal(checksState([{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "failure" }]), "failure");
  assert.equal(checksState([{ status: "completed", conclusion: "success" }, { status: "completed", conclusion: "skipped" }]), "success");
});

test("unlock tokens are bound to the session, the account and the time", async () => {
  const now = 1_800_000_000_000;
  const t = await unlockToken(VAULT, "s1", "fk_a", now + 60_000);
  assert.ok(await checkUnlock(VAULT, t, "s1", "fk_a", now));
  assert.equal(await checkUnlock(VAULT, t, "s2", "fk_a", now), null);
  assert.equal(await checkUnlock(VAULT, t, "s1", "fk_b", now), null);
  assert.equal(await checkUnlock(VAULT, t, "s1", "fk_a", now + 61_000), null);
  assert.equal(await checkUnlock(VAULT.replace("00", "ff"), t, "s1", "fk_a", now), null);
  assert.equal(await checkUnlock(undefined, t, "s1", "fk_a", now), null);
});

test("portal and admin pages load the app; the portal host serves it at /", async () => {
  const { ob } = await setup();
  for (const p of ["/portal", "/chat", "/admin", "/sudoaptgetupdate"]) assert.equal((await ob.req(p)).text, "<html>app</html>", p);
  assert.equal((await ob.req("/", { host: "menthol.finux.tech" })).text, "<html>app</html>");
});

test("only the owner can use the source panel", async () => {
  const s = await setup();
  const inv = (await s.ob.req("/api/invites", { body: { days: 7 } })).json.token;
  const mb = new Browser(s.env, s.deps);
  assert.equal((await mb.signUp(await key(1), "Sam", inv)).status, 200);
  for (const p of ["/api/admin/source/status", "/api/admin/source/tree", "/api/admin/source/file?path=src/app.ts"]) assert.equal((await mb.req(p)).status, 403, p);
  assert.equal((await mb.unlock(await key(1))).status, 403);
  assert.equal((await mb.req("/api/admin/source/propose", { body: { title: "x", changes: [{ path: "a.ts", content: "" }] } })).status, 403);
  const anon = new Browser(s.env, s.deps);
  assert.equal((await anon.req("/api/admin/source/status")).status, 401);
  assert.equal(s.gh.state.auth.length, 0, "no GitHub call for anyone but the owner");
});

test("without GITHUB_TOKEN the panel says how to connect it", async () => {
  const { ob } = await setup({ GITHUB_TOKEN: undefined });
  const r = await ob.req("/api/admin/source/status");
  assert.equal(r.status, 200);
  assert.equal(r.json.configured, false);
  assert.equal(r.json.repo, REPO);
});

test("owner reads status, files and a file, and the token never leaves the server", async () => {
  const { ob, gh } = await setup();
  const st = await ob.req("/api/admin/source/status");
  assert.equal(st.status, 200);
  assert.equal(st.json.head.message, "Deploy");
  assert.equal(st.json.runs[0].conclusion, "success");
  assert.equal(st.json.unlockedUntil, null);
  const tree = await ob.req("/api/admin/source/tree");
  assert.deepEqual(tree.json.files.map((x: any) => [x.path, x.editable]), [["src/app.ts", true], ["scripts/build.mjs", true], [".github/workflows/fam.yml", false]]);
  const f = await ob.req("/api/admin/source/file?path=src/app.ts");
  assert.equal(f.json.content, "export const x = 1;\n");
  assert.equal((await ob.req("/api/admin/source/file?path=../secrets")).status, 400);
  for (const r of [st, tree, f]) assert.ok(!r.text.includes(TOKEN));
  assert.ok(gh.state.auth.every((a) => a === `Bearer ${TOKEN}`));
});

test("writes need a fresh sound-key unlock, and someone else's key can't unlock", async () => {
  const { ob, gh, env, deps } = await setup();
  const change = { title: "Bump x", changes: [{ path: "src/app.ts", content: "export const x = 2;\n", baseSha: sha(1) }] };
  const locked = await ob.req("/api/admin/source/propose", { body: change });
  assert.equal(locked.status, 403);
  assert.equal(locked.json.code, "locked");
  assert.equal(gh.state.refs.length, 0);
  // A different sound key signing the owner's unlock is refused.
  assert.equal((await ob.unlock(await key(2))).status, 401);
  const ok = await ob.unlock(await key(0));
  assert.equal(ok.status, 200);
  assert.ok(ok.res.headers.get("set-cookie")!.includes("Path=/api/admin/"));
  assert.ok(ok.res.headers.get("set-cookie")!.includes("HttpOnly"));
  // The unlock cookie doesn't work on another session of the same owner.
  const other = new Browser(env, deps);
  const ch = (await other.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
  const owner = await key(0);
  await other.req("/api/auth/login", { body: { challengeId: ch.challengeId, userId: owner.userId, signature: await sign(owner.signingKey, challengeMessage("login", ch.challengeId, ch.nonce, HOST)) } });
  other.jar.set("fz_admin", ob.jar.get("fz_admin")!);
  assert.equal((await other.req("/api/admin/source/propose", { body: change })).status, 403);
  // An unlock challenge can't be replayed.
  const ch2 = (await ob.req("/api/auth/challenge", { body: { purpose: "admin" } })).json;
  const sig = await sign(owner.signingKey, challengeMessage("admin", ch2.challengeId, ch2.nonce, HOST));
  assert.equal((await ob.req("/api/admin/unlock", { body: { challengeId: ch2.challengeId, signature: sig } })).status, 200);
  assert.equal((await ob.req("/api/admin/unlock", { body: { challengeId: ch2.challengeId, signature: sig } })).status, 400);
  // A login challenge isn't an unlock.
  const ch3 = (await ob.req("/api/auth/challenge", { body: { purpose: "login" } })).json;
  assert.equal((await ob.req("/api/admin/unlock", { body: { challengeId: ch3.challengeId, signature: await sign(owner.signingKey, challengeMessage("admin", ch3.challengeId, ch3.nonce, HOST)) } })).status, 400);
});

test("propose opens a pull request on a new branch; it never touches main", async () => {
  const { ob, gh } = await setup();
  await ob.unlock(await key(0));
  const r = await ob.req("/api/admin/source/propose", { body: { title: "Bump x", changes: [
    { path: "src/app.ts", content: "export const x = 2;\n", baseSha: sha(1) },
    { path: "scripts/build.mjs", content: "console.log(2)\n", baseSha: sha(2) },
    { path: "lib/new.ts", content: "export {};\n", baseSha: null },
  ] } });
  assert.equal(r.status, 200, r.text);
  assert.equal(r.json.number, 1);
  assert.match(gh.state.refs[0], /^refs\/heads\/admin\/\d{8}-\d{6}-[0-9a-f]{6}$/);
  assert.equal(gh.state.trees[0].base_tree, `tree-${gh.state.head}`);
  assert.deepEqual(gh.state.trees[0].tree.map((t: any) => [t.path, t.mode]), [["src/app.ts", "100644"], ["scripts/build.mjs", "100755"], ["lib/new.ts", "100644"]]);
  assert.deepEqual(gh.state.commits[0].parents, [gh.state.head]);
  assert.equal(gh.state.pulls[0].base.ref, "main");
  assert.equal(gh.state.merged.length, 0);
  const audit = (await ob.req("/api/admin/audit")).json.events.map((e: any) => e.action);
  assert.ok(audit.includes("source.propose") && audit.includes("admin.unlock"));
});

test("propose refuses .github, stale edits and overwriting files", async () => {
  const { ob, gh } = await setup();
  await ob.unlock(await key(0));
  const go = (changes: unknown[]) => ob.req("/api/admin/source/propose", { body: { title: "t", changes } });
  assert.equal((await go([{ path: ".github/workflows/fam.yml", content: "evil", baseSha: sha(3) }])).status, 400);
  assert.equal((await go([{ path: "src/app.ts", content: "y", baseSha: sha(77) }])).status, 409);
  assert.equal((await go([{ path: "src/app.ts", content: "y", baseSha: null }])).status, 409);
  assert.equal((await go([{ path: "nope.ts", delete: true, baseSha: sha(4) }])).status, 409);
  assert.equal((await ob.req("/api/admin/source/propose", { body: { title: "", changes: [{ path: "a.ts", content: "" }] } })).status, 400);
  assert.equal(gh.state.refs.length, 0);
});

test("merge needs passing checks and the exact commit the owner saw", async () => {
  const { ob, gh } = await setup();
  await ob.unlock(await key(0));
  const pr = (await ob.req("/api/admin/source/propose", { body: { title: "Bump", changes: [{ path: "src/app.ts", content: "2", baseSha: sha(1) }] } })).json;
  const head = gh.state.pulls[0].head.sha;
  const merge = (headSha: string) => ob.req("/api/admin/source/merge", { body: { number: pr.number, headSha } });
  assert.equal((await merge(head)).status, 409, "no checks yet");
  gh.state.checks.set(head, [{ status: "in_progress", conclusion: null }]);
  assert.match((await merge(head)).json.error, /still running/);
  gh.state.checks.set(head, [{ status: "completed", conclusion: "failure" }]);
  assert.match((await merge(head)).json.error, /failed/);
  gh.state.checks.set(head, [{ status: "completed", conclusion: "success" }]);
  assert.equal((await merge(sha(12345))).status, 409, "changed since the owner looked");
  const st = (await ob.req("/api/admin/source/status")).json;
  assert.equal(st.pulls[0].checks, "success");
  const ok = await merge(head);
  assert.equal(ok.status, 200, ok.text);
  assert.deepEqual(gh.state.merged[0], { n: 1, merge_method: "squash", sha: head });
});

test("merge refuses forks; close removes the panel's branch", async () => {
  const { ob, gh } = await setup();
  await ob.unlock(await key(0));
  await ob.req("/api/admin/source/propose", { body: { title: "One", changes: [{ path: "src/app.ts", content: "2", baseSha: sha(1) }] } });
  const pr = gh.state.pulls[0];
  gh.state.checks.set(pr.head.sha, [{ status: "completed", conclusion: "success" }]);
  pr.head.repo.full_name = "someone/fork";
  assert.match((await ob.req("/api/admin/source/merge", { body: { number: 1, headSha: pr.head.sha } })).json.error, /forks/);
  pr.head.repo.full_name = REPO;
  assert.equal((await ob.req("/api/admin/source/close", { body: { number: 1 } })).status, 200);
  assert.equal(pr.state, "closed");
  assert.equal(gh.state.deleted[0], pr.head.ref);
});

test("the panel works on the owner's other repos that the token can push to", async () => {
  const QORE = "FrosTether/frost-qore";
  const { ob, gh, deps } = await setup();
  const hits: string[] = [];
  const inner = gh.f;
  deps.fetchImpl = (async (url: string, init: any = {}) => {
    const u = new URL(url);
    if (u.pathname === "/user/repos") {
      return new Response(JSON.stringify([
        { full_name: REPO, private: false, default_branch: "main", permissions: { push: true } },
        { full_name: QORE, private: false, default_branch: "main", permissions: { push: true } },
        { full_name: "FrosTether/read-only", private: true, default_branch: "main", permissions: { push: false } },
        { full_name: "someone/else", private: false, default_branch: "main", permissions: { push: true } },
      ]), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (!u.pathname.startsWith(`/repos/${QORE}`)) return inner(url, init);
    hits.push(`${init.method ?? "GET"} ${u.pathname.slice(`/repos/${QORE}`.length)}`);
    const res = await inner(url.replace(`/repos/${QORE}`, `/repos/${REPO}`), init);
    const text = (await res.text()).replaceAll(`"full_name":"${REPO}"`, `"full_name":"${QORE}"`);
    return new Response(text, { status: res.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;

  const list = (await ob.req("/api/admin/source/repos")).json.repos;
  assert.deepEqual(list.map((r: any) => [r.repo, r.primary]), [[REPO, true], [QORE, false]]);
  assert.ok(!JSON.stringify(list).includes(TOKEN));

  const q = `?repo=${encodeURIComponent(QORE)}`;
  const st = (await ob.req(`/api/admin/source/status${q}`)).json;
  assert.equal(st.repo, QORE);
  assert.equal(st.primary, false);
  assert.equal((await ob.req(`/api/admin/source/status?repo=someone%2Felse`)).status, 404);
  assert.equal((await ob.req(`/api/admin/source/status?repo=FrosTether%2Fread-only`)).status, 404);

  // Writes still need the sound-key unlock.
  assert.equal((await ob.req(`/api/admin/source/propose${q}`, { body: { title: "t", changes: [{ path: "src/app.ts", content: "2", baseSha: sha(1) }] } })).status, 403);
  await ob.unlock(await key(0));
  const pr = (await ob.req(`/api/admin/source/propose${q}`, { body: { title: "Qore fix", changes: [{ path: "src/app.ts", content: "2", baseSha: sha(1) }] } }));
  assert.equal(pr.status, 200, pr.text);
  assert.ok(hits.includes("POST /pulls"));
  // A repo with no CI can merge with no checks; failing or running checks still block it.
  const head = gh.state.pulls[0].head.sha;
  gh.state.checks.set(head, [{ status: "completed", conclusion: "failure" }]);
  assert.equal((await ob.req(`/api/admin/source/merge${q}`, { body: { number: pr.json.number, headSha: head } })).status, 409);
  gh.state.checks.delete(head);
  const ok = await ob.req(`/api/admin/source/merge${q}`, { body: { number: pr.json.number, headSha: head } });
  assert.equal(ok.status, 200, ok.text);
  assert.ok(hits.some((h) => h.startsWith("PUT /pulls/1/merge")));
});
