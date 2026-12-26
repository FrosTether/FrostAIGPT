import org.json.JSONObject;
import org.smssecure.smssecure.relay.PhoneKey;
import org.smssecure.smssecure.relay.RoomCode;
import org.smssecure.smssecure.relay.Rooms;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/**
 * The app's own rooms code on several phones, over real Qore relay nodes that pass messages to each other.
 * Usage: RelayTest HOST:PORT HOST:PORT [lock]
 *    or: RelayTest HOST:PORT guest CODE PIN WORD   joins a room, says WORD and waits for an answer in the room
 */
public class RelayTest {
  static class Phone implements PhoneKey, Rooms.Host {
    final KeyPair keys;
    final String name, node;
    final List<JSONObject> events = new ArrayList<>();
    Rooms rooms;
    byte[] state;
    Thread thread;

    Phone(String name, String node) throws Exception {
      this.name = name; this.node = node;
      KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
      g.initialize(new ECGenParameterSpec("secp256r1"));
      keys = g.generateKeyPair();
      on();
      rooms.profile(new JSONObject().put("name", name));
    }
    void on() throws Exception {
      rooms = new Rooms(this, Arrays.asList(node), state, this);
      thread = new Thread(rooms, name);
      thread.setDaemon(true); // a failed check ends the test
      thread.start();
    }
    void off() throws Exception { rooms.stop(); thread.join(10_000); check(!thread.isAlive(), name + " turns off"); }
    public byte[] publicKey() { return keys.getPublic().getEncoded(); }
    public byte[] sign(String prefix, byte[] rest) throws Exception {
      Signature s = Signature.getInstance("SHA256withECDSA");
      s.initSign(keys.getPrivate()); s.update(prefix.getBytes("UTF-8")); s.update(rest);
      return s.sign();
    }
    public synchronized void event(JSONObject e) { events.add(e); notifyAll(); }
    public void save(byte[] state) { this.state = state; }
    public void online(boolean online) {}

