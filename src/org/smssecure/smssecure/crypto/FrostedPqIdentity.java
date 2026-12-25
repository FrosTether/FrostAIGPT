package org.smssecure.smssecure.crypto;

import org.bouncycastle.pqc.crypto.mldsa.MLDSAParameters;
import org.bouncycastle.pqc.crypto.mldsa.MLDSAPrivateKeyParameters;
import org.bouncycastle.pqc.crypto.mldsa.MLDSAPublicKeyParameters;
import org.bouncycastle.pqc.crypto.mldsa.MLDSASigner;

import java.io.ByteArrayOutputStream;
import java.nio.charset.Charset;
import java.security.MessageDigest;
import java.security.SecureRandom;

/**
 * Frosted: the quantum-resistant half of a Frosted identity, an ML-DSA-87 key (FIPS 204, NIST
 * level 5). It is made from a 32-byte seed: HKDF of the Qoin.me key sound (label
 * "frosted.identity.mldsa87"), or random for people without one. It signs every secure chat start
 * that goes through the Frosted key server, and the fOTR ID covers it.
 */
public final class FrostedPqIdentity {
  public static final MLDSAParameters PARAMS = MLDSAParameters.ml_dsa_87;
  public static final int PUBLIC_KEY_LENGTH  = 2592;
  public static final int SIGNATURE_LENGTH   = 4627;
  public static final String SEED_LABEL      = "frosted.identity.mldsa87";
  private static final String ALPHABET       = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  private static final Charset UTF8          = Charset.forName("UTF-8");

  private FrostedPqIdentity() {}

  public static byte[] newSeed() {
    byte[] seed = new byte[32];
    new SecureRandom().nextBytes(seed);
    return seed;
  }

  public static byte[] seedFromMaster(byte[] masterSeed) {
    return FrostedMaster.derive(masterSeed, SEED_LABEL, 32);
  }

  public static byte[] publicKey(byte[] seed) {
    return new MLDSAPrivateKeyParameters(PARAMS, seed).getPublicKeyParameters().getEncoded();
  }

  public static byte[] sign(byte[] seed, byte[] message) {
    try {
      MLDSASigner signer = new MLDSASigner();
      signer.init(true, new MLDSAPrivateKeyParameters(PARAMS, seed));
      signer.update(message, 0, message.length);
      return signer.generateSignature();
    } catch (Exception e) {
      throw new AssertionError(e);
    }
  }

  public static boolean verify(byte[] publicKey, byte[] message, byte[] signature) {
    if (publicKey == null || publicKey.length != PUBLIC_KEY_LENGTH || signature == null) return false;
    try {
      MLDSASigner verifier = new MLDSASigner();
      verifier.init(false, new MLDSAPublicKeyParameters(PARAMS, publicKey));
      verifier.update(message, 0, message.length);
      return verifier.verifySignature(signature);
    } catch (Exception e) {
      return false;
    }
  }

  /**
   * The quantum-resistant fOTR ID, FR-XXXX-XXXX-XXXX-XXXX: the first 80 bits of
   * SHA-256("FOTR_ID_V2" || Curve25519 identity key (33 bytes, with 0x05) || ML-DSA-87 public key).
   */
  public static String fotrId(byte[] curveIdentityKey, byte[] mlDsaPublicKey) {
    try {
      MessageDigest sha = MessageDigest.getInstance("SHA-256");
      sha.update("FOTR_ID_V2".getBytes(UTF8));
      sha.update(curveIdentityKey);
      sha.update(mlDsaPublicKey);
      byte[] h = sha.digest();
      StringBuilder code = new StringBuilder();
      int bits = 0, value = 0, taken = 0;
      for (int i = 0; taken < 16; ) {
        if (bits < 5) { value = (value << 8) | (h[i++] & 0xff); bits += 8; }
        code.append(ALPHABET.charAt((value >> (bits - 5)) & 31));
        bits -= 5;
        taken++;
      }
      return "FR-" + code.substring(0, 4) + "-" + code.substring(4, 8) + "-" + code.substring(8, 12) + "-" + code.substring(12, 16);
    } catch (Exception e) {
      throw new AssertionError(e);
    }
  }

  /** What each side signs when starting a secure chat: binds the ML-DSA key to the whole handshake. */
  public static byte[] transcript(boolean response, int sequence, byte[] baseKey, byte[] ratchetKey,
                                  byte[] identityKey, byte[] pqPart)
  {
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    byte[] tag = "FROSTED_PQ_AUTH_V1".getBytes(UTF8);
    out.write(tag, 0, tag.length);
    out.write(response ? 1 : 0);
    out.write(sequence >>> 24); out.write(sequence >>> 16); out.write(sequence >>> 8); out.write(sequence);
    for (byte[] part : new byte[][] {baseKey, ratchetKey, identityKey, pqPart}) {
      out.write(part.length >>> 8); out.write(part.length);
      out.write(part, 0, part.length);
    }
    return out.toByteArray();
  }
}
