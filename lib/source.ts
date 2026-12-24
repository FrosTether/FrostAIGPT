// Owner source panel: read and change Finux's own code on GitHub from inside the app.
// Nothing here edits the live site directly. A change becomes a branch and a pull request;
// FAM tests and builds it, and merging it into main is what deploys it.
//
// Settings (Worker): GITHUB_TOKEN (secret) is a fine-grained token with Contents and Pull
// requests read/write and Checks read. SOURCE_REPO and SOURCE_BRANCH are optional vars
// (defaults below). The panel can also work on the owner's other repos: any repo of the same
// owner that the token can push to shows up in the panel's repo list, on its own default branch.

export const DEFAULT_REPO = "FrosTether/FrostAIGPT";
export const DEFAULT_BRANCH = "main";
export const MAX_CHANGES = 20;
export const MAX_FILE_CHARS = 400_000;
export const MAX_TOTAL_CHARS = 1_500_000;
export const UNLOCK_MS = 15 * 60_000;
/** Paths the panel never writes: the deploy pipeline stays as reviewed on GitHub. */
export const BLOCKED_PREFIXES = [".github/", ".git/"];

export interface SourceEnv { GITHUB_TOKEN?: string; SOURCE_REPO?: string; SOURCE_BRANCH?: string }
export interface Change { path: string; content?: string; delete?: boolean; baseSha?: string | null }
export class SourceError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

const REPO_RE = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const BRANCH_RE = /^[A-Za-z0-9._\/-]{1,100}$/;

export function sourceConfig(env: SourceEnv): { repo: string; branch: string; token: string | null } {
  const repo = (env.SOURCE_REPO ?? "").trim() || DEFAULT_REPO;
  const branch = (env.SOURCE_BRANCH ?? "").trim() || DEFAULT_BRANCH;
  if (!REPO_RE.test(repo) || !BRANCH_RE.test(branch)) throw new SourceError(500, "SOURCE_REPO or SOURCE_BRANCH is set to something invalid.");
  const token = (env.GITHUB_TOKEN ?? "").trim() || null;
  return { repo, branch, token };
}

export interface RepoChoice { repo: string; branch: string; primary: boolean; private: boolean }

