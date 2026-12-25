package org.smssecure.smssecure.crypto;

import org.bouncycastle.crypto.digests.SHA3Digest;
import org.bouncycastle.crypto.generators.Argon2BytesGenerator;
import org.bouncycastle.crypto.params.Argon2Parameters;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.Charset;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Locale;

/**
 * Frosted: reads an mQoin SINE4 v3 key sound (the 4-second sine-wave wallet, see
 * frost-wownero mqoin/docs/SINE4.md) and unlocks its 32-byte seed with the 25-word phrase.
 * A Java port of mqoin/web/sine4.js (decode, normalizePhrase, unlockSeed). Read-only: it never
 * makes or changes a wallet.
 */
public final class Sine4 {
  public static class Sine4Exception extends Exception {
    public Sine4Exception(String message) { super(message); }
  }

  private static final Charset UTF8 = Charset.forName("UTF-8");
  private static final int[]    SOLFEGGIO = {174, 285, 396, 417, 528, 639, 741, 852, 963};
  private static final String   KEY_DOMAIN = "MQOIN_SINE4_KEY_V3";
  private static final int      KEY_BYTES  = 53;
  private static final double   SLOT = 0.09, DATA_START = 0.3;
  private static final int[]    BANDS = {1000, 3000, 5000};
  private static final int      STEP = 100;

  private Sine4() {}

  // ---------- WAV ----------

  public static final class Audio {
    public final float[] samples; public final int rate;
    Audio(float[] samples, int rate) { this.samples = samples; this.rate = rate; }
  }

  /** Left channel of a PCM WAV (8/16/24/32-bit int or 32-bit float). */
  public static Audio fromWav(byte[] bytes) throws Sine4Exception {
    ByteBuffer v = ByteBuffer.wrap(bytes).order(ByteOrder.LITTLE_ENDIAN);
    if (bytes.length < 12 || !tag(bytes, 0).equals("RIFF") || !tag(bytes, 8).equals("WAVE")) {
      throw new Sine4Exception("This file isn't a WAV sound.");
    }
    int o = 12, format = -1, channels = 0, rate = 0, bits = 0;
    while (o <= bytes.length - 8) {
      String id = tag(bytes, o);
      long size = v.getInt(o + 4) & 0xffffffffL;
      int body = o + 8;
      if (size > bytes.length-body || (id.equals("fmt ") && size<16)) throw new Sine4Exception("Invalid WAV chunk.");
      if (id.equals("fmt ")) {
        format = v.getShort(body) & 0xffff; channels = v.getShort(body + 2) & 0xffff;
        rate = v.getInt(body + 4); bits = v.getShort(body + 14) & 0xffff;
        if (format == 0xfffe && size >= 26) format = v.getShort(body + 24) & 0xffff;
      } else if (id.equals("data") && format != -1) {
        int bps = bits / 8, frame = bps * channels;
        if (frame <= 0 || rate<8000 || rate>192000 || channels>8) throw new Sine4Exception("This WAV has an unknown sample format.");
        int n = (int) (Math.min(size, bytes.length - body) / frame);
        float[] x = new float[n];
        for (int i = 0; i < n; i++) {
          int p = body + i * frame;
          if (format == 3 && bits == 32) x[i] = v.getFloat(p);
          else if (bits == 16) x[i] = v.getShort(p) / 32768f;
          else if (bits == 24) x[i] = ((bytes[p] & 0xff) | ((bytes[p + 1] & 0xff) << 8) | (bytes[p + 2] << 16)) / 8388608f;
          else if (bits == 32) x[i] = v.getInt(p) / 2147483648f;
          else if (bits == 8) x[i] = ((bytes[p] & 0xff) - 128) / 128f;
          else throw new Sine4Exception("This WAV has an unknown sample format.");
        }
        return new Audio(x, rate);
      }
      o = (int) (body + size + (size & 1));
    }
    throw new Sine4Exception("This WAV has no sound in it.");
  }

  private static String tag(byte[] b, int o) { return new String(b, o, 4, UTF8); }

  // ---------- decode ----------

  private static int slotCount() { return (int) Math.ceil(((KEY_BYTES + 4) * 2) / 3.0); }

  private static double power(float[] x, int from, int to, double freq, int rate) {
    double c = 2 * Math.cos(2 * Math.PI * freq / rate), s1 = 0, s2 = 0;
    for (int i = from; i < to; i++) { double s = x[i] + c * s1 - s2; s2 = s1; s1 = s; }
    return s1 * s1 + s2 * s2 - c * s1 * s2;
  }

