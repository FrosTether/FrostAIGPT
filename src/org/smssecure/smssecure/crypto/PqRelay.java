package org.smssecure.smssecure.crypto;

/**
 * Frosted SMS: carries the big post-quantum part of a key exchange over the internet, so the
 * texts only hold a 16-byte reference. A reference is the first 16 bytes of SHA-256 of the blob.
 */
public interface PqRelay {
  /** Stores the blob and returns its reference, or null when it couldn't be stored. */
  byte[] upload(byte[] blob);
  /** Returns the blob whose reference this is (hash checked), or null when it can't be fetched. */
  byte[] fetch(byte[] reference);
}
