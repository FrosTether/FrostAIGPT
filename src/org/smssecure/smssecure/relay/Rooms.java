package org.smssecure.smssecure.relay;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.IOException;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashMap;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.LinkedBlockingQueue;

/**
 * This phone's rooms, kept over the Qore relay. One thread runs {@link #run}; everything else may be called from
 * anywhere, returns at once and is done on that thread. What comes of it arrives at the {@link Host}.
 */
public final class Rooms implements Runnable {
  private static final long DAY = Packet.DAY, KEEP = 7 * DAY, LONG = 14 * DAY;
  private static final int  HELD = 50, POLL = 1000, KEEP_ALIVE = 90_000;

  public interface Host {
    /** Called on the rooms thread. A message can come twice if the app stops in between; its id stays the same. */
    void event(JSONObject event);
    /** Must be stored encrypted, before returning: it holds the rooms' keys. */
    void save(byte[] state);
    void online(boolean online);
  }

  /** Which of a room's keys something came under: today's, an earlier one, or an earlier one whose code has ended. */
  private static final String NOW = "now", OLD = "old", ENDED = "ended";

  private interface Job { void run() throws Exception; }

  /** An address this phone reads, and how far it has read in each node's pool. */
  private static final class Reader {
    final ViewKey key;
    final Map<Long, Long> places = new HashMap<>();
    Reader(ViewKey key) { this.key = key; }
    long place(long pool) { Long at = places.get(pool); return at == null ? 0 : at; }
  }

  /** A room this phone has asked to join. */
  private static final class Joining {
    RoomCode code;
    /** One of these: the PIN someone typed, or the proof that came with a personal invitation. */
    String pin;
    byte[] proof;
    String request;
    byte[] invite;
    boolean told;
  }

  private final PhoneKey phone;
  private final String self;
  private final Host host;
  private final List<String> nodes;
  private final LinkedBlockingQueue<Job> jobs = new LinkedBlockingQueue<>();
  private volatile boolean stopped;
  private volatile QoreNode node;
  private int answerWithin = 4;

  private ViewKey personal;
  private JSONObject profile = new JSONObject();
  private final Map<String, Room> rooms = new LinkedHashMap<>();
  private final Map<String, Joining> joining = new LinkedHashMap<>();
  private final Map<String, Reader> readers = new LinkedHashMap<>();
  /** Packets and letters already handled, until they can't come again. */
  private final Map<String, Long> seen = new HashMap<>();
  /** Sealed and waiting for a node. */
  private final List<byte[]> outbox = new ArrayList<>();
  /** From people this phone doesn't know are members yet. */
  private final List<String[]> held = new ArrayList<>();
  private boolean changed;

  /** Nodes are HOST:PORT, tried in order. State is what was last saved, or null the first time. */
  public Rooms(PhoneKey phone, List<String> nodes, byte[] state, Host host) throws Exception {
    this.phone = phone;
    this.host = host;
    this.nodes = new ArrayList<>(nodes);
    this.self = Bytes.hex(Bytes.sha256(phone.publicKey()));
    if (state == null) {
      personal = ViewKey.create();
      changed = true;
    } else {
      load(new JSONObject(new String(state, Bytes.UTF8)));
    }
    refreshReaders();
  }

  public String self() { return self; }

  /** Where others can write to this phone, in hex. */
  public String address() { return Bytes.hex(personal.address); }

  /** Asks someone in by their address. They still have to say yes. */
  public void invite(final String roomId, final String address) {
    jobs.add(() -> {
      Room room = rooms.get(roomId);
      if (room == null) return;
      write(org.bouncycastle.util.encoders.Hex.decode(address), new JSONObject().put("t", "invite").put("name", room.name).put("code", room.code().text())
          .put("proof", Bytes.text(room.proof)).put("by", profile.optString("name")), LONG);
    });
  }

