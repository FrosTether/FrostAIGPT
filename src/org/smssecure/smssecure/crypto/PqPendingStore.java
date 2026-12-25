package org.smssecure.smssecure.crypto;

/** Frosted SMS: keeps the ML-KEM private key of a key exchange we started until the reply comes. */
public interface PqPendingStore {
  void storePending(String address, int sequence, byte[] privateKey);
  byte[] loadPending(String address, int sequence);
  void removePending(String address, int sequence);
  void markQuantumResistant(String address, boolean quantumResistant);
}
