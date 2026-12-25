package org.smssecure.smssecure;

import android.app.Activity;
import android.app.ProgressDialog;
import android.content.Intent;
import android.net.Uri;
import android.support.v7.app.AlertDialog;
import android.text.InputType;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.Toast;

import org.json.JSONObject;
import org.smssecure.smssecure.crypto.FotrSoundKey;
import org.smssecure.smssecure.crypto.IdentityKeyUtil;
import org.smssecure.smssecure.crypto.MasterCipher;
import org.smssecure.smssecure.crypto.MasterSecret;
import org.smssecure.smssecure.util.Base64;
import org.whispersystems.libsignal.IdentityKeyPair;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.OutputStream;

/**
 * Frosted SMS: save your identity key as an fOTR sound key (a passphrase-locked WAV), and
 * restore it on a new phone. Messages keep using the Signal Protocol's per-message keys.
 */
final class FotrKeyFlow {
  static final int REQUEST_SAVE = 0xF071;
  static final int REQUEST_OPEN = 0xF072;
  private static final int MAX_FILE = 8 * 1024 * 1024;
  private static final String APP   = "Frosted SMS";
  // One sound key file for both Frosted apps: {"v":2,"app":"Frosted", jid, password, fotr, sms:{identity}}
  private static final String SHARED_APP = "Frosted";

  private final Activity     activity;
  private final MasterSecret masterSecret;
  private final int          subscriptionId;
  private byte[]             pendingWav;

  FotrKeyFlow(Activity activity, MasterSecret masterSecret, int subscriptionId) {
    this.activity       = activity;
    this.masterSecret   = masterSecret;
    this.subscriptionId = subscriptionId;
  }

  static String fotrId(Activity activity, int subscriptionId) {
    org.whispersystems.libsignal.IdentityKey key = IdentityKeyUtil.getIdentityKey(activity, subscriptionId);
    return key == null ? null : FotrSoundKey.keyId(key.serialize());
  }

  // ---- Save ----

  void startSave() {
    final EditText p1 = passwordField(R.string.FotrKey_new_passphrase);
    final EditText p2 = passwordField(R.string.FotrKey_passphrase_again);
    LinearLayout box = column(p1, p2);
    new AlertDialog.Builder(activity)
        .setTitle(R.string.FotrKey_save_title)
        .setMessage(R.string.FotrKey_save_message)
        .setView(box)
        .setNegativeButton(android.R.string.cancel, null)
        .setPositiveButton(R.string.FotrKey_make, (d, w) -> {
          final char[] a = p1.getText().toString().toCharArray();
          final char[] b = p2.getText().toString().toCharArray();
          if (a.length < 8) { toast(R.string.FotrKey_passphrase_too_short); return; }
          if (!java.util.Arrays.equals(a, b)) { toast(R.string.FotrKey_passphrases_differ); return; }
          final ProgressDialog progress = ProgressDialog.show(activity, null, activity.getString(R.string.FotrKey_working), true);
          new Thread(() -> {
            try {
              IdentityKeyPair pair = IdentityKeyUtil.getIdentityKeyPair(activity, masterSecret, subscriptionId);
              JSONObject json = new JSONObject();
              json.put("v", 2);
              json.put("app", SHARED_APP);
              json.put("sms", smsSection(pair));
              json.put("made", System.currentTimeMillis());
              final byte[] wav = FotrSoundKey.seal(json.toString().getBytes("UTF-8"), a);
              activity.runOnUiThread(() -> { progress.dismiss(); askWhereToSave(wav, "Frosted-key.wav"); });
            } catch (Exception e) {
              activity.runOnUiThread(() -> { progress.dismiss(); toast(R.string.FotrKey_failed); });
            } finally {
              java.util.Arrays.fill(a, '\0');
              java.util.Arrays.fill(b, '\0');
            }
          }).start();
        })
        .show();
  }

  private static JSONObject smsSection(IdentityKeyPair pair) throws org.json.JSONException {
    JSONObject sms = new JSONObject();
    sms.put("identity", Base64.encodeBytes(pair.serialize()));
    return sms;
  }

