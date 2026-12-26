package org.smssecure.smssecure;

import android.app.Activity;
import android.app.ProgressDialog;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.MediaCodec;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.media.MediaPlayer;
import android.media.MediaRecorder;
import android.net.Uri;
import android.support.v4.app.ActivityCompat;
import android.support.v4.content.ContextCompat;
import android.support.v7.app.AlertDialog;
import android.text.InputType;
import android.text.format.DateUtils;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.Toast;

import org.smssecure.smssecure.crypto.FrostAudio;
import org.smssecure.smssecure.crypto.FrostAudioModem;
import org.smssecure.smssecure.crypto.IdentityKeyUtil;
import org.smssecure.smssecure.crypto.MasterSecret;
import org.smssecure.smssecure.crypto.storage.SilencePqStore;
import org.smssecure.smssecure.util.Base64;
import org.smssecure.smssecure.util.FileProviderUtil;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.nio.ShortBuffer;
import java.util.Arrays;
import java.util.TreeMap;

/**
 * The Meta tab's encrypted audio: makes a sound file to send through Messenger (or anything
 * else that takes audio) and opens the ones that come back. We never touch Facebook accounts.
 */
final class FrostAudioFlow {
  private static final int PICK = 0x3E16, MICROPHONE = 0x3E15;
  private static final int MAX_FILE = 40 * 1024 * 1024, MAX_SECONDS = 240, VOICE_MS = 20000;
  private static final String CONTACTS = "frosted_audio_contacts";

  private final Activity     a;
  private final MasterSecret master;
  private final int          sub;
  private MediaRecorder      recorder;
  private File               recording;
  private MediaPlayer        player;
  private boolean            busy, closed;

  FrostAudioFlow(Activity activity, MasterSecret secret, int subscription) {
    a = activity; master = secret; sub = subscription;
  }

  void close() {
    closed = true;
    stopRecorder();
    deleteRecording();
    stopPlayer();
  }

  // ---- Making audio ----

