package org.smssecure.smssecure.relay;

/** The key a phone is known by. On Android it stays in the keystore; see DeviceKey. */
public interface PhoneKey {
  /** The P-256 public key as SubjectPublicKeyInfo. */
  byte[] publicKey() throws Exception;

  /** SHA256withECDSA in DER over the prefix followed by the rest. */
  byte[] sign(String prefix, byte[] rest) throws Exception;
}
