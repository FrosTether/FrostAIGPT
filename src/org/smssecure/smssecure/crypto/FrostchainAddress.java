package org.smssecure.smssecure.crypto;

import java.math.BigInteger;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.util.Arrays;

/**
 * Reads the receive address in a Frost file. It is laid out like a Wownero address, but its prefix and
 * checksum are its own, so Wownero wallets refuse it. The rules are in server/frostchain-names/address.js,
 * and address-vectors.json there holds both sides to them.
 * Pure Java, so it can be tested off the phone.
 */
public final class FrostchainAddress {
  private static final String  ALPHABET  = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
  private static final Charset UTF8      = Charset.forName("UTF-8");
  private static final int     CHARS     = 97, LENGTH = 70, BODY = 66, IDENTITY_AT = 34;

  private FrostchainAddress() {}

  /** True when the address is intact and was made for this messaging identity (33-byte key with 0x05, ML-DSA-87 key). */
  public static boolean belongsTo(String address, byte[] curveIdentityKey, byte[] mlDsaPublicKey) {
    byte[] bytes = decode(address);
    if (bytes == null) return false;
    byte[] identity = sha256("FOTR_ID_V2".getBytes(UTF8), curveIdentityKey, mlDsaPublicKey);
    return MessageDigest.isEqual(identity, Arrays.copyOfRange(bytes, IDENTITY_AT, BODY));
  }

  /** The 66 bytes before the checksum, or null when this is not a Frostchain address. */
  static byte[] decode(String address) {
    if (address == null || address.length() != CHARS) return null;
    byte[] out = new byte[LENGTH];
    for (int from = 0, at = 0; from < CHARS; from += 11, at += 8) {
      int size = Math.min(8, LENGTH - at);
      BigInteger n = BigInteger.ZERO;
      for (int i = from; i < Math.min(from + 11, CHARS); i++) {
        int digit = ALPHABET.indexOf(address.charAt(i));
        if (digit < 0) return null;
        n = n.multiply(BigInteger.valueOf(58)).add(BigInteger.valueOf(digit));
      }
      if (n.bitLength() > size * 8) return null;
      for (int i = size - 1; i >= 0; i--) { out[at + i] = n.byteValue(); n = n.shiftRight(8); }
    }
    byte[] body = Arrays.copyOf(out, BODY);
    byte[] check = Arrays.copyOf(sha256("FROSTCHAIN_ADDR_V1".getBytes(UTF8), body), LENGTH - BODY);
    boolean good = body[0] == (byte) 0xe8 && body[1] == 0x42
        && MessageDigest.isEqual(check, Arrays.copyOfRange(out, BODY, LENGTH));
    return good ? body : null;
  }

  private static byte[] sha256(byte[]... parts) {
    try {
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      for (byte[] part : parts) sha.update(part);
      return sha.digest();
    } catch (Exception e) {
      throw new AssertionError(e);
    }
  }
}
