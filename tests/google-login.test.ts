import { test } from "node:test";
import assert from "node:assert/strict";
import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { database } from "./database.ts";
import { handle, type Env } from "../src/app.ts";

const ORIGIN = "https://frozengpt.finux.tech";
const CALLBACK = "/auth/google/callback";
const CLIENT = "example.apps.googleusercontent.com";
const OWNER = "fk_" + "1".repeat(40);
const MEMBER = "fk_" + "2".repeat(40);
const PENDING = "fk_" + "3".repeat(40);

test("Google sign-in requires a current browser attempt and an active prelinked non-admin identity", async () => {
  const { db, raw } = database();
  const env: Env = { DB: db, OWNER_USER_IDS: OWNER };
  const now = Date.now();
  for (const [id, status] of [[OWNER, "active"], [MEMBER, "active"], [PENDING, "pending"]])
    raw.prepare("INSERT INTO users (id, public_key, name, status, created) VALUES (?, ?, ?, ?, ?)")
      .run(id!, "fixture", "Fixture", status!, now);
  const { privateKey, publicKey } = await generateKeyPair("RS256", { extractable: true });
  const keys = [{ ...await exportJWK(publicKey), kid: "test", alg: "RS256" }];
  let nonce = "", subject = "12345", audience = CLIENT, tokenCalls = 0, jwksCalls = 0;
  const fetchImpl = (async (input, init) => {
    const url = String(input);
    if (url === "https://www.googleapis.com/oauth2/v3/certs") { jwksCalls++; return Response.json({ keys }); }
    assert.equal(url, "https://oauth2.googleapis.com/token");
    tokenCalls++;
    const form = init!.body as URLSearchParams;
    assert.equal(form.get("redirect_uri"), ORIGIN + CALLBACK);
    assert.equal(form.get("grant_type"), "authorization_code");
    assert.match(form.get("code_verifier") ?? "", /^[0-9a-f]{64}$/);
    const jwt = await new SignJWT({ nonce }).setProtectedHeader({ alg: "RS256", kid: "test" })
      .setIssuer("https://accounts.google.com").setAudience(audience).setSubject(subject)
      .setIssuedAt(Math.floor(now / 1000)).setExpirationTime(Math.floor(now / 1000) + 300).sign(privateKey);
    return Response.json({ id_token: jwt });
  }) as typeof fetch;
  const req = (path: string, init?: RequestInit, origin = ORIGIN, time = now) =>
    handle(new Request(origin + path, init), env, { html: "", js: "", css: "" }, { now: () => time, fetchImpl });
  assert.deepEqual(await (await req("/api/auth/google/status")).json(), { enabled: false });
  env.GOOGLE_SIGNIN_CLIENT_ID = CLIENT;
  env.GOOGLE_SIGNIN_CLIENT_SECRET = "dummy-test-secret";
  env.GOOGLE_SIGNIN_CALLBACK = ORIGIN + CALLBACK;
  env.GOOGLE_SIGNIN_LINKS = JSON.stringify({ "12345": MEMBER, "23456": OWNER, "34567": PENDING });
  assert.deepEqual(await (await req("/api/auth/google/status")).json(), { enabled: true });
  assert.deepEqual(await (await req("/api/auth/google/status", undefined, "https://wrong.example")).json(), { enabled: false });
  assert.equal((await req("/api/auth/google/start", { method: "POST", headers: { origin: "https://wrong.example", "x-finux": "build" } })).status, 403);
  const attempt = async () => {
    const r = await req("/api/auth/google/start", { method: "POST", headers: { origin: ORIGIN, "x-finux": "build" } });
    assert.equal(r.status, 200);
    const cookies = r.headers.getSetCookie();
    assert.match(cookies[0]!, /^__Host-fz_google=.*HttpOnly; Secure; SameSite=Lax/);
    const u = new URL((await r.json() as { authorizationUrl: string }).authorizationUrl);
    assert.equal(u.origin, "https://accounts.google.com");
    assert.equal(u.searchParams.get("scope"), "openid");
    assert.equal(u.searchParams.get("code_challenge_method"), "S256");
    assert.match(u.searchParams.get("code_challenge") ?? "", /^[\w-]{43}$/);
    nonce = u.searchParams.get("nonce")!;
    const cookie = cookies[0]!.split(";")[0]!;
    return { path: CALLBACK + "?code=fixture&state=" + u.searchParams.get("state"), cookie };
  };
  let a = await attempt();
  const rejected = async (path: string, cookie: string, t = now) => {
    const r = await req(path, { headers: { cookie } }, ORIGIN, t);
    assert.equal(r.headers.get("location"), "/?google=unavailable");
    assert.equal(r.headers.getSetCookie().some(c => c.startsWith("fz_session=")), false);
  };
  await rejected(a.path, "");
  await rejected(a.path.replace(/state=.+$/, "state=" + "a".repeat(64)), a.cookie);
  assert.equal(tokenCalls, 0);
  const success = await req(a.path, { headers: { cookie: a.cookie } });
  assert.equal(success.status, 303);
  assert.equal(success.headers.get("location"), "/");
  const session = success.headers.getSetCookie().find(c => c.startsWith("fz_session="))!.split(";")[0]!;
  const me = await req("/api/me", { headers: { cookie: session, "x-finux": "build" } });
  assert.equal(me.status, 200);
  const body = await me.json() as { user: { id: string }; owner: boolean };
  assert.equal(body.user.id, MEMBER);
  assert.equal(body.owner, false);
  assert.equal(jwksCalls, 1);
  await rejected(a.path, a.cookie);
  assert.equal(tokenCalls, 1);
  a = await attempt(); await rejected(a.path, a.cookie, now + 300_001);
  assert.equal(tokenCalls, 1);
  for (const id of ["23456", "34567", "99999"]) {
    a = await attempt(); subject = id; await rejected(a.path, a.cookie);
  }
  subject = "12345";
  a = await attempt(); nonce = "mismatch"; await rejected(a.path, a.cookie);
  a = await attempt(); audience = "another-client"; await rejected(a.path, a.cookie);
  assert.equal((raw.prepare("SELECT COUNT(*) AS n FROM sessions").get() as {n:number}).n, 1);
});