/** The repos the panel may work on: the main one, plus the same owner's repos the token can push to. */
export async function listRepos(cfg: { repo: string; branch: string; token: string | null }, fetchImpl: typeof fetch): Promise<RepoChoice[]> {
  const owner = cfg.repo.split("/")[0].toLowerCase();
  const out: RepoChoice[] = [{ repo: cfg.repo, branch: cfg.branch, primary: true, private: false }];
  if (!cfg.token) return out;
  const res = await fetchImpl("https://api.github.com/user/repos?per_page=100&sort=full_name", {
    headers: { authorization: `Bearer ${cfg.token}`, accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28", "user-agent": "liberty-admin-panel" },
  });
  const list: any[] = res.ok ? await res.json().catch(() => []) : [];
  for (const r of Array.isArray(list) ? list : []) {
    const name = String(r?.full_name ?? "");
    if (!REPO_RE.test(name) || name.split("/")[0].toLowerCase() !== owner) continue;
    if (name.toLowerCase() === cfg.repo.toLowerCase()) { out[0].private = !!r.private; continue; }
    if (!r?.permissions?.push || r.archived) continue;
    const branch = String(r.default_branch ?? "main");
    if (!BRANCH_RE.test(branch)) continue;
    out.push({ repo: name, branch, primary: false, private: !!r.private });
  }
  return out.slice(0, 60);
}

/** Pick the repo a request names, only from the list. No name means the main repo. */
export function pickRepo(list: RepoChoice[], requested: string | null): RepoChoice {
  const want = (requested ?? "").trim().toLowerCase();
  if (!want) return list[0];
  const hit = list.find((r) => r.repo.toLowerCase() === want);
  if (!hit) throw new SourceError(404, "The panel can't work on that repo. Give its GitHub token access to it first.");
  return hit;
}

/** A repo-relative file path the panel may write. */
export function safePath(p: unknown): string | null {
  if (typeof p !== "string") return null;
  const s = p.trim();
  if (!s || s.length > 300 || s.startsWith("/") || s.endsWith("/")) return null;
  if (!/^[A-Za-z0-9._\-\/]+$/.test(s)) return null;
  const parts = s.split("/");
  if (parts.some((x) => x === "" || x === "." || x === "..")) return null;
  if (BLOCKED_PREFIXES.some((b) => s.startsWith(b))) return null;
  return s;
}

export function checkChanges(raw: unknown): Change[] {
  if (!Array.isArray(raw) || !raw.length) throw new SourceError(400, "Add at least one file change.");
  if (raw.length > MAX_CHANGES) throw new SourceError(400, `Up to ${MAX_CHANGES} files per change.`);
  const seen = new Set<string>();
  let total = 0;
  return raw.map((c: any) => {
    const path = safePath(c?.path);
    if (!path) throw new SourceError(400, `"${String(c?.path ?? "").slice(0, 80)}" can't be changed from the panel. Workflow files under .github stay on GitHub.`);
    if (seen.has(path)) throw new SourceError(400, `${path} is listed twice.`);
    seen.add(path);
    const baseSha = c?.baseSha == null ? null : String(c.baseSha);
    if (baseSha !== null && !/^[0-9a-f]{40}$/.test(baseSha)) throw new SourceError(400, "Bad file version.");
    if (c?.delete === true) return { path, delete: true, baseSha };
    if (typeof c?.content !== "string") throw new SourceError(400, `${path} has no content.`);
    if (c.content.length > MAX_FILE_CHARS) throw new SourceError(400, `${path} is too big to edit here.`);
    total += c.content.length;
    if (total > MAX_TOTAL_CHARS) throw new SourceError(400, "That change is too big for one proposal.");
    return { path, content: c.content, baseSha };
  });
}

/** Sum up a commit's check runs: success only when every run finished cleanly. */
export function checksState(runs: { status: string; conclusion: string | null }[]): "none" | "pending" | "failure" | "success" {
  if (!runs.length) return "none";
  if (runs.some((r) => r.status !== "completed")) return "pending";
  if (runs.some((r) => !["success", "neutral", "skipped"].includes(r.conclusion ?? ""))) return "failure";
  return "success";
}

export class GitHub {
  private repo: string; private token: string; private fetchImpl: typeof fetch;
  constructor(repo: string, token: string, fetchImpl: typeof fetch) { this.repo = repo; this.token = token; this.fetchImpl = fetchImpl; }
  async call<T = any>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${this.repo}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        "user-agent": "liberty-admin-panel",
        ...(body !== undefined ? { "content-type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const j: any = await res.json().catch(() => null);
    if (!res.ok) {
      // GitHub's own message only; never echo the token or the request.
      const msg = typeof j?.message === "string" ? j.message.slice(0, 200) : `GitHub answered ${res.status}`;
      if (res.status === 401) throw new SourceError(502, "GitHub turned the token down. Check GITHUB_TOKEN in the Worker settings.");
      if (res.status === 403 || res.status === 404) throw new SourceError(502, `GitHub refused this (${msg}). The token needs Contents, Pull requests and Checks access to ${this.repo}.`);
      if (res.status === 409 || res.status === 422) throw new SourceError(409, `GitHub couldn't do that: ${msg}`);
      throw new SourceError(502, `GitHub error: ${msg}`);
    }
    return j as T;
  }
}

const enc = (p: string) => p.split("/").map(encodeURIComponent).join("/");
function b64ToText(b64: string): string {
  const bin = atob(b64.replace(/\s/g, ""));
  const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
  if (bytes.includes(0)) throw new SourceError(415, "That's a binary file, so it can't be edited here.");
  return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
}

export async function status(gh: GitHub, repo: string, branch: string) {
  const [head, runs, pulls] = await Promise.all([
    gh.call(`GET`, `/commits/${encodeURIComponent(branch)}`),
    gh.call(`GET`, `/actions/runs?branch=${encodeURIComponent(branch)}&per_page=6`).catch(() => ({ workflow_runs: [] })),
    gh.call<any[]>(`GET`, `/pulls?state=open&base=${encodeURIComponent(branch)}&per_page=15`),
  ]);
  const withChecks = await Promise.all(pulls.slice(0, 10).map(async (p: any) => {
    const cr = await gh.call(`GET`, `/commits/${p.head.sha}/check-runs?per_page=50`).catch(() => ({ check_runs: [] }));
    return {
      number: p.number, title: String(p.title).slice(0, 200), url: p.html_url, branch: p.head.ref, headSha: p.head.sha,
      draft: !!p.draft, fromFork: p.head.repo?.full_name !== repo, created: p.created_at,
      checks: checksState(cr.check_runs ?? []),
    };
  }));
  return {
    repo, branch,
    head: { sha: head.sha, message: String(head.commit?.message ?? "").split("\n")[0].slice(0, 200), date: head.commit?.committer?.date ?? null, url: head.html_url },
    runs: (runs.workflow_runs ?? []).map((r: any) => ({ id: r.id, name: r.name, status: r.status, conclusion: r.conclusion, sha: r.head_sha, event: r.event, created: r.created_at, url: r.html_url })),
    pulls: withChecks,
  };
}

export async function tree(gh: GitHub, ref: string) {
  const t = await gh.call(`GET`, `/git/trees/${encodeURIComponent(ref)}?recursive=1`);
  return {
    sha: t.sha, truncated: !!t.truncated,
    files: (t.tree ?? []).filter((e: any) => e.type === "blob").slice(0, 5000)
      .map((e: any) => ({ path: e.path, size: e.size ?? 0, sha: e.sha, editable: !!safePath(e.path) })),
  };
}

export async function readFile(gh: GitHub, path: string, ref: string) {
  const f = await gh.call(`GET`, `/contents/${enc(path)}?ref=${encodeURIComponent(ref)}`);
  if (Array.isArray(f) || f.type !== "file") throw new SourceError(400, "That's not a file.");
  if (f.size > MAX_FILE_CHARS || !f.content) throw new SourceError(413, "That file is too big to edit here.");
  return { path: f.path, sha: f.sha, size: f.size, content: b64ToText(f.content), editable: !!safePath(f.path) };
}

/** Commit the changes on a new branch off the base and open a pull request. */
export async function propose(gh: GitHub, branch: string, changes: Change[], title: string, actor: string, now: number) {
  const ref = await gh.call(`GET`, `/git/ref/heads/${enc(branch)}`);
  const headSha: string = ref.object.sha;
  const headCommit = await gh.call(`GET`, `/git/commits/${headSha}`);
  const current = await gh.call(`GET`, `/git/trees/${headCommit.tree.sha}?recursive=1`);
  const byPath = new Map<string, { sha: string; mode: string }>((current.tree ?? []).filter((e: any) => e.type === "blob").map((e: any) => [e.path, { sha: e.sha, mode: e.mode }]));
  for (const c of changes) {
    const cur = byPath.get(c.path);
    if (c.baseSha && cur?.sha !== c.baseSha) throw new SourceError(409, `${c.path} changed on GitHub since you opened it. Reload it and make your edit again.`);
    if (!c.baseSha && cur && !c.delete) throw new SourceError(409, `${c.path} already exists. Open it from the file list to edit it.`);
    if (c.delete && !cur) throw new SourceError(400, `${c.path} doesn't exist.`);
  }
  const entries = changes.map((c) => c.delete
    ? { path: c.path, mode: byPath.get(c.path)!.mode, type: "blob", sha: null }
    : { path: c.path, mode: byPath.get(c.path)?.mode === "100755" ? "100755" : "100644", type: "blob", content: c.content });
  const newTree = await gh.call(`POST`, `/git/trees`, { base_tree: headCommit.tree.sha, tree: entries });
  const message = `${title}\n\nProposed from the Finux admin panel by ${actor}.`;
  const commit = await gh.call(`POST`, `/git/commits`, { message, tree: newTree.sha, parents: [headSha] });
  const stamp = new Date(now).toISOString().replace(/[-:]/g, "").replace(/\..*/, "").replace("T", "-");
  const name = `admin/${stamp}-${commit.sha.slice(0, 6)}`;
  await gh.call(`POST`, `/git/refs`, { ref: `refs/heads/${name}`, sha: commit.sha });
  const pr = await gh.call(`POST`, `/pulls`, {
    title, head: name, base: branch,
    body: `Proposed from the Finux admin panel by \`${actor}\`.\n\nFiles: ${changes.map((c) => `\`${c.path}\`${c.delete ? " (deleted)" : ""}`).join(", ")}\n\nFAM tests and builds this pull request. Merging it into \`${branch}\` deploys it.`,
  });
  return { number: pr.number as number, url: pr.html_url as string, branch: name, sha: commit.sha as string };
}

