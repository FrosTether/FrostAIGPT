package org.smssecure.smssecure.crypto;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.Charset;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Frosted SMS: fOTR (Fresh Off the Record) sound keys.
 *
 * Same file format as Frosted's fOTR sound keys:
 *   packet  = "FOTR1" | alg 1 | salt (16) | nonce (12) | AES-256-GCM ciphertext+tag
 *   key     = PBKDF2-HMAC-SHA256(passphrase, salt, 600000), header bytes as GCM associated data
 *   wave    = PCM16 mono 48 kHz WAV, 1000 Hz BPSK, 48 samples per bit, MSB first, bit 1 inverted
 * The plaintext is JSON chosen by the caller (here: the identity key pair).
 * Pure Java, so it can be tested off the phone.
 */
public final class FotrSoundKey {

  public static final class WrongPassphraseException extends Exception {
    WrongPassphraseException() { super("Wrong passphrase, or the sound key file was changed."); }
  }

  public static final class NotASoundKeyException extends Exception {
    public NotASoundKeyException(String why) { super(why); }
  }

  private static final byte[] MAGIC          = {0x46, 0x4f, 0x54, 0x52, 0x31}; // "FOTR1"
  private static final byte   ALG            = 1;
  private static final int    ITERATIONS     = 600000;
  private static final int    SAMPLES_PER_BIT = 48;
  private static final String ID_ALPHABET    = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  private static final Charset UTF8          = Charset.forName("UTF-8");

  private FotrSoundKey() {}

  /** Seals a payload with a passphrase and returns the sound key as WAV bytes. */
  public static byte[] seal(byte[] payload, char[] passphrase) throws GeneralSecurityException {
    SecureRandom random = new SecureRandom();
    byte[] salt  = new byte[16];
    byte[] nonce = new byte[12];
    random.nextBytes(salt);
    random.nextBytes(nonce);

    byte[] header = new byte[22];
    System.arraycopy(MAGIC, 0, header, 0, 5);
    header[5] = ALG;
    System.arraycopy(salt, 0, header, 6, 16);

    Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
    cipher.init(Cipher.ENCRYPT_MODE, new SecretKeySpec(pbkdf2(passphrase, salt), "AES"), new GCMParameterSpec(128, nonce));
    cipher.updateAAD(header);
    byte[] ct = cipher.doFinal(payload);

    byte[] packet = new byte[header.length + nonce.length + ct.length];
    System.arraycopy(header, 0, packet, 0, header.length);
    System.arraycopy(nonce, 0, packet, header.length, nonce.length);
    System.arraycopy(ct, 0, packet, header.length + nonce.length, ct.length);
    return toWav(packet);
  }

  /** Opens a sound key WAV and returns its payload. */
  public static byte[] open(byte[] wav, char[] passphrase)
      throws NotASoundKeyException, WrongPassphraseException, GeneralSecurityException
  {
    return openPackets(java.util.Collections.singletonList(fromWav(wav)), passphrase);
  }

  /** The sealed bytes a sound key WAV carries. */
  public static byte[] packetOf(byte[] wav) throws NotASoundKeyException { return fromWav(wav); }

