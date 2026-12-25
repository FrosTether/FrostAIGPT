package org.smssecure.smssecure.crypto;

import org.bouncycastle.crypto.AsymmetricCipherKeyPair;
import org.bouncycastle.crypto.SecretWithEncapsulation;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMExtractor;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMGenerator;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMKeyGenerationParameters;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMKeyPairGenerator;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMParameters;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMPrivateKeyParameters;
import org.bouncycastle.pqc.crypto.mlkem.MLKEMPublicKeyParameters;

import java.security.SecureRandom;

/**
 * Frosted SMS: ML-KEM-768 (FIPS 203), the post-quantum key encapsulation used to make the
 * SMS key exchange hybrid. Its shared secret is mixed into the session's master secret next
 * to the usual Curve25519 agreements, so breaking the session needs both broken.
 */
public final class FrostedPq {
  public static final MLKEMParameters PARAMS = MLKEMParameters.ml_kem_768;
  public static final int PUBLIC_KEY_LENGTH  = 1184;
  public static final int CIPHERTEXT_LENGTH  = 1088;

  private FrostedPq() {}

  /** Returns {publicKey, privateKey}. */
  public static byte[][] generateKeyPair() {
    MLKEMKeyPairGenerator generator = new MLKEMKeyPairGenerator();
    generator.init(new MLKEMKeyGenerationParameters(new SecureRandom(), PARAMS));
    AsymmetricCipherKeyPair pair = generator.generateKeyPair();
    return new byte[][] {
        ((MLKEMPublicKeyParameters) pair.getPublic()).getEncoded(),
        ((MLKEMPrivateKeyParameters) pair.getPrivate()).getEncoded()
    };
  }

  /** Returns {sharedSecret, ciphertext}. */
  public static byte[][] encapsulate(byte[] publicKey) {
    if (publicKey == null || publicKey.length != PUBLIC_KEY_LENGTH) throw new IllegalArgumentException("Bad ML-KEM public key");
    SecretWithEncapsulation result = new MLKEMGenerator(new SecureRandom())
        .generateEncapsulated(new MLKEMPublicKeyParameters(PARAMS, publicKey));
    return new byte[][] {result.getSecret(), result.getEncapsulation()};
  }

  public static byte[] decapsulate(byte[] privateKey, byte[] ciphertext) {
    if (ciphertext == null || ciphertext.length != CIPHERTEXT_LENGTH) throw new IllegalArgumentException("Bad ML-KEM ciphertext");
    return new MLKEMExtractor(new MLKEMPrivateKeyParameters(PARAMS, privateKey)).extractSecret(ciphertext);
  }
}
