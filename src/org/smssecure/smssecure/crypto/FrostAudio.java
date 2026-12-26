package org.smssecure.smssecure.crypto;

import org.bouncycastle.math.ec.rfc7748.X25519;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMPrivateKeyParameters;

import java.nio.ByteBuffer;
import java.nio.charset.Charset;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Encrypted messages as ordinary-looking audio files, for chats we don't trust (Messenger).
 *
 * Everyone has an audio address: public keys anyone may hear. Its private keys come from the
 * Frosted identity seed, so a restored identity opens the same audio. A Qoin wallet key is
 * ML-DSA, which signs but can't decrypt, so the wallet address itself can't be used here.
 *
 *   address = X25519 (32) | ML-KEM-768 (1184) | identity key (33) | ML-DSA-87 key (2592) | signature
 *   message = fresh X25519 (32) | ML-KEM-768 ciphertext (1088) | AES-256-GCM sealed content
 *   content = kind | time (8) | sender's address hash (32) | signature | body
 *
 * The key needs both X25519 and ML-KEM broken. The address key is long-lived: whoever gets the
 * identity seed later can open every old recording. See FROSTAUDIO.md.
 */
public final class FrostAudio {
  public static final int TYPE_ADDRESS = 1, TYPE_MESSAGE = 2;
  public static final int KIND_TEXT = 1, KIND_VOICE = 2;

  private static final Charset UTF8 = Charset.forName("UTF-8");
  private static final int SIG = FrostedPqIdentity.SIGNATURE_LENGTH;
  private static final int KEM_PK = FrostedPq.PUBLIC_KEY_LENGTH, KEM_CT = FrostedPq.CIPHERTEXT_LENGTH;
  private static final int KEYS = 32 + KEM_PK + 33 + FrostedPqIdentity.PUBLIC_KEY_LENGTH;
  private static final int CONTENT = 1 + 8 + 32 + SIG;
  private static final int SEALED_AT = 32 + KEM_CT;
  public static final int ADDRESS_LENGTH = KEYS + SIG;
  public static final int MAX_BODY = FrostAudioModem.MAX_PAYLOAD - SEALED_AT - CONTENT - 16;

  private FrostAudio() {}

  /** The audio is intact, but this identity can't open it, or it was altered on purpose. */
  public static final class NotForYouException extends Exception {
    NotForYouException() { super("This audio is locked to a different key."); }
  }

  /** Public keys whose own signature has been checked. Who they belong to has not. */
  public static final class Address {
    private final byte[] bytes;

    private Address(byte[] bytes) { this.bytes = bytes; }

    public static Address parse(byte[] bytes) {
      if (bytes == null || bytes.length != ADDRESS_LENGTH || bytes[32 + KEM_PK] != 5) {
        throw new IllegalArgumentException("Invalid audio address");
      }
      byte[] keys = Arrays.copyOf(bytes, KEYS);
      Address address = new Address(bytes.clone());
      if (!FrostedPqIdentity.verify(address.signingKey(), tagged("FROSTED_AUDIO_ADDRESS_V1", keys),
                                    Arrays.copyOfRange(bytes, KEYS, ADDRESS_LENGTH))) {
        throw new IllegalArgumentException("Invalid audio address");
      }
      return address;
    }

    public byte[] encode()      { return bytes.clone(); }
    private byte[] exchange()   { return Arrays.copyOf(bytes, 32); }
    private byte[] kem()        { return Arrays.copyOfRange(bytes, 32, 32 + KEM_PK); }
    private byte[] signingKey() { return Arrays.copyOfRange(bytes, KEYS - FrostedPqIdentity.PUBLIC_KEY_LENGTH, KEYS); }
    /** Signatures are randomized, so the hash covers the keys only. */
    public byte[] hash()        { return sha256(tagged("FROSTED_AUDIO_ID_V1", Arrays.copyOf(bytes, KEYS))); }

    /** The fOTR ID the other person sees in their own app. Compare it before trusting the address. */
    public String fotrId() {
      return FrostedPqIdentity.fotrId(Arrays.copyOfRange(bytes, 32 + KEM_PK, 32 + KEM_PK + 33), signingKey());
    }
  }

  public static final class Message {
    public final int    kind;
    public final long   time;
    public final byte[] body;
    /** Null when the sender isn't a saved contact, so their signature couldn't be checked. */
    public final Address sender;

    private Message(int kind, long time, byte[] body, Address sender) {
      this.kind = kind; this.time = time; this.body = body; this.sender = sender;
    }
  }

  private static byte[] exchangeKey(byte[] seed) { return FrostedMaster.derive(seed, "frosted.audio.x25519", 32); }

  private static MLKEMPrivateKeyParameters kemKey(byte[] seed) {
    byte[] kemSeed = FrostedMaster.derive(seed, "frosted.audio.mlkem768", 64);
    try { return new MLKEMPrivateKeyParameters(FrostedPq.PARAMS, kemSeed); }
    finally { Arrays.fill(kemSeed, (byte) 0); }
  }

