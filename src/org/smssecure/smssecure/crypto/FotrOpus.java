package org.smssecure.smssecure.crypto;

import java.io.ByteArrayOutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

/**
 * Sound keys as .opus files. Opus changes the samples, so the bytes are read back out of the tone itself
 * (1 kHz, 48 samples a bit, flipped for a 1), wherever in the sound it starts. The same rules as
 * assets/frosted/demodulate.js. Pure Java, so it can be tested off the phone.
 */
public final class FotrOpus {
  public  static final int    RATE     = 48000;
  private static final int    BIT      = 48, SHORTEST = 5 + 1 + 16 + 12 + 16, PACKETS_PER_PAGE = 25, PRE_SKIP = 312;
  private static final byte[] MAGIC    = {'F', 'O', 'T', 'R', '1'};
  private static final double[] WAVE   = new double[BIT];
  static { for (int i = 0; i < BIT; i++) WAVE[i] = Math.sin(i * Math.PI / 24); }

  private FotrOpus() {}

  /** Likely sound key packets in 48 kHz mono sound, best first. They differ only in where the sound is taken to end. */
  public static List<byte[]> packets(short[] x) {
    int bits = x.length / BIT - 1;
    if (bits < SHORTEST * 8) return Collections.emptyList();
    int offset = 0, step = Math.max(1, bits / 2000);
    double best = -1;
    for (int o = 0; o < BIT; o++) {
      double score = 0;
      for (int b = 0; b < bits; b += step) score += Math.abs(correlate(x, o + b * BIT));
      if (score > best) { best = score; offset = o; }
    }
    double[] soft = new double[(x.length - offset) / BIT];
    for (int b = 0; b < soft.length; b++) soft[b] = correlate(x, offset + b * BIT);

    for (int start = 0; start + SHORTEST * 8 <= soft.length; start++) {
      int sign = signAt(soft, start);
      if (sign == 0) continue;
      double level = 0;
      for (int i = 0; i < 40; i++) level += Math.abs(soft[start + i]) / 40;
      int end = start + 40;
      while (end < soft.length && Math.abs(soft[end]) > level * 0.35) end++;
      int length = Math.round((end - start) / 8f);
      if (length < SHORTEST) continue;
      List<byte[]> found = new ArrayList<>();
      for (int change : new int[] {0, -1, 1, -2, 2}) {
        int n = length + change;
        if (n < SHORTEST || start + n * 8 > soft.length) continue;
        byte[] packet = new byte[n];
        for (int i = 0; i < n * 8; i++) if (soft[start + i] * sign < 0) packet[i >> 3] |= (byte) (0x80 >> (i & 7));
        found.add(packet);
      }
      return found;
    }
    return Collections.emptyList();
  }

  /** 1 when the magic starts here, -1 when it does and something flipped the sound, 0 when it doesn't. */
  private static int signAt(double[] soft, int start) {
    int sign = soft[start] > 0 ? 1 : -1; // the magic's first bit is 0
    for (int i = 0; i < 40; i++) {
      boolean one = (MAGIC[i >> 3] >> (7 - (i & 7)) & 1) == 1;
      if ((soft[start + i] * sign < 0) != one || soft[start + i] == 0) return 0;
    }
    return sign;
  }

  private static double correlate(short[] x, int at) {
    double sum = 0;
    for (int i = 0; i < BIT; i++) sum += x[at + i] * WAVE[i];
    return sum;
  }

  /** Changes the sample rate. A 1 kHz tone needs nothing finer than straight lines between samples. */
  public static short[] resample(short[] x, int rate) {
    if (rate == RATE || x.length == 0) return x;
    short[] out = new short[(int) ((long) x.length * RATE / rate)];
    for (int i = 0; i < out.length; i++) {
      double at = (double) i * rate / RATE;
      int from = (int) at, to = Math.min(from + 1, x.length - 1);
      out[i] = (short) Math.round(x[from] + (x[to] - x[from]) * (at - from));
    }
    return out;
  }

  /** Wraps an Opus encoder's mono packets in an Ogg file. */
  public static byte[] ogg(List<byte[]> packets, int serial) {
    ByteArrayOutputStream file = new ByteArrayOutputStream();
    byte[] head = ByteBuffer.allocate(19).order(ByteOrder.LITTLE_ENDIAN)
        .put(new byte[] {'O', 'p', 'u', 's', 'H', 'e', 'a', 'd', 1, 1}).putShort((short) PRE_SKIP).putInt(RATE).array();
    byte[] tags = ByteBuffer.allocate(26).order(ByteOrder.LITTLE_ENDIAN)
        .put(new byte[] {'O', 'p', 'u', 's', 'T', 'a', 'g', 's'}).putInt(10)
        .put(new byte[] {'F', 'r', 'o', 's', 't', 'c', 'h', 'a', 'i', 'n'}).array();
    int sequence = 0;
    long granule = 0;
    page(file, Collections.singletonList(head), 0, serial, sequence++, 2);
    page(file, Collections.singletonList(tags), 0, serial, sequence++, 0);
    for (int i = 0; i < packets.size(); i += PACKETS_PER_PAGE) {
      List<byte[]> group = packets.subList(i, Math.min(i + PACKETS_PER_PAGE, packets.size()));
      for (byte[] packet : group) granule += samples(packet);
      page(file, group, granule, serial, sequence++, i + PACKETS_PER_PAGE >= packets.size() ? 4 : 0);
    }
    return file.toByteArray();
  }

  /** How long an Opus packet plays, in samples at 48 kHz (RFC 6716, section 3.1). */
  static int samples(byte[] packet) {
    int config = (packet[0] & 0xff) >> 3, code = packet[0] & 3, frame;
    if (config < 12) frame = new int[] {480, 960, 1920, 2880}[config & 3];
    else if (config < 16) frame = (config & 1) == 0 ? 480 : 960;
    else frame = 120 << (config & 3);
    return frame * (code == 0 ? 1 : code < 3 ? 2 : packet[1] & 63);
  }

  private static void page(ByteArrayOutputStream file, List<byte[]> packets, long granule, int serial, int sequence, int flags) {
    ByteArrayOutputStream lacing = new ByteArrayOutputStream(), body = new ByteArrayOutputStream();
    for (byte[] packet : packets) {
      for (int i = 0; i < packet.length / 255; i++) lacing.write(255);
      lacing.write(packet.length % 255);
      body.write(packet, 0, packet.length);
    }
    if (lacing.size() > 255) throw new IllegalArgumentException("Opus packets too large for one page");
    byte[] page = ByteBuffer.allocate(27 + lacing.size() + body.size()).order(ByteOrder.LITTLE_ENDIAN)
        .put(new byte[] {'O', 'g', 'g', 'S', 0, (byte) flags}).putLong(granule).putInt(serial).putInt(sequence).putInt(0)
        .put((byte) lacing.size()).put(lacing.toByteArray()).put(body.toByteArray()).array();
    int crc = 0;
    for (byte b : page) {
      crc ^= (b & 0xff) << 24;
      for (int i = 0; i < 8; i++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
    }
    ByteBuffer.wrap(page).order(ByteOrder.LITTLE_ENDIAN).putInt(22, crc);
    file.write(page, 0, page.length);
  }
}
