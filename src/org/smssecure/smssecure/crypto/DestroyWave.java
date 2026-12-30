package org.smssecure.smssecure.crypto;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * The .destroy Wave: ends one secure session. It travels inside a FrostOpus file, which only carries
 * it. What makes it genuine is the sender's ML-DSA-87 signature, checked with the identity key
 * already saved for that contact. It names one session, so an old Wave can't end a later one.
 *
 *   "FOD1" | time (8) | session id (32) | SHA-256 of the receiver's ML-DSA-87 key (32) | signature (4627)
 */
public final class DestroyWave {
  private static final int MAGIC  = 0x464f4431;
  private static final int BODY   = 4 + 8 + 32 + 32;
  public  static final int LENGTH = BODY + FrostedPqIdentity.SIGNATURE_LENGTH;
  private static final byte[] CONTEXT = "FROSTED_DESTROY_V1".getBytes(java.nio.charset.Charset.forName("US-ASCII"));

  private DestroyWave() {}

  public static boolean is(byte[] packet) {
    return packet != null && packet.length == LENGTH && ByteBuffer.wrap(packet).getInt() == MAGIC;
  }

  public static byte[] create(byte[] ourSeed, byte[] theirPublicKey, byte[] sessionId, long now) {
    if (sessionId == null || sessionId.length != 32 ||
        theirPublicKey == null || theirPublicKey.length != FrostedPqIdentity.PUBLIC_KEY_LENGTH)
      throw new IllegalArgumentException("No session to end");
    ByteBuffer out = ByteBuffer.allocate(LENGTH);
    out.putInt(MAGIC).putLong(now).put(sessionId).put(sha256(theirPublicKey));
    out.put(FrostedPqIdentity.sign(ourSeed, signed(out.array())));
    return out.array();
  }

  /** The session this Wave ends. Throws unless this contact signed it for us. */
  public static byte[] open(byte[] packet, byte[] senderPublicKey, byte[] ourPublicKey) throws IOException {
    if (!is(packet) || senderPublicKey == null) throw new IOException("Not a .destroy Wave from this contact");
    byte[] receiver = Arrays.copyOfRange(packet, 44, BODY);
    if (!MessageDigest.isEqual(receiver, sha256(ourPublicKey)) ||
        !FrostedPqIdentity.verify(senderPublicKey, signed(packet), Arrays.copyOfRange(packet, BODY, LENGTH)))
      throw new IOException("Not a .destroy Wave from this contact");
    return Arrays.copyOfRange(packet, 12, 44);
  }

  private static byte[] signed(byte[] packet) {
    byte[] out = Arrays.copyOf(CONTEXT, CONTEXT.length + BODY);
    System.arraycopy(packet, 0, out, CONTEXT.length, BODY);
    return out;
  }

  private static byte[] sha256(byte[] data) {
    try { return MessageDigest.getInstance("SHA-256").digest(data); }
    catch (Exception e) { throw new AssertionError(e); }
  }
}
