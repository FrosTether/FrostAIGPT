package org.smssecure.smssecure.crypto;

import android.content.Context;
import android.content.SharedPreferences;
import android.os.Build;
import android.support.annotation.NonNull;

import org.smssecure.smssecure.crypto.storage.SilencePqStore;
import org.smssecure.smssecure.recipients.RecipientFactory;
import org.smssecure.smssecure.recipients.Recipients;
import org.smssecure.smssecure.transport.UndeliverableMessageException;
import org.smssecure.smssecure.util.Base64;
import org.smssecure.smssecure.util.SilencePreferences;
import org.smssecure.smssecure.util.dualsim.SubscriptionInfoCompat;
import org.smssecure.smssecure.util.dualsim.SubscriptionManagerCompat;

import java.security.MessageDigest;

/**
 * When each secure session started, and whether a contact's texts have been encrypted before.
 * Filed by contact, like the sessions themselves, so 5551234567 and +15551234567 are the same.
 * The rules are in SessionLife.
 */
public final class SessionClock {
  private static final String PREFS     = "frosted_sessions";
  /** A Wave for the session before this one still counts this long, for one sent during a refresh. */
  private static final long   PREVIOUS  = 5 * 60 * 1000L;
  private static final long   QUIET     = 10 * 60 * 1000L;

  private SessionClock() {}

  private static SharedPreferences prefs(Context context) {
    return context.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
  }

  public static long contactId(Context context, @NonNull String number) {
    return RecipientFactory.getRecipientsFromString(context, number, true).getPrimaryRecipient().getRecipientId();
  }

  private static String key(Context context, int subscriptionId, String number) {
    return contactId(context, number) + "_" + (Build.VERSION.SDK_INT < 22 ? -1 : subscriptionId);
  }

  public static void started(Context context, int subscriptionId, String number, byte[] sessionId,
                             byte[] identityKey, boolean quantumResistant)
  {
    String            key    = key(context, subscriptionId, number);
    SharedPreferences prefs  = prefs(context);
    SharedPreferences.Editor edit = prefs.edit();
    String            before = prefs.getString("id_" + key, null);
    if (before == null) edit.remove("previous_" + key);
    else                edit.putString("previous_" + key, before);
    edit.putString("id_" + key, Base64.encodeBytes(sessionId))
        .putLong("start_" + key, System.currentTimeMillis())
        .remove("asked_" + key)
        .putBoolean("secured_" + contactId(context, number), true);
    if (quantumResistant) edit.putString("quantum_" + key, Base64.encodeBytes(identityKey));
    else                  edit.remove("quantum_" + key);
    edit.commit();
  }

  /** The user or the contact ended the session on purpose, so the next one starts afresh. */
  public static void ended(Context context, int subscriptionId, String number) {
    String key = key(context, subscriptionId, number);
    prefs(context).edit().remove("id_" + key).remove("previous_" + key).remove("start_" + key)
                  .remove("asked_" + key).remove("quantum_" + key).remove("quiet_" + key).commit();
    SilencePqStore.clearQuantumResistant(context, subscriptionId, number);
  }

  public static void asked(Context context, int subscriptionId, String number) {
    prefs(context).edit().putLong("asked_" + key(context, subscriptionId, number), System.currentTimeMillis()).commit();
  }

  /** Milliseconds since we asked for a session, or -1 if nothing is waiting. */
  public static long requestAge(Context context, int subscriptionId, String number) {
    long asked = prefs(context).getLong("asked_" + key(context, subscriptionId, number), 0);
    long age   = System.currentTimeMillis() - asked;
    return asked == 0 || age < 0 ? -1 : age;
  }

  public static boolean wasQuantumResistant(Context context, int subscriptionId, String number, byte[] identityKey) {
    String saved = prefs(context).getString("quantum_" + key(context, subscriptionId, number), null);
    return saved != null && saved.equals(Base64.encodeBytes(identityKey));
  }

  /** Sessions made before this version have no start time. Theirs begins the first time it is asked for. */
  public static SessionLife.State state(Context context, int subscriptionId, String number) {
    String            key   = "start_" + key(context, subscriptionId, number);
    SharedPreferences prefs = prefs(context);
    long              now   = System.currentTimeMillis();
    if (!prefs.contains(key)) prefs.edit().putLong(key, now).commit();
    return SessionLife.state(prefs.getLong(key, now), now, SilencePreferences.getKeyRefreshMinutes(context));
  }