  /** What others in the rooms see: name, links, Spots. */
  public void profile(final JSONObject mine) {
    jobs.add(() -> {
      profile = mine;
      changed = true;
      for (Room room : rooms.values()) {
        room.members.get(self).profile = mine;
        post(room, new JSONObject().put("t", "me").put("profile", mine));
        host.event(state(room));
      }
    });
  }

  public void create(final String name, final String pin) {
    jobs.add(() -> {
      Room room = new Room();
      room.id = Bytes.hex(Bytes.random(16));
      room.name = name;
      room.owner = self;
      room.messages = ViewKey.create();
      setPin(room, pin);
      room.members.put(self, me());
      rooms.put(room.id, room);
      refreshReaders();
      host.event(state(room));
    });
  }

  /** The answer comes once a member's phone is on: a "room" event, or "refused". */
  public void join(RoomCode code, String pin) { join(code, pin, null); }
  /** With the proof from an "invite" event instead of a PIN. */
  public void accept(RoomCode code, String proof) { join(code, null, Bytes.fromText(proof)); }

  private void join(final RoomCode code, final String pin, final byte[] proof) {
    jobs.add(() -> {
      for (Room room : rooms.values()) if (room.code().text().equals(code.text())) { host.event(state(room)); return; }
      Joining j = new Joining();
      j.code = code;
      j.pin = pin;
      j.proof = proof;
      j.request = Bytes.hex(Bytes.random(16));
      joining.put(code.text(), j);
      changed = true;
      refreshReaders();
    });
  }

  public void cancelJoin(final RoomCode code) {
    jobs.add(() -> { joining.remove(code.text()); changed = true; refreshReaders(); });
  }

  /** Anything the app wants everyone in the room to have: text, a reaction, a picture. */
  public void say(final String roomId, final String messageId, final JSONObject body) {
    jobs.add(() -> {
      Room room = rooms.get(roomId);
      if (room != null) post(room, new JSONObject().put("t", "say").put("id", messageId).put("body", body));
    });
  }

  public void leave(final String roomId) {
    jobs.add(() -> {
      Room room = rooms.get(roomId);
      if (room == null) return;
      post(room, new JSONObject().put("t", "leave"));
      drop(room, "left");
    });
  }

  /** Only the owner's phone may do the next four. Others ignore them if anyone else tries. */
  public void rename(final String roomId, final String name) {
    jobs.add(() -> {
      Room room = owned(roomId);
      if (room == null) return;
      room.name = name;
      post(room, new JSONObject().put("t", "name").put("name", name));
      host.event(state(room));
    });
  }

  /** The room gets new keys and a new code, so the person can't read on or come back with the old one. */
  public void remove(final String roomId, final String memberId, final String newPin) {
    jobs.add(() -> {
      Room room = owned(roomId);
      if (room == null || memberId.equals(self)) return;
      Room.Member gone = room.members.remove(memberId);
      if (gone == null) return;
      write(gone.address, new JSONObject().put("t", "removed").put("room", room.id), LONG);
      setPin(room, newPin);
      turnKeys(room, true);
    });
  }

  public void newPin(final String roomId, final String pin) {
    jobs.add(() -> {
      Room room = owned(roomId);
      if (room == null) return;
      setPin(room, pin);
      turnKeys(room, true);
    });
  }

  public void close(final String roomId) {
    jobs.add(() -> {
      Room room = owned(roomId);
      if (room == null) return;
      post(room, new JSONObject().put("t", "close"));
      drop(room, "closed");
    });
  }

  public void stop() {
    stopped = true;
    QoreNode open = node;
    if (open != null) open.close();
  }

  // ---- the rooms thread ----

