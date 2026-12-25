package tech.finux.frosted;

import org.bouncycastle.crypto.digests.SHA256Digest;
import org.bouncycastle.crypto.generators.HKDFBytesGenerator;
import org.bouncycastle.crypto.params.HKDFParameters;
import org.bouncycastle.math.ec.rfc7748.X25519;

import java.nio.charset.Charset;

/**
 * Frosted master key: one 32-byte secret (the seed in an mQoin SINE4 key sound) from which each
 * app makes its own, unrelated key: HKDF-SHA256(seed, salt "FROSTED_MASTER_V1", info = app label).
 * A key leaked from one app says nothing about the seed or the other apps' keys.
 * Labels: "frosted.identity" (the fOTR identity shared by Frosted and Frosted SMS).
 * Spec: FROSTED-MASTER-KEY.md on the frosted-sms branch.
 */
public final class FrostedMaster {
  public static final String SALT           = "FROSTED_MASTER_V1";
  public static final String IDENTITY_LABEL = "frosted.identity";

  private FrostedMaster() {}

  public static byte[] derive(byte[] seed, String label, int length) {
    Charset utf8 = Charset.forName("UTF-8");
    HKDFBytesGenerator hkdf = new HKDFBytesGenerator(new SHA256Digest());
    hkdf.init(new HKDFParameters(seed, SALT.getBytes(utf8), label.getBytes(utf8)));
    byte[] out = new byte[length];
    hkdf.generateBytes(out, 0, length);
    return out;
  }

  /** Returns {privateKey32, publicKey32} of the Curve25519 identity made from the seed. */
  public static byte[][] identity(byte[] seed) {
    byte[] priv = derive(seed, IDENTITY_LABEL, 32);
    priv[0] &= (byte) 248; priv[31] &= 127; priv[31] |= 64;
    byte[] pub = new byte[32];
    X25519.scalarMultBase(priv, 0, pub, 0);
    return new byte[][] {priv, pub};
  }
}
