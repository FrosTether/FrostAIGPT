package org.smssecure.smssecure.crypto;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.charset.Charset;
import java.util.Arrays;
import java.util.Comparator;
import java.util.zip.CRC32;

/**
 * Carries bytes as sound that still decodes after a chat app has recompressed it.
 *
 * Unlike FrostOpus and fOTR WAVs, which need the exact original file, this puts the data in the
 * sound itself: 96 tones between 0.6 and 3.9 kHz, DQPSK between neighbouring symbols, and
 * Reed-Solomon (255,127) across the whole recording. The tones are spaced apart on purpose:
 * packed closer they sound like noise, which AAC and Opus throw away and replace with their own.
 * It offers no secrecy; see FrostAudio.
 *
 *   sound   = silence | rising chirp | header | data | silence
 *   header  = "FA" | version | type | payload length (4), Reed-Solomon (48,8), always in layout V1
 *   data    = payload | CRC-32, whitened, Reed-Solomon coded and interleaved
 *
 * We send version 2 and also read version 1, which app version 227 sends. Changing a layout makes
 * old recordings unreadable, so add a new version instead. The header never moves, so an old app
 * can always tell the user that audio came from a newer one.
 *
 * Pure Java, so it can be tested off the phone.
 */
public final class FrostAudioModem {

  /** No signal, or too much damage to repair. Says nothing about who the sound was for. */
  public static final class UnreadableException extends Exception {
    UnreadableException(String why) { super(why); }
  }

  public static final class Frame {
    public final int    type;
    public final byte[] payload;
    Frame(int type, byte[] payload) { this.type = type; this.payload = payload; }
  }

  public static final int RATE        = 48000;
  public static final int MAX_PAYLOAD = 32 * 1024;

  /** How one version lays its bits out over time and pitch. */
  private static final class Layout {
    final int fft, symbol, firstBin, carriers, bits, parity, data;
    final boolean scatter;

    Layout(int fft, int firstBin, int carriers, int parity, boolean scatter) {
      this.fft = fft; this.symbol = fft + PREFIX; this.firstBin = firstBin;
      this.carriers = carriers; this.bits = carriers * 2; this.scatter = scatter;
      this.parity = parity; this.data = CODE - parity;
    }

    int bin(int carrier)      { return firstBin + SPACING * carrier; }
    int symbols(int bytes)    { return (bytes * 8 + bits - 1) / bits; }
    int blocks(int payload)   { return (payload + 4 + data - 1) / data; }

    /**
     * Which of the symbol's bit pairs this tone carries. Version 1 kept a fixed order, so with some
     * message lengths a whole code word sat on the same few tones and died with them. Version 2
     * shifts the order, by whole bytes, in every symbol.
     */
    int pair(int symbol, int carrier) {
      if (!scatter) return carrier;
      int h = symbol * 0x9e3779b1;
      h = (h ^ (h >>> 15)) * 0x85ebca77;
      h ^= h >>> 13;
      return (carrier + (h >>> 1) % (carriers / 4) * 4) % carriers;
    }
  }

  private static final int PREFIX = 256, SPACING = 3;
  private static final Layout V1 = new Layout(2048, 33, 60, 96, false),
                              V2 = new Layout(4096, 50, 96, 128, true);
  private static final int CHIRP = 5760, GAP = 960, EDGE = 4800;
  private static final int CODE = 255;
  private static final int HEADER = 8, HEADER_CODE = 48;
  private static final int SEARCH = 1 << 19;       // the chirp must start in the first ~10 seconds
  private static final double LEVEL = 5200, CLIP = 3.2;
  private static final Charset ASCII = Charset.forName("US-ASCII");

  private FrostAudioModem() {}

  // ---- Bytes to sound ----

  public static byte[] toWav(int type, byte[] payload) {
    return wav(modulate(type, payload));
  }

  /** Length of the sound a payload of this size makes. */
  public static double seconds(int payloadLength) { return samples(payloadLength) / (double) RATE; }