  @Override public void run() {
    int failed = 0;
    while (!stopped) {
      for (String at : nodes) {
        if (stopped) break;
        int colon = at.lastIndexOf(':');
        try (QoreNode connected = new QoreNode(at.substring(0, colon), Integer.parseInt(at.substring(colon + 1)))) {
          node = connected;
          connected.subscribe();
          host.online(true);
          failed = 0;
          talk(connected);
        } catch (IOException e) {
          // Try the next node, then wait and start over. Nothing is lost: places and the outbox are kept.
        } catch (JSONException e) {
          throw new IllegalStateException(e);
        } finally {
          node = null;
          host.online(false);
        }
      }
      // Things said while offline are still sealed and saved.
      long until = System.currentTimeMillis() + Math.min(60, 2L << Math.min(failed++, 5)) * 1000;
      try {
        while (!stopped && System.currentTimeMillis() < until) { work(); save(); Thread.sleep(200); }
      } catch (InterruptedException e) {
        return;
      } catch (JSONException e) {
        throw new IllegalStateException(e);
      }
    }
  }

  private void talk(QoreNode node) throws IOException, JSONException {
    long quiet = System.currentTimeMillis();
    while (!stopped) {
      work();
      catchUp(node);
      tick();
      save();
      flush(node);
      save();
      if (node.next(POLL) != null) quiet = System.currentTimeMillis(); // read by the scan above
      else if (System.currentTimeMillis() - quiet > KEEP_ALIVE) { node.keepAlive(); quiet = System.currentTimeMillis(); }
    }
  }

  private void work() {
    for (Job job; (job = jobs.poll()) != null; ) attempt(job);
  }
  private void attempt(Job job) {
    try {
      job.run();
    } catch (Exception e) {
      try { host.event(new JSONObject().put("event", "failed").put("why", String.valueOf(e.getMessage()))); } catch (JSONException impossible) {}
    }
  }

  private void flush(QoreNode node) throws IOException {
    while (!outbox.isEmpty()) {
      int status = node.send(outbox.get(0));
      if (status == 5 || status == 6) return; // full or busy: later
      // Anything else won't get better by trying again: stored, or expired while this phone was offline.
      outbox.remove(0);
      changed = true;
    }
  }

  /** Reads everything new. A key learned on the way is read from the start of the pool. */
  private void catchUp(QoreNode node) throws IOException, JSONException {
    while (true) {
      long from = Long.MAX_VALUE;
      for (Reader r : readers.values()) from = Math.min(from, r.place(node.pool));
      List<QoreNode.Header> page = node.scan(from);
      if (page.isEmpty()) return;
      List<Reader> reading = new ArrayList<>(readers.values());
      long last = page.get(page.size() - 1).seq;
      List<byte[]> wanted = new ArrayList<>();
      List<Reader> by = new ArrayList<>();
      for (QoreNode.Header h : page) {
        if (seen.containsKey(Bytes.hex(h.id))) continue;
        for (Reader r : reading) {
          if (h.seq > r.place(node.pool) && Packet.maybeFor(r.key, h.once, h.tag)) { wanted.add(h.id); by.add(r); }
        }
      }
      Map<String, byte[]> got = fetch(node, wanted);
      for (int i = 0; i < wanted.size(); i++) {
        String id = Bytes.hex(wanted.get(i));
        final byte[] packet = got.get(id);
        if (packet == null || seen.containsKey(id)) continue;
        final byte[] plain = Packet.open(by.get(i).key, packet);
        if (plain == null) continue;
        // An invite notice is needed again when someone tries the same code twice.
        if (!isNotice(by.get(i).key)) seen.put(id, Packet.expires(packet));
        final ViewKey to = by.get(i).key;
        attempt(() -> receive(to, plain));
      }
      for (Reader r : reading) r.places.put(node.pool, Math.max(last, r.place(node.pool)));
      changed = true;
      save();
    }
  }

  private boolean isNotice(ViewKey key) {
    for (Joining j : joining.values()) if (same(key, j.code.notice())) return true;
    return false;
  }

