package org.smssecure.smssecure;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.util.Log;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import android.widget.Toast;

import org.json.JSONObject;
import org.smssecure.smssecure.crypto.DeviceKey;
import org.smssecure.smssecure.crypto.DevicePhoneKey;
import org.smssecure.smssecure.crypto.MasterCipher;
import org.smssecure.smssecure.crypto.MasterSecret;
import org.smssecure.smssecure.relay.RoomBook;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Arrays;

/** Runs the rooms while the app is open, keeps them encrypted on the phone, and connects them to the rooms screens. */
final class FrozenRooms {
  private static final String TAG = FrozenRooms.class.getSimpleName();
  private static final int MAX_ACTION = 400_000;
  private static final String DIRECTORY = "https://frosted-directory.finux.tech";
  /** The one before may still be finishing when a screen is made again, and only one may use the files. */
  private static Thread last;

  private final Activity a;
  private volatile RoomBook book;
  private volatile boolean closed;
  private Runnable waiting;
  private WebView page;

  /** Whether this build knows a node to talk to, and the phone can keep a key of its own (Android 6). */
  static boolean ready() { return !BuildConfig.RELAY_NODES.isEmpty() && Build.VERSION.SDK_INT >= 23; }

  /** Whether rooms were used before, so messages should come in without opening the screen first. */
  static boolean joined(Context context) { return ready() && new File(folder(context), "state").exists(); }

  private static File folder(Context context) { return new File(context.getFilesDir(), "rooms"); }

  FrozenRooms(Activity activity, final MasterSecret master) {
    a = activity;
    final File folder = folder(activity.getApplicationContext());
    final Thread before = last;
    last = new Thread(() -> {
      try {
        if (before != null) before.join();
        if (closed) return;
        RoomBook opened = new RoomBook(new DevicePhoneKey(), Arrays.asList(BuildConfig.RELAY_NODES.split(",")), new Store(folder, master));
        opened.screen(this::tell);
        book = opened;
        if (closed) return;
        a.runOnUiThread(() -> { if (waiting != null) { waiting.run(); waiting = null; } });
        opened.run();
      } catch (Exception e) {
        // Never log what was in them.
        Log.w(TAG, "Rooms stopped: " + e.getClass().getSimpleName());
        a.runOnUiThread(() -> { if (!closed) Toast.makeText(a, "Rooms can’t open. Close the app and try again.", Toast.LENGTH_LONG).show(); });
      }
    }, "FrozenRooms");
    last.start();
  }

  void whenReady(Runnable run) { if (book != null) run.run(); else waiting = run; }

  /** The page that shows the rooms, or null when it goes away. */
  void show(WebView page) {
    this.page = page;
    final RoomBook b = book;
    if (page == null && b != null) try { b.act(new JSONObject().put("do", "open").put("room", "")); } catch (Exception ignored) {}
  }

  void close() {
    closed = true;
    page = null;
    waiting = null;
    if (book != null) book.stop();
  }

  private void tell(final JSONObject event) {
    a.runOnUiThread(() -> { if (!closed && page != null) page.evaluateJavascript("window.frozen&&window.frozen(" + event + ")", null); });
  }

  Object bridge() { return new Bridge(); }