  private static int samples(int payloadLength) {
    return EDGE + CHIRP + GAP + (1 + V1.symbols(HEADER_CODE)) * V1.symbol
        + (1 + V2.symbols(V2.blocks(payloadLength) * CODE)) * V2.symbol + EDGE;
  }

  static short[] modulate(int type, byte[] payload) {
    if (type < 0 || type > 255 || payload.length < 1 || payload.length > MAX_PAYLOAD) {
      throw new IllegalArgumentException("Payload length");
    }
    byte[] header = ByteBuffer.allocate(HEADER).put((byte) 'F').put((byte) 'A').put((byte) 2)
                              .put((byte) type).putInt(payload.length).array();
    int blocks = V2.blocks(payload.length);
    byte[] plain = Arrays.copyOf(payload, blocks * V2.data);
    ByteBuffer.wrap(plain).putInt(payload.length, crc(payload));
    whiten(plain);
    byte[] mixed = new byte[blocks * CODE];
    for (int b = 0; b < blocks; b++) {
      byte[] code = ReedSolomon.encode(Arrays.copyOfRange(plain, b * V2.data, (b + 1) * V2.data), V2.parity);
      for (int i = 0; i < CODE; i++) mixed[i * blocks + b] = code[i];
    }

    short[] out = new short[samples(payload.length)];
    double[] chirp = chirp();
    for (int i = 0; i < CHIRP; i++) out[EDGE + i] = (short) Math.round(12000 * chirp[i]);
    int at = write(out, EDGE + CHIRP + GAP, V1, ReedSolomon.encode(header, HEADER_CODE - HEADER));
    write(out, at, V2, mixed);
    return out;
  }

  /** Writes a reference symbol and then the bytes, and returns where the sound ends. */
  private static int write(short[] out, int at, Layout layout, byte[] bytes) {
    int fft = layout.fft, carriers = layout.carriers, symbols = layout.symbols(bytes.length);
    int[] phase = new int[carriers];
    double[] re = new double[fft], im = new double[fft];
    double scale = LEVEL / Math.sqrt(carriers / 2.0), limit = LEVEL * CLIP;
    for (int s = -1; s < symbols; s++) {
      Arrays.fill(re, 0);
      Arrays.fill(im, 0);
      for (int c = 0; c < carriers; c++) {
        if (s >= 0) {
          int pair = s * carriers + layout.pair(s, c);
          int two = pair < bytes.length * 4 ? bytes[pair >> 2] >> (6 - 2 * (pair & 3)) & 3 : 0;
          phase[c] = (phase[c] + (two ^ (two >> 1))) & 3;
        }
        // Quadratic phases keep the peak of all the summed tones low.
        double angle = phase[c] * Math.PI / 2 + Math.PI * c * c / carriers;
        re[layout.bin(c)] = Math.cos(angle);
        im[layout.bin(c)] = Math.sin(angle);
      }
      fft(re, im, true);
      for (int i = 0; i < layout.symbol; i++) {
        double v = re[(i + fft - PREFIX) % fft] * scale;
        out[at++] = (short) Math.round(Math.max(-limit, Math.min(limit, v)));
      }
    }
    return at;
  }

  // ---- Sound to bytes ----

  public static Frame fromWav(byte[] file) throws UnreadableException {
    if (file.length < 44 || !"RIFF".equals(new String(file, 0, 4, ASCII)) || !"WAVE".equals(new String(file, 8, 4, ASCII))) {
      throw new UnreadableException("Not a WAV file.");
    }
    ByteBuffer b = ByteBuffer.wrap(file).order(ByteOrder.LITTLE_ENDIAN);
    int channels = 0, rate = 0;
    long p = 12;
    while (p <= file.length - 8) {
      String id = new String(file, (int) p, 4, ASCII);
      long size = b.getInt((int) p + 4) & 0xffffffffL, room = file.length - p - 8;
      if ("fmt ".equals(id) && size >= 16 && room >= 16) {
        channels = b.getShort((int) p + 10);
        rate     = b.getInt((int) p + 12);
        if (b.getShort((int) p + 22) != 16) throw new UnreadableException("Only 16-bit WAV files are supported.");
      } else if ("data".equals(id)) {
        if (channels < 1) break;
        short[] pcm = new short[(int) (Math.min(size, room) / 2)];
        b.position((int) p + 8);
        b.asShortBuffer().get(pcm);
        return demodulate(pcm, channels, rate);
      }
      p += 8 + size + (size & 1);
    }
    throw new UnreadableException("This WAV has no sound data.");
  }