  private static Map<String, byte[]> fetch(QoreNode node, List<byte[]> ids) throws IOException {
    Map<String, byte[]> got = new HashMap<>();
    List<byte[]> left = new ArrayList<>(ids);
    while (!left.isEmpty()) {
      int before = got.size();
      for (byte[] packet : node.fetch(left.subList(0, Math.min(left.size(), QoreNode.FETCH_MAX)))) got.put(Bytes.hex(Bytes.sha3(packet)), packet);
      boolean stuck = got.size() == before;
      int asked = Math.min(left.size(), QoreNode.FETCH_MAX);
      List<byte[]> rest = new ArrayList<>(left.subList(asked, left.size()));
      if (!stuck) for (byte[] id : left.subList(0, asked)) if (!got.containsKey(Bytes.hex(id))) rest.add(id);
      left = rest;
    }
    return got;
  }

  private void receive(ViewKey to, byte[] plain) throws Exception {
    for (Joining j : new ArrayList<>(joining.values())) {
      if (same(to, j.code.notice())) { found(j, plain); return; }
    }
    Letter letter = Letter.read(to.address, plain);
    if (letter == null || seen.containsKey(letter.mark)) return;
    final JSONObject said;
    try { said = new JSONObject(new String(letter.body, Bytes.UTF8)); } catch (JSONException e) { return; }
    long at = said.optLong("at"), now = now();
    // An old letter sealed again by someone who once received it.
    if (at < now - LONG - DAY || at > now + DAY) return;
    seen.put(letter.mark, now + LONG + 3 * DAY);
    if (letter.from.equals(self)) return;
    if (same(to, personal)) { personal(letter, said); return; }
    for (Room room : new ArrayList<>(rooms.values())) {
      if (same(to, room.invite)) { knock(room, letter, said); return; }
      if (same(to, room.messages)) { heard(room, letter.from, said, NOW); return; }
      for (Room.OldKey o : room.old) if (same(to, o.key)) { heard(room, letter.from, said, o.joins ? OLD : ENDED); return; }
    }
  }

  /** The invite key posted for a code. */
  private void found(Joining j, byte[] address) throws Exception {
    if (j.invite != null || address.length != 32 || !j.code.fits(address)) return;
    j.invite = address;
    JSONObject knock = new JSONObject().put("t", "knock").put("request", j.request).put("proof", Bytes.text(j.proof != null ? j.proof : RoomCode.proof(j.pin, address)));
    write(address, knock.put("address", Bytes.text(personal.address)).put("profile", profile), LONG);
    host.event(new JSONObject().put("event", "waiting").put("code", j.code.text()));
  }

  private void knock(Room room, Letter letter, JSONObject said) throws JSONException {
    if (!"knock".equals(said.optString("t")) || room.knocks.size() >= HELD) return;
    Room.Knock k = new Room.Knock();
    k.request = said.getString("request");
    k.member = Room.Member.of(letter.key, Bytes.fromText(said.getString("address")), said.optJSONObject("profile"));
    k.right = room.open() && room.rightPin(Bytes.fromText(said.getString("proof")));
    if (!k.right && room.open()) room.wrong++;
    // Every member's phone could answer. A short random wait means usually only one does.
    k.answerAt = now() + (long) (Math.random() * answerWithin);
    room.knocks.put(k.request, k);
  }

  private void answer(Room room, Room.Knock k) throws Exception {
    room.knocks.remove(k.request);
    if (k.right) {
      room.members.put(k.member.id(), k.member);
      post(room, new JSONObject().put("t", "in").put("request", k.request).put("member", k.member.json()));
      write(k.member.address, room.keys().put("t", "welcome").put("request", k.request), LONG);
      host.event(state(room));
    } else {
      post(room, new JSONObject().put("t", "wrong").put("request", k.request));
      write(k.member.address, new JSONObject().put("t", "refused").put("request", k.request).put("left", Math.max(0, Room.WRONG_PINS - room.wrong)), LONG);
    }
    if (!room.open()) host.event(state(room));
  }

