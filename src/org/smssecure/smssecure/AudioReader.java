package org.smssecure.smssecure;

import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;

import java.io.IOException;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;
import java.util.Arrays;

/** Decodes Opus, M4A, MP3 and whatever else this phone can play, mixed down to one channel. */
final class AudioReader {
  /** The message explains the problem to the user. */
  static final class Unreadable extends Exception { Unreadable(String message) { super(message); } }

  final short[] pcm;
  final int     rate;

  private AudioReader(short[] pcm, int rate) { this.pcm = pcm; this.rate = rate; }

  /** Takes an extractor with its source set, and releases it. */
  static AudioReader read(MediaExtractor extractor, int maxSeconds) throws IOException, Unreadable {
    MediaCodec codec = null;
    try {
      MediaFormat format = null;
      for (int i = 0; i < extractor.getTrackCount() && format == null; i++) {
        MediaFormat f = extractor.getTrackFormat(i);
        if (f.getString(MediaFormat.KEY_MIME).startsWith("audio/")) { format = f; extractor.selectTrack(i); }
      }
      if (format == null) throw new Unreadable("This file has no sound in it.");
      codec = MediaCodec.createDecoderByType(format.getString(MediaFormat.KEY_MIME));
      codec.configure(format, null, null, 0);
      codec.start();

      int channels = format.getInteger(MediaFormat.KEY_CHANNEL_COUNT), rate = format.getInteger(MediaFormat.KEY_SAMPLE_RATE);
      short[] pcm = new short[rate * 30];
      int length = 0;
      ByteBuffer[] inputs = codec.getInputBuffers(), outputs = codec.getOutputBuffers();
      MediaCodec.BufferInfo info = new MediaCodec.BufferInfo();
      boolean fed = false, done = false;
      long lastProgress = System.currentTimeMillis();
      while (!done) {
        if (!fed) {
          int in = codec.dequeueInputBuffer(5000);
          if (in >= 0) {
            inputs[in].clear();
            int n = extractor.readSampleData(inputs[in], 0);
            fed = n < 0;
            codec.queueInputBuffer(in, 0, Math.max(n, 0), fed ? 0 : extractor.getSampleTime(), fed ? MediaCodec.BUFFER_FLAG_END_OF_STREAM : 0);
            if (!fed) extractor.advance();
          }
        }
        int out = codec.dequeueOutputBuffer(info, 5000);
        if (out == MediaCodec.INFO_OUTPUT_BUFFERS_CHANGED) {
          outputs = codec.getOutputBuffers();
        } else if (out == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED) {
          MediaFormat f = codec.getOutputFormat();
          channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT);
          rate     = f.getInteger(MediaFormat.KEY_SAMPLE_RATE);
        } else if (out >= 0) {
          ByteBuffer b = outputs[out].duplicate();
          b.position(info.offset);
          b.limit(info.offset + info.size);
          ShortBuffer s = b.slice().order(ByteOrder.nativeOrder()).asShortBuffer();
          int frames = s.remaining() / channels;
          if (length + frames > (long) rate * maxSeconds) throw new Unreadable("This audio is too long.");
          if (length + frames > pcm.length) pcm = Arrays.copyOf(pcm, Math.max(length + frames, pcm.length * 2));
          for (int i = 0; i < frames; i++) {
            int sum = 0;
            for (int c = 0; c < channels; c++) sum += s.get();
            pcm[length++] = (short) (sum / channels);
          }
          codec.releaseOutputBuffer(out, false);
          done = (info.flags & MediaCodec.BUFFER_FLAG_END_OF_STREAM) != 0;
          lastProgress = System.currentTimeMillis();
        }
        if (System.currentTimeMillis() - lastProgress > 15000) throw new IOException("Decoder stalled");
      }
      return new AudioReader(Arrays.copyOf(pcm, length), rate);
    } finally {
      if (codec != null) codec.release();
      extractor.release();
    }
  }
}
