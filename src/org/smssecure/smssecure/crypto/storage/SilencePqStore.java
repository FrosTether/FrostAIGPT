package org.smssecure.smssecure.crypto.storage;

import android.content.Context;
import android.content.SharedPreferences;

import org.smssecure.smssecure.crypto.MasterCipher;
import org.smssecure.smssecure.crypto.MasterSecret;
import org.smssecure.smssecure.crypto.PqPendingStore;
import org.smssecure.smssecure.util.Base64;

/** Frosted SMS: pending ML-KEM private keys, sealed with the app's master secret. */
public class SilencePqStore implements PqPendingStore {
  private static final String PREFS = "frosted_pq";

  private final Context      context;
  private final MasterSecret masterSecret;
  private final int          subscriptionId;

  public SilencePqStore(Context context, MasterSecret masterSecret, int subscriptionId) {
    this.context        = context.getApplicationContext();
    this.masterSecret   = masterSecret;
    this.subscriptionId = subscriptionId;
  }

  private SharedPreferences prefs() {
    return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
  }

  private String pendingKey(String address, int sequence) {
    return "pending_" + subscriptionId + "_" + address + "_" + sequence;
  }

  @Override
  public void storePending(String address, int sequence, byte[] privateKey) {
    byte[] sealed = new MasterCipher(masterSecret).encryptBytes(privateKey);
    if (sealed == null) return;
    prefs().edit().putString(pendingKey(address, sequence), Base64.encodeBytes(sealed)).commit();
  }

  @Override
  public byte[] loadPending(String address, int sequence) {
    String value = prefs().getString(pendingKey(address, sequence), null);
    if (value == null) return null;
    try {
      return new MasterCipher(masterSecret).decryptBytes(Base64.decode(value));
    } catch (Exception e) {
      return null;
    }
  }

  @Override
  public void removePending(String address, int sequence) {
    prefs().edit().remove(pendingKey(address, sequence)).apply();
  }

  @Override
  public void markQuantumResistant(String address, boolean quantumResistant) {
    prefs().edit().putBoolean("qr_" + subscriptionId + "_" + address, quantumResistant)
                  .putBoolean("qr_any_" + address, quantumResistant).apply();
  }

  @Override
  public byte[] loadOwnPqIdentitySeed() {
    String key = "own_mldsa_" + subscriptionId;
    String value = prefs().getString(key, null);
    if (value != null) {
      try {
        byte[] seed = new MasterCipher(masterSecret).decryptBytes(Base64.decode(value));
        if (seed != null && seed.length == 32) return seed;
      } catch (Exception ignored) {}
    }
    byte[] seed = org.smssecure.smssecure.crypto.FrostedPqIdentity.newSeed();
    storeOwnPqIdentitySeed(seed);
    return seed;
  }

  /** Sets our ML-DSA-87 seed, e.g. from the Qoin.me key sound or a restored sound key. */
  public void storeOwnPqIdentitySeed(byte[] seed) {
    byte[] sealed = new MasterCipher(masterSecret).encryptBytes(seed);
    if (sealed != null) prefs().edit().putString("own_mldsa_" + subscriptionId, Base64.encodeBytes(sealed)).commit();
  }

  @Override
  public byte[] loadPeerPqIdentity(String address) {
    return peerPqIdentity(context, subscriptionId, address);
  }

  public static byte[] peerPqIdentity(Context context, int subscriptionId, String address) {
    String value = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                          .getString("peer_mldsa_" + subscriptionId + "_" + address, null);
    try {
      return value == null ? null : Base64.decode(value);
    } catch (Exception e) {
      return null;
    }
  }

  @Override
  public void storePeerPqIdentity(String address, byte[] publicKey) {
    prefs().edit().putString("peer_mldsa_" + subscriptionId + "_" + address, Base64.encodeBytes(publicKey)).apply();
  }

  /** True when the newest secure session with this number used the post-quantum exchange. */
  public static boolean isQuantumResistant(Context context, String address) {
    return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean("qr_any_" + address, false);
  }

  public static boolean isQuantumResistant(Context context, int subscriptionId, String address) {
    return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                  .getBoolean("qr_" + subscriptionId + "_" + address, false);
  }
}
