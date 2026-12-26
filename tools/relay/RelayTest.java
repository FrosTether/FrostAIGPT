import org.json.JSONObject;
import org.smssecure.smssecure.relay.PhoneKey;
import org.smssecure.smssecure.relay.RelayClient;
import org.smssecure.smssecure.relay.RelayClient.Message;
import org.smssecure.smssecure.relay.RoomCode;
import org.smssecure.smssecure.relay.RoomSeal;

import java.security.GeneralSecurityException;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.TimeUnit;

/** Runs the app's own relay code, three phones at once, against a real relay. Started by relay-test.mjs. */
public class RelayTest {
  static class Phone implements PhoneKey, RelayClient.Listener {
    final KeyPair keys;
    final RelayClient relay;
    final String id;
    final BlockingQueue<Message> messages = new LinkedBlockingQueue<>(), events = new LinkedBlockingQueue<>();
    final BlockingQueue<Boolean> ready = new LinkedBlockingQueue<>(), closed = new LinkedBlockingQueue<>();
    RoomSeal.Card card;

    Phone(String base) throws Exception {
      KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
      generator.initialize(new ECGenParameterSpec("secp256r1"));
      keys  = generator.generateKeyPair();
      relay = new RelayClient(base, this);
      id    = relay.deviceId();
    }
    public byte[] publicKey() { return keys.getPublic().getEncoded(); }
    public byte[] sign(String prefix, byte[] rest) throws Exception {
      Signature s = Signature.getInstance("SHA256withECDSA");
      s.initSign(keys.getPrivate());
      s.update(prefix.getBytes("UTF-8"));
      s.update(rest);
      return s.sign();
    }
    public void ready(boolean enrolled) { ready.add(enrolled); }
    public boolean received(Message m) { (m.event ? events : messages).add(m); return true; }
    public void closed(boolean replaced) { closed.add(replaced); }

    String token() throws Exception { String t = RelayClient.newToken(); relay.allow(t); return t; }
    void connect() throws Exception { relay.connect(this); check(Boolean.TRUE.equals(ready.poll(10, TimeUnit.SECONDS)), "connected and enrolled"); }
    Message next() throws Exception {
      Message m = messages.poll(10, TimeUnit.SECONDS);
      check(m != null, "a message arrives");
      return m;
    }
    String event() throws Exception {
      Message m = events.poll(10, TimeUnit.SECONDS);
      check(m != null, "a notice arrives");
      return new JSONObject(new String(m.data, "UTF-8")).getString("event");
    }
    void say(String room, String text) throws Exception {
      String mid = RelayClient.newMessageId();
      check(relay.sendToRoom(room, mid, 600, RoomSeal.seal(card, room, mid, this, text.getBytes("UTF-8"))) == 0, "everyone could be reached");
    }
    String read(String room) throws Exception {
      Message m = next();
      check(room.equals(m.room), "message names its room");
      return new String(RoomSeal.open(card, room, m.id, m.sender, m.data), "UTF-8");
    }
  }

  static void check(boolean ok, String what) { if (!ok) throw new AssertionError("Failed: " + what); }
  interface Attempt { void run() throws Exception; }
  static Exception fails(Attempt attempt, String what) {
    try { attempt.run(); } catch (Exception e) { return e; }
    throw new AssertionError("Should have failed: " + what);
  }

  public static void main(String[] args) {
    try {
      run(args[0]);
      System.exit(0);
    } catch (Throwable e) {
      e.printStackTrace();
      System.exit(1); // open connections would keep it running
    }
  }

