package t;
import org.smssecure.smssecure.crypto.*;
import org.smssecure.smssecure.crypto.SessionBuilder;
import org.smssecure.smssecure.protocol.KeyExchangeMessage;
import org.whispersystems.libsignal.*;
import org.whispersystems.libsignal.protocol.*;
import org.whispersystems.libsignal.state.impl.InMemorySignalProtocolStore;
import org.whispersystems.libsignal.util.KeyHelper;
import java.util.*;

public class PqTest {
  static class MemPq implements PqPendingStore {
    Map<String, byte[]> m = new HashMap<>(); Map<String, Boolean> qr = new HashMap<>();
    long asked = -1; byte[] session; String qrIdentity; int started;
    public void storePending(String a, int s, byte[] k) { m.put(a + s, k); asked = System.currentTimeMillis(); }
    public byte[] loadPending(String a, int s) { return m.get(a + s); }
    public void removePending(String a, int s) { m.remove(a + s); }
    byte[] own = FrostedPqIdentity.newSeed(); Map<String, byte[]> peers = new HashMap<>();
    public byte[] loadOwnPqIdentitySeed() { return own.clone(); }
    public byte[] loadPeerPqIdentity(String a) { return peers.get(a); }
    public void storePeerPqIdentity(String a, byte[] p) { peers.put(a, p); }
    public void sessionStarted(String a, byte[] id, byte[] who, boolean q) { session = id; started++; qr.put(a, q); qrIdentity = q ? Arrays.toString(who) : null; }
    public boolean wasQuantumResistant(String a, byte[] who) { return Arrays.toString(who).equals(qrIdentity); }
    public long requestAge(String a) { return asked < 0 ? -1 : System.currentTimeMillis() - asked; }
  }

  static class MemRelay implements PqRelay {
    static Map<String, byte[]> server = new HashMap<>();
    boolean online = true;
    MemRelay(boolean online) { this.online = online; }
    static byte[] ref(byte[] b) throws Exception { return Arrays.copyOf(java.security.MessageDigest.getInstance("SHA-256").digest(b), 16); }
    public byte[] upload(byte[] blob) { if (!online) return null; try { byte[] r = ref(blob); server.put(Arrays.toString(r), blob.clone()); return r; } catch (Exception e) { return null; } }
    public byte[] fetch(byte[] r) { if (!online) return null; byte[] b = server.get(Arrays.toString(r)); try { return (b != null && Arrays.equals(ref(b), r)) ? b : null; } catch (Exception e) { return null; } }
  }

  static void run(String name, boolean alicePq, boolean bobPq) throws Throwable { run(name, alicePq, bobPq, null, null); }

