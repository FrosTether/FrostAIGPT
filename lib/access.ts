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
  // One transaction. The first statement claims a seat on the invite (a use left, not
  // revoked or expired, not already used by this person, and the account isn't revoked).
  // Everything after it runs only if that claim happened in this call.
  const results = await db.batch([
    db.prepare(`INSERT OR IGNORE INTO invite_uses (token_hash, user_id, at)
      SELECT token_hash, ?, ? FROM invites WHERE token_hash=? AND uses < max_uses AND revoked IS NULL AND expires>?
        AND NOT EXISTS (SELECT 1 FROM site_members WHERE user_id=? AND status='revoked')`).bind(userId, now, hash, now, userId),
    ...claimed(db, hash, userId, now),
  ]);
  return results[0].meta.changes === 1;
}

function claimed(db: D1Like, hash: string, userId: string, now: number) {
  const mine = `EXISTS (SELECT 1 FROM invite_uses WHERE token_hash=? AND user_id=? AND at=?)`;
  const args = [hash, userId, now];
  return [
    db.prepare(`INSERT OR IGNORE INTO site_members (user_id, status, joined)
      SELECT ?, 'active', ? FROM invites WHERE token_hash=? AND ${mine}`).bind(userId, now, hash, ...args),
    db.prepare(`INSERT INTO room_members (room_id, user_id, role, revoked, added)
      SELECT room_id, ?, role, NULL, ? FROM invites WHERE token_hash=? AND room_id IS NOT NULL AND ${mine}
      ON CONFLICT(room_id, user_id) DO UPDATE SET role=excluded.role, revoked=NULL
      WHERE room_members.role != 'owner'`).bind(userId, now, hash, ...args),
    db.prepare(`INSERT INTO audit_events (actor, action, target, created)
      SELECT ?, 'invite.redeem', COALESCE(room_id, 'site'), ? FROM invites WHERE token_hash=? AND ${mine}`).bind(userId, now, hash, ...args),
    db.prepare(`UPDATE invites SET uses = uses + 1, used_by = ? WHERE token_hash=? AND ${mine}`).bind(userId, hash, ...args),
  ];
}