  private static final int PICK_OPUS=0x3E18;
  private byte[] carrier(String ext) throws IOException {
    try(InputStream in=a.getAssets().open("frostopus/carrier."+ext)){return readAll(in,33000);}
  }
  private org.smssecure.smssecure.crypto.FrostOpus codec() throws IOException {
    return new org.smssecure.smssecure.crypto.FrostOpus(carrier("opus"),carrier("wav"));
  }
  static String safety(FrostAudio.Address addr){
    StringBuilder code=new StringBuilder();
    byte[] hash=addr.hash();
    for(int i=0;i<16;i++){
      if(i>0&&i%2==0)code.append(' ');
      code.append(String.format(java.util.Locale.US,"%02X",hash[i]&255));
    }
    return code.toString();
  }
  void shareOpus(){
    work("Preparing FrostOpus…",()->{
      byte[] secret=seed();
      try{
        FrostAudio.Address addr=own(secret);
        File file=write("frosted-public.opus",codec().wrap(addr.encode()));
        a.runOnUiThread(()->{
          if(!closed)new AlertDialog.Builder(a).setTitle("Share public FrostOpus key")
            .setMessage("Compare this safety code on another channel. Send the original file without converting it.\n\n"+safety(addr))
            .setPositiveButton("Share file",(d,w)->share(file)).setNegativeButton("Cancel",null).show();
        });
      }finally{Arrays.fill(secret,(byte)0);}
    });
  }
  void pickOpus(){
    try{a.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*"),PICK_OPUS);}
    catch(Exception e){note("No document picker available.");}
  }

  void shareAddress() {
    work("Making your audio address…", () -> {
      byte[] seed = seed();
      try {
        File file = write("frosted-address.wav", FrostAudioModem.toWav(FrostAudio.TYPE_ADDRESS, own(seed).encode()));
        a.runOnUiThread(() -> share(file));
      } finally { Arrays.fill(seed, (byte) 0); }
    });
  }

  void compose() {
    final TreeMap<String, FrostAudio.Address> contacts = contacts();
    if (contacts.isEmpty()) {
      message("No audio contacts yet", "Ask the other person to tap Share my audio address and send you that audio. Then open it here with Open audio from Messenger. They need yours too, so they can tell it's you.");
      return;
    }
    final String[] names = contacts.keySet().toArray(new String[0]);
    new AlertDialog.Builder(a).setTitle("Who is it for?").setItems(names, (d, which) -> {
      final FrostAudio.Address to = contacts.get(names[which]);
      new AlertDialog.Builder(a).setTitle("Only " + names[which] + " can open it")
          .setItems(new String[] {"Write a message", "Record my voice (up to 20 seconds)"}, (d2, kind) -> {
            if (kind == 0) write(to); else record(to);
          }).show();
    }).show();
  }

  private void write(FrostAudio.Address to) {
    final EditText field = new EditText(a);
    field.setHint("Message");
    field.setMinLines(3);
    field.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
    AlertDialog dialog = new AlertDialog.Builder(a).setTitle("Encrypted message").setView(field)
        .setNegativeButton(android.R.string.cancel, null)
        .setPositiveButton("Make audio", (d, w) -> {
          String text = field.getText().toString().trim();
          if (text.isEmpty()) return;
          seal(to, FrostAudio.KIND_TEXT, text.getBytes(java.nio.charset.Charset.forName("UTF-8")));
        }).create();
    secure(dialog);
    dialog.show();
  }

  private void record(FrostAudio.Address to) {
    if (ContextCompat.checkSelfPermission(a, android.Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
      ActivityCompat.requestPermissions(a, new String[] {android.Manifest.permission.RECORD_AUDIO}, MICROPHONE);
      note("Allow the microphone, then choose Record again.");
      return;
    }
    try {
      recording = File.createTempFile("voice", ".amr", a.getCacheDir());
      recorder = new MediaRecorder();
      recorder.setAudioSource(MediaRecorder.AudioSource.MIC);
      recorder.setOutputFormat(MediaRecorder.OutputFormat.AMR_NB);
      recorder.setAudioEncoder(MediaRecorder.AudioEncoder.AMR_NB);
      recorder.setAudioEncodingBitRate(5150);
      recorder.setMaxDuration(VOICE_MS);
      recorder.setMaxFileSize(FrostAudio.MAX_BODY);
      recorder.setOutputFile(recording.getAbsolutePath());
      recorder.prepare();
      recorder.start();
    } catch (Exception e) {
      stopRecorder();
      deleteRecording();
      note("Recording didn't start.");
      return;
    }
    final AlertDialog dialog = new AlertDialog.Builder(a).setTitle("Recording…")
        .setMessage("Speak now. It stops by itself after 20 seconds.").setCancelable(false)
        .setNegativeButton(android.R.string.cancel, (d, w) -> { stopRecorder(); deleteRecording(); })
        .setPositiveButton("Done", (d, w) -> finishRecording(to)).create();
    recorder.setOnInfoListener((r, what, extra) -> {
      if (what != MediaRecorder.MEDIA_RECORDER_INFO_MAX_DURATION_REACHED &&
          what != MediaRecorder.MEDIA_RECORDER_INFO_MAX_FILESIZE_REACHED) return;
      if (dialog.isShowing()) { dialog.dismiss(); finishRecording(to); }
    });
    secure(dialog);
    dialog.show();
  }

  private void finishRecording(FrostAudio.Address to) {
    boolean ok = stopRecorder();
    byte[] voice = null;
    try (InputStream in = new FileInputStream(recording)) { if (ok) voice = readAll(in, FrostAudio.MAX_BODY); }
    catch (Exception ignored) {}
    deleteRecording();
    if (voice == null || voice.length == 0) note("Nothing was recorded.");
    else seal(to, FrostAudio.KIND_VOICE, voice);
  }

  private boolean stopRecorder() {
    MediaRecorder r = recorder;
    recorder = null;
    if (r == null) return false;
    try { r.stop(); return true; }
    catch (RuntimeException tooShort) { return false; }
    finally { r.release(); }
  }

  private void deleteRecording() {
    if (recording != null) recording.delete();
    recording = null;
  }

  private void seal(FrostAudio.Address to, int kind, byte[] body) {
    if (body.length > FrostAudio.MAX_BODY) { note("That's too long for one audio file."); return; }
    work("Making encrypted audio…", () -> {
      byte[] seed = seed();
      try {
        byte[] packet = FrostAudio.seal(seed, own(seed), to, kind, System.currentTimeMillis(), body);
        File file = write("frosted-audio.wav", FrostAudioModem.toWav(FrostAudio.TYPE_MESSAGE, packet));
        a.runOnUiThread(() -> share(file));
      } finally {
        Arrays.fill(seed, (byte) 0);
        Arrays.fill(body, (byte) 0);
      }
    });
  }

  private void share(File file) {
    if (closed) return;
    Uri uri = FileProviderUtil.getUriFor(a, file);
    Intent send = new Intent(Intent.ACTION_SEND).setType(file.getName().endsWith(".opus")?"audio/ogg":"audio/wav").putExtra(Intent.EXTRA_STREAM, uri)
        .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
    send.setClipData(android.content.ClipData.newRawUri(null, uri));
    try { a.startActivity(Intent.createChooser(send, "Send encrypted audio")); }
    catch (Exception e) { note("No app to share audio with."); }
  }

  /** Only encrypted audio or public keys go here. Each kind overwrites the last one. */
  private File write(String name, byte[] bytes) throws IOException {
    File dir = a.getExternalCacheDir();
    if (dir == null) throw new IOException("No shared storage");
    File file = new File(dir, name);
    try (OutputStream out = new FileOutputStream(file)) { out.write(bytes); }
    return file;
  }

  // ---- Opening audio ----

  void pick() {
    try {
      // Messenger may save audio as an MP4 file, which Android can list as video.
      a.startActivityForResult(new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE)
          .setType("*/*").putExtra(Intent.EXTRA_MIME_TYPES, new String[] {"audio/*", "video/mp4", "application/ogg"}), PICK);
    } catch (Exception e) { note("No document picker available."); }
  }

  /** Returns true when the result was ours. */
  boolean onActivityResult(int request, int result, Intent data) {
    if (request != PICK && request != PICK_OPUS) return false;
    final Uri uri = result == Activity.RESULT_OK && data != null ? data.getData() : null;
    if (uri == null || !"content".equals(uri.getScheme())) return true;
    work("Opening audio…", () -> {
      if(request==PICK_OPUS){
        try(InputStream in=a.getContentResolver().openInputStream(uri)){
          byte[] file=in==null?null:readAll(in,61000);
          if(file==null)throw new Problem("Use the original FrostOpus file.");
          FrostAudio.Address key=FrostAudio.Address.parse(codec().unwrap(file));
          a.runOnUiThread(()->saveContact(key));
        }catch(IllegalArgumentException bad){throw new Problem("Invalid signed FrostOpus address. Ask for the original file.");}
        return;
      }
      FrostAudioModem.Frame frame = read(uri);
      if (frame.type == FrostAudio.TYPE_ADDRESS) {
        FrostAudio.Address address;
        try { address = FrostAudio.Address.parse(frame.payload); }
        catch (IllegalArgumentException e) { throw new Problem("This audio address was changed on the way. Don't use it."); }
        a.runOnUiThread(() -> saveContact(address));
      } else if (frame.type == FrostAudio.TYPE_MESSAGE) {
        byte[] seed = seed();
        try {
          TreeMap<String, FrostAudio.Address> contacts = contacts();
          FrostAudio.Message message = FrostAudio.open(seed, own(seed), contacts.values(), frame.payload);
          String from = null;
          for (String name : contacts.keySet()) if (contacts.get(name) == message.sender) from = name;
          final String sender = message.sender == null ? null : from;
          a.runOnUiThread(() -> showMessage(message, sender));
        } finally { Arrays.fill(seed, (byte) 0); }
      } else throw new Problem("This audio was made by a newer app.");
    });
    return true;
  }

  private void saveContact(FrostAudio.Address address) {
    if (closed) return;
    final EditText field = new EditText(a);
    field.setSingleLine(true);
    field.setHint("Name");
    final AlertDialog dialog = new AlertDialog.Builder(a).setTitle("Add audio contact")
        .setMessage("fOTR ID " + address.fotrId() + "\nSafety code\n"+safety(address)+"\n\nCompare the code in person or on a trusted call before saving.")
        .setView(field).setNegativeButton(android.R.string.cancel, null)
        .setPositiveButton("It matches, save", null).create();
    dialog.setOnShowListener(ignored -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> {
      String name = field.getText().toString().trim();
      if (name.isEmpty() || name.length() > 40) { field.setError("Enter a name."); return; }
      if (contacts().containsKey(name)) { field.setError("You already have an audio contact with this name."); return; }
      prefs().edit().putString(name, Base64.encodeBytes(address.encode())).apply();
      dialog.dismiss();
      note(name + " saved.");
    }));
    dialog.show();
  }