  public static byte[] sessionId(Context context, int subscriptionId, String number) {
    return decode(prefs(context).getString("id_" + key(context, subscriptionId, number), null));
  }

  /** True if this id is the session in use, or the one a refresh replaced moments ago. */
  public static boolean isCurrent(Context context, int subscriptionId, String number, byte[] sessionId) {
    String            key   = key(context, subscriptionId, number);
    SharedPreferences prefs = prefs(context);
    byte[] current  = decode(prefs.getString("id_" + key, null));
    byte[] previous = decode(prefs.getString("previous_" + key, null));
    long   age      = System.currentTimeMillis() - prefs.getLong("start_" + key, 0);
    return (current != null && MessageDigest.isEqual(current, sessionId)) ||
           (previous != null && age >= 0 && age < PREVIOUS && MessageDigest.isEqual(previous, sessionId));
  }

  private static byte[] decode(String value) {
    try { return value == null ? null : Base64.decode(value); }
    catch (java.io.IOException e) { return null; }
  }

  // Never fall back to plaintext without asking.

  public static void noteSecured(Context context, String number) {
    prefs(context).edit().putBoolean("secured_" + contactId(context, number), true).apply();
  }

  public static boolean wasSecured(Context context, String number) {
    return prefs(context).getBoolean("secured_" + contactId(context, number), false);
  }

  /** The user agreed to unencrypted texts with this contact. The next session turns the question back on. */
  public static void allowPlaintext(Context context, String number) {
    prefs(context).edit().remove("secured_" + contactId(context, number)).commit();
  }

  /** The SIM to answer from: the preferred one, unless only another one has a session with this contact. */
  public static int replySubscription(Context context, MasterSecret masterSecret, String number, int preferred) {
    if (SessionUtil.hasSession(context, masterSecret, number, preferred)) return preferred;
    if (Build.VERSION.SDK_INT >= 22) {
      for (SubscriptionInfoCompat sim : SubscriptionManagerCompat.from(context).getActiveSubscriptionInfoList()) {
        if (SessionUtil.hasSession(context, masterSecret, number, sim.getSubscriptionId())) return sim.getSubscriptionId();
      }
    }
    return preferred;
  }

  /**
   * For replies without a screen to ask on. If the contact's texts were encrypted and the session is
   * gone, the reply is sent as encrypted, which fails and shows the usual "not sent" notification.
   */
  public static boolean mustEncryptReply(Context context, MasterSecret masterSecret, String number, int subscriptionId) {
    return SessionUtil.hasSession(context, masterSecret, number, subscriptionId) || wasSecured(context, number);
  }

  // Sending.

  /** Called before anything is encrypted. An expired session isn't used; new keys are asked for instead. */
  public static void beforeSecureSend(Context context, MasterSecret masterSecret, Recipients recipients, int subscriptionId)
      throws UndeliverableMessageException
  {
    if (!recipients.isSingleRecipient()) return;
    String number = recipients.getPrimaryRecipient().getNumber();
    if (SessionUtil.hasSession(context, masterSecret, number, subscriptionId) &&
        state(context, subscriptionId, number) == SessionLife.State.EXPIRED)
    {
      AutoEncrypt.refresh(context, masterSecret, recipients, subscriptionId);
      throw new UndeliverableMessageException("Secure session expired");
    }
  }

  /** Called after something was sent encrypted, so the text itself never waits for new keys. */
  public static void afterSecureSend(Context context, MasterSecret masterSecret, Recipients recipients, int subscriptionId) {
    if (!recipients.isSingleRecipient()) return;
    String number = recipients.getPrimaryRecipient().getNumber();
    if (SessionUtil.hasSession(context, masterSecret, number, subscriptionId) &&
        state(context, subscriptionId, number) != SessionLife.State.FRESH)
    {
      AutoEncrypt.refresh(context, masterSecret, recipients, subscriptionId);
    }
  }

  // A refresh leaves no "key exchange" line in the chat.

  public static void quiet(Context context, int subscriptionId, String number) {
    prefs(context).edit().putLong("quiet_" + key(context, subscriptionId, number), System.currentTimeMillis()).commit();
  }

  public static boolean isQuiet(Context context, int subscriptionId, String number) {
    long age = System.currentTimeMillis() - prefs(context).getLong("quiet_" + key(context, subscriptionId, number), 0);
    return age >= 0 && age < QUIET;
  }
}