  /** Our own address, from the ML-DSA identity seed and the 33-byte public identity key. */
  public static Address own(byte[] seed, byte[] identityKey) {
    if (seed.length != 32 || identityKey.length != 33 || identityKey[0] != 5) throw new IllegalArgumentException("Invalid identity");
    byte[] secret = exchangeKey(seed), exchange = new byte[32];
    X25519.scalarMultBase(secret, 0, exchange, 0);
    Arrays.fill(secret, (byte) 0);
    byte[] keys = join(exchange, kemKey(seed).getPublicKey(), identityKey, FrostedPqIdentity.publicKey(seed));
    return new Address(join(keys, FrostedPqIdentity.sign(seed, tagged("FROSTED_AUDIO_ADDRESS_V1", keys))));
  }

  public static byte[] seal(byte[] seed, Address self, Address to, int kind, long time, byte[] body)
      throws GeneralSecurityException
  {
    if (body.length < 1 || body.length > MAX_BODY) throw new IllegalArgumentException("Message length");
    byte[] secret = new byte[32], fresh = new byte[32], agreed = new byte[32];
    new SecureRandom().nextBytes(secret);
    X25519.scalarMultBase(secret, 0, fresh, 0);
    if (!X25519.calculateAgreement(secret, 0, to.exchange(), 0, agreed, 0)) throw new GeneralSecurityException("Bad key");
    Arrays.fill(secret, (byte) 0);
    byte[][] kem = FrostedPq.encapsulate(to.kem());
    byte[] head = join(fresh, kem[1]);
    byte[] intro = ByteBuffer.allocate(41).put((byte) kind).putLong(time).put(self.hash()).array();
    byte[] signature = FrostedPqIdentity.sign(seed, signed(to, head, intro, body));
    return join(head, crypt(Cipher.ENCRYPT_MODE, kem[0], agreed, to, head, join(intro, signature, body)));
  }

  public static Message open(byte[] seed, Address self, Iterable<Address> contacts, byte[] packet)
      throws NotForYouException, GeneralSecurityException
  {
    if (packet.length <= SEALED_AT + CONTENT + 16) throw new NotForYouException();
    byte[] head = Arrays.copyOf(packet, SEALED_AT), agreed = new byte[32], secret = exchangeKey(seed);
    boolean valid = X25519.calculateAgreement(secret, 0, head, 0, agreed, 0);
    Arrays.fill(secret, (byte) 0);
    if (!valid) throw new NotForYouException();
    byte[] shared = new org.bouncycastle.pqc.crypto.mlkem.MLKEMExtractor(kemKey(seed))
        .extractSecret(Arrays.copyOfRange(head, 32, SEALED_AT));
    byte[] content;
    try {
      content = crypt(Cipher.DECRYPT_MODE, shared, agreed, self, head, Arrays.copyOfRange(packet, SEALED_AT, packet.length));
    } catch (javax.crypto.BadPaddingException e) {
      throw new NotForYouException();
    }
    byte[] intro = Arrays.copyOf(content, 41), from = Arrays.copyOfRange(content, 9, 41);
    byte[] body = Arrays.copyOfRange(content, CONTENT, content.length);
    Address sender = null;
    for (Address contact : contacts) {
      if (!Arrays.equals(contact.hash(), from)) continue;
      // Naming a contact without their signature is an attempt to pass as them.
      if (!FrostedPqIdentity.verify(contact.signingKey(), signed(self, head, intro, body),
                                    Arrays.copyOfRange(content, 41, CONTENT))) {
        throw new GeneralSecurityException("Sender signature does not match");
      }
      sender = contact;
      break;
    }
    return new Message(content[0] & 255, ByteBuffer.wrap(content).getLong(1), body, sender);
  }

  /** Binds the signature to one recipient, so they can't pass it on as if sent to someone else. */
  private static byte[] signed(Address to, byte[] head, byte[] intro, byte[] body) {
    return tagged("FROSTED_AUDIO_MESSAGE_V1", join(to.hash(), sha256(head), intro, body));
  }

  private static byte[] crypt(int mode, byte[] kem, byte[] agreed, Address to, byte[] head, byte[] data)
      throws GeneralSecurityException
  {
    // The derivation covers the recipient and both public values. Key and nonce are used once.
    byte[] secret = join(kem, agreed);
    byte[] seed = sha256(join(secret, to.hash(), sha256(head)));
    byte[] keys = FrostedMaster.derive(seed, "frosted.audio.message", 44);
    try {
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(mode, new SecretKeySpec(keys, 0, 32, "AES"), new GCMParameterSpec(128, keys, 32, 12));
      cipher.updateAAD(head);
      return cipher.doFinal(data);
    } finally {
      for (byte[] b : new byte[][] {kem, agreed, secret, seed, keys}) Arrays.fill(b, (byte) 0);
    }
  }

  private static byte[] tagged(String tag, byte[] data) { return join(tag.getBytes(UTF8), data); }

  private static byte[] sha256(byte[] data) {
    try { return MessageDigest.getInstance("SHA-256").digest(data); }
    catch (GeneralSecurityException e) { throw new AssertionError(e); }
  }

  private static byte[] join(byte[]... parts) {
    int n = 0;
    for (byte[] p : parts) n += p.length;
    ByteBuffer b = ByteBuffer.allocate(n);
    for (byte[] p : parts) b.put(p);
    return b.array();
  }
}
