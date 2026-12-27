package org.smssecure.smssecure.crypto;

import java.security.MessageDigest;

/**
 * The rules for how long a secure session lasts. No Android code, so tools/pqtest can check them.
 *
 * Keys are refreshed when a text is sent after the interval has passed, never on a timer, because
 * every refresh is a carrier text each way. A session older than a day is not used for sending.
 */
public final class SessionLife {
  public static final int  STEP_MINUTES    = 5;
  public static final int  DEFAULT_MINUTES = 15;
  public static final int  MAX_MINUTES     = 60;
  public static final long EXPIRY_MS       = 24 * 60 * 60 * 1000L;
  /** While both sides' requests are this fresh, both pick the same one. Older ones count as lost. */
  public static final long CROSSING_MS     = 15 * 60 * 1000L;
  /** A lost refresh request is sent again after this long. */
  public static final long RETRY_MS        = 5 * 60 * 1000L;
  /** Clocks that were moved back by more than this make a session count as due. */
  private static final long SKEW_MS        = 60 * 1000L;

  public enum State { FRESH, REFRESH_DUE, EXPIRED }

  private SessionLife() {}

  /** Rounds to a five-minute step between 5 and 60. */
  public static int clampMinutes(int minutes) {
    int stepped = Math.round(minutes / (float) STEP_MINUTES) * STEP_MINUTES;
    return Math.max(STEP_MINUTES, Math.min(MAX_MINUTES, stepped));
  }

  public static State state(long established, long now, int refreshMinutes) {
    long age = now - established;
    if (age < -SKEW_MS)                                 return State.REFRESH_DUE;
    if (age >= EXPIRY_MS)                               return State.EXPIRED;
    if (age >= clampMinutes(refreshMinutes) * 60 * 1000L) return State.REFRESH_DUE;
    return State.FRESH;
  }

  /** Both phones compare the same two keys, so exactly one of two crossing requests is answered. */
  public static boolean ourRequestWins(byte[] ourBaseKey, byte[] theirBaseKey, long ourRequestAge) {
    return ourRequestAge >= 0 && ourRequestAge < CROSSING_MS && compare(ourBaseKey, theirBaseKey) < 0;
  }

  /** The same 32 bytes on both phones, and different for every session. */
  public static byte[] sessionId(byte[] oneBaseKey, byte[] otherBaseKey) {
    boolean inOrder = compare(oneBaseKey, otherBaseKey) < 0;
    try {
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      sha.update("FROSTED_SESSION_ID_V1".getBytes("UTF-8"));
      sha.update(inOrder ? oneBaseKey : otherBaseKey);
      sha.update(inOrder ? otherBaseKey : oneBaseKey);
      return sha.digest();
    } catch (Exception e) {
      throw new AssertionError(e);
    }
  }

  private static int compare(byte[] a, byte[] b) {
    for (int i = 0; i < Math.min(a.length, b.length); i++) {
      if (a[i] != b[i]) return (a[i] & 0xff) - (b[i] & 0xff);
    }
    return a.length - b.length;
  }
}
