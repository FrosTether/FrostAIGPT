import { DurableObject } from 'cloudflare:workers';
import {
  HASH, MAX_QUEUE, MAX_QUEUE_BYTES, MAX_TOKENS, PerMinute, SECOND, hex, idleLimit, signer, toBase64,
} from './common.js';

const WINDOW = 32;                        // messages in flight to one phone before it confirms any
const WINDOW_BYTES = 4 * 1024 * 1024;
const PER_TOKEN = 240;                    // messages a minute from one contact or room
const HANDSHAKE = 30 * SECOND;
const MAX_WAITING_SOCKETS = 16;

/** One phone's queue. Everything in it is sealed for that phone, and is deleted once confirmed or expired. */
export class Inbox extends DurableObject {
  #rate = new PerMinute();
  #enrolled;

  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    // Tables appear only on enrolment, so asking after ids that don't exist stores nothing.
    this.#enrolled = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'messages'").toArray().length > 0;
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
  }

  // ---- the owner's requests; the Worker has already checked their signature ----

  async tokens({ add, remove }) {
    this.#enrol();
    const full = this.ctx.storage.transactionSync(() => {
      for (const hash of remove) {
        this.sql.exec('DELETE FROM tokens WHERE hash = ?', hash);
        this.sql.exec('DELETE FROM messages WHERE via = ?', hash);
      }
      const have = this.sql.exec('SELECT count(*) AS n FROM tokens').one().n;
      const fresh = add.filter((hash) => !this.#knows(hash));
      if (have + new Set(fresh).size > MAX_TOKENS) return true;
      for (const hash of fresh) this.sql.exec('INSERT OR IGNORE INTO tokens (hash) VALUES (?)', hash);
      return false;
    });
    await this.#seen();
    return full ? { status: 409, body: { error: 'too_many_tokens' } } : { status: 204 };
  }

  async pull({ ack }) {
    if (!this.#enrolled) return { status: 404, body: { error: 'not_enrolled' } };
    this.#confirm(ack);
    await this.#seen();
    const messages = this.#next(0, WINDOW);
    return { status: 200, body: { messages, more: this.#waiting(messages.at(-1)?.seq ?? 0) } };
  }

  async setProfile(data) {
    if (!this.#enrolled) return { status: 404, body: { error: 'not_enrolled' } };
    this.sql.exec('INSERT INTO profile (one, data) VALUES (1, ?1) ON CONFLICT(one) DO UPDATE SET data = ?1', data);
    await this.#seen();
    return { status: 204 };
  }

  async forget() {
    for (const socket of this.ctx.getWebSockets()) socket.close(4003, 'deleted');
    await this.ctx.storage.deleteAll();
    this.#enrolled = false;
    return { status: 204 };
  }

  // ---- anyone holding a token this phone gave out ----

  async holds(tokenHash) { return this.#knows(tokenHash); }

  async profile(tokenHash) {
    if (!this.#knows(tokenHash)) return null;
    return this.sql.exec('SELECT data FROM profile').toArray()[0]?.data ?? new ArrayBuffer(0);
  }

  /**
   * Queues one message: 'ok', 'gone' (no such phone or token, deliberately the same answer), 'busy' or 'full'.
   * A ttl of 0 is passed on only if the phone is connected, and never stored.
   */
  async deliver({ via, id, ttl, kind = 'message', room = null, sender = null, data }) {
    if (!this.#knows(via)) return 'gone';
    if (!this.#rate.allow(via, PER_TOKEN)) return 'busy';
    const now = Date.now();
    if (ttl === 0) {
      this.#socket()?.send(JSON.stringify({ type: kind, id, via, room, sender, at: now, data: toBase64(data) }));
      return 'ok';
    }
    this.#expire(now);
    const use = this.sql.exec('SELECT count(*) AS n, coalesce(sum(length(data)), 0) AS size FROM messages').one();
    if (use.n >= MAX_QUEUE || use.size + data.byteLength > MAX_QUEUE_BYTES) return 'full';
    const expires = now + ttl * SECOND;
    // The same id from the same sender is a retry of a message that is already here.
    this.sql.exec(
      `INSERT INTO messages (kind, id, via, room, sender, at, expires, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`, kind, id, via, room, sender ?? '', now, expires, data);
    const alarm = await this.ctx.storage.getAlarm();
    if (alarm === null || alarm > expires) await this.ctx.storage.setAlarm(expires);
    const socket = this.#socket();
    if (socket) this.#pump(socket);
    return 'ok';
  }

  // ---- the phone's live connection ----

  async fetch(request) {
    const now = Date.now();
    // A connection that hasn't signed in yet can be anyone's, so the oldest make way for a new one.
    const waiting = this.ctx.getWebSockets('waiting').filter((ws) => ws.deserializeAttachment()?.challenge)
      .sort((a, b) => a.deserializeAttachment().since - b.deserializeAttachment().since);
    waiting.forEach((ws, i) => {
      if (waiting.length - i < MAX_WAITING_SOCKETS && now - ws.deserializeAttachment().since <= HANDSHAKE) return;
      ws.serializeAttachment({});
      ws.close(4000, 'too slow');
    });

    const [client, server] = Object.values(new WebSocketPair());
    const url = new URL(request.url);
    const challenge = hex(crypto.getRandomValues(new Uint8Array(32)));
    this.ctx.acceptWebSocket(server, ['waiting']);
    server.serializeAttachment({ challenge, since: now, host: url.host, device: url.pathname.split('/').pop() });
    server.send(JSON.stringify({ type: 'challenge', challenge }));
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(socket, text) {
    let message;
    try { message = JSON.parse(text); } catch { /* handled below */ }
    if (!message || typeof message !== 'object') return socket.close(4002, 'bad message');
    const state = socket.deserializeAttachment();

    if (state.challenge) {
      const { challenge, since, host, device } = state;
      // One try for each challenge.
      const who = message.type === 'auth' && Date.now() - since <= HANDSHAKE
        && await signer(String(message.key), String(message.signature), ['SOCKET', host, device, challenge]);
      if (who !== device) return socket.close(4001, 'not this phone');
      for (const other of this.ctx.getWebSockets()) {
        if (other !== socket && other.deserializeAttachment()?.live) {
          other.serializeAttachment({});
          other.close(4004, 'replaced');
        }
      }
      socket.serializeAttachment({ live: true, sent: 0 });
      socket.send(JSON.stringify({ type: 'ready', enrolled: this.#enrolled }));
      if (this.#enrolled) {
        await this.#seen();
        this.#pump(socket);
      }
      return;
    }
    if (!state.live) return;
    if (message.type === 'ack' && Array.isArray(message.seq)) {
      this.#confirm(message.seq);
      this.#pump(socket);
    }
  }

  webSocketClose() { /* the runtime answers the close, and the queue keeps what wasn't confirmed */ }
  webSocketError() {}

  async alarm() {
    if (!this.#enrolled) return;
    const now = Date.now();
    this.#expire(now);
    const live = this.#socket();
    if (live) this.sql.exec('UPDATE owner SET seen = ?', now);
    if (this.sql.exec('SELECT seen FROM owner').one().seen + idleLimit(this.env) <= now) await this.forget();
    else await this.#schedule();
  }

  // ---- inside ----

  #enrol() {
    if (this.#enrolled) return;
    this.ctx.storage.transactionSync(() => {
      this.sql.exec('CREATE TABLE owner (one INTEGER PRIMARY KEY CHECK (one = 1), seen INTEGER NOT NULL)');
      this.sql.exec('INSERT INTO owner VALUES (1, 0)');
      this.sql.exec('CREATE TABLE tokens (hash TEXT PRIMARY KEY) WITHOUT ROWID');
      this.sql.exec('CREATE TABLE profile (one INTEGER PRIMARY KEY CHECK (one = 1), data BLOB NOT NULL)');
      // AUTOINCREMENT: a confirmed number is never given to a later message.
      this.sql.exec(`CREATE TABLE messages (seq INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, id TEXT NOT NULL,
        via TEXT NOT NULL, room TEXT, sender TEXT NOT NULL, at INTEGER NOT NULL, expires INTEGER NOT NULL,
        data BLOB NOT NULL, UNIQUE (via, sender, id))`);
      this.sql.exec('CREATE INDEX messages_expires ON messages (expires)');
    });
    this.#enrolled = true;
  }

  #knows(hash) {
    return this.#enrolled && HASH.test(hash)
      && this.sql.exec('SELECT 1 FROM tokens WHERE hash = ?', hash).toArray().length > 0;
  }

  #socket() {
    return this.ctx.getWebSockets().find((ws) => ws.readyState === WebSocket.OPEN && ws.deserializeAttachment()?.live);
  }

  async #seen() {
    this.sql.exec('UPDATE owner SET seen = ?', Date.now());
    await this.#schedule();
  }

  async #schedule() {
    const next = this.sql.exec('SELECT min(expires) AS at FROM messages').one().at ?? Infinity;
    await this.ctx.storage.setAlarm(Math.min(next, this.sql.exec('SELECT seen FROM owner').one().seen + idleLimit(this.env)));
  }

  #expire(now) { this.sql.exec('DELETE FROM messages WHERE expires <= ?', now); }

  #confirm(seqs) {
    if (!this.#enrolled) return;
    for (const seq of seqs.slice(0, MAX_QUEUE)) {
      if (Number.isSafeInteger(seq)) this.sql.exec('DELETE FROM messages WHERE seq = ?', seq);
    }
  }

  #waiting(after) {
    return this.sql.exec('SELECT 1 FROM messages WHERE seq > ? AND expires > ? LIMIT 1', after, Date.now()).toArray().length > 0;
  }

  #next(after, count) {
    const found = [];
    let size = 0;
    for (const row of this.sql.exec('SELECT * FROM messages WHERE seq > ? AND expires > ? ORDER BY seq LIMIT ?', after, Date.now(), count)) {
      size += row.data.byteLength;
      if (found.length && size > WINDOW_BYTES) break;
      found.push({ type: row.kind, seq: row.seq, id: row.id, via: row.via, room: row.room, sender: row.sender || null, at: row.at, data: toBase64(row.data) });
    }
    return found;
  }

  #pump(socket) {
    const { sent } = socket.deserializeAttachment();
    const flying = this.sql.exec('SELECT count(*) AS n FROM messages WHERE seq <= ?', sent).one().n;
    if (flying >= WINDOW) return;
    const messages = this.#next(sent, WINDOW - flying);
    if (!messages.length) return;
    // Noted first: if sending breaks, the phone gets them again on its next connection.
    socket.serializeAttachment({ live: true, sent: messages.at(-1).seq });
    for (const message of messages) socket.send(JSON.stringify(message));
  }
}
