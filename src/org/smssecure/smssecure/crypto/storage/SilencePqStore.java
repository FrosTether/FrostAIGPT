package org.smssecure.smssecure.crypto.storage;

import android.content.Context;
import android.content.SharedPreferences;

import org.smssecure.smssecure.crypto.MasterCipher;
import org.smssecure.smssecure.crypto.MasterSecret;
import org.smssecure.smssecure.crypto.PqPendingStore;
import org.smssecure.smssecure.crypto.SessionClock;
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

  /**
   * Filed by contact, as sessions and identities are. The number a text arrives from is often written
   * differently (+15551234567) from the one we texted (5551234567), and the reply must find its key.
   */
  private static String contact(Context context, String address) {
    return "c" + SessionClock.contactId(context, address);
  }

  private String pendingKey(String address, int sequence) {
    return "pending_" + subscriptionId + "_" + contact(context, address) + "_" + sequence;
  }

  /** Where versions up to 232 kept it. */
  private String oldPendingKey(String address, int sequence) {
    return "pending_" + subscriptionId + "_" + address + "_" + sequence;
  }

  @Override
  public void storePending(String address, int sequence, byte[] privateKey) {
    byte[] sealed = new MasterCipher(masterSecret).encryptBytes(privateKey);
    if (sealed == null) return;
    prefs().edit().putString(pendingKey(address, sequence), Base64.encodeBytes(sealed)).commit();
    SessionClock.asked(context, subscriptionId, address);
  }

  @Override
  public byte[] loadPending(String address, int sequence) {
    String value = prefs().getString(pendingKey(address, sequence), prefs().getString(oldPendingKey(address, sequence), null));
    if (value == null) return null;
    try {
      return new MasterCipher(masterSecret).decryptBytes(Base64.decode(value));
    } catch (Exception e) {
      return null;
    }
  }

  @Override
  public void removePending(String address, int sequence) {
    prefs().edit().remove(pendingKey(address, sequence)).remove(oldPendingKey(address, sequence)).apply();
  }

  @Override
  public void sessionStarted(String address, byte[] sessionId, byte[] identityKey, boolean quantumResistant) {
    String contact = contact(context, address);
    prefs().edit().putBoolean("qr_" + subscriptionId + "_" + contact, quantumResistant)
                  .putBoolean("qr_any_" + contact, quantumResistant).commit();
    SessionClock.started(context, subscriptionId, address, sessionId, identityKey, quantumResistant);
  }

  @Override
  public boolean wasQuantumResistant(String address, byte[] identityKey) {
    return SessionClock.wasQuantumResistant(context, subscriptionId, address, identityKey);
  }

  @Override
  public long requestAge(String address) {
    return SessionClock.requestAge(context, subscriptionId, address);
  }

  public static void clearQuantumResistant(Context context, int subscriptionId, String address) {
    SharedPreferences.Editor edit = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit();
    for (String name : new String[] {contact(context, address), address})
      edit.remove("qr_" + subscriptionId + "_" + name).remove("qr_any_" + name);
    edit.commit();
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
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    String value = prefs.getString("peer_mldsa_" + subscriptionId + "_" + contact(context, address),
                                   prefs.getString("peer_mldsa_" + subscriptionId + "_" + address, null));
    try {
      return value == null ? null : Base64.decode(value);
    } catch (Exception e) {
      return null;
    }
  }

  @Override
  public void storePeerPqIdentity(String address, byte[] publicKey) {
    prefs().edit().putString("peer_mldsa_" + subscriptionId + "_" + contact(context, address), Base64.encodeBytes(publicKey)).apply();
  }

  /** True when the newest secure session with this number used the post-quantum exchange. */
  public static boolean isQuantumResistant(Context context, String address) {
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    return prefs.getBoolean("qr_any_" + contact(context, address), prefs.getBoolean("qr_any_" + address, false));
  }

  public static boolean isQuantumResistant(Context context, int subscriptionId, String address) {
    SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    return prefs.getBoolean("qr_" + subscriptionId + "_" + contact(context, address),
                            prefs.getBoolean("qr_" + subscriptionId + "_" + address, false));
  }
}