  static void run(String name, boolean alicePq, boolean bobPq, PqRelay aRelay, PqRelay bRelay) throws Throwable {
    InMemorySignalProtocolStore aStore = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 1);
    InMemorySignalProtocolStore bStore = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 2);
    SignalProtocolAddress A = new SignalProtocolAddress("+1alice", 1), B = new SignalProtocolAddress("+1bob", 1);
    MemPq aPq = new MemPq(), bPq = new MemPq();
    SessionBuilder aB = new SessionBuilder(aStore, B); if (alicePq) aB.setPqStore(aPq);
    SessionBuilder bB = new SessionBuilder(bStore, A); if (bobPq) bB.setPqStore(bPq);
    if (aRelay != null) aB.setPqRelay(aRelay);
    if (bRelay != null) bB.setPqRelay(bRelay);

    byte[] init = aB.process().serialize();
    KeyExchangeMessage initParsed = new KeyExchangeMessage(init);
    KeyExchangeMessage resp = bB.process(initParsed);
    byte[] respBytes = resp.serialize();
    aB.process(new KeyExchangeMessage(respBytes));

    SessionCipher aC = new SessionCipher(aStore, B), bC = new SessionCipher(bStore, A);
    for (int i = 0; i < 3; i++) {
      CiphertextMessage c1 = aC.encrypt(("hi bob " + i).getBytes());
      String p1 = new String(bC.decrypt(new SignalMessage(c1.serialize())));
      CiphertextMessage c2 = bC.encrypt(("hi alice " + i).getBytes());
      String p2 = new String(aC.decrypt(new SignalMessage(c2.serialize())));
      if (!p1.equals("hi bob " + i) || !p2.equals("hi alice " + i)) throw new AssertionError("mismatch");
    }
    boolean pqIds = aPq.peers.get("+1bob") != null && bPq.peers.get("+1alice") != null
        && Arrays.equals(aPq.peers.get("+1bob"), FrostedPqIdentity.publicKey(bPq.own))
        && Arrays.equals(bPq.peers.get("+1alice"), FrostedPqIdentity.publicKey(aPq.own));
    if (pqIds) System.out.println("    ML-DSA-87 identities checked both ways; Bob's fOTR ID as Alice sees it: "
        + FrostedPqIdentity.fotrId(bStore.getIdentityKeyPair().getPublicKey().serialize(), aPq.peers.get("+1bob")));
    boolean pqUsed = Boolean.TRUE.equals(aPq.qr.get("+1bob")) || Boolean.TRUE.equals(bPq.qr.get("+1alice"));
    int smsInit = (int) Math.ceil((Math.ceil(init.length * 4 / 3.0) + 4) / 153.0), smsResp = (int) Math.ceil((Math.ceil(respBytes.length * 4 / 3.0) + 4) / 153.0);
    System.out.printf("%-40s ok  texts=%2d+%-2d initiate=%4dB response=%4dB  pqKey=%s pqCt=%s  quantum-resistant(A,B)=%s,%s  pendingLeft=%d%n",
        name, smsInit, smsResp, init.length, respBytes.length, initParsed.getPqKey() != null, new KeyExchangeMessage(respBytes).getPqCiphertext() != null,
        aPq.qr.get("+1bob"), bPq.qr.get("+1alice"), aPq.m.size());
  }

  public static void main(String[] args) throws Throwable {
    LifeTest.run();
    run("both Frosted SMS (hybrid PQ)", true, true);
    run("Frosted -> Silence (classic)", true, false);
    run("Silence -> Frosted (classic)", false, true);
    run("both Silence (classic)", false, false);
    run("both Frosted, online (key server)", true, true, new MemRelay(true), new MemRelay(true));
    run("both Frosted, starter offline", true, true, new MemRelay(false), new MemRelay(true));
    run("both Frosted, answerer offline", true, true, new MemRelay(true), new MemRelay(false));
    run("Frosted online -> Silence", true, false, new MemRelay(true), null);
    // a forged ML-DSA signature on the key server must be rejected
    {
      MemRelay.server.clear();
      InMemorySignalProtocolStore aS = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 1);
      InMemorySignalProtocolStore bS = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 2);
      SessionBuilder a1 = new SessionBuilder(aS, new SignalProtocolAddress("+1bob", 1)).setPqStore(new MemPq()).setPqRelay(new MemRelay(true));
      final MemRelay evil = new MemRelay(true) {
        public byte[] fetch(byte[] r) { byte[] b = super.fetch(r); if (b != null) { b = b.clone(); b[b.length - 10] ^= 1; } return b; }
      };
      SessionBuilder b1 = new SessionBuilder(bS, new SignalProtocolAddress("+1alice", 1)).setPqStore(new MemPq()).setPqRelay(evil);
      KeyExchangeMessage start = a1.process();
      try { b1.process(new KeyExchangeMessage(start.serialize())); throw new AssertionError("forged ML-DSA signature accepted"); }
      catch (InvalidKeyException e) { System.out.println("forged ML-DSA signature rejected: " + e.getMessage()); }
    }
    // tampered PQ key signature must be rejected
    InMemorySignalProtocolStore aStore = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 1);
    InMemorySignalProtocolStore bStore = new InMemorySignalProtocolStore(KeyHelper.generateIdentityKeyPair(), 2);
    SessionBuilder aB = new SessionBuilder(aStore, new SignalProtocolAddress("+1bob", 1)).setPqStore(new MemPq());
    SessionBuilder bB = new SessionBuilder(bStore, new SignalProtocolAddress("+1alice", 1)).setPqStore(new MemPq());
    KeyExchangeMessage m = aB.process();
    byte[] pk = m.getPqKey().clone(); pk[10] ^= 1;
    KeyExchangeMessage forged = new KeyExchangeMessage(m.getVersion(), m.getSequence(), m.getFlags(), m.getBaseKey(), m.getBaseKeySignature(), m.getRatchetKey(), m.getIdentityKey(), pk, m.getPqKeySignature(), null);
    try { bB.process(new KeyExchangeMessage(forged.serialize())); throw new AssertionError("forged PQ key accepted"); }
    catch (InvalidKeyException e) { System.out.println("forged PQ key rejected: " + e.getMessage()); }
  }
}
