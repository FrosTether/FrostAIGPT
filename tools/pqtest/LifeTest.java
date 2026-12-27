package t;
import org.smssecure.smssecure.crypto.*;
import org.smssecure.smssecure.crypto.SessionBuilder;
import org.smssecure.smssecure.crypto.SessionLife.State;
import org.smssecure.smssecure.protocol.KeyExchangeMessage;
import org.whispersystems.libsignal.*;
import org.whispersystems.libsignal.protocol.*;
import org.whispersystems.libsignal.state.impl.InMemorySignalProtocolStore;
import org.whispersystems.libsignal.util.KeyHelper;
import java.io.IOException;
import java.util.*;

/** Refreshing, crossing requests, refused downgrades, expiry and the .destroy Wave. */
class LifeTest {
  static void check(boolean ok, String what) { if (!ok) throw new AssertionError(what); }

  static class Phone {
    final String name;
    final InMemorySignalProtocolStore store = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 1);
    final PqTest.MemPq pq = new PqTest.MemPq();
    final PqTest.MemRelay relay = new PqTest.MemRelay(true);
    Phone other;
    boolean modern = true;
    Phone(String name) { this.name = name; }
    SignalProtocolAddress peer() { return new SignalProtocolAddress(other.name, 1); }
    SessionBuilder builder() { return new SessionBuilder(store, peer()).setPqStore(pq).setPqRelay(relay).setPickOneCrossing(modern); }
    byte[] ask() { return builder().process().serialize(); }
    byte[] take(byte[] m) throws Throwable { KeyExchangeMessage r = builder().process(new KeyExchangeMessage(m)); return r == null ? null : r.serialize(); }
    CiphertextMessage write(String s) throws Exception { return new SessionCipher(store, peer()).encrypt(s.getBytes()); }
    String read(CiphertextMessage c) throws Exception { return new String(new SessionCipher(store, peer()).decrypt(new SignalMessage(c.serialize()))); }
    byte[] pqKey() { return FrostedPqIdentity.publicKey(pq.own); }
  }
  static Phone[] pair() { Phone a = new Phone("+1a"), b = new Phone("+1b"); a.other = b; b.other = a; return new Phone[] {a, b}; }
  static void talk(Phone a, Phone b) throws Exception {
    check(b.read(a.write("one")).equals("one") && a.read(b.write("two")).equals("two") && b.read(a.write("three")).equals("three"), "texts");
    check(Arrays.equals(a.pq.session, b.pq.session), "both phones name the same session");
  }
  static void quantum(Phone a, Phone b) { check(a.pq.qr.get("+1b") && b.pq.qr.get("+1a"), "quantum-resistant on both"); }

  static void run() throws Throwable {
    long now = 1_800_000_000_000L, min = 60_000L;
    check(SessionLife.state(now, now + 14 * min, 15) == State.FRESH, "14 min");
    check(SessionLife.state(now, now + 15 * min, 15) == State.REFRESH_DUE, "15 min");
    check(SessionLife.state(now, now + 24 * 60 * min - 1, 60) == State.REFRESH_DUE, "just under a day");
    check(SessionLife.state(now, now + 24 * 60 * min, 60) == State.EXPIRED, "a day");
    check(SessionLife.state(now, now - 2 * min, 15) == State.REFRESH_DUE, "clock moved back");
    int[][] steps = {{0, 5}, {7, 5}, {8, 10}, {15, 15}, {60, 60}, {999, 60}, {-3, 5}};
    for (int[] s : steps) check(SessionLife.clampMinutes(s[0]) == s[1], "step " + s[0]);

    Phone[] p = pair(); Phone a = p[0], b = p[1];
    a.take(b.take(a.ask())); talk(a, b); quantum(a, b);
    byte[] first = a.pq.session;

    // A refresh: texts sent before it still open afterwards, and texts work while it's on its way.
    CiphertextMessage late = a.write("sent before the refresh");
    byte[] ask = b.ask();
    check(a.read(b.write("while waiting")).equals("while waiting"), "waiting");
    byte[] answer = a.take(ask);
    b.take(answer);
    check(b.read(late).equals("sent before the refresh"), "late text");
    talk(a, b); quantum(a, b);
    check(!Arrays.equals(first, a.pq.session), "new session id");

    // The answer arrives twice: the second changes nothing.
    byte[] current = b.pq.session;
    try { b.take(answer); throw new AssertionError("replayed answer accepted"); } catch (StaleKeyExchangeException good) {}
    check(Arrays.equals(current, b.pq.session), "replay"); talk(a, b);

    // Both ask at once, many times, so both orders of the tie-break come up. Always one ML-KEM session.
    int aWins = 0;
    for (int i = 0; i < 12; i++) {
      p = pair(); a = p[0]; b = p[1];
      if (i % 2 == 0) { a.take(b.take(a.ask())); talk(a, b); }
      byte[] fromA = a.ask(), fromB = b.ask();
      byte[] byB = b.take(fromA), byA = a.take(fromB);
      check((byA == null) != (byB == null), "exactly one request is answered");
      if (byA == null) { aWins++; a.take(byB); } else b.take(byA);
      talk(a, b); quantum(a, b);
    }
    check(aWins > 0 && aWins < 12, "tie-break never varied");

    // Our request was lost long ago: answer theirs instead of waiting for ever.
    for (int i = 0; i < 6; i++) {
      p = pair(); a = p[0]; b = p[1];
      a.ask(); a.pq.asked -= SessionLife.CROSSING_MS;
      b.take(a.take(b.ask())); talk(a, b); quantum(a, b);
    }

    // Crossing with an older version keeps working the old way.
    p = pair(); a = p[0]; b = p[1]; b.modern = false;
    byte[] fromA = a.ask(), fromB = b.ask();
    byte[] byB = b.take(fromA), byA = a.take(fromB);
    a.take(byB); b.take(byA); talk(a, b);

    // Once quantum-resistant, a classic refresh is refused in both directions and the old session stays.
    p = pair(); a = p[0]; b = p[1];
    a.take(b.take(a.ask())); talk(a, b);
    b.relay.online = false;
    ask = a.ask();
    try { b.take(ask); throw new AssertionError("classic answer given"); } catch (InvalidKeyException good) {}
    b.relay.online = true; talk(a, b);
    a.take(b.take(ask)); talk(a, b); quantum(a, b);
    KeyExchangeMessage m = new KeyExchangeMessage(b.take(a.ask()));
    // Someone on the line strips the ML-KEM part from the answer.
    byte[] stripped = new KeyExchangeMessage(m.getVersion(), m.getSequence(), m.getFlags(), m.getBaseKey(), m.getBaseKeySignature(), m.getRatchetKey(), m.getIdentityKey()).serialize();
    byte[] kept = a.pq.session;
    try { a.take(stripped); throw new AssertionError("stripped answer accepted"); } catch (InvalidKeyException good) {}
    check(Arrays.equals(kept, a.pq.session), "stripped answer changed the session");
    a.take(m.serialize()); talk(a, b); quantum(a, b); // The real answer still works.

    // .destroy
    byte[] wave = DestroyWave.create(a.pq.own, b.pqKey(), a.pq.session, now);
    check(DestroyWave.is(wave) && Arrays.equals(DestroyWave.open(wave, a.pqKey(), b.pqKey()), b.pq.session), "genuine Wave");
    Phone c = new Phone("+1c");
    refused(DestroyWave.create(c.pq.own, b.pqKey(), a.pq.session, now), a, b, "someone else's signature");
    refused(DestroyWave.create(a.pq.own, c.pqKey(), a.pq.session, now), a, b, "made for another person");
    for (int i : new int[] {0, 5, 13, 50, 76, wave.length - 1}) { byte[] bad = wave.clone(); bad[i] ^= 1; refused(bad, a, b, "changed byte " + i); }
    refused(Arrays.copyOf(wave, wave.length - 1), a, b, "cut short");
    try { DestroyWave.open(wave, null, b.pqKey()); throw new AssertionError("unknown contact"); } catch (IOException good) {}
    a.take(b.take(a.ask()));
    check(!Arrays.equals(DestroyWave.open(wave, a.pqKey(), b.pqKey()), b.pq.session), "an old Wave names an old session");
    System.out.println("Session life: steps, expiry, refresh, replay, 12 crossings, lost request, older version, 2 downgrades, 9 forged Waves passed");
  }
  static void refused(byte[] w, Phone a, Phone b, String why) {
    try { DestroyWave.open(w, a.pqKey(), b.pqKey()); } catch (IOException good) { return; }
    throw new AssertionError("accepted: " + why);
  }
}
