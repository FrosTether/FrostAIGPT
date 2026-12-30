package org.smssecure.smssecure.crypto;

import android.content.Context;
import android.content.SharedPreferences;
import android.util.Log;

import java.io.IOException;

import org.smssecure.smssecure.crypto.storage.SilenceIdentityKeyStore;
import org.smssecure.smssecure.crypto.storage.SilencePqStore;
import org.smssecure.smssecure.crypto.storage.SilencePreKeyStore;
import org.smssecure.smssecure.crypto.storage.SilenceSessionStore;
import org.smssecure.smssecure.protocol.AutoInitiate;
import org.smssecure.smssecure.protocol.KeyExchangeMessage;
import org.smssecure.smssecure.recipients.RecipientFactory;
import org.smssecure.smssecure.recipients.Recipients;
import org.smssecure.smssecure.sms.MessageSender;
import org.smssecure.smssecure.sms.OutgoingKeyExchangeMessage;
import org.smssecure.smssecure.util.Base64;
import org.smssecure.smssecure.util.TelephonyUtil;
import org.smssecure.smssecure.util.Util;
import org.whispersystems.libsignal.SessionCipher;
import org.whispersystems.libsignal.SignalProtocolAddress;
import org.whispersystems.libsignal.state.SessionRecord;

/**
 * Turns encryption on by itself. An ordinary text from this app ends in a run of spaces that people
 * don't see (AutoInitiate). When this phone receives one, the sender has the app, so it starts the
 * signed key exchange and the other phone answers by itself. Nobody without the app gets anything.
 */
public final class AutoEncrypt {
  private static final String TAG   = AutoEncrypt.class.getSimpleName();
  private static final long   RETRY = 60 * 60 * 1000L;

  private AutoEncrypt() {}

  /** Called once for each ordinary incoming text. A mark that arrives despite a session means the other phone lost its keys. */
  public static void onPlainText(Context ctx, final MasterSecret masterSecret, final String number,
                                 String body, final int subscriptionId, final long threadId)
  {
    final Context context = ctx.getApplicationContext();
    if (masterSecret == null || number == null || !AutoInitiate.isTagged(body)) return;
    if (!Util.isDefaultSmsProvider(context) || !IdentityKeyUtil.hasIdentityKey(context, subscriptionId)) return;

    final Recipients recipients = RecipientFactory.getRecipientsFromString(context, number, false);
    if (!AutoInitiate.isTaggableDestination(recipients) || TelephonyUtil.isMyPhoneNumber(context, number)) return;

    final SharedPreferences prefs = context.getSharedPreferences("frozen_auto_encrypt", 0);
    final String            key   = "tried_" + threadId + "_" + subscriptionId;
    synchronized (AutoEncrypt.class) {
      long now = System.currentTimeMillis(), tried = prefs.getLong(key, 0);
      if (tried <= now && now - tried < RETRY) return;
      prefs.edit().putLong(key, now).commit();
    }

    new Thread(() -> {
      try {
        if (!start(context, masterSecret, recipients, subscriptionId)) prefs.edit().remove(key).commit();
        else OpusExchange.forget(context, threadId, subscriptionId);
      } catch (Exception e) {
        Log.w(TAG, e);
        prefs.edit().remove(key).commit();
      }
    }, "AutoEncrypt").start();
  }

  /** Asks for new keys. The old session keeps working until the other phone answers. */
  public static void refresh(Context ctx, final MasterSecret masterSecret, final Recipients recipients, final int subscriptionId) {
    final Context context = ctx.getApplicationContext();
    final String  number  = recipients.getPrimaryRecipient().getNumber();
    if (!Util.isDefaultSmsProvider(context) || !IdentityKeyUtil.hasIdentityKey(context, subscriptionId)) return;
    synchronized (AutoEncrypt.class) {
      long age = SessionClock.requestAge(context, subscriptionId, number);
      if (age >= 0 && age < SessionLife.RETRY_MS) return;
      SessionClock.asked(context, subscriptionId, number);
      SessionClock.quiet(context, subscriptionId, number);
    }
    new Thread(() -> {
      try {
        Log.i(TAG, "Refreshing keys: " + start(context, masterSecret, recipients, subscriptionId));
      } catch (Exception e) {
        Log.w(TAG, e);
      }
    }, "KeyRefresh").start();
  }

  /** False if the key server couldn't be reached. Then nothing is sent, and the next text tries again. */
  private static boolean start(Context context, MasterSecret masterSecret, Recipients recipients, int subscriptionId)
      throws IOException
  {
    SignalProtocolAddress address  = new SignalProtocolAddress(recipients.getPrimaryRecipient().getNumber(), 1);
    SilenceSessionStore   sessions = new SilenceSessionStore(context, masterSecret, subscriptionId);
    SilencePreKeyStore    preKeys  = new SilencePreKeyStore(context, masterSecret, subscriptionId);
    SessionBuilder        builder  = new SessionBuilder(sessions, preKeys, preKeys,
        new SilenceIdentityKeyStore(context, masterSecret, subscriptionId), address);
    final FrostedKeyRelay relay    = new FrostedKeyRelay();
    final boolean[]       uploaded = new boolean[1];

    builder.setPqStore(new SilencePqStore(context, masterSecret, subscriptionId));
    builder.setPqRelay(new PqRelay() {
      @Override
      public byte[] upload(byte[] blob) {
        byte[] reference = relay.upload(blob);
        uploaded[0] = reference != null;
        return reference;
      }
      @Override
      public byte[] fetch(byte[] reference) {
        return relay.fetch(reference);
      }
    });

    builder.setPickOneCrossing(true);

    KeyExchangeMessage message;
    // Held throughout: a text encrypted in between would have its key used again after the old state is put back.
    synchronized (SessionCipher.SESSION_LOCK) {
      byte[] before = sessions.loadSession(address).serialize();
      message = builder.process();
      if (!uploaded[0]) {
        // Without the server the key takes over ten texts. Don't send those unasked.
        sessions.storeSession(address, new SessionRecord(before));
        return false;
      }
    }

    MessageSender.send(context, masterSecret,
        new OutgoingKeyExchangeMessage(recipients, Base64.encodeBytesWithoutPadding(message.serialize()), subscriptionId), -1, false);
    return true;
  }
}
