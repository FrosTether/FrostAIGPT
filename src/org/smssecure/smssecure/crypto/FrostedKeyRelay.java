package org.smssecure.smssecure.crypto;

import android.util.Log;

import org.smssecure.smssecure.BuildConfig;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Arrays;

/** Frosted SMS: the Frosted key server (server/keys-worker), reached over HTTPS. */
public class FrostedKeyRelay implements PqRelay {
  private static final String TAG      = FrostedKeyRelay.class.getSimpleName();
  public  static final String BASE_URL = "https://frosted-keys.finux.tech/v1/";
  private static final int    MAX_BYTES = 16384;

  /** The two-phone test runs server/keys-worker next to its emulators. Release builds only ever use BASE_URL. */
  private static String baseUrl() {
    if (BuildConfig.DEBUG) {
      try {
        String test = (String) Class.forName("android.os.SystemProperties").getMethod("get", String.class).invoke(null, "debug.frosted.keys");
        if (test != null && !test.isEmpty()) return test;
      } catch (Exception e) {
        Log.w(TAG, e);
      }
    }
    return BASE_URL;
  }

  public static byte[] referenceOf(byte[] blob) {
    try {
      return Arrays.copyOf(MessageDigest.getInstance("SHA-256").digest(blob), 16);
    } catch (Exception e) {
      throw new AssertionError(e);
    }
  }

  private static String hex(byte[] bytes) {
    StringBuilder sb = new StringBuilder();
    for (byte b : bytes) sb.append(String.format("%02x", b & 0xff));
    return sb.toString();
  }

  @Override
  public byte[] upload(byte[] blob) {
    byte[] reference = referenceOf(blob);
    HttpURLConnection connection = null;
    try {
      connection = (HttpURLConnection) new URL(baseUrl() + hex(reference)).openConnection();
      connection.setConnectTimeout(8000);
      connection.setReadTimeout(8000);
      connection.setRequestMethod("PUT");
      connection.setDoOutput(true);
      connection.setFixedLengthStreamingMode(blob.length);
      connection.setRequestProperty("Content-Type", "application/octet-stream");
      OutputStream out = connection.getOutputStream();
      out.write(blob);
      out.close();
      int code = connection.getResponseCode();
      if (code / 100 == 2) return reference;
      Log.w(TAG, "Key server refused upload: " + code);
    } catch (Exception e) {
      Log.w(TAG, "Key server upload failed: " + e, e);
    } finally {
      if (connection != null) connection.disconnect();
    }
    return null;
  }

  @Override
  public byte[] fetch(byte[] reference) {
    for (int attempt = 0; attempt < 3; attempt++) {
      HttpURLConnection connection = null;
      try {
        connection = (HttpURLConnection) new URL(baseUrl() + hex(reference)).openConnection();
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(8000);
        if (connection.getResponseCode() == 200) {
          InputStream in = connection.getInputStream();
          ByteArrayOutputStream body = new ByteArrayOutputStream();
          byte[] buffer = new byte[1024];
          int read;
          while ((read = in.read(buffer)) != -1) {
            body.write(buffer, 0, read);
            if (body.size() > MAX_BYTES) return null;
          }
          byte[] blob = body.toByteArray();
          if (MessageDigest.isEqual(referenceOf(blob), reference)) return blob;
          Log.w(TAG, "Key server returned a blob that doesn't match its reference");
          return null;
        }
      } catch (Exception e) {
        Log.w(TAG, "Key server fetch failed: " + e, e);
      } finally {
        if (connection != null) connection.disconnect();
      }
      try { Thread.sleep(1500L * (attempt + 1)); } catch (InterruptedException ignored) { return null; }
    }
    return null;
  }
}