  /** Letters to this phone alone. */
  private void personal(Letter letter, JSONObject said) throws Exception {
    String t = said.optString("t");
    if (t.equals("welcome") || t.equals("refused")) {
      Joining j = null;
      // Only someone holding the room's invite key can have read the request number.
      for (Joining each : joining.values()) if (each.request.equals(said.optString("request"))) j = each;
      if (j == null) return;
      if (t.equals("refused")) {
        joining.remove(j.code.text());
        host.event(new JSONObject().put("event", "refused").put("code", j.code.text()).put("left", said.optInt("left")));
      } else {
        Room room = Room.fromKeys(said);
        if (!room.members.containsKey(self) || !room.members.containsKey(letter.from) || !j.code.fits(room.invite.address)) return;
        joining.remove(j.code.text());
        if (rooms.containsKey(room.id)) return;
        rooms.put(room.id, room);
        host.event(state(room));
      }
      refreshReaders();
      changed = true;
      return;
    }
    if (t.equals("invite")) {
      RoomCode code = RoomCode.parse(said.getString("code"));
      if (code == null || said.getString("proof").length() > 64) return;
      for (Room room : rooms.values()) if (room.code().text().equals(code.text())) return;
      host.event(new JSONObject().put("event", "invite").put("code", code.text()).put("name", said.getString("name")).put("by", said.optString("by")).put("proof", said.getString("proof")));
      return;
    }
    Room room = rooms.get(said.optString("room"));
    if (room == null || !letter.from.equals(room.owner)) return;
    if (t.equals("removed")) {
      drop(room, "removed");
    } else if (t.equals("keys")) {
      Room next = Room.fromKeys(said);
      if (next.turn <= room.turn || !next.owner.equals(room.owner) || !next.members.containsKey(self)) return;
      next.old.addAll(room.old);
      next.old.add(retired(room, false));
      next.members.put(self, me());
      rooms.put(room.id, next);
      refreshReaders();
      host.event(state(next));
      tryHeld();
    }
  }

  private void heard(Room room, String from, JSONObject said, String under) throws Exception {
    if (!room.members.containsKey(from)) {
      // Nodes don't promise an order, so this can come before the word that they were let in.
      if (held.size() >= HELD) held.remove(0);
      held.add(new String[]{ room.id, from, said.toString(), under });
      return;
    }
    switch (said.optString("t")) {
      case "say":
        host.event(new JSONObject().put("event", "message").put("room", room.id).put("from", from)
            .put("id", said.getString("id")).put("at", said.getLong("at")).put("body", said.getJSONObject("body")));
        return;
      case "me":
        room.members.get(from).profile = said.getJSONObject("profile");
        break;
      case "in": {
        room.knocks.remove(said.optString("request"));
        Room.Member m = Room.Member.of(said.getJSONObject("member"));
        if (under.equals(ENDED)) return;
        if (under.equals(OLD) && !room.owner.equals(self)) return; // the owner passes it on under the new keys
        boolean known = room.members.containsKey(m.id());
        if (!known) room.members.put(m.id(), m);
        if (under.equals(OLD) && !known) {
          // Let in while the keys were changing, so they only have the old ones.
          post(room, new JSONObject().put("t", "in").put("member", m.json()));
          write(m.address, room.keys().put("t", "keys"), LONG);
        }
        if (known) return;
        break;
      }
      case "wrong":
        room.knocks.remove(said.optString("request"));
        return;
      case "noticed":
        room.noticed = Math.max(room.noticed, Math.min(said.getLong("at"), now()));
        return;
      case "leave":
        room.members.remove(from);
        if (room.owner.equals(self)) turnKeys(room, false); // so they really can't read on
        break;
      case "name":
        if (!from.equals(room.owner)) return;
        room.name = said.getString("name");
        break;
      case "close":
        if (from.equals(room.owner)) drop(room, "closed");
        return;
      default:
        return;
    }
    host.event(state(room));
    tryHeld();
  }

  private void tryHeld() throws Exception {
    List<String[]> again = new ArrayList<>(held);
    held.clear();
    for (String[] h : again) {
      Room room = rooms.get(h[0]);
      if (room != null) heard(room, h[1], new JSONObject(h[2]), h[3]);
    }
  }

