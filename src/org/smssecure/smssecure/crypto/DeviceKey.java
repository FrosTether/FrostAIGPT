package org.smssecure.smssecure.crypto;

import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;

import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;

/**
 * This phone's own key for the phone directory and the relay. Android's keystore makes it and never lets it out, in
 * secure hardware where the phone has it, so a copied backup can't pass for this phone. Needs Android 6+.
 */
public final class DeviceKey {
  private static final String STORE  = "AndroidKeyStore";
  private static final String ALIAS  = "frosted_directory_device";
  private static final String DIRECTORY = "frosted-directory-v1\n";

  private DeviceKey() {}

  /** The public half as base64 SubjectPublicKeyInfo, made on first use. */
  public static synchronized String publicKey() throws Exception {
    KeyStore store = open();
    if (!store.containsAlias(ALIAS)) {
      KeyPairGenerator generator = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
      generator.initialize(new KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_SIGN)
          .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1"))
          .setDigests(KeyProperties.DIGEST_SHA256)
          .build());
      generator.generateKeyPair();
      store = open();
    }
    Certificate certificate = store.getCertificate(ALIAS);
    if (certificate == null) throw new GeneralSecurityException("Device key is unavailable");
    return Base64.encodeToString(certificate.getPublicKey().getEncoded(), Base64.NO_WRAP);
  }

  /** Signs one directory request. The fixed prefix keeps the signature useless for anything else. */
  public static String sign(String request) throws Exception {
    return Base64.encodeToString(sign((DIRECTORY + request).getBytes("UTF-8")), Base64.NO_WRAP);
  }

  /** Signs for the relay and for rooms. Callers start with their own fixed prefix, never the directory's. */
  public static byte[] signWithPrefix(String prefix, byte[] rest) throws Exception {
    if (!prefix.startsWith("frosted-") || !prefix.endsWith("\n") || prefix.equals(DIRECTORY)) {
      throw new GeneralSecurityException("Unexpected signing prefix");
    }
    byte[] start = prefix.getBytes("UTF-8");
    byte[] all   = Arrays.copyOf(start, start.length + rest.length);
    System.arraycopy(rest, 0, all, start.length, rest.length);
    return sign(all);
  }

  private static byte[] sign(byte[] data) throws Exception {
    PrivateKey key = (PrivateKey) open().getKey(ALIAS, null);
    if (key == null) throw new GeneralSecurityException("Device key is unavailable");
    Signature signature = Signature.getInstance("SHA256withECDSA");
    signature.initSign(key);
    signature.update(data);
    return signature.sign();
  }

  private static KeyStore open() throws Exception {
    KeyStore store = KeyStore.getInstance(STORE);
    store.load(null);
    return store;
  }
}
