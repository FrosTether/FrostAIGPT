package org.smssecure.smssecure.relay;

import java.nio.ByteBuffer;
import java.nio.BufferUnderflowException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;

/**
 * What is inside a packet: a body signed by the phone that wrote it. The signature names the address it was written
 * to, so a receiver can't pass it on as if it had been written to someone else.
 */
final class Letter {
  private static final String SIGNED = "qore-letter-signed-v1\n";

  /** The writer's id: SHA-256 of its public key. */
  final String from;
  final byte[] key, body;
  /** The same for every copy of this letter, however often it is sealed again. */
  final String mark;

  private Letter(byte[] key, byte[] body, byte[] signed) {
    this.key = key; this.body = body; this.from = Bytes.hex(Bytes.sha256(key)); this.mark = Bytes.hex(Bytes.sha256(Bytes.join(key, signed)));
  }

  static byte[] write(PhoneKey phone, byte[] address, byte[] body) throws Exception {
    byte[] key = phone.publicKey(), signature = phone.sign(SIGNED, Bytes.join(address, body));
    return ByteBuffer.allocate(4 + key.length + signature.length + body.length)
        .putShort((short) key.length).put(key).putShort((short) signature.length).put(signature).put(body).array();
  }

  /** Null unless the phone it names really wrote it to this address. */
  static Letter read(byte[] address, byte[] plain) {
    try {
      ByteBuffer in = ByteBuffer.wrap(plain);
      byte[] key = new byte[in.getShort()];
      in.get(key);
      byte[] signature = new byte[in.getShort()];
      in.get(signature);
      byte[] body = new byte[in.remaining()];
      in.get(body);
      Signature check = Signature.getInstance("SHA256withECDSA");
      check.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(key)));
      check.update(SIGNED.getBytes(Bytes.UTF8));
      check.update(address);
      check.update(body);
      return check.verify(signature) ? new Letter(key, body, Bytes.join(address, body)) : null;
    } catch (BufferUnderflowException e) {
      return null;
    } catch (NegativeArraySizeException e) {
      return null;
    } catch (java.security.GeneralSecurityException e) {
      return null;
    }
  }
}