  /** Reads 16-bit samples as any decoder returns them, at any common rate or channel count. */
  public static Frame demodulate(short[] pcm, int channels, int rate) throws UnreadableException {
    if (channels < 1 || channels > 8 || rate < 12000 || rate > 192000) throw new UnreadableException("Unsupported audio format.");
    float[] mono = new float[pcm.length / channels];
    for (int i = 0; i < mono.length; i++) {
      float sum = 0;
      for (int c = 0; c < channels; c++) sum += pcm[i * channels + c];
      mono[i] = sum / channels;
    }
    float[] x = resample(mono, rate);
    int start = findChirp(x) + CHIRP + GAP;

    Reader reader = new Reader(x, start, V1);
    byte[] header = repair(reader.bytes(HEADER_CODE), 0, 1, HEADER_CODE, HEADER_CODE - HEADER);
    if (header == null || header[0] != 'F' || header[1] != 'A') throw new UnreadableException("No Frosted audio found.");
    if (header[2] != 1 && header[2] != 2) throw new UnreadableException("This audio was made by a newer app.");
    int length = ByteBuffer.wrap(header).getInt(4);
    if (length < 1 || length > MAX_PAYLOAD) throw new UnreadableException("No Frosted audio found.");

    Layout layout = header[2] == 1 ? V1 : V2;
    // Version 1 data follows straight on from the header, on the same tones.
    if (layout != V1) reader = new Reader(x, start + (1 + V1.symbols(HEADER_CODE)) * V1.symbol, layout);
    int blocks = layout.blocks(length);
    Heard mixed = reader.bytes(blocks * CODE);
    byte[] plain = new byte[blocks * layout.data];
    for (int b = 0; b < blocks; b++) {
      byte[] data = repair(mixed, b, blocks, CODE, layout.parity);
      if (data == null) throw new UnreadableException("The audio was damaged too much on the way.");
      System.arraycopy(data, 0, plain, b * layout.data, layout.data);
    }
    whiten(plain);
    byte[] payload = Arrays.copyOf(plain, length);
    if (ByteBuffer.wrap(plain).getInt(length) != crc(payload)) {
      throw new UnreadableException("The audio was damaged too much on the way.");
    }
    return new Frame(header[3] & 255, payload);
  }

  /** Bytes as heard, and how clearly each one was heard. */
  private static final class Heard {
    final byte[]  bytes;
    final float[] clarity;
    Heard(byte[] bytes, float[] clarity) { this.bytes = bytes; this.clarity = clarity; }
  }

  /**
   * Repairs one interleaved code word. A byte known to be doubtful costs half as much parity as
   * an unknown error, so when plain decoding fails we give up on the least clear bytes and retry.
   */
  private static byte[] repair(Heard heard, int from, int step, int length, int parity) {
    byte[] code = new byte[length];
    final float[] clarity = new float[length];
    Integer[] order = new Integer[length];
    for (int i = 0; i < length; i++) {
      code[i]    = heard.bytes[from + i * step];
      clarity[i] = heard.clarity[from + i * step];
      order[i]   = i;
    }
    Arrays.sort(order, new Comparator<Integer>() {
      @Override public int compare(Integer a, Integer b) { return Float.compare(clarity[a], clarity[b]); }
    });
    for (int eighths = 0; eighths <= 7; eighths++) {
      int[] doubtful = new int[parity * eighths / 8];
      for (int i = 0; i < doubtful.length; i++) doubtful[i] = order[i];
      byte[] data = ReedSolomon.decode(code, parity, doubtful);
      if (data != null) return data;
    }
    return null;
  }

  private static final class Reader {
    private final float[]  x;
    private final Layout   layout;
    private final double[] re, im, lastRe, lastIm;
    private int at;