  private void tick() {
    final long now = now();
    for (final Room room : new ArrayList<>(rooms.values())) {
      for (final Room.Knock k : new ArrayList<>(room.knocks.values())) if (now >= k.answerAt) attempt(() -> answer(room, k));
      if (room.open() && now - room.noticed > KEEP) attempt(() -> notice(room));
      for (Iterator<Room.OldKey> i = room.old.iterator(); i.hasNext(); ) if (i.next().until < now) { i.remove(); refreshReaders(); }
    }
    for (final Joining j : joining.values()) {
      if (j.invite == null && !j.told) {
        j.told = true;
        attempt(() -> host.event(new JSONObject().put("event", "notfound").put("code", j.code.text())));
      }
    }
    for (Iterator<Long> i = seen.values().iterator(); i.hasNext(); ) if (i.next() < now) i.remove();
  }

  /** Lets people with the code find the invite key. It has to be posted again before it expires. */
  private void notice(Room room) throws Exception {
    // Not marked as seen: this phone needs to find it if it leaves and comes back.
    outbox.add(Packet.seal(room.code().notice().address, room.invite.address, now(), LONG).bytes);
    changed = true;
    room.noticed = now();
    if (room.members.size() > 1) post(room, new JSONObject().put("t", "noticed"));
  }

  private void setPin(Room room, String pin) {
    room.invite = ViewKey.create();
    room.proof = RoomCode.proof(pin, room.invite.address);
    room.wrong = 0;
    room.noticed = 0;
    room.knocks.clear();
  }

  private void turnKeys(Room room, boolean newCode) throws Exception {
    // Someone let in with a code that no longer counts stays out.
    if (newCode) for (Room.OldKey o : room.old) o.joins = false;
    room.old.add(retired(room, !newCode));
    room.messages = ViewKey.create();
    room.turn++;
    refreshReaders();
    for (Room.Member m : room.members.values()) if (!m.id().equals(self)) write(m.address, room.keys().put("t", "keys"), LONG);
    host.event(state(room));
  }

  private static Room.OldKey retired(Room room, boolean joins) {
    Room.OldKey o = new Room.OldKey();
    o.key = room.messages;
    o.joins = joins;
    o.until = now() + LONG;
    return o;
  }

  private void drop(Room room, String why) throws JSONException {
    rooms.remove(room.id);
    refreshReaders();
    host.event(new JSONObject().put("event", why).put("room", room.id));
  }

  private Room owned(String roomId) {
    Room room = rooms.get(roomId);
    return room != null && room.owner.equals(self) ? room : null;
  }

  private Room.Member me() throws Exception { return Room.Member.of(phone.publicKey(), personal.address, profile); }

  private void post(Room room, JSONObject said) throws Exception { write(room.messages.address, said, KEEP); }

  private void write(byte[] address, JSONObject said, long life) throws Exception {
    byte[] body = said.put("at", now()).toString().getBytes(Bytes.UTF8);
    queue(Packet.seal(address, Letter.write(phone, address, body), now(), life));
  }

  private void queue(Packet packet) {
    seen.put(Bytes.hex(packet.id()), Packet.expires(packet.bytes));
    outbox.add(packet.bytes);
    changed = true;
  }

  /** What the app shows. No keys in it, except the code people share. */
  private JSONObject state(Room room) throws JSONException {
    changed = true;
    JSONArray all = new JSONArray();
    for (Map.Entry<String, Room.Member> m : room.members.entrySet())
      all.put(new JSONObject().put("id", m.getKey()).put("profile", m.getValue().profile));
    return new JSONObject().put("event", "room").put("room", room.id).put("name", room.name).put("owner", room.owner)
        .put("code", room.code().text()).put("locked", !room.open()).put("members", all);
  }

  private void refreshReaders() {
    List<ViewKey> want = new ArrayList<>(Collections.singletonList(personal));
    for (Room room : rooms.values()) {
      // New keys come first in a room's list, so a message that changes them is never read late.
      want.add(room.messages);
      want.add(room.invite);
      for (Room.OldKey o : room.old) want.add(o.key);
    }
    for (Joining j : joining.values()) want.add(j.code.notice());
    Map<String, Reader> next = new LinkedHashMap<>();
    for (ViewKey key : want) {
      String address = Bytes.hex(key.address);
      Reader have = readers.get(address);
      next.put(address, have == null ? new Reader(key) : have);
    }
    readers.clear();
    readers.putAll(next);
    changed = true;
  }