    interface Is { boolean ok(JSONObject e); }
    /** Waits for an event, now or earlier, and forgets it and all before it. */
    synchronized JSONObject wait(String what, Is is) throws Exception {
      long until = System.currentTimeMillis() + (name.equals("Guest") ? 120_000 : 40_000);
      while (true) {
        for (int i = 0; i < events.size(); i++) if (is.ok(events.get(i))) { JSONObject e = events.get(i); events.subList(0, i + 1).clear(); return e; }
        long left = until - System.currentTimeMillis();
        if (left <= 0) throw new AssertionError(name + ": " + what + "\n" + events);
        wait(left);
      }
    }
    JSONObject room(int members) throws Exception { return wait("a room of " + members, e -> is(e, "room") && e.getJSONArray("members").length() == members); }
    void hears(Phone from, String text) throws Exception {
      JSONObject m = wait("hears " + text, e -> is(e, "message") && e.getJSONObject("body").getString("text").equals(text));
      check(m.getString("from").equals(from.rooms.self()), "the writer is known");
    }
    void say(String room, String id, String text) throws Exception { rooms.say(room, id, new JSONObject().put("text", text)); }
    synchronized boolean has(String event) { for (JSONObject e : events) if (is(e, event)) return true; return false; }
  }
  static boolean is(JSONObject e, String event) { return e.getString("event").equals(event); }
  static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }

  /** Twenty wrong PINs lock the code, even for the right PIN, until the owner sets a new one. */
  static void lock(String[] nodes) throws Exception {
    Phone dan = new Phone("Dan", nodes[0]);
    dan.rooms.create("Quiet", "2468");
    RoomCode code = RoomCode.parse(dan.room(1).getString("code"));
    List<Phone> guessers = new ArrayList<>();
    for (int i = 0; i < 20; i++) { Phone p = new Phone("Guesser " + i, nodes[i % 2]); guessers.add(p); p.rooms.join(code, "000" + i % 10); }
    for (Phone p : guessers) p.wait("refused", e -> is(e, "refused"));
    JSONObject locked = dan.wait("locked", e -> is(e, "room") && e.getBoolean("locked"));
    Phone late = guessers.get(0);
    late.rooms.join(code, "2468");
    late.wait("still refused", e -> is(e, "refused"));
    dan.rooms.newPin(locked.getString("room"), "1357");
    late.rooms.join(RoomCode.parse(dan.wait("open again", e -> is(e, "room") && !e.getBoolean("locked")).getString("code")), "1357");
    late.room(2);
    // Someone who leaves can come back with the same code.
    String id = locked.getString("room");
    dan.room(2);
    late.rooms.leave(id);
    RoomCode same = RoomCode.parse(dan.room(1).getString("code"));
    late.rooms.join(same, "1357");
    late.room(2);
    dan.off();
    for (Phone p : guessers) p.off();
    System.out.println("Guessing PINs locks the code.");
  }

  static void guest(String node, String code, String pin, String word) throws Exception {
    Phone guest = new Phone("Guest", node);
    guest.rooms.join(RoomCode.parse(code), pin);
    guest.say(guest.room(2).getString("room"), "g1", word);
    JSONObject answer = guest.wait("an answer", e -> is(e, "message"));
    System.out.println("answer: " + answer.getJSONObject("body").getString("text"));
    guest.off();
  }

  public static void main(String[] nodes) throws Exception {
    if (nodes.length > 1 && nodes[1].equals("guest")) { guest(nodes[0], nodes[2], nodes[3], nodes[4]); return; }
    if (nodes.length > 2) { lock(nodes); return; }
    Phone ann = new Phone("Ann", nodes[0]), bo = new Phone("Bo", nodes[1]), cy = new Phone("Cy", nodes[0]), eve = new Phone("Eve", nodes[1]);
    ann.rooms.create("Lunch", "4821");
    JSONObject lunch = ann.room(1);
    String id = lunch.getString("room");
    RoomCode code = RoomCode.parse(lunch.getString("code"));

    // A wrong PIN is refused by a member's phone, and counted.
    eve.rooms.join(code, "1111");
    check(eve.wait("refused", e -> is(e, "refused")).getInt("left") == 19, "19 tries left");
    bo.rooms.join(code, "4821");
    bo.room(2); ann.room(2);
    bo.say(id, "m1", "hi from Bo");
    ann.hears(bo, "hi from Bo");

    // Bo lets Cy in while the owner's phone is off, and Ann catches up later.
    ann.off();
    cy.rooms.join(code, "4821");
    cy.room(3); bo.room(3);
    cy.say(id, "m2", "Cy is here");
    bo.hears(cy, "Cy is here");
    ann.on();
    ann.room(3);
    ann.hears(cy, "Cy is here");
    check(ann.events.stream().noneMatch(e -> is(e, "message")), "nothing comes twice after a restart");

    // Profiles and the room's name reach everyone; only the owner can rename.
    bo.rooms.rename(id, "Bo's room");
    bo.rooms.profile(new JSONObject().put("name", "Bo").put("links", "x"));
    cy.wait("Bo's links", e -> is(e, "room") && e.toString().contains("links"));
    ann.rooms.rename(id, "Dinner");
    check(cy.wait("new name", e -> is(e, "room") && !e.getString("name").equals("Lunch")).getString("name").equals("Dinner"), "only the owner renames");

    // Cy is removed: they hear about it, can't read on, and the old code is dead.
    ann.rooms.remove(id, cy.rooms.self(), "9999");
    cy.wait("removed", e -> is(e, "removed"));
    JSONObject after = bo.room(2);
    RoomCode fresh = RoomCode.parse(after.getString("code"));
    check(!fresh.text().equals(code.text()), "a new code");
    bo.say(id, "m3", "without Cy");
    ann.hears(bo, "without Cy");
    cy.rooms.join(code, "4821");
    eve.rooms.join(fresh, "9999");
    eve.room(3); ann.room(3);
    eve.hears(bo, "without Cy"); // newcomers can read back to the last change of keys
    eve.say(id, "m4", "Eve got in");
    ann.hears(eve, "Eve got in"); bo.hears(eve, "Eve got in");
    check(!cy.has("message") && !cy.has("room"), "Cy is out");

    // Leaving changes the keys but not the code.
    bo.rooms.leave(id);
    bo.wait("left", e -> is(e, "left"));
    check(ann.room(2).getString("code").equals(fresh.text()), "the code stays");
    eve.room(2);
    eve.say(id, "m5", "two left");
    ann.hears(eve, "two left");
    check(!bo.has("message"), "Bo is out");

    // The owner can ask Cy back by address. Cy has to say yes, and needs no PIN.
    ann.rooms.invite(id, cy.rooms.address());
    JSONObject invite = cy.wait("an invitation", e -> is(e, "invite"));
    check(invite.getString("name").equals("Dinner") && invite.getString("by").equals("Ann"), "it says who and where");
    check(!cy.has("room"), "not in before saying yes");
    cy.rooms.accept(RoomCode.parse(invite.getString("code")), invite.getString("proof"));
    cy.room(3);

    ann.rooms.close(id);
    eve.wait("closed", e -> is(e, "closed"));
    for (Phone p : new Phone[]{ ann, bo, cy, eve }) { check(!p.has("failed"), p.name + " had no errors: " + p.events); p.off(); }
    System.out.println("PIN rooms passed with four phones on two Qore nodes.");
  }
}