    /** Starts at a reference symbol. */
    Reader(float[] x, int start, Layout layout) throws UnreadableException {
      this.x      = x;
      this.layout = layout;
      this.re     = new double[layout.fft];
      this.im     = new double[layout.fft];
      this.lastRe = new double[layout.carriers];
      this.lastIm = new double[layout.carriers];
      // Read from the middle of the cyclic prefix, so small timing errors do no harm.
      this.at = start + PREFIX / 2;
      next();
    }

    private void next() throws UnreadableException {
      if (at + layout.fft > x.length) throw new UnreadableException("The audio was cut short.");
      for (int i = 0; i < layout.fft; i++) { re[i] = x[at + i]; im[i] = 0; }
      fft(re, im, false);
      at += layout.symbol;
    }

    private void remember() {
      for (int c = 0; c < layout.carriers; c++) { lastRe[c] = re[layout.bin(c)]; lastIm[c] = im[layout.bin(c)]; }
    }

    Heard bytes(int length) throws UnreadableException {
      int symbols = layout.symbols(length);
      // Refuse early, so a false header cannot make us allocate much.
      if (at + (long) (symbols - 1) * layout.symbol + layout.fft > x.length) throw new UnreadableException("The audio was cut short.");
      byte[] out = new byte[length];
      float[] clarity = new float[length];
      Arrays.fill(clarity, Float.MAX_VALUE);
      for (int s = 0; s < symbols; s++) {
        remember();
        next();
        for (int c = 0; c < layout.carriers; c++) {
          int pair = s * layout.carriers + layout.pair(s, c);
          if (pair >= length * 4) continue;
          double r = re[layout.bin(c)], i = im[layout.bin(c)];
          double dr = r * lastRe[c] + i * lastIm[c], di = i * lastRe[c] - r * lastIm[c];
          int turn = Math.abs(dr) >= Math.abs(di) ? (dr >= 0 ? 0 : 2) : (di >= 0 ? 1 : 3);
          double power = r * r + i * i + lastRe[c] * lastRe[c] + lastIm[c] * lastIm[c];
          // Each byte is four turns, on neighbouring tones that tend to suffer together.
          out[pair >> 2] |= (turn ^ (turn >> 1)) << (6 - 2 * (pair & 3));
          clarity[pair >> 2] = Math.min(clarity[pair >> 2], (float) (Math.abs(Math.abs(dr) - Math.abs(di)) / (power + 1e-9)));
        }
      }
      return new Heard(out, clarity);
    }
  }

  private static int findChirp(float[] x) throws UnreadableException {
    int size = 1 << 15;
    while (size < SEARCH && size < x.length + CHIRP) size <<= 1;
    double[] re = new double[size], im = new double[size], cr = new double[size], ci = new double[size];
    for (int i = 0; i < Math.min(size - CHIRP, x.length); i++) re[i] = x[i];
    System.arraycopy(chirp(), 0, cr, 0, CHIRP);
    fft(re, im, false);
    fft(cr, ci, false);
    for (int i = 0; i < size; i++) {
      double r = re[i] * cr[i] + im[i] * ci[i], m = im[i] * cr[i] - re[i] * ci[i];
      re[i] = r;
      im[i] = m;
    }
    fft(re, im, true);
    int best = 0;
    for (int i = 1; i < size - CHIRP; i++) if (re[i] > re[best]) best = i;
    if (!(re[best] > 0)) throw new UnreadableException("No Frosted audio found.");
    return best;
  }

  private static double[] chirp() {
    double[] out = new double[CHIRP];
    double length = CHIRP / (double) RATE, from = 800, to = 5400;
    for (int i = 0; i < CHIRP; i++) {
      double t = i / (double) RATE, fade = Math.min(1, Math.min(i, CHIRP - 1 - i) / 240.0);
      out[i] = fade * Math.sin(2 * Math.PI * (from * t + (to - from) * t * t / (2 * length)));
    }
    return out;
  }

