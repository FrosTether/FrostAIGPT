import { DurableObject } from 'cloudflare:workers';
import { DAY, HOUR, MAX_MEMBERS, MAX_TTL, MINUTE, PerMinute, hex, idleLimit, same, sha256 } from './common.js';

const FREE_TRIES = 5;             // wrong PINs before the room stops answering for a while
const FIRST_LOCK = 15 * MINUTE;   // doubles with every five more, up to a day
const PER_MEMBER = 120;           // messages a minute

const refuse = (status, error, extra) => ({ status, body: { error, ...extra } });

/**
 * One room: who is in it, and a check of the PIN proof. It passes sealed messages to each member's own queue
 * and keeps none. The PIN, the room's code, its name and its key never reach here in readable form.
 */
export class Room extends DurableObject {
  #rate = new PerMinute();
  #exists;

  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.#exists = this.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'members'").toArray().length > 0;
  }

  async create({ me, room, proofHash, card, token }) {
    if (this.#exists) return refuse(409, 'room_exists');
    const now = Date.now();
    this.ctx.storage.transactionSync(() => {
      this.sql.exec(`CREATE TABLE room (one INTEGER PRIMARY KEY CHECK (one = 1), id TEXT NOT NULL, proof TEXT NOT NULL,
        card TEXT NOT NULL, revision INTEGER NOT NULL, wrong INTEGER NOT NULL, locked INTEGER NOT NULL, active INTEGER NOT NULL)`);
      this.sql.exec(`CREATE TABLE members (n INTEGER PRIMARY KEY AUTOINCREMENT, device TEXT NOT NULL UNIQUE,
        token TEXT NOT NULL, owner INTEGER NOT NULL)`);
      this.sql.exec('CREATE TABLE removed (device TEXT PRIMARY KEY) WITHOUT ROWID');
      this.sql.exec('INSERT INTO room VALUES (1, ?, ?, ?, 1, 0, 0, ?)', room, proofHash, card, now);
      this.sql.exec('INSERT INTO members (device, token, owner) VALUES (?, ?, 1)', me, token);
    });
    this.#exists = true;
    await this.ctx.storage.setAlarm(now + idleLimit(this.env));
    return { status: 201, body: this.#view() };
  }

  async join({ me, proof, token }) {
    if (!this.#exists) return refuse(404, 'no_such_room');
    const now = Date.now();
    const offered = await sha256(proof);
    // Nothing below waits until the count is written, so guesses made at the same moment are all counted.
    const room = this.#room();
    if (room.locked > now) return refuse(429, 'locked', { retryAfter: Math.ceil((room.locked - now) / 1000) });
    if (!same(offered, room.proof)) {
      const wrong = room.wrong + 1;
      const locked = wrong % FREE_TRIES ? 0 : now + Math.min(DAY, FIRST_LOCK * 2 ** Math.min(10, wrong / FREE_TRIES - 1));
      this.sql.exec('UPDATE room SET wrong = ?, locked = ?', wrong, locked);
      return refuse(403, 'wrong_pin', { triesLeft: locked ? 0 : FREE_TRIES - wrong % FREE_TRIES });
    }
    if (this.sql.exec('SELECT 1 FROM removed WHERE device = ?', me).toArray().length) return refuse(403, 'removed');
    const already = !!this.#member(me);
    if (!already && this.#members().length >= MAX_MEMBERS) return refuse(409, 'room_full');
    this.sql.exec('INSERT INTO members (device, token, owner) VALUES (?1, ?2, 0) ON CONFLICT(device) DO UPDATE SET token = ?2', me, token);
    this.sql.exec('UPDATE room SET active = ?', now);
    if (!already) await this.#tell({ event: 'joined', member: me }, me);
    return { status: 200, body: this.#view() };
  }

  async look({ me }) {
    return this.#member(me) ? { status: 200, body: this.#view() } : refuse(404, 'no_such_room');
  }

  async send({ me, id, ttl, data }) {
    if (!this.#member(me)) return refuse(404, 'no_such_room');
    if (!this.#rate.allow(me, PER_MEMBER)) return refuse(429, 'too_many', { retryAfter: 60 });
    const now = Date.now();
    if (now - this.#room().active > HOUR) this.sql.exec('UPDATE room SET active = ?', now);
    const missed = await this.#fan({ id, ttl, sender: me, data }, me);
    return { status: 202, body: { missed } };
  }

  /** The owner changes the PIN proof, the sealed card, or both, and can remove someone in the same step. */
  async change({ me, proofHash, card, remove }) {
    if (!this.#member(me)) return refuse(404, 'no_such_room');
    if (!this.#member(me).owner) return refuse(403, 'owner_only');
    if (remove === me) return refuse(400, 'bad_request');
    const leaving = remove && this.#member(remove);
    this.ctx.storage.transactionSync(() => {
      if (proofHash) this.sql.exec('UPDATE room SET proof = ?, wrong = 0, locked = 0', proofHash);
      if (card) this.sql.exec('UPDATE room SET card = ?', card);
      if (remove) {
        this.sql.exec('INSERT OR IGNORE INTO removed VALUES (?)', remove);
        this.sql.exec('DELETE FROM members WHERE device = ?', remove);
      }
      this.sql.exec('UPDATE room SET revision = revision + 1, active = ?', Date.now());
    });
    const { revision } = this.#room();
    if (leaving) {
      await this.#push(leaving, this.#event({ event: 'removed', member: remove, revision }));
      await this.#tell({ event: 'removed', member: remove, revision }, me);
    } else await this.#tell({ event: 'changed', revision }, me);
    return { status: 200, body: this.#view() };
  }

  async leave({ me }) {
    const member = this.#member(me);
    if (!member) return { status: 204 };
    this.sql.exec('DELETE FROM members WHERE device = ?', me);
    if (!this.#members().length) await this.#close();
    else {
      // A room always has someone who can change its PIN: the person who has been there longest.
      if (member.owner) this.#promote();
      await this.#tell({ event: 'left', member: me });
    }
    return { status: 204 };
  }

  async end({ me }) {
    if (!this.#member(me)) return refuse(404, 'no_such_room');
    if (!this.#member(me).owner) return refuse(403, 'owner_only');
    await this.#tell({ event: 'closed' }, me);
    await this.#close();
    return { status: 204 };
  }

  async alarm() {
    if (!this.#exists) return;
    const until = this.#room().active + idleLimit(this.env);
    if (until <= Date.now()) await this.#close();
    else await this.ctx.storage.setAlarm(until);
  }

  // ---- inside ----

  #room() { return this.sql.exec('SELECT * FROM room').one(); }
  #members() { return this.sql.exec('SELECT device, token, owner FROM members ORDER BY n').toArray(); }
  #member(device) {
    return this.#exists ? this.sql.exec('SELECT device, token, owner FROM members WHERE device = ?', device).toArray()[0] : undefined;
  }

  #view() {
    const { card, revision } = this.#room();
    return { card, revision, members: this.#members().map(({ device, owner }) => ({ device, owner: !!owner })) };
  }

  #promote() {
    this.sql.exec('UPDATE members SET owner = 1 WHERE n = (SELECT min(n) FROM members) AND NOT EXISTS (SELECT 1 FROM members WHERE owner = 1)');
  }

  #event(body) {
    return { id: hex(crypto.getRandomValues(new Uint8Array(16))), ttl: MAX_TTL, kind: 'event', sender: null,
      data: new TextEncoder().encode(JSON.stringify(body)).buffer };
  }

  #tell(body, except) { return this.#fan(this.#event(body), except); }

  async #push(member, message) {
    try {
      return await this.env.INBOX.getByName(member.device)
        .deliver({ ...message, via: await sha256(member.token), room: this.#room().id });
    } catch (e) {
      console.error('Room delivery failed:', e.message);
      return 'failed';
    }
  }

  /** Gives a message to every member's queue, and returns how many could not take it. */
  async #fan(message, except) {
    const members = this.#members().filter((m) => m.device !== except);
    const results = await Promise.all(members.map((m) => this.#push(m, message)));
    // Someone who took back this room's token, or deleted their queue, has left.
    const gone = members.filter((_, i) => results[i] === 'gone');
    if (gone.length && this.#exists) {
      for (const { device, token } of gone) this.sql.exec('DELETE FROM members WHERE device = ? AND token = ?', device, token);
      this.#promote();
    }
    return results.filter((r) => r === 'busy' || r === 'full' || r === 'failed').length;
  }

  async #close() {
    await this.ctx.storage.deleteAll();
    this.#exists = false;
  }
}
