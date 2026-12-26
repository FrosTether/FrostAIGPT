package org.smssecure.smssecure;

import android.content.Context;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.os.Build;
import android.util.Log;

import org.smssecure.smssecure.crypto.FotrOpus;
import org.smssecure.smssecure.crypto.FotrSoundKey;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.security.GeneralSecurityException;
import java.security.SecureRandom;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;

/** Sound keys as files: saved as real .opus, and opened from .opus, the older WAVs, or a re-encoded copy. */
final class FotrSound {
  private static final String TAG  = FotrSound.class.getSimpleName();
  private static final String OPUS = "audio/opus";

  private FotrSound() {}

  static boolean isWav(byte[] file)  { return starts(file, "RIFF"); }
  static boolean isOpus(byte[] file) { return starts(file, "OggS"); }

  private static boolean starts(byte[] file, String magic) {
    for (int i = 0; i < 4; i++) if (file.length < 44 || file[i] != magic.charAt(i)) return false;
    return true;
  }

  /** The file type to save as. The wrong one makes Android add a second ending to the name. */
  static String type(byte[] file) {
    if (!isOpus(file)) return "audio/wav";
    String type = android.webkit.MimeTypeMap.getSingleton().getMimeTypeFromExtension("opus");
    return type == null ? "application/octet-stream" : type;
  }

  static byte[] open(Context context, byte[] file, char[] passphrase)
      throws FotrSoundKey.NotASoundKeyException, FotrSoundKey.WrongPassphraseException, GeneralSecurityException
  {
    if (isWav(file)) return FotrSoundKey.open(file, passphrase);
    try {
      return FotrSoundKey.openPackets(packets(context, file), passphrase);
    } catch (IOException | AudioReader.Unreadable | IllegalStateException e) {
      throw new FotrSoundKey.NotASoundKeyException("This phone can't read that sound file.");
    }
  }

  /**
   * The same key as an .opus file, or the WAV it was given if this phone can't encode Opus (before Android 10).
   * The key is read back out of the new file first, so what gets saved is known to open.
   */
  static byte[] toFile(Context context, byte[] wav) {
    if (Build.VERSION.SDK_INT < 29) return wav;
    try {
      byte[] opus = encode(wav);
      List<byte[]> back = packets(context, opus);
      byte[] want = FotrSoundKey.packetOf(wav);
      for (byte[] packet : back) if (Arrays.equals(packet, want)) return opus;
      Log.w(TAG, "The Opus copy didn't read back; keeping WAV");
    } catch (Exception e) {
      Log.w(TAG, "No Opus copy; keeping WAV", e);
    }
    return wav;
  }

  private static List<byte[]> packets(Context context, byte[] file) throws IOException, AudioReader.Unreadable {
    // Older Android can only decode from a file. It holds what the person picked: still locked by the passphrase.
    File copy = File.createTempFile("sound", ".key", context.getCacheDir());
    try {
      try (FileOutputStream out = new FileOutputStream(copy)) { out.write(file); }
      MediaExtractor extractor = new MediaExtractor();
      try (FileInputStream in = new FileInputStream(copy)) { extractor.setDataSource(in.getFD()); }
      catch (IOException e) { extractor.release(); throw e; }
      AudioReader sound = AudioReader.read(extractor, 120);
      return FotrOpus.packets(FotrOpus.resample(sound.pcm, sound.rate));
    } finally {
      if (!copy.delete()) Log.w(TAG, "Temporary copy not deleted");
    }
  }

  private static byte[] encode(byte[] wav) throws IOException {
    MediaFormat format = MediaFormat.createAudioFormat(OPUS, FotrOpus.RATE, 1);
    format.setInteger(MediaFormat.KEY_BIT_RATE, 64000);
    MediaCodec codec = MediaCodec.createEncoderByType(OPUS);
    try {
      codec.configure(format, null, null, MediaCodec.CONFIGURE_FLAG_ENCODE);
      codec.start();
      List<byte[]> packets = new ArrayList<>();
      MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
      // A tenth of a second of silence at each end, so the encoder's delay can't cut into the first or last bit.
      int pad = FotrOpus.RATE / 10 * 2;
      byte[] pcm = new byte[wav.length - 44 + pad * 2];
      System.arraycopy(wav, 44, pcm, pad, wav.length - 44);
      int at = 0;
      boolean fed = false, done = false;
      long lastProgress = System.currentTimeMillis();
      while (!done) {
        int in = fed ? -1 : codec.dequeueInputBuffer(5000);
        if (in >= 0) {
          ByteBuffer buffer = codec.getInputBuffer(in);
          buffer.clear();
          int n = Math.min(buffer.remaining() & ~1, pcm.length - at);
          buffer.order(ByteOrder.nativeOrder()).put(pcm, at, n);
          fed = at + n == pcm.length;
          codec.queueInputBuffer(in, 0, n, at / 2 * 1000000L / FotrOpus.RATE, fed ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
          at += n;
        }
        int out = codec.dequeueOutputBuffer(info, 5000);
        if (out >= 0) {
          if (info.size > 0 && (info.flags & MediaCodec.BUFFER_FLAG_CODEC_CONFIG) == 0) {
            ByteBuffer buffer = codec.getOutputBuffer(out);
            byte[] packet = new byte[info.size];
            buffer.position(info.offset);
            buffer.get(packet);
            packets.add(packet);
          }
          done = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
          codec.releaseOutputBuffer(out, false);
          lastProgress = System.currentTimeMillis();
        }
        if (System.currentTimeMillis() - lastProgress > 15000) throw new IOException("Encoder stalled");
      }
      if (packets.isEmpty()) throw new IOException("Encoder gave nothing");
      return FotrOpus.ogg(packets, new SecureRandom().nextInt());
    } finally {
      codec.release();
    }
  }
}
