package org.smssecure.smssecure.relay;

import org.bouncycastle.crypto.generators.SCrypt;

import java.util.Arrays;

/**
 * The code people share to invite someone to a room. It is a fingerprint of the room's invite key, so nobody can
 * pass off another key as the room's. The PIN goes, sealed, to the members' phones, which check it and count wrong
 * tries. No node ever sees anything to guess a PIN from. See tools/relay/ROOMS.md.
 */
public final class RoomCode {
  // No 0, 1, I or O, which are easy to mix up when someone reads a code out.
  private static final String LETTERS = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  private static final int    LENGTH  = 26;

  private final byte[] code;

  private RoomCode(byte[] code) { this.code = code; }

  static RoomCode of(byte[] inviteAddress) {
    return new RoomCode(Arrays.copyOf(Bytes.sha256(Bytes.join("qore-room-invite-v1".getBytes(Bytes.UTF8), inviteAddress)), 16));
  }

  boolean fits(byte[] inviteAddress) { return Arrays.equals(code, of(inviteAddress).code); }

  /** Where the invite key is posted. Everyone with the code can look there. */
  ViewKey notice() { return new ViewKey(Bytes.derive(code, "qore-room-notice-v1".getBytes(Bytes.UTF8), 32)); }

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

  /** Slow on purpose, so never call it on the main thread. */
  static byte[] proof(String pin, byte[] inviteAddress) {
    if (!goodPin(pin)) throw new IllegalArgumentException("A PIN is 4 to 12 digits");
    return SCrypt.generate(pin.getBytes(Bytes.UTF8), inviteAddress, 32768, 8, 1, 32);
  }

  public static boolean goodPin(String pin) { return pin.matches("[0-9]{4,12}"); }
}