/** Merge only a same-repo pull request whose checks have all passed, at the exact commit the owner saw. */
export async function merge(gh: GitHub, repo: string, branch: string, number: number, headSha: string, allowNoChecks = false) {
  const pr = await gh.call(`GET`, `/pulls/${number}`);
  if (pr.state !== "open") throw new SourceError(409, "That pull request isn't open.");
  if (pr.base.ref !== branch) throw new SourceError(409, `That pull request doesn't target ${branch}.`);
  if (pr.head.repo?.full_name !== repo) throw new SourceError(409, "Pull requests from forks can't be merged from the panel.");
  if (pr.head.sha !== headSha) throw new SourceError(409, "That pull request changed since you looked. Reload before merging.");
  if (pr.draft) throw new SourceError(409, "That pull request is still a draft.");
  const cr = await gh.call(`GET`, `/commits/${headSha}/check-runs?per_page=50`);
  const state = checksState(cr.check_runs ?? []);
  if (state !== "success" && !(allowNoChecks && state === "none")) throw new SourceError(409, state === "pending" ? "Checks are still running. Wait for them to pass." : state === "none" ? "No checks have run on it yet." : "Checks failed, so it can't be merged.");
  const m = await gh.call(`PUT`, `/pulls/${number}/merge`, { merge_method: "squash", sha: headSha });
  return { merged: !!m.merged, sha: m.sha as string };
}