  private void askWhereToSave(byte[] wav, String name) {
    pendingWav = wav;
    Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE)
        .setType("audio/wav")
        .putExtra(Intent.EXTRA_TITLE, name);
    activity.startActivityForResult(i, REQUEST_SAVE);
  }

  /** The Frosted SMS identity in a sound key: the shared format, or the older Frosted SMS-only one. */
  private static String smsIdentity(JSONObject json) {
    JSONObject sms = json.optJSONObject("sms");
    if (sms != null && sms.has("identity")) return sms.optString("identity");
    if (APP.equals(json.optString("app")) && json.has("identity")) return json.optString("identity");
    return null;
  }

  // ---- Restore ----

  void startRestore() {
    Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
        .addCategory(Intent.CATEGORY_OPENABLE)
        .setType("audio/*");
    activity.startActivityForResult(i, REQUEST_OPEN);
  }

  /** Returns true when the result was one of ours. */
  boolean onActivityResult(int requestCode, int resultCode, Intent data) {
    if (requestCode != REQUEST_SAVE && requestCode != REQUEST_OPEN) return false;
    if (resultCode != Activity.RESULT_OK || data == null || data.getData() == null) {
      pendingWav = null;
      return true;
    }
    Uri uri = data.getData();
    if (requestCode == REQUEST_SAVE) {
      byte[] wav = pendingWav;
      pendingWav = null;
      if (wav == null) return true;
      try (OutputStream out = activity.getContentResolver().openOutputStream(uri)) {
        out.write(wav);
        toast(R.string.FotrKey_saved);
      } catch (Exception e) {
        toast(R.string.FotrKey_failed);
      }
    } else {
      try (InputStream in = activity.getContentResolver().openInputStream(uri)) {
        askPassphraseAndRestore(readAll(in));
      } catch (Exception e) {
        toast(R.string.FotrKey_failed);
      }
    }
    return true;
  }

  private void askPassphraseAndRestore(final byte[] wav) {
    final EditText pass = passwordField(R.string.FotrKey_passphrase);
    new AlertDialog.Builder(activity)
        .setTitle(R.string.FotrKey_restore_title)
        .setView(column(pass))
        .setNegativeButton(android.R.string.cancel, null)
        .setPositiveButton(R.string.FotrKey_open, (d, w) -> {
          final char[] p = pass.getText().toString().toCharArray();
          final ProgressDialog progress = ProgressDialog.show(activity, null, activity.getString(R.string.FotrKey_working), true);
          new Thread(() -> {
            try {
              final JSONObject json = new JSONObject(new String(FotrSoundKey.open(wav, p), "UTF-8"));
              String identity = smsIdentity(json);
              if (identity == null && SHARED_APP.equals(json.optString("app"))) {
                // A Frosted chat sound key with no Frosted SMS key yet: offer to add ours to it.
                final char[] keep = p.clone();
                activity.runOnUiThread(() -> { progress.dismiss(); offerToAddSmsKey(json, keep); });
                return;
              }
              if (identity == null) {
                throw new FotrSoundKey.NotASoundKeyException(activity.getString(R.string.FotrKey_not_frosted_sms));
              }
              final IdentityKeyPair pair = new IdentityKeyPair(Base64.decode(identity));
              activity.runOnUiThread(() -> { progress.dismiss(); confirmReplace(pair); });
            } catch (FotrSoundKey.WrongPassphraseException e) {
              activity.runOnUiThread(() -> { progress.dismiss(); toast(R.string.FotrKey_wrong_passphrase); });
            } catch (FotrSoundKey.NotASoundKeyException e) {
              final String msg = e.getMessage();
              activity.runOnUiThread(() -> { progress.dismiss(); Toast.makeText(activity, msg, Toast.LENGTH_LONG).show(); });
            } catch (Exception e) {
              activity.runOnUiThread(() -> { progress.dismiss(); toast(R.string.FotrKey_failed); });
            } finally {
              java.util.Arrays.fill(p, '\0');
            }
          }).start();
        })
        .show();
  }

  private void offerToAddSmsKey(final JSONObject json, final char[] passphrase) {
    new AlertDialog.Builder(activity)
        .setTitle(R.string.FotrKey_add_title)
        .setMessage(R.string.FotrKey_add_message)
        .setNegativeButton(android.R.string.cancel, (d, w) -> java.util.Arrays.fill(passphrase, '\0'))
        .setOnCancelListener(d -> java.util.Arrays.fill(passphrase, '\0'))
        .setPositiveButton(R.string.FotrKey_add, (d, w) -> {
          final ProgressDialog progress = ProgressDialog.show(activity, null, activity.getString(R.string.FotrKey_working), true);
          new Thread(() -> {
            try {
              IdentityKeyPair pair = IdentityKeyUtil.getIdentityKeyPair(activity, masterSecret, subscriptionId);
              json.put("v", 2);
              json.put("sms", smsSection(pair));
              final byte[] wav = FotrSoundKey.seal(json.toString().getBytes("UTF-8"), passphrase);
              activity.runOnUiThread(() -> { progress.dismiss(); askWhereToSave(wav, "Frosted-key.wav"); });
            } catch (Exception e) {
              activity.runOnUiThread(() -> { progress.dismiss(); toast(R.string.FotrKey_failed); });
            } finally {
              java.util.Arrays.fill(passphrase, '\0');
            }
          }).start();
        })
        .show();
  }

  private void confirmReplace(final IdentityKeyPair pair) {
    new AlertDialog.Builder(activity)
        .setTitle(R.string.FotrKey_replace_title)
        .setMessage(activity.getString(R.string.FotrKey_replace_message, FotrSoundKey.keyId(pair.getPublicKey().serialize())))
        .setNegativeButton(android.R.string.cancel, null)
        .setPositiveButton(R.string.FotrKey_replace, (d, w) -> {
          MasterCipher cipher = new MasterCipher(masterSecret);
          IdentityKeyUtil.save(activity, IdentityKeyUtil.getIdentityPublicKeyDjbPref(subscriptionId),
                               Base64.encodeBytes(pair.getPublicKey().serialize()));
          IdentityKeyUtil.save(activity, IdentityKeyUtil.getIdentityPrivateKeyDjbPref(subscriptionId),
                               Base64.encodeBytes(cipher.encryptKey(pair.getPrivateKey())));
          toast(R.string.FotrKey_restored);
          activity.recreate();
        })
        .show();
  }

  // ---- helpers ----

  private EditText passwordField(int hint) {
    EditText e = new EditText(activity);
    e.setHint(hint);
    e.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
    return e;
  }

  private LinearLayout column(EditText... fields) {
    LinearLayout box = new LinearLayout(activity);
    box.setOrientation(LinearLayout.VERTICAL);
    int pad = Math.round(20 * activity.getResources().getDisplayMetrics().density);
    box.setPadding(pad, pad / 2, pad, 0);
    for (EditText f : fields) box.addView(f);
    return box;
  }

  private static byte[] readAll(InputStream in) throws java.io.IOException {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] buf = new byte[16384];
    int n;
    while ((n = in.read(buf)) != -1) {
      out.write(buf, 0, n);
      if (out.size() > MAX_FILE) throw new java.io.IOException("Too big");
    }
    return out.toByteArray();
  }

  private void toast(int res) {
    Toast.makeText(activity, res, Toast.LENGTH_LONG).show();
  }
}
