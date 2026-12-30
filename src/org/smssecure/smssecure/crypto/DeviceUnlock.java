package org.smssecure.smssecure.crypto;

import android.annotation.TargetApi;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.support.annotation.Nullable;
import android.util.Base64;
import android.util.Log;

import java.security.GeneralSecurityException;
import java.security.KeyStore;
import java.util.Arrays;

import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * Unlocks the app with the phone's fingerprint or screen lock in place of the passphrase.
 *
 * The app's master secret is sealed with a key that Android's keystore keeps, and only lets the app
 * use for a few seconds after Android itself has checked the person. Taking the screen lock off
 * destroys that key; the passphrase always keeps working. Needs Android 6 and a screen lock.
 */
@TargetApi(23)
public final class DeviceUnlock {
  private static final String TAG     = DeviceUnlock.class.getSimpleName();
  private static final String STORE   = "AndroidKeyStore";
  private static final String ALIAS   = "frosted_app_unlock";
  private static final String PREFS   = "frosted_device_unlock";
  private static final String SEALED  = "sealed";
  private static final int    SECONDS = 15;

  private DeviceUnlock() {}

  private static SharedPreferences prefs(Context context) {
    return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
  }

  /** The phone can do this: Android 6 or later with a screen lock set. */
  public static boolean isAvailable(Context context) {
    if (Build.VERSION.SDK_INT < 23) return false;
    KeyguardManager keyguard = (KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE);
    return keyguard != null && keyguard.isDeviceSecure();
  }

  public static boolean isEnabled(Context context) {
    return isAvailable(context) && prefs(context).contains(SEALED);
  }

  /** Android's own fingerprint or screen lock question. Null if the phone has no screen lock. */
  public static @Nullable Intent question(Context context, String title, String text) {
    if (!isAvailable(context)) return null;
    return ((KeyguardManager) context.getSystemService(Context.KEYGUARD_SERVICE)).createConfirmDeviceCredentialIntent(title, text);
  }

  /** Call right after the question was answered. */
  public static void enable(Context context, MasterSecret masterSecret) throws GeneralSecurityException {
    byte[] plain = join(masterSecret.getEncryptionKey().getEncoded(), masterSecret.getMacKey().getEncoded());
    try {
      KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, STORE);
      generator.init(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
          .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
          .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
          .setKeySize(256)
          .setUserAuthenticationRequired(true)
          .setUserAuthenticationValidityDurationSeconds(SECONDS)
          .build());
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.ENCRYPT_MODE, generator.generateKey());
      byte[] sealed = cipher.doFinal(plain);
      prefs(context).edit().putString(SEALED, Base64.encodeToString(join(cipher.getIV(), sealed), Base64.NO_WRAP)).commit();
    } finally {
      Arrays.fill(plain, (byte) 0);
    }
  }

  /** Call right after the question was answered. Null means the passphrase is needed. */
  public static @Nullable MasterSecret unlock(Context context) {
    String saved = prefs(context).getString(SEALED, null);
    if (saved == null || !isAvailable(context)) return null;
    byte[] plain = null;
    try {
      byte[][] parts = split(Base64.decode(saved, Base64.NO_WRAP));
      KeyStore store = KeyStore.getInstance(STORE);
      store.load(null);
      SecretKey key = (SecretKey) store.getKey(ALIAS, null);
      if (key == null) { disable(context); return null; }
      Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
      cipher.init(Cipher.DECRYPT_MODE, key, new GCMParameterSpec(128, parts[0]));
      plain = cipher.doFinal(parts[1]);
      byte[][] keys = split(plain);
      return new MasterSecret(new SecretKeySpec(keys[0], "AES"), new SecretKeySpec(keys[1], "HmacSHA1"));
    } catch (KeyPermanentlyInvalidatedException e) {
      disable(context); // The screen lock was taken off or changed.
      return null;
    } catch (Exception e) {
      Log.w(TAG, e.getClass().getSimpleName());
      return null;
    } finally {
      if (plain != null) Arrays.fill(plain, (byte) 0);
    }
  }

  public static void disable(Context context) {
    prefs(context).edit().clear().commit();
    try {
      KeyStore store = KeyStore.getInstance(STORE);
      store.load(null);
      store.deleteEntry(ALIAS);
    } catch (Exception e) {
      Log.w(TAG, e.getClass().getSimpleName());
    }
  }

  private static byte[] join(byte[] first, byte[] second) {
    byte[] out = new byte[1 + first.length + second.length];
    out[0] = (byte) first.length;
    System.arraycopy(first, 0, out, 1, first.length);
    System.arraycopy(second, 0, out, 1 + first.length, second.length);
    return out;
  }

  private static byte[][] split(byte[] joined) {
    int length = joined[0] & 0xff;
    return new byte[][] {Arrays.copyOfRange(joined, 1, 1 + length), Arrays.copyOfRange(joined, 1 + length, joined.length)};
  }
}