  private static float[] resample(float[] x, int rate) {
    if (rate == RATE) return x;
    int n = (int) ((long) x.length * RATE / rate), half = 16;
    double cut = Math.min(1, RATE / (double) rate);
    int reach = (int) Math.ceil(half / cut);
    float[] out = new float[n];
    for (int i = 0; i < n; i++) {
      double at = i * (double) rate / RATE;
      int mid = (int) at;
      double sum = 0;
      for (int j = Math.max(0, mid - reach + 1); j <= Math.min(x.length - 1, mid + reach); j++) {
        double d = at - j, w = d / reach;
        if (Math.abs(w) >= 1) continue;
        double s = Math.abs(d) < 1e-9 ? cut : Math.sin(Math.PI * d * cut) / (Math.PI * d);
        sum += x[j] * s * (0.5 + 0.5 * Math.cos(Math.PI * w));
      }
      out[i] = (float) sum;
    }
    return out;
  }

  // ---- Small helpers ----

  private static int crc(byte[] data) {
    CRC32 crc = new CRC32();
    crc.update(data, 0, data.length);
    return (int) crc.getValue();
  }

  /** Fixed public pattern, so runs of equal bytes don't become a steady tone. Not encryption. */
  private static void whiten(byte[] data) {
    int s = 0x1f2e3d4c;
    for (int i = 0; i < data.length; i++) {
      s ^= s << 13; s ^= s >>> 17; s ^= s << 5;
      data[i] ^= (byte) (s >>> 11);
    }
  }

  private static byte[] wav(short[] pcm) {
    ByteBuffer b = ByteBuffer.allocate(44 + pcm.length * 2).order(ByteOrder.LITTLE_ENDIAN);
    b.put("RIFF".getBytes(ASCII)).putInt(36 + pcm.length * 2).put("WAVEfmt ".getBytes(ASCII));
    b.putInt(16).putShort((short) 1).putShort((short) 1).putInt(RATE).putInt(RATE * 2).putShort((short) 2).putShort((short) 16);
    b.put("data".getBytes(ASCII)).putInt(pcm.length * 2);
    b.asShortBuffer().put(pcm);
    return b.array();
  }

  /** In-place radix-2 transform, unscaled in both directions. */
  private static void fft(double[] re, double[] im, boolean inverse) {
    int n = re.length;
    for (int i = 1, j = 0; i < n; i++) {
      int bit = n >> 1;
      for (; (j & bit) != 0; bit >>= 1) j ^= bit;
      j ^= bit;
      if (i < j) {
        double t = re[i]; re[i] = re[j]; re[j] = t;
        t = im[i]; im[i] = im[j]; im[j] = t;
      }
    }
    double[] cos = new double[n / 2], sin = new double[n / 2];
    for (int i = 0; i < n / 2; i++) {
      cos[i] = Math.cos(2 * Math.PI * i / n);
      sin[i] = (inverse ? 1 : -1) * Math.sin(2 * Math.PI * i / n);
    }
    for (int len = 2; len <= n; len <<= 1) {
      int half = len / 2, step = n / len;
      for (int i = 0; i < n; i += len) {
        for (int k = 0; k < half; k++) {
          int a = i + k, b = a + half;
          double wr = cos[k * step], wi = sin[k * step];
          double r = re[b] * wr - im[b] * wi, m = re[b] * wi + im[b] * wr;
          re[b] = re[a] - r; im[b] = im[a] - m;
          re[a] += r;        im[a] += m;
        }
      }
    }
  }

  /** Systematic Reed-Solomon over GF(256), polynomial 0x11d, roots 2^0 onwards. */
  private static final class ReedSolomon {
    private static final int[] EXP = new int[512], LOG = new int[256];
    static {
      int v = 1;
      for (int i = 0; i < 255; i++) {
        EXP[i] = EXP[i + 255] = v;
        LOG[v] = i;
        v = (v << 1) ^ ((v & 128) != 0 ? 0x11d : 0);
      }
    }

    private static int mul(int a, int b) { return a == 0 || b == 0 ? 0 : EXP[LOG[a] + LOG[b]]; }
    private static int inverse(int a)    { return EXP[255 - LOG[a]]; }