  void removeContact() {
    final String[] names = contacts().keySet().toArray(new String[0]);
    if (names.length == 0) { note("No audio contacts yet."); return; }
    new AlertDialog.Builder(a).setTitle("Remove which contact?").setItems(names, (d, which) ->
        new AlertDialog.Builder(a).setMessage("Remove " + names[which] + "? You'll need their audio address again to write to them.")
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton("Remove", (d2, w) -> prefs().edit().remove(names[which]).apply()).show()).show();
  }

  private void showMessage(FrostAudio.Message message, String from) {
    if (closed) return;
    String when = DateUtils.formatDateTime(a, message.time, DateUtils.FORMAT_SHOW_DATE | DateUtils.FORMAT_SHOW_TIME);
    String title = from == null ? "Unknown sender" : "From " + from;
    String warning = from == null ? "This was made for you, but not by anyone in your audio contacts. It could be from anybody.\n\n" : "";
    AlertDialog.Builder box = new AlertDialog.Builder(a).setTitle(title);
    if (message.kind == FrostAudio.KIND_TEXT) {
      box.setMessage(warning + new String(message.body, java.nio.charset.Charset.forName("UTF-8")) + "\n\nMade " + when);
      box.setPositiveButton("Close", null);
    } else if (message.kind == FrostAudio.KIND_VOICE) {
      box.setMessage(warning + "Voice message, made " + when);
      box.setPositiveButton("Play", null).setNegativeButton("Close", null);
    } else { note("This audio was made by a newer app."); return; }
    AlertDialog dialog = box.create();
    if (message.kind == FrostAudio.KIND_VOICE) {
      dialog.setOnShowListener(d -> dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v -> play(message.body)));
    }
    dialog.setOnDismissListener(d -> { stopPlayer(); Arrays.fill(message.body, (byte) 0); });
    secure(dialog);
    dialog.show();
  }

  private void play(byte[] voice) {
    stopPlayer();
    File file = null;
    try {
      file = File.createTempFile("play", ".amr", a.getCacheDir());
      try (OutputStream out = new FileOutputStream(file)) { out.write(voice); }
      player = new MediaPlayer();
      try (FileInputStream in = new FileInputStream(file)) { player.setDataSource(in.getFD()); }
      player.prepare();
      player.start();
    } catch (Exception e) {
      stopPlayer();
      note("This voice message can't be played.");
    } finally { if (file != null) file.delete(); }
  }

  private void stopPlayer() {
    if (player != null) player.release();
    player = null;
  }

  private FrostAudioModem.Frame read(Uri uri) throws Exception {
    byte[] start = new byte[12];
    try (InputStream in = a.getContentResolver().openInputStream(uri)) {
      if (in == null) throw new IOException("No file");
      new java.io.DataInputStream(in).readFully(start);
    } catch (java.io.EOFException e) { throw new Problem("This file is empty."); }
    if (start[0] == 'R' && start[1] == 'I' && start[2] == 'F' && start[3] == 'F') {
      try (InputStream in = a.getContentResolver().openInputStream(uri)) {
        byte[] file = readAll(in, MAX_FILE);
        if (file == null) throw new Problem("This audio is too long.");
        return FrostAudioModem.fromWav(file);
      }
    }
    return decode(uri);
  }

  /** Decodes M4A, MP3, Ogg and whatever else this phone can play, mixed down to one channel. */
  private FrostAudioModem.Frame decode(Uri uri) throws Exception {
    MediaExtractor extractor = new MediaExtractor();
    MediaCodec codec = null;
    try {
      extractor.setDataSource(a, uri, null);
      MediaFormat format = null;
      for (int i = 0; i < extractor.getTrackCount() && format == null; i++) {
        MediaFormat f = extractor.getTrackFormat(i);
        if (f.getString(MediaFormat.KEY_MIME).startsWith("audio/")) { format = f; extractor.selectTrack(i); }
      }
      if (format == null) throw new Problem("This file has no sound in it.");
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
          if (length + frames > (long) rate * MAX_SECONDS) throw new Problem("This audio is too long.");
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
      return FrostAudioModem.demodulate(Arrays.copyOf(pcm, length), 1, rate);
    } finally {
      if (codec != null) codec.release();
      extractor.release();
    }
  }

  // ---- Shared bits ----

  /** Something went wrong that the message explains to the user. */
  private static final class Problem extends Exception { Problem(String message) { super(message); } }

  private interface Work { void run() throws Exception; }

  private void work(String title, Work job) {
    if (busy || closed) return;
    busy = true;
    final ProgressDialog progress = ProgressDialog.show(a, null, title, true);
    new Thread(() -> {
      String problem = null;
      try { job.run(); }
      catch (Problem | FrostAudioModem.UnreadableException e) { problem = e.getMessage(); }
      catch (FrostAudio.NotForYouException e) { problem = "This audio is locked to a different key. It wasn't made for this phone's identity."; }
      catch (java.security.GeneralSecurityException e) { problem = "This audio claims to be from one of your contacts, but the signature is wrong. Don't trust it."; }
      catch (Exception | OutOfMemoryError e) { problem = "Something went wrong with this audio."; }
      final String text = problem;
      a.runOnUiThread(() -> {
        busy = false;
        if (closed) return;
        progress.dismiss();
        if (text != null) message(null, text);
      });
    }, "FrostAudio").start();
  }

  private byte[] seed() { return new SilencePqStore(a, master, sub).loadOwnPqIdentitySeed(); }

  private FrostAudio.Address own(byte[] seed) {
    return FrostAudio.own(seed, IdentityKeyUtil.getIdentityKey(a, sub).serialize());
  }

  private SharedPreferences prefs() { return a.getSharedPreferences(CONTACTS, Context.MODE_PRIVATE); }

  TreeMap<String, FrostAudio.Address> contacts() {
    TreeMap<String, FrostAudio.Address> out = new TreeMap<>(String.CASE_INSENSITIVE_ORDER);
    for (String name : prefs().getAll().keySet()) {
      try { out.put(name, FrostAudio.Address.parse(Base64.decode(prefs().getString(name, "")))); }
      catch (Exception unreadable) { /* leave it out */ }
    }
    return out;
  }

  /** Returns null when there is more than the limit. */
  private static byte[] readAll(InputStream in, int limit) throws IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] part = new byte[16384];
    int n;
    while ((n = in.read(part)) > 0) {
      if (out.size() + n > limit) return null;
      out.write(part, 0, n);
    }
    return out.toByteArray();
  }

  private static void secure(AlertDialog dialog) {
    if (dialog.getWindow() != null) dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
  }

  private void message(String title, String text) {
    if (!closed) new AlertDialog.Builder(a).setTitle(title).setMessage(text).setPositiveButton(android.R.string.ok, null).show();
  }

  private void note(String text) { if (!closed) Toast.makeText(a, text, Toast.LENGTH_LONG).show(); }
}
