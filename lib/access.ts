// Server-side access checks for invite-only beta and team rooms.
import type { D1Like } from "./billing.ts";
import { ownerIds } from "./plans.ts";

export type Access = "none" | "read" | "write" | "admin";

export async function siteAccess(db: D1Like, env: { OWNER_USER_IDS?: string }, userId: string): Promise<boolean> {
  if (ownerIds(env).has(userId)) return true;
  const m = await db.prepare(`SELECT status FROM site_members WHERE user_id=?`).bind(userId).first<{ status: string }>();
  return m?.status === "active";
}

/** room: the value stored in posts.room. Private rooms are any value not starting with "team:". */
export async function roomAccess(db: D1Like, userId: string, room: string): Promise<Access> {
  if (!room.startsWith("team:")) return "admin"; // private: queries stay scoped by posts.owner = userId
  const m = await db
    .prepare(`SELECT role, revoked FROM room_members WHERE room_id=? AND user_id=?`)
    .bind(room.slice(5), userId)
    .first<{ role: string; revoked: number | null }>();
  if (!m || m.revoked != null) return "none";
  return m.role === "owner" ? "admin" : m.role === "member" ? "write" : "read";
}

export async function sha256Hex(s: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function redeemInvite(db: D1Like, userId: string, token: string, now = Date.now()): Promise<boolean> {
  const hash = await sha256Hex(token);
  // Test the same predicate inside one transaction, then consume the invite
  // last. A revoked account can't consume it or claim a successful sign-in.
  const available = `token_hash=? AND used_by IS NULL AND revoked IS NULL AND expires>?
    AND NOT EXISTS (SELECT 1 FROM site_members WHERE user_id=? AND status='revoked')`;
  const args = [hash, now, userId];
  const results = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO site_members (user_id, status, joined)
      SELECT ?, 'active', ? FROM invites WHERE ${available}`).bind(userId, now, ...args),
    db.prepare(`INSERT INTO room_members (room_id, user_id, role, revoked, added)
      SELECT room_id, ?, role, NULL, ? FROM invites WHERE room_id IS NOT NULL AND ${available}
      ON CONFLICT(room_id, user_id) DO UPDATE SET role=excluded.role, revoked=NULL
      WHERE room_members.role != 'owner'`).bind(userId, now, ...args),
    db.prepare(`INSERT INTO audit_events (actor, action, target, created)
      SELECT ?, 'invite.redeem', COALESCE(room_id, 'site'), ? FROM invites WHERE ${available}`).bind(userId, now, ...args),
    db.prepare(`UPDATE invites SET used_by=? WHERE ${available}`).bind(userId, ...args),
  ]);
  return results.at(-1)!.meta.changes === 1;
}
