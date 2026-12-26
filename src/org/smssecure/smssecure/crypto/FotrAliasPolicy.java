package org.smssecure.smssecure.crypto;

/** Shared local alias policy. A label is not a registry attestation or a wallet key. */
public final class FotrAliasPolicy {
  private FotrAliasPolicy() {}
  public static boolean validLabel(String label) {
    return label != null && !label.startsWith("xn--")
        && label.matches("[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?");
  }
  public static boolean newPassphrase(char[] secret) {
    return secret != null && Character.codePointCount(secret, 0, secret.length) >= 15;
  }
}
