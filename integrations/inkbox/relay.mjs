import { verifyWebhook } from "@inkbox/sdk";

export async function ledger(db) {
  await db.query("CREATE TABLE IF NOT EXISTS waiv_receipts (id text PRIMARY KEY, received timestamptz NOT NULL DEFAULT now())");
  await db.query("CREATE TABLE IF NOT EXISTS waiv_calls (day date PRIMARY KEY, used int NOT NULL)");
  await db.query("DELETE FROM waiv_receipts WHERE received < now() - interval '2 days'");
  return {
    async claim(id) {
      const r = await db.query("INSERT INTO waiv_receipts(id) VALUES ($1) ON CONFLICT DO NOTHING RETURNING id", [id]);
      return r.rows.length === 1;
    },
    async reserve(limit) {
      const r = await db.query(`INSERT INTO waiv_calls(day,used) VALUES ((now() AT TIME ZONE 'UTC')::date,1)
        ON CONFLICT(day) DO UPDATE SET used=waiv_calls.used+1 WHERE waiv_calls.used < $1 RETURNING used`, [limit]);
      return r.rows.length === 1;
    },
  };
}

export function receiver({ env, identity, claim, answer }) {
  const thread = env.INKBOX_THREAD;
  const owner = env.OWNER_E164;
  const active = env.INKBOX_ASSIGNMENT;
  if (!thread || !active || !env.INKBOX_ID || identity.id !== env.INKBOX_ID ||
      !/^\+[1-9]\d{6,14}$/.test(owner) || !env.INKBOX_SIGNING_KEY) throw Error("Check private channel settings");

  async function latest(id) {
    const c = await identity.getIMessageConversation(thread);
    if (c.id !== thread || c.isGroup !== false || c.assignmentStatus !== "active" ||
        c.assignmentId !== active || c.remoteNumber !== owner) return;
    const [m] = await identity.listIMessages({ conversationId: thread, limit: 1 });
    if (m?.id !== id || m.direction !== "inbound" || m.conversationId !== thread ||
        m.isGroup !== false || m.isBlocked !== false || m.assignmentId !== active ||
        m.remoteNumber !== owner || m.messageType !== "message" || m.media?.length ||
        !(Math.abs(Date.now() - new Date(m.createdAt).getTime()) < 300000)) return;
    return m.content?.trim();
  }

  return async (payload, headers) => {
    let event;
    try {
      if (!headers["x-inkbox-request-id"] || !headers["x-inkbox-timestamp"] ||
          !verifyWebhook({ payload, headers, secret: env.INKBOX_SIGNING_KEY })) return 403;
      event = JSON.parse(payload.toString("utf8"));
    } catch { return 403; }
    if (event?.event_type !== "imessage.received" ||
        !(Math.abs(Date.now() - Date.parse(event.timestamp)) < 300000)) return 204;
    const m = event.data?.message;
    if (!m || typeof m.id !== "string" || !m.id || m.direction !== "inbound" || m.is_group ||
        m.remote_number !== owner || m.conversation_id !== thread || m.assignment_id !== active) return 204;
    const body = await latest(m.id);
    const match = body?.match(/^\/(team|ask|waiv)\s+([\s\S]+)$/i);
    if (!match || body.length > 2000 || env.REPLIES_ENABLED !== "yes") return 204;
    if (!await claim(m.id)) return 204;
    const text = await answer(match[1].toLowerCase(), match[2].trim());
    if (text && await latest(m.id) === body) {
      await identity.sendIMessage({ conversationId: thread, text: text.slice(0, 1200),
        idempotencyKey: "waiv-" + m.id });
    }
    return 204;
  };
}
