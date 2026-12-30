package org.smssecure.smssecure.crypto;

/** Frosted SMS: keeps the post-quantum state of key exchanges and identities. */
public interface PqPendingStore {
  void storePending(String address, int sequence, byte[] privateKey);
  byte[] loadPending(String address, int sequence);
  void removePending(String address, int sequence);

  /** Our ML-DSA-87 identity seed (32 bytes); made and kept on first use. */
  byte[] loadOwnPqIdentitySeed();
  /** The contact's ML-DSA-87 public key, or null if not seen yet. */
  byte[] loadPeerPqIdentity(String address);
  void storePeerPqIdentity(String address, byte[] publicKey);

  /** A new session is stored and in use. Its id is the same on both phones (SessionLife.sessionId). */
  void sessionStarted(String address, byte[] sessionId, byte[] identityKey, boolean quantumResistant);
  /** True if the last session with this same identity was quantum-resistant. */
  boolean wasQuantumResistant(String address, byte[] identityKey);
  /** How long ago we last asked this contact for a session, in milliseconds. */
  long requestAge(String address);
}
