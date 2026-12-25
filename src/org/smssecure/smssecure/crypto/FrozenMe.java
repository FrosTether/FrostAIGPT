package org.smssecure.smssecure.crypto;

import java.nio.ByteBuffer;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Arrays;

/** froZen Off the Record public identity. Never embed a recovery or message WAV. */
public final class FrozenMe {
  private static final Charset ASCII = Charset.forName("US-ASCII");
  private static final byte[] TAG = "FROZEN-FOTR-ME-1".getBytes(ASCII);
  private static final int PK = FrostedPqIdentity.PUBLIC_KEY_LENGTH;
  private static final int SIG = FrostedPqIdentity.SIGNATURE_LENGTH;
  private static final int WAV = 44 + 32 * 768;
  private FrozenMe() {}

  private static byte[] digest(byte[] input) {
    try { return MessageDigest.getInstance("SHA-256").digest(input); }
    catch (NoSuchAlgorithmException impossible) { throw new AssertionError(impossible); }
  }

  private static byte[] body(String name, byte[] curve, byte[] pub) {
    if (name.startsWith("xn--") || !name.matches("[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?\\.frost\\.me") ||
        curve.length != 33 || curve[0] != 5 || pub.length != PK)
      throw new IllegalArgumentException("Invalid public identity");
    byte[] label = name.getBytes(ASCII);
    byte[] fields = ByteBuffer.allocate(TAG.length+1+label.length+33+PK)
        .put(TAG).put((byte)label.length).put(label).put(curve).put(pub).array();
    return ByteBuffer.allocate(fields.length+WAV).put(fields)
        .put(FotrSoundKey.toWav(digest(fields))).array();
  }

  public static byte[] issue(String name, byte[] curve, byte[] localSeed) {
    byte[] pub = FrostedPqIdentity.publicKey(localSeed);
    byte[] data = body(name, curve, pub);
    byte[] sig = FrostedPqIdentity.sign(localSeed, data);
    if (sig.length != SIG || !FrostedPqIdentity.verify(pub, data, sig))
      throw new IllegalStateException("Signature check failed");
    return ByteBuffer.allocate(data.length+SIG).put(data).put(sig).array();
  }

  /** Check against an already trusted public key. Self-signature alone cannot assign a name. */
  public static boolean verify(byte[] file, String name, byte[] curve, byte[] trustedPub) {
    if (file == null || name == null || curve == null || trustedPub == null ||
        file.length > 33000) return false;
    try {
      byte[] data = body(name, curve, trustedPub);
      return file.length == data.length+SIG &&
          Arrays.equals(data, Arrays.copyOf(file, data.length)) &&
          FrostedPqIdentity.verify(trustedPub, data, Arrays.copyOfRange(file,data.length,file.length));
    } catch (IllegalArgumentException bad) { return false; }
  }
}
