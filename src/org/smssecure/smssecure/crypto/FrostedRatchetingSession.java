package org.smssecure.smssecure.crypto;

import org.whispersystems.libsignal.InvalidKeyException;
import org.whispersystems.libsignal.ecc.Curve;
import org.whispersystems.libsignal.ecc.ECKeyPair;
import org.whispersystems.libsignal.ecc.ECPublicKey;
import org.whispersystems.libsignal.kdf.HKDF;
import org.whispersystems.libsignal.kdf.HKDFv3;
import org.whispersystems.libsignal.protocol.CiphertextMessage;
import org.whispersystems.libsignal.ratchet.ChainKey;
import org.whispersystems.libsignal.ratchet.RatchetingSession;
import org.whispersystems.libsignal.ratchet.RootKey;
import org.whispersystems.libsignal.ratchet.SymmetricSignalProtocolParameters;
import org.whispersystems.libsignal.state.SessionState;
import org.whispersystems.libsignal.util.ByteUtil;
import org.whispersystems.libsignal.util.Pair;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.util.Arrays;

/**
 * Frosted SMS: the symmetric (SMS key exchange) session setup from libsignal-protocol-java 2.8.1
 * (GPL-3.0), with an optional post-quantum secret. Without one it calls libsignal unchanged, so
 * sessions with Silence users stay compatible. With one, the ML-KEM shared secret is appended to
 * the Curve25519 agreements (as in Signal's PQXDH) and a separate KDF label is used.
 */
public final class FrostedRatchetingSession {
  private static final byte[] PQ_INFO = "FrostedSMS-PQ-MLKEM768".getBytes();

  private FrostedRatchetingSession() {}

  public static void initializeSession(SessionState sessionState,
                                       SymmetricSignalProtocolParameters parameters,
                                       byte[] pqSecret)
      throws InvalidKeyException
  {
    if (pqSecret == null) {
      RatchetingSession.initializeSession(sessionState, parameters);
      return;
    }

    boolean isAlice = parameters.getOurBaseKey().getPublicKey().compareTo(parameters.getTheirBaseKey()) < 0;

    try {
      sessionState.setSessionVersion(CiphertextMessage.CURRENT_VERSION);
      sessionState.setRemoteIdentityKey(parameters.getTheirIdentityKey());
      sessionState.setLocalIdentityKey(parameters.getOurIdentityKey().getPublicKey());

      ByteArrayOutputStream secrets = new ByteArrayOutputStream();
      byte[] discontinuity = new byte[32];
      Arrays.fill(discontinuity, (byte) 0xFF);
      secrets.write(discontinuity);

      if (isAlice) {
        // Alice's view: their base key plays the signed prekey.
        secrets.write(Curve.calculateAgreement(parameters.getTheirBaseKey(), parameters.getOurIdentityKey().getPrivateKey()));
        secrets.write(Curve.calculateAgreement(parameters.getTheirIdentityKey().getPublicKey(), parameters.getOurBaseKey().getPrivateKey()));
        secrets.write(Curve.calculateAgreement(parameters.getTheirBaseKey(), parameters.getOurBaseKey().getPrivateKey()));
      } else {
        secrets.write(Curve.calculateAgreement(parameters.getTheirIdentityKey().getPublicKey(), parameters.getOurBaseKey().getPrivateKey()));
        secrets.write(Curve.calculateAgreement(parameters.getTheirBaseKey(), parameters.getOurIdentityKey().getPrivateKey()));
        secrets.write(Curve.calculateAgreement(parameters.getTheirBaseKey(), parameters.getOurBaseKey().getPrivateKey()));
      }
      secrets.write(pqSecret);

      HKDF     kdf     = new HKDFv3();
      byte[][] derived = ByteUtil.split(kdf.deriveSecrets(secrets.toByteArray(), PQ_INFO, 64), 32, 32);
      RootKey  rootKey  = new RootKey(kdf, derived[0]);
      ChainKey chainKey = new ChainKey(kdf, derived[1], 0);

      if (isAlice) {
        ECKeyPair sendingRatchetKey = Curve.generateKeyPair();
        Pair<RootKey, ChainKey> sendingChain = rootKey.createChain(parameters.getTheirRatchetKey(), sendingRatchetKey);
        sessionState.addReceiverChain(parameters.getTheirRatchetKey(), chainKey);
        sessionState.setSenderChain(sendingRatchetKey, sendingChain.second());
        sessionState.setRootKey(sendingChain.first());
      } else {
        sessionState.setSenderChain(parameters.getOurRatchetKey(), chainKey);
        sessionState.setRootKey(rootKey);
      }
    } catch (IOException e) {
      throw new AssertionError(e);
    }
  }
}