export async function closePull(gh: GitHub, repo: string, number: number) {
  const pr = await gh.call(`GET`, `/pulls/${number}`);
  if (pr.head.repo?.full_name !== repo) throw new SourceError(409, "That pull request isn't from this repo.");
  await gh.call(`PATCH`, `/pulls/${number}`, { state: "closed" });
  if (String(pr.head.ref).startsWith("admin/")) await gh.call(`DELETE`, `/git/refs/heads/${enc(pr.head.ref)}`).catch(() => null);
  return { closed: true };
}

// ----- admin unlock: a fresh fOTR signature, good for 15 minutes on this session -----
async function hmacKey(vaultHex: string): Promise<CryptoKey> {
  const raw = new TextEncoder().encode(`liberty-admin-unlock|${vaultHex}`);
  const k = await crypto.subtle.digest("SHA-256", raw);
  return crypto.subtle.importKey("raw", k, { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
}
const hx = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

export async function unlockToken(vaultHex: string, sessionHash: string, userId: string, expires: number): Promise<string> {
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(vaultHex), new TextEncoder().encode(`${sessionHash}|${userId}|${expires}`));
  return `${expires}.${hx(sig)}`;
}
export async function checkUnlock(vaultHex: string | undefined, token: string | null, sessionHash: string, userId: string, now: number): Promise<number | null> {
  if (!vaultHex || !token) return null;
  const m = token.match(/^(\d{13})\.([0-9a-f]{64})$/);
  if (!m) return null;
  const expires = Number(m[1]);
  if (expires <= now || expires > now + UNLOCK_MS) return null;
  const want = await unlockToken(vaultHex, sessionHash, userId, expires);
  // Constant-time compare of equal-length hex strings.
  let diff = 0;
  for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ token.charCodeAt(i);
  return diff === 0 && want.length === token.length ? expires : null;
}