  private static byte[] decodeAt(float[] x, int o, int rate) {
    return decodeAt(x, o, rate, KEY_DOMAIN);
  }
  private static byte[] decodeAt(float[] x, int o, int rate, String domain) {
    int want = (KEY_BYTES + 4) * 2;
    int[] ns = new int[slotCount() * 3];
    int idx = 0;
    for (int k = 0; k < slotCount(); k++) {
      int a = o + (int) Math.round((DATA_START + k * SLOT + 0.01) * rate);
      int b = o + (int) Math.round((DATA_START + k * SLOT + 0.06) * rate);
      if (a < 0 || b > x.length) return null;
      for (int base : BANDS) {
        int best = 0; double bp = -1;
        for (int d = 0; d < 16; d++) { double p = power(x, a, b, base + STEP * d, rate); if (p > bp) { bp = p; best = d; } }
        ns[idx++] = best;
      }
    }
    byte[] bytes = new byte[want / 2];
    for (int i = 0; i < bytes.length; i++) bytes[i] = (byte) ((ns[2 * i] << 4) | ns[2 * i + 1]);
    byte[] body = Arrays.copyOf(bytes, bytes.length - 4);
    byte[] sum = Arrays.copyOf(sha3(domain.getBytes(UTF8),body),4);
    for (int i = 0; i < 4; i++) if (sum[i] != bytes[bytes.length - 4 + i]) return null;
    return (body[0] & 0xff) < SOLFEGGIO.length ? body : null;
  }

  /** Finds the key sound at the start of the recording, or anywhere after silence or a song. */
  public static byte[] decodeKey(float[] x, int rate) throws Sine4Exception {
    if (x.length < Math.round((4 - 0.3) * rate)) throw new Sine4Exception("The sound is shorter than 4 seconds.");
    byte[] hit = decodeAt(x, 0, rate);
    if (hit != null) return hit;
    double[] sq = new double[x.length + 1];
    for (int i = 0; i < x.length; i++) sq[i + 1] = sq[i] + (double) x[i] * x[i];
    int a0 = (int) Math.round(0.03 * rate), a1 = (int) Math.round(0.22 * rate), step = (int) Math.round(0.01 * rate);
    List<double[]> scores = new ArrayList<>();
    for (int o = 0; o + a1 <= x.length; o += step) {
      double e = sq[o + a1] - sq[o + a0];
      if (e <= 1e-9) continue;
      double best = 0;
      for (int f : SOLFEGGIO) best = Math.max(best, power(x, o + a0, o + a1, f, rate));
      scores.add(new double[] {best / (e * (a1 - a0)), o});
    }
    java.util.Collections.sort(scores, (p, q) -> Double.compare(q[0], p[0]));
    int ms = (int) Math.round(0.001 * rate);
    for (int s = 0; s < Math.min(8, scores.size()); s++) {
      int o0 = (int) scores.get(s)[1];
      for (int d = 0; d <= 25; d++) {
        int[] offsets = d == 0 ? new int[] {o0} : new int[] {o0 + d * ms, o0 - d * ms};
        for (int o : offsets) {
          byte[] body = decodeAt(x, o, rate);
          if (body != null) return body;
        }
      }
    }
    throw new Sine4Exception("No mQoin key sound was found in this file.");
  }

  // ---------- phrase and unlock ----------

  private static byte[] sha3(byte[]... parts) {
    SHA3Digest d = new SHA3Digest(256);
    for (byte[] p : parts) d.update(p, 0, p.length);
    byte[] out = new byte[32];
    d.doFinal(out, 0);
    return out;
  }

  private static byte[] check(byte[] body) {
    return Arrays.copyOf(sha3(KEY_DOMAIN.getBytes(UTF8), body), 4);
  }

  private static String checkWord(List<String> words, List<String> words24, boolean frost) {
    byte[] h = sha3(((frost ? "FROSTME_PHRASE_V1:" : "MQOIN_PHRASE_V1:") + join(words24)).getBytes(UTF8));
    return words.get((((h[0] & 0xff) << 8) | (h[1] & 0xff)) & 2047);
  }

  private static String join(List<String> w) {
    StringBuilder sb = new StringBuilder();
    for (int i = 0; i < w.size(); i++) { if (i > 0) sb.append(' '); sb.append(w.get(i)); }
    return sb.toString();
  }

