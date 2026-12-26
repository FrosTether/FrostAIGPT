package org.smssecure.smssecure.relay;

import org.bouncycastle.crypto.digests.SHA256Digest;
import org.bouncycastle.crypto.generators.HKDFBytesGenerator;
import org.bouncycastle.crypto.generators.SCrypt;
import org.bouncycastle.crypto.params.HKDFParameters;

import java.util.Arrays;

/**
 * The code people share to invite someone to a room. Together with the PIN it gives the proof the relay checks
 * and the key that opens the room's card. The code and PIN never go to the relay. See PROTOCOL.md, "Room codes".
 */
public final class RoomCode {
  // No 0, 1, I or O, which are easy to mix up when someone reads a code out.
  private static final String LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  private static final int    LENGTH  = 26;

  private final byte[] code;

  private RoomCode(byte[] code) { this.code = code; }

  public static RoomCode create() { return new RoomCode(Bytes.random(16)); }

  /** Reads a code however it was typed or spaced. Null if it isn't one. */
  public static RoomCode parse(String text) {
    StringBuilder found = new StringBuilder();
    for (char c : text.toUpperCase(java.util.Locale.ROOT).toCharArray()) {
      if (LETTERS.indexOf(c) >= 0) found.append(c);
      else if (c != '-' && !Character.isWhitespace(c)) return null;
    }
    if (found.length() != LENGTH) return null;
    byte[] code = new byte[16];
    int bits = 0, held = 0, at = 0;
    for (int i = 0; i < LENGTH; i++) {
      bits = (bits << 5) | LETTERS.indexOf(found.charAt(i));
      held += 5;
      if (held >= 8) {
        held -= 8;
        code[at++] = (byte) (bits >> held);
        bits &= (1 << held) - 1;
      }
    }
    return bits == 0 ? new RoomCode(code) : null; // the last two bits are spare and always zero
  }

  /** The code in groups of four, such as K7QF-…. */
  public String text() {
    StringBuilder text = new StringBuilder();
    int bits = 0, held = 0, letters = 0;
    for (int i = 0; i <= code.length; i++) {
      if (i < code.length) { bits = (bits << 8) | (code[i] & 0xff); held += 8; }
      else { bits <<= 5 - held; held = 5; }
      while (held >= 5) {
        held -= 5;
        if (letters > 0 && letters % 4 == 0) text.append('-');
        text.append(LETTERS.charAt(bits >> held));
        letters++;
        bits &= (1 << held) - 1;
      }
    }
    return text.toString();
  }

  public byte[] bytes() { return code.clone(); }

  public static RoomCode of(byte[] code) {
    if (code.length != 16) throw new IllegalArgumentException("A room code is 16 bytes");
    return new RoomCode(code.clone());
  }

  /** The room's address at the relay. */
  public String roomId() { return Bytes.hex(Arrays.copyOf(derive(code, "id"), 16)); }

  /** Slow on purpose, so never call it on the main thread. */
  public Entry with(String pin) {
    if (!pin.matches("[0-9]{4,12}")) throw new IllegalArgumentException("A PIN is 4 to 12 digits");
    byte[] stretched = SCrypt.generate(pin.getBytes(Bytes.UTF8), code, 32768, 8, 1, 32);
    return new Entry(Bytes.hex(derive(stretched, "proof")), derive(stretched, "card"));
  }

  private static byte[] derive(byte[] key, String label) {
    HKDFBytesGenerator hkdf = new HKDFBytesGenerator(new SHA256Digest());
    hkdf.init(new HKDFParameters(key, null, ("frosted-room-v1 " + label).getBytes(Bytes.UTF8)));
    byte[] out = new byte[32];
    hkdf.generateBytes(out, 0, out.length);
    return out;
  }

  /** What the right code and PIN open. */
  public static final class Entry {
    /** Sent to the relay when joining. */
    public final String proof;
    /** Never sent anywhere. */
    final byte[] cardKey;

    Entry(String proof, byte[] cardKey) { this.proof = proof; this.cardKey = cardKey; }

    /** Sent to the relay when creating the room or changing its PIN. */
    public String proofHash() { return Bytes.hex(Bytes.sha256(proof.getBytes(Bytes.UTF8))); }
  }
}