    static byte[] encode(byte[] data, int parity) {
      int[] gen = {1};
      for (int i = 0; i < parity; i++) {
        int[] next = new int[gen.length + 1];
        for (int j = 0; j < gen.length; j++) {
          next[j]     ^= gen[j];
          next[j + 1] ^= mul(gen[j], EXP[i]);
        }
        gen = next;
      }
      int[] rest = new int[data.length + parity];
      for (int i = 0; i < data.length; i++) rest[i] = data[i] & 255;
      for (int i = 0; i < data.length; i++) {
        int lead = rest[i];
        if (lead != 0) for (int j = 0; j < gen.length; j++) rest[i + j] ^= mul(gen[j], lead);
      }
      byte[] out = Arrays.copyOf(data, data.length + parity);
      for (int i = data.length; i < out.length; i++) out[i] = (byte) rest[i];
      return out;
    }

    /**
     * Returns the data bytes, or null when there is more damage than the parity can repair:
     * twice the unknown errors plus the doubtful positions must not exceed it.
     */
    static byte[] decode(byte[] received, int parity, int[] doubtful) {
      int n = received.length;
      int[] code = new int[n];
      for (int i = 0; i < n; i++) code[i] = received[i] & 255;
      int[] syndromes = syndromes(code, parity);
      if (!zero(syndromes)) {
        // Berlekamp-Massey: sigma[i] is the coefficient of x^i of the error locator.
        // It starts out covering the doubtful positions and grows to include the unknown ones.
        int known = doubtful.length;
        int[] sigma = new int[parity + 1];
        sigma[0] = 1;
        for (int d : doubtful) {
          int x = EXP[(n - 1 - d) % 255];
          for (int i = parity; i > 0; i--) sigma[i] ^= mul(x, sigma[i - 1]);
        }
        int[] prev = sigma.clone();
        int errors = known, shift = 1, last = 1;
        for (int k = known; k < parity; k++) {
          int d = syndromes[k];
          for (int i = 1; i <= errors; i++) d ^= mul(sigma[i], syndromes[k - i]);
          if (d == 0) { shift++; continue; }
          int[] saved = sigma.clone();
          int factor = mul(d, inverse(last));
          for (int i = shift; i <= parity; i++) sigma[i] ^= mul(factor, prev[i - shift]);
          if (2 * errors <= k + known) { errors = k + 1 + known - errors; prev = saved; last = d; shift = 1; }
          else shift++;
        }
        if (2 * errors > parity + known) return null;

        int[] omega = new int[parity];
        for (int i = 0; i < parity; i++) {
          for (int j = 0; j <= Math.min(i, errors); j++) omega[i] ^= mul(sigma[j], syndromes[i - j]);
        }
        int found = 0;
        for (int i = 0; i < n; i++) {
          int power = n - 1 - i, xInv = EXP[(255 - power % 255) % 255];
          if (eval(sigma, errors, xInv) != 0) continue;
          int slope = 0;
          for (int j = 1; j <= errors; j += 2) slope ^= mul(sigma[j], EXP[LOG[xInv] * (j - 1) % 255]);
          if (slope == 0) return null;
          code[i] ^= mul(EXP[power % 255], mul(eval(omega, parity - 1, xInv), inverse(slope)));
          found++;
        }
        if (found != errors || !zero(syndromes(code, parity))) return null;
      }
      byte[] out = new byte[n - parity];
      for (int i = 0; i < out.length; i++) out[i] = (byte) code[i];
      return out;
    }

    private static int eval(int[] poly, int degree, int x) {
      int v = 0;
      for (int i = degree; i >= 0; i--) v = mul(v, x) ^ poly[i];
      return v;
    }

    private static int[] syndromes(int[] code, int parity) {
      int[] out = new int[parity];
      for (int i = 0; i < parity; i++) for (int c : code) out[i] = mul(out[i], EXP[i]) ^ c;
      return out;
    }

    private static boolean zero(int[] values) {
      for (int v : values) if (v != 0) return false;
      return true;
    }
  }
}