  public static String normalizePhrase(String text, List<String> wordList) throws Sine4Exception {
    return normalizePhrase(text,wordList,false);
  }
  private static String normalizePhrase(String text,List<String> wordList,boolean frost) throws Sine4Exception {
    List<String> words = new ArrayList<>();
    for (String w : text.toLowerCase(Locale.ROOT).trim().split("\\s+")) if (!w.isEmpty()) words.add(w);
    if (words.size() != 25) throw new Sine4Exception("The phrase has " + words.size() + " words; it needs all 25.");
    for (String w : words) if (!wordList.contains(w)) throw new Sine4Exception("\"" + w + "\" isn't one of the phrase words. Check its spelling.");
    if (!checkWord(wordList, words.subList(0, 24),frost).equals(words.get(24))) {
      throw new Sine4Exception("The phrase has a typo: its last word doesn't match the other 24.");
    }
    return join(words);
  }

  /** Returns the 32-byte wallet seed. The caller should wipe it once its keys are derived. */
  public static byte[] unlockSeed(byte[] body, String phrase, List<String> wordList) throws Sine4Exception {
    return unlockSeed(body,phrase,wordList,false);
  }
  private static byte[] unlockSeed(byte[] body,String phrase,List<String> wordList,boolean frost) throws Sine4Exception {
    byte[] salt = Arrays.copyOfRange(body, 1, 17), locked = Arrays.copyOfRange(body, 17, 49), t = {body[0]};
    byte[] k = new byte[64];
    Argon2BytesGenerator argon = new Argon2BytesGenerator();
    argon.init(new Argon2Parameters.Builder(Argon2Parameters.ARGON2_id)
        .withVersion(Argon2Parameters.ARGON2_VERSION_13).withIterations(3).withMemoryAsKB(65536)
        .withParallelism(1).withSalt(salt).build());
    argon.generateBytes(normalizePhrase(phrase, wordList, frost).getBytes(UTF8), k);
    byte[] tag = sha3(Arrays.copyOfRange(k, 32, 64), t, salt, locked);
    for (int i = 0; i < 4; i++) {
      if (tag[i] != body[49 + i]) { Arrays.fill(k, (byte) 0); throw new Sine4Exception("That phrase doesn't unlock this key sound."); }
    }
    byte[] seed = new byte[32];
    for (int i = 0; i < 32; i++) seed[i] = (byte) (locked[i] ^ k[i]);
    Arrays.fill(k, (byte) 0);
    return seed;
  }

  public static int solfeggioOf(byte[] body) { return SOLFEGGIO[body[0] & 0xff]; }

  // Frost.me is a signed, independent messaging key. Legacy imports remain explicit at call sites.
  public static byte[] openWave(byte[] wav, String phrase, List<String> words, boolean allowLegacy)
      throws Sine4Exception {
    final int base=768044, end=base+8+4627+1;
    if (wav.length!=end) {
      if (!allowLegacy) throw new Sine4Exception("Select the original signed Frost.me WAV.");
      Audio old=fromWav(wav);
      return unlockSeed(decodeKey(old.samples,old.rate),phrase,words);
    }
    ByteBuffer v=ByteBuffer.wrap(wav).order(ByteOrder.LITTLE_ENDIAN);
    if (!"FS87".equals(tag(wav,base)) || v.getInt(base+4)!=4627 || wav[end-1]!=0 ||
        v.getInt(4)!=end-8 || !"fmt ".equals(tag(wav,12)) || v.getInt(16)!=16 ||
        v.getShort(20)!=1 || v.getShort(22)!=2 || v.getInt(24)!=48000 ||
        v.getInt(28)!=192000 || v.getShort(32)!=4 || v.getShort(34)!=16 ||
        !"data".equals(tag(wav,36)) || v.getInt(40)!=768000)
      throw new Sine4Exception("Invalid signed WAV.");
    byte[] body=decodeAt(fromWav(wav).samples,0,48000,"FROSTME_SINE4_KEY_V1");
    if (body==null) throw new Sine4Exception("Invalid Frost.me key sound.");
    byte[] seed=unlockSeed(body,phrase,words,true), pq=null;
    boolean valid=false;
    try {
      pq=FrostedPqIdentity.seedFromMaster(seed);
      byte[] prefix="FROSTME_SIGN_V1".getBytes(UTF8);
      byte[] msg=ByteBuffer.allocate(prefix.length+base+8).put(prefix).put(wav,0,base+8).array();
      valid=FrostedPqIdentity.verify(FrostedPqIdentity.publicKey(pq),msg,
          Arrays.copyOfRange(wav,base+8,end-1));
      if(!valid) throw new Sine4Exception("Frost.me signature mismatch.");
      return seed;
    } finally {
      if(pq!=null) Arrays.fill(pq,(byte)0);
      if(!valid) Arrays.fill(seed,(byte)0);
    }
  }
}