  private final class Bridge {
    @JavascriptInterface public String snapshot() throws Exception { return book.snapshot(); }
    @JavascriptInterface public String history(String room) throws Exception { return book.history(room); }
    @JavascriptInterface public void act(String action) {
      if (closed || action == null || action.length() > MAX_ACTION) return;
      try { book.act(new JSONObject(action)); } catch (org.json.JSONException e) { Log.w(TAG, "Ignored an action that made no sense"); }
    }
    /** One request to the phone number directory, signed with this phone's key. The answer comes to window.answered. */
    @JavascriptInterface public void directory(final int id, final String method, final String path, final String body, final String token) {
      if (closed || !path.matches("/v1/(status|start|verify|lookup|registration)") || !method.matches("GET|POST|DELETE") || body.length() > 2048 || !token.matches("[0-9a-zA-Z_-]{0,200}")) return;
      new Thread(() -> {
        int status = 0;
        String text = "";
        HttpURLConnection c = null;
        try {
          String time = Long.toString(System.currentTimeMillis());
          String out = body;
          // Asking for the key also makes it the first time.
          if (path.equals("/v1/start")) out = new JSONObject(body).put("device", DeviceKey.publicKey()).toString();
          c = (HttpURLConnection) new URL(DIRECTORY + path).openConnection();
          c.setConnectTimeout(15_000);
          c.setReadTimeout(20_000);
          c.setInstanceFollowRedirects(false);
          c.setRequestMethod(method);
          c.setRequestProperty("User-Agent", "FrozenMessenger"); // Android's own names the phone model
          if (!path.equals("/v1/status")) {
            c.setRequestProperty("x-frosted-time", time);
            c.setRequestProperty("x-frosted-signature", DeviceKey.sign(method + "\n" + path + "\n" + time + "\n" + out));
          }
          if (!token.isEmpty()) c.setRequestProperty("authorization", "Bearer " + token);
          if (!out.isEmpty()) {
            c.setRequestProperty("content-type", "application/json");
            c.setDoOutput(true);
            c.getOutputStream().write(out.getBytes("UTF-8"));
          }
          status = c.getResponseCode();
          InputStream in = status >= 400 ? c.getErrorStream() : c.getInputStream();
          ByteArrayOutputStream all = new ByteArrayOutputStream();
          byte[] part = new byte[4096];
          for (int n; in != null && all.size() < 16384 && (n = in.read(part)) > 0; ) all.write(part, 0, n);
          text = all.toString("UTF-8");
        } catch (Exception e) {
          status = 0;
        } finally {
          if (c != null) c.disconnect();
        }
        final String answer = id + "," + status + "," + JSONObject.quote(text);
        a.runOnUiThread(() -> { if (!closed && page != null) page.evaluateJavascript("window.answered&&window.answered(" + answer + ")", null); });
      }, "Directory").start();
    }
    @JavascriptInterface public void share(final String text) {
      if (text == null || text.length() > 2000) return;
      a.runOnUiThread(() -> {
        if (!closed) a.startActivity(Intent.createChooser(new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Invite to room"));
      });
    }
  }

  /** Files encrypted like the app's own messages. */
  private static final class Store implements RoomBook.Files {
    private final File folder;
    private final MasterSecret master;

    Store(File folder, MasterSecret master) throws IOException {
      this.folder = folder;
      this.master = master;
      if (!folder.isDirectory() && !folder.mkdirs()) throw new IOException("No folder for rooms");
    }

    @Override public byte[] read(String name) {
      File file = new File(folder, name);
      if (!file.exists()) return null;
      try (FileInputStream in = new FileInputStream(file)) {
        ByteArrayOutputStream all = new ByteArrayOutputStream();
        byte[] part = new byte[16384];
        for (int n; (n = in.read(part)) > 0; ) all.write(part, 0, n);
        return new MasterCipher(master).decryptBytes(all.toByteArray());
      } catch (Exception e) {
        // Starting over would lose the rooms' keys for good, so stop instead.
        throw new IllegalStateException("Can't read the saved rooms", e);
      }
    }

    @Override public void write(String name, byte[] data) {
      // A crash halfway leaves the old file in place.
      File next = new File(folder, name + ".new");
      try {
        try (FileOutputStream out = new FileOutputStream(next)) {
          out.write(new MasterCipher(master).encryptBytes(data));
          out.getFD().sync();
        }
        if (!next.renameTo(new File(folder, name))) throw new IOException("Can't replace the file");
      } catch (IOException e) {
        throw new IllegalStateException("Can't save the rooms", e);
      }
    }

    @Override public void delete(String name) { new File(folder, name).delete(); }
  }
}