  /** Opens the first packet that checks out. They are readings of one sound that differ in their length. */
  public static byte[] openPackets(java.util.List<byte[]> packets, char[] passphrase)
      throws NotASoundKeyException, WrongPassphraseException, GeneralSecurityException
  {
    if (packets.isEmpty()) throw new NotASoundKeyException("There is no Frost key in this sound.");
    byte[] packet = packets.get(0);
    if (packet.length < 22 + 12 + 16 || !Arrays.equals(Arrays.copyOfRange(packet, 0, 5), MAGIC)) {
      throw new NotASoundKeyException("This isn't an fOTR sound key.");
    }
    if (packet[5] != ALG) throw new NotASoundKeyException("This sound key was made by a newer app.");

    byte[] header = Arrays.copyOfRange(packet, 0, 22);
    byte[] salt   = Arrays.copyOfRange(packet, 6, 22);
    byte[] nonce  = Arrays.copyOfRange(packet, 22, 34);
    SecretKeySpec key = new SecretKeySpec(pbkdf2(passphrase, salt), "AES");

    for (byte[] reading : packets) {
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, nonce));
      cipher.updateAAD(header);
      try {
        return cipher.doFinal(reading, 34, reading.length - 34);
      } catch (javax.crypto.BadPaddingException e) {
        // wrong passphrase, a damaged file, or simply the wrong length
      }
    }
    throw new WrongPassphraseException();
  }

  /** fOTR ID, like FR-7K2Q-9MXD: the first 40 bits of SHA-256 of a public key. */
  public static String keyId(byte[] publicKey) {
    try {
      byte[] h = MessageDigest.getInstance("SHA-256").digest(publicKey);
      long bits = 0;
      for (int i = 0; i < 5; i++) bits = (bits << 8) | (h[i] & 0xff);
      StringBuilder sb = new StringBuilder("FR-");
      for (int i = 7; i >= 0; i--) {
        sb.append(ID_ALPHABET.charAt((int) ((bits >> (i * 5)) & 31)));
        if (i == 4) sb.append('-');
      }
      return sb.toString();
    } catch (GeneralSecurityException e) {
      throw new AssertionError(e);
    }
  }

  /** PBKDF2-HMAC-SHA256 for one 32-byte block, written out because older Android lacks the JCE name. */
  static byte[] pbkdf2(char[] passphrase, byte[] salt) throws GeneralSecurityException {
    byte[] pass = new String(passphrase).getBytes(UTF8);
    Mac mac = Mac.getInstance("HmacSHA256");
    mac.init(new SecretKeySpec(pass.length == 0 ? new byte[1] : pass, "HmacSHA256"));
    if (pass.length == 0) throw new GeneralSecurityException("Empty passphrase");
    mac.update(salt);
    mac.update(new byte[] {0, 0, 0, 1});
    byte[] u = mac.doFinal();
    byte[] t = u.clone();
    for (int i = 1; i < ITERATIONS; i++) {
      u = mac.doFinal(u);
      for (int j = 0; j < t.length; j++) t[j] ^= u[j];
    }
    Arrays.fill(pass, (byte) 0);
    return t;
  }

  static byte[] toWav(byte[] bytes) {
    int n = bytes.length * 8 * SAMPLES_PER_BIT;
    ByteBuffer b = ByteBuffer.allocate(44 + n * 2).order(ByteOrder.LITTLE_ENDIAN);
    b.put("RIFF".getBytes(UTF8)).putInt(36 + n * 2).put("WAVE".getBytes(UTF8)).put("fmt ".getBytes(UTF8));
    b.putInt(16).putShort((short) 1).putShort((short) 1).putInt(48000).putInt(96000).putShort((short) 2).putShort((short) 16);
    b.put("data".getBytes(UTF8)).putInt(n * 2);
    for (int j = 0; j < bytes.length * 8; j++) {
      int bit = (bytes[j >> 3] >> (7 - (j % 8))) & 1;
      for (int i = 0; i < SAMPLES_PER_BIT; i++) {
        b.putShort((short) Math.round(16000 * Math.sin(i * Math.PI / 24) * (bit == 1 ? -1 : 1)));
      }
    }
    return b.array();
  }

  static byte[] fromWav(byte[] wav) throws NotASoundKeyException {
    if (wav.length < 44 || !"RIFF".equals(new String(wav, 0, 4, UTF8)) || !"WAVE".equals(new String(wav, 8, 4, UTF8))) {
      throw new NotASoundKeyException("This file isn't a WAV recording.");
    }
    ByteBuffer b = ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
    int p = 12, start = -1, size = 0;
    while (p <= wav.length - 8) {
      String id = new String(wav, p, 4, UTF8);
      long len = b.getInt(p + 4) & 0xffffffffL;
      if ("data".equals(id)) { start = p + 8; size = (int) Math.min(len, wav.length - start); break; }
      if (len + (len % 2) > wav.length - p - 8) throw new NotASoundKeyException("Invalid WAV chunk.");
      p += 8 + len + (len % 2);
    }
    if (start < 0) throw new NotASoundKeyException("This WAV has no sound data.");
    byte[] out = new byte[size / (SAMPLES_PER_BIT * 2 * 8)];
    for (int j = 0; j < out.length * 8; j++) {
      double sum = 0;
      for (int i = 0; i < SAMPLES_PER_BIT; i++) {
        sum += b.getShort(start + 2 * (j * SAMPLES_PER_BIT + i)) * Math.sin(i * Math.PI / 24);
      }
      if (sum < 0) out[j >> 3] |= (byte) (1 << (7 - (j % 8)));
    }
    return out;
  }
}
