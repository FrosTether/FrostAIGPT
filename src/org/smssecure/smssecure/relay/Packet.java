package org.smssecure.smssecure.relay;

import org.bouncycastle.crypto.CryptoException;
import org.bouncycastle.crypto.digests.SHA3Digest;
import org.bouncycastle.crypto.engines.AESEngine;
import org.bouncycastle.crypto.modes.GCMBlockCipher;
import org.bouncycastle.crypto.params.AEADParameters;
import org.bouncycastle.crypto.params.KeyParameter;

import java.math.BigInteger;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.GeneralSecurityException;
import java.util.Arrays;

/**
 * One message as the Qore relay carries it (docs/RELAY.md in frost-qore). It is sealed to a one-time address the
 * CryptoNote way: the sender makes a key used once, and only the receiver's view key recognises the result.
 */
final class Packet {
  static final int  MAX_PAYLOAD = 256 * 1024;
  static final long DAY         = 86400;
  private static final int VERSION = 1, HEAD = 50, TAG = 16;
  private static final byte[] LETTER = "qore-letter-v1".getBytes(Bytes.UTF8);
  private static final byte[] WORK   = "QORE-RELAY-WORK-V1".getBytes(Bytes.UTF8);

  final byte[] bytes;

  private Packet(byte[] bytes) { this.bytes = bytes; }

  byte[] id() { return Bytes.sha3(bytes); }

  /** Seals, then does the work the relay asks for. Takes up to a few seconds, so never on the main thread. */
  static Packet seal(byte[] address, byte[] plain, long now, long life) throws GeneralSecurityException {
    ViewKey once = ViewKey.create();
    byte[] shared = once.shared(address);
    if (shared == null) throw new GeneralSecurityException("Bad address");
    byte[] keys = keys(shared, once.address, address);
    byte[] padded = pad(plain);
    if (padded.length + TAG > MAX_PAYLOAD) throw new GeneralSecurityException("Too long for one message");
    int expires = (int) (now + life);
    byte[] payload = gcm(true, keys, expires, padded);
    ByteBuffer out = ByteBuffer.allocate(HEAD + payload.length).order(ByteOrder.LITTLE_ENDIAN);
    out.put((byte) VERSION).putInt(expires).put(once.address).put(keys[32]);
    out.putLong(mine(out, payload, life)).putInt(payload.length).put(payload);
    return new Packet(out.array());
  }

  /** Whether a message with this one-time key and tag might be for the key. Wrong once in 256. */
  static boolean maybeFor(ViewKey key, byte[] once, byte tag) {
    byte[] shared = key.shared(once);
    return shared != null && keys(shared, once, key.address)[32] == tag;
  }

  /** Null if it isn't for this key or was changed on the way. */
  static byte[] open(ViewKey key, byte[] packet) {
    if (packet.length < HEAD + TAG || packet[0] != VERSION) return null;
    ByteBuffer in = ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN);
    byte[] once = Arrays.copyOfRange(packet, 5, 37), shared = key.shared(once);
    if (shared == null || in.getInt(46) != packet.length - HEAD) return null;
    try {
      byte[] padded = gcm(false, keys(shared, once, key.address), in.getInt(1), Arrays.copyOfRange(packet, HEAD, packet.length));
      int end = padded.length - 1;
      while (end >= 0 && padded[end] == 0) end--;
      return end >= 0 && padded[end] == 1 ? Arrays.copyOf(padded, end) : null;
    } catch (GeneralSecurityException e) {
      return null;
    }
  }

  static long expires(byte[] packet) { return ByteBuffer.wrap(packet).order(ByteOrder.LITTLE_ENDIAN).getInt(1) & 0xffffffffL; }

  /** The sealing key, then the view tag. */
  private static byte[] keys(byte[] shared, byte[] once, byte[] address) {
    return Bytes.derive(shared, Bytes.join(LETTER, once, address), 33);
  }

  /** Hides the length to within 256 bytes. */
  private static byte[] pad(byte[] plain) {
    byte[] padded = Arrays.copyOf(plain, (plain.length / 256 + 1) * 256 - TAG >= plain.length + 1
        ? (plain.length / 256 + 1) * 256 - TAG : (plain.length / 256 + 2) * 256 - TAG);
    padded[plain.length] = 1;
    return padded;
  }

  private static byte[] gcm(boolean sealing, byte[] keys, int expires, byte[] in) throws GeneralSecurityException {
    GCMBlockCipher cipher = new GCMBlockCipher(new AESEngine());
    // The key is used for this one message, so the nonce can stay zero.
    byte[] about = ByteBuffer.allocate(4).order(ByteOrder.LITTLE_ENDIAN).putInt(expires).array();
    cipher.init(sealing, new AEADParameters(new KeyParameter(keys, 0, 32), TAG * 8, new byte[12], about));
    byte[] out = new byte[cipher.getOutputSize(in.length)];
    try {
      cipher.doFinal(out, cipher.processBytes(in, 0, in.length, out, 0));
      return out;
    } catch (CryptoException e) {
      throw new GeneralSecurityException("Wrong key or changed message", e);
    }
  }

  private static long mine(ByteBuffer head, byte[] payload, long life) {
    SHA3Digest start = new SHA3Digest(256);
    start.update(WORK, 0, WORK.length);
    start.update(head.array(), 0, 38);
    start.update(Bytes.sha3(payload), 0, 32);
    long work = 32768L * (1 + payload.length / 4096) * (1 + life / DAY);
    // Java's longs are signed, so both sides are shifted to compare as unsigned.
    long limit = BigInteger.ONE.shiftLeft(64).subtract(BigInteger.ONE).divide(BigInteger.valueOf(work)).longValue() ^ Long.MIN_VALUE;
    byte[] hash = new byte[32];
    ByteBuffer first = ByteBuffer.wrap(hash);
    byte[] tried = new byte[8];
    for (long nonce = 0; ; nonce++) {
      for (int i = 0; i < 8; i++) tried[i] = (byte) (nonce >>> 8 * i);
      SHA3Digest digest = new SHA3Digest(start);
      digest.update(tried, 0, 8);
      digest.doFinal(hash, 0);
      if ((first.getLong(0) ^ Long.MIN_VALUE) <= limit) return nonce;
    }
  }
}
