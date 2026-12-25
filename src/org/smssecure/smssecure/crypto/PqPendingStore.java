package org.smssecure.smssecure.crypto;

/** Frosted SMS: keeps the post-quantum state of key exchanges and identities. */
public interface PqPendingStore {
  void storePending(String address, int sequence, byte[] privateKey);
  byte[] loadPending(String address, int sequence);
  void removePending(String address, int sequence);
  void markQuantumResistant(String address, boolean quantumResistant);

  /** Our ML-DSA-87 identity seed (32 bytes); made and kept on first use. */
  byte[] loadOwnPqIdentitySeed();
  /** The contact's ML-DSA-87 public key, or null if not seen yet. */
  byte[] loadPeerPqIdentity(String address);
  void storePeerPqIdentity(String address, byte[] publicKey);
}