  private static boolean same(ViewKey a, ViewKey b) { return java.util.Arrays.equals(a.address, b.address); }
  private static long now() { return System.currentTimeMillis() / 1000; }

  // ---- storage ----

  private void save() throws JSONException {
    if (!changed) return;
    changed = false;
    JSONObject places = new JSONObject(), done = new JSONObject();
    JSONArray all = new JSONArray(), asked = new JSONArray(), out = new JSONArray(), later = new JSONArray();
    for (Map.Entry<String, Reader> r : readers.entrySet()) {
      JSONObject at = new JSONObject();
      for (Map.Entry<Long, Long> p : r.getValue().places.entrySet()) at.put(Long.toHexString(p.getKey()), p.getValue().longValue());
      places.put(r.getKey(), at);
    }
    for (Map.Entry<String, Long> s : seen.entrySet()) done.put(s.getKey(), s.getValue().longValue());
    for (Room room : rooms.values()) all.put(room.save());
    for (Joining j : joining.values())
      asked.put(new JSONObject().put("code", j.code.text()).put("pin", j.pin).put("proof", j.proof == null ? null : Bytes.text(j.proof)).put("request", j.request).put("invite", j.invite == null ? "" : Bytes.text(j.invite)).put("told", j.told));
    for (byte[] packet : outbox) out.put(Bytes.text(packet));
    for (String[] h : held) later.put(new JSONArray(java.util.Arrays.asList(h)));
    host.save(new JSONObject().put("personal", Bytes.text(personal.secret())).put("profile", profile).put("rooms", all).put("joining", asked)
        .put("places", places).put("seen", done).put("outbox", out).put("held", later).toString().getBytes(Bytes.UTF8));
  }

  private void load(JSONObject json) throws JSONException {
    personal = new ViewKey(Bytes.fromText(json.getString("personal")));
    profile = json.getJSONObject("profile");
    JSONArray all = json.getJSONArray("rooms"), asked = json.getJSONArray("joining"), out = json.getJSONArray("outbox"), later = json.getJSONArray("held");
    for (int i = 0; i < all.length(); i++) { Room room = Room.load(all.getJSONObject(i)); rooms.put(room.id, room); }
    for (int i = 0; i < asked.length(); i++) {
      JSONObject a = asked.getJSONObject(i);
      Joining j = new Joining();
      j.code = RoomCode.parse(a.getString("code")); j.pin = a.optString("pin", null); j.proof = a.has("proof") ? Bytes.fromText(a.getString("proof")) : null; j.request = a.getString("request"); j.told = a.getBoolean("told");
      j.invite = a.getString("invite").isEmpty() ? null : Bytes.fromText(a.getString("invite"));
      joining.put(j.code.text(), j);
    }
    for (int i = 0; i < out.length(); i++) outbox.add(Bytes.fromText(out.getString(i)));
    for (int i = 0; i < later.length(); i++) {
      JSONArray h = later.getJSONArray(i);
      held.add(new String[]{ h.getString(0), h.getString(1), h.getString(2), h.getString(3) });
    }
    JSONObject done = json.getJSONObject("seen"), places = json.getJSONObject("places");
    for (Iterator<String> i = done.keys(); i.hasNext(); ) { String k = i.next(); seen.put(k, done.getLong(k)); }
    refreshReaders();
    for (Map.Entry<String, Reader> r : readers.entrySet()) {
      JSONObject at = places.optJSONObject(r.getKey());
      if (at != null) for (Iterator<String> i = at.keys(); i.hasNext(); ) { String p = i.next(); r.getValue().places.put(new java.math.BigInteger(p, 16).longValue(), at.getLong(p)); }
    }
  }
}