  static void run(final String base) throws Exception {
    codes();
    seals();
    final Phone jay = new Phone(base), nova = new Phone(base), hunter = new Phone(base);

    // One to one: waits, arrives, and can be blocked.
    final String forNova = jay.token();
    jay.relay.send(jay.id, forNova, RelayClient.newMessageId(), 60, new byte[] {1, 2, 3});
    jay.connect();
    Message first = jay.next();
    check(first.data.length == 3 && first.via.equals(RelayClient.tokenHash(forNova)) && first.sender == null, "direct message");
    jay.relay.setProfile("sealed".getBytes("UTF-8"));
    check("sealed".equals(new String(nova.relay.profile(jay.id, forNova), "UTF-8")), "profile");
    jay.relay.block(forNova);
    RelayClient.Refused refused = (RelayClient.Refused) fails(() -> nova.relay.send(jay.id, forNova, RelayClient.newMessageId(), 60, new byte[1]), "blocked");
    check(refused.status == 403, "blocked contact is refused");

    // A PIN room with three phones.
    final RoomCode code = RoomCode.create();
    final String room = code.roomId();
    RoomCode.Entry entry = code.with("4821");
    jay.card = RoomSeal.Card.create("Nephew's room");
    jay.relay.createRoom(room, entry.proofHash(), jay.card.seal(room, entry), jay.token());
    for (Phone p : new Phone[] {nova, hunter}) {
      RoomCode.Entry typed = RoomCode.parse(code.text().toLowerCase()).with("4821");
      JSONObject seen = p.relay.joinRoom(room, typed.proof, p.token());
      p.card = RoomSeal.Card.open(room, typed, seen.getString("card"));
      check("Nephew's room".equals(p.card.name), "room name");
      p.connect();
    }
    jay.say(room, "hi all");
    check("hi all".equals(nova.read(room)) && "hi all".equals(hunter.read(room)), "both read it");
    nova.say(room, "héllo ❄");
    check("héllo ❄".equals(jay.read(room)) && "héllo ❄".equals(hunter.read(room)), "reply");
    check("joined".equals(jay.event()) && "joined".equals(jay.event()), "join notices");

    refused = (RelayClient.Refused) fails(() -> new Phone(base) {{ relay.joinRoom(room, code.with("0000").proof, token()); }}, "wrong PIN");
    check(refused.error.equals("wrong_pin") && refused.triesLeft == 4, "wrong PIN is counted");

    // Removing someone changes the PIN and the key, so what they still hold opens nothing new.
    RoomSeal.Card old = hunter.card;
    RoomCode.Entry fresh = code.with("7710");
    jay.card = RoomSeal.Card.create("Nephew's room");
    jay.relay.changeRoom(room, fresh.proofHash(), jay.card.seal(room, fresh), hunter.id);
    nova.card = RoomSeal.Card.open(room, fresh, nova.relay.room(room).getString("card"));
    jay.say(room, "just us");
    check("just us".equals(nova.read(room)), "new key works");
    String mid = RelayClient.newMessageId();
    byte[] sealed = RoomSeal.seal(jay.card, room, mid, jay, "x".getBytes("UTF-8"));
    fails(() -> RoomSeal.open(old, room, mid, jay.id, sealed), "old key");
    fails(() -> hunter.relay.room(room), "removed member");
    check("removed".equals(hunter.event()), "removed member is told");

    // A newer connection takes over.
    jay.relay.connect(new Phone(base));
    check(Boolean.TRUE.equals(jay.closed.poll(10, TimeUnit.SECONDS)), "replaced connection says so");
    nova.relay.leaveRoom(room);
    jay.relay.closeRoom(room);
    jay.relay.deleteDevice();
    System.out.println("Relay client, room codes and room sealing passed with three phones");
  }

  static void codes() {
    for (int i = 0; i < 500; i++) {
      RoomCode code = RoomCode.create();
      check(code.text().length() == 32 && RoomCode.parse(" " + code.text().replace('-', ' ')).roomId().equals(code.roomId()), "code reads back");
    }
    check(RoomCode.parse("not a code") == null && RoomCode.parse("") == null && RoomCode.parse("ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZ") == null, "bad codes refused");
    // The same values come from the relay's own tests, written separately in JavaScript.
    byte[] fixed = new byte[16];
    for (int i = 0; i < 16; i++) fixed[i] = (byte) i;
    RoomCode code = RoomCode.of(fixed);
    System.out.println("vector " + code.roomId() + " " + code.with("4821").proof);
    for (String pin : new String[] {"", "123", "12a4", "1234567890123"}) fails(() -> code.with(pin), "PIN " + pin);
  }

  static void seals() throws Exception {
    Phone jay = new Phone("http://unused"), eve = new Phone("http://unused");
    RoomSeal.Card card = RoomSeal.Card.create("r");
    String room = RoomCode.create().roomId(), other = RoomCode.create().roomId(), id = RelayClient.newMessageId();
    byte[] sealed = RoomSeal.seal(card, room, id, jay, "hello".getBytes("UTF-8"));
    check("hello".equals(new String(RoomSeal.open(card, room, id, jay.id, sealed), "UTF-8")), "opens");
    fails(() -> RoomSeal.open(card, room, id, eve.id, sealed), "someone else named as sender");
    fails(() -> RoomSeal.open(card, other, id, jay.id, sealed), "moved to another room");
    fails(() -> RoomSeal.open(card, room, RelayClient.newMessageId(), jay.id, sealed), "sent again under a new id");
    fails(() -> RoomSeal.open(RoomSeal.Card.create("r"), room, id, jay.id, sealed), "another key");
    for (int i = 0; i < sealed.length; i++) {
      byte[] changed = sealed.clone();
      changed[i] ^= 1;
      check(fails(() -> RoomSeal.open(card, room, id, jay.id, changed), "changed byte") instanceof GeneralSecurityException, "changed byte " + i);
    }
    RoomCode code = RoomCode.create();
    String open = card.seal(room, code.with("1234"));
    fails(() -> RoomSeal.Card.open(room, code.with("1235"), open), "card with the wrong PIN");
  }
}
