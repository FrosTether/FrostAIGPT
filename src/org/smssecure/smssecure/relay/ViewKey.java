package org.smssecure.smssecure.relay;

import org.bouncycastle.crypto.params.X25519PrivateKeyParameters;
import org.bouncycastle.crypto.params.X25519PublicKeyParameters;

/** Finds and opens the messages sent to one address: a phone's own, or one that a room's members share. */
final class ViewKey {
  private final X25519PrivateKeyParameters key;
  /** What senders need. */
  final byte[] address;

  ViewKey(byte[] secret) {
    if (secret.length != 32) throw new IllegalArgumentException("A view key is 32 bytes");
    key     = new X25519PrivateKeyParameters(secret, 0);
    address = key.generatePublicKey().getEncoded();
  }

  static ViewKey create() { return new ViewKey(Bytes.random(32)); }

  byte[] secret() { return key.getEncoded(); }

  /** Null for a point nobody honest would send. */
  byte[] shared(byte[] point) {
    byte[] out = new byte[32];
    try {
      key.generateSecret(new X25519PublicKeyParameters(point, 0), out, 0);
      return out;
    } catch (RuntimeException e) {
      return null;
    }
  }
}
