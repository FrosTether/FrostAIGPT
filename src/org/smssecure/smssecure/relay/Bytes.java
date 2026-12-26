package org.smssecure.smssecure.relay;

import org.bouncycastle.util.encoders.Hex;

import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.SecureRandom;

final class Bytes {
  static final Charset UTF8 = Charset.forName("UTF-8");
  private static final SecureRandom RANDOM = new SecureRandom();

  private Bytes() {}

  static String hex(byte[] bytes) { return Hex.toHexString(bytes); }

  static byte[] random(int length) {
    byte[] bytes = new byte[length];
    RANDOM.nextBytes(bytes);
    return bytes;
  }

  static byte[] sha256(byte[] bytes) {
    try {
      return MessageDigest.getInstance("SHA-256").digest(bytes);
    } catch (Exception e) {
      throw new AssertionError(e);
    }
  }
}
