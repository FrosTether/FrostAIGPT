package org.smssecure.smssecure.relay;

import org.bouncycastle.util.encoders.Base64;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;

import org.bouncycastle.crypto.engines.AESEngine;
import org.bouncycastle.crypto.modes.GCMBlockCipher;
import org.bouncycastle.crypto.params.AEADParameters;
import org.bouncycastle.crypto.params.KeyParameter;

/**
 * Seals what goes through a room. Everyone in a room shares its key, so each message is also signed by the
 * phone that wrote it: neither the relay nor another member can put words in someone's mouth.
 */
public final class RoomSeal {
  private static final String MESSAGE = "frosted-room-message-v1\n";
  private static final String CARD    = "frosted-room-card-v1\n";
  private static final int    VERSION = 1, NONCE = 12, TAG = 128;

  private RoomSeal() {}

  /** A room's name and key. Sealed with the code and PIN, and kept by the relay for people who join. */
  public static final class Card {
    public final String name;
    final byte[] key;

    private Card(String name, byte[] key) { this.name = name; this.key = key; }

    /** A new room, or a new key for one after someone was removed. */
    public static Card create(String name) { return new Card(name, Bytes.random(32)); }

    public Card renamed(String name) { return new Card(name, key); }

    public String seal(String roomId, RoomCode.Entry entry) throws GeneralSecurityException {
      try {
        String json = new JSONObject().put("name", name).put("key", Base64.toBase64String(key)).toString();
        return Base64.toBase64String(encrypt(entry.cardKey, CARD + roomId, json.getBytes(Bytes.UTF8)));
      } catch (org.json.JSONException e) {
        throw new GeneralSecurityException(e);
      }
    }

    public static Card open(String roomId, RoomCode.Entry entry, String sealed) throws GeneralSecurityException {
      try {
        JSONObject json = new JSONObject(new String(decrypt(entry.cardKey, CARD + roomId, Base64.decode(sealed)), Bytes.UTF8));
        byte[] key = Base64.decode(json.getString("key"));
        if (key.length != 32) throw new GeneralSecurityException("Bad room key");
        return new Card(json.getString("name"), key);
      } catch (org.json.JSONException e) {
        throw new GeneralSecurityException("Unreadable room card", e);
      } catch (RuntimeException e) {
        throw new GeneralSecurityException("Unreadable room card", e);
      }
    }
  }

  public static byte[] seal(Card card, String roomId, String messageId, PhoneKey phone, byte[] body) throws Exception {
    byte[] key = phone.publicKey(), signature = phone.sign(MESSAGE, signed(roomId, messageId, body));
    ByteArrayOutputStream out = new ByteArrayOutputStream();
    DataOutputStream data = new DataOutputStream(out);
    data.writeShort(key.length);
    data.write(key);
    data.writeShort(signature.length);
    data.write(signature);
    data.write(body);
    return encrypt(card.key, MESSAGE + roomId + "\n" + messageId, out.toByteArray());
  }

  /** Returns the message only if the phone the relay named as sender really signed it for this room. */
  public static byte[] open(Card card, String roomId, String messageId, String sender, byte[] sealed) throws GeneralSecurityException {
    byte[] plain = decrypt(card.key, MESSAGE + roomId + "\n" + messageId, sealed);
    try {
      DataInputStream data = new DataInputStream(new ByteArrayInputStream(plain));
      byte[] key = new byte[data.readUnsignedShort()];
      data.readFully(key);
      byte[] signature = new byte[data.readUnsignedShort()];
      data.readFully(signature);
      byte[] body = new byte[data.available()];
      data.readFully(body);
      if (!Bytes.hex(Bytes.sha256(key)).equals(sender)) throw new GeneralSecurityException("Not from the named sender");
      Signature check = Signature.getInstance("SHA256withECDSA");
      check.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(key)));
      check.update(MESSAGE.getBytes(Bytes.UTF8));
      check.update(signed(roomId, messageId, body));
      if (!check.verify(signature)) throw new GeneralSecurityException("Not signed by the sender");
      return body;
    } catch (java.io.IOException e) {
      throw new GeneralSecurityException("Unreadable room message", e);
    }
  }

  private static byte[] signed(String roomId, String messageId, byte[] body) {
    // Both ids have a fixed length, so nothing can slide from one part into the next.
    byte[] start = (roomId + "\n" + messageId + "\n").getBytes(Bytes.UTF8);
    byte[] all = Arrays.copyOf(start, start.length + body.length);
    System.arraycopy(body, 0, all, start.length, body.length);
    return all;
  }

  /** version, nonce, then AES-256-GCM. */
  private static byte[] encrypt(byte[] key, String about, byte[] plain) throws GeneralSecurityException {
    byte[] nonce = Bytes.random(NONCE);
    byte[] sealed = gcm(true, key, nonce, about, plain, 0, plain.length);
    byte[] out = new byte[1 + NONCE + sealed.length];
    out[0] = VERSION;
    System.arraycopy(nonce, 0, out, 1, NONCE);
    System.arraycopy(sealed, 0, out, 1 + NONCE, sealed.length);
    return out;
  }

  private static byte[] decrypt(byte[] key, String about, byte[] sealed) throws GeneralSecurityException {
    int start = 1 + NONCE;
    if (sealed.length < start + TAG / 8 || sealed[0] != VERSION) throw new GeneralSecurityException("Not a sealed room message");
    return gcm(false, key, Arrays.copyOfRange(sealed, 1, start), about, sealed, start, sealed.length - start);
  }

  private static byte[] gcm(boolean sealing, byte[] key, byte[] nonce, String about, byte[] in, int offset, int length)
      throws GeneralSecurityException {
    GCMBlockCipher cipher = new GCMBlockCipher(new AESEngine());
    cipher.init(sealing, new AEADParameters(new KeyParameter(key), TAG, nonce, about.getBytes(Bytes.UTF8)));
    byte[] out = new byte[cipher.getOutputSize(length)];
    try {
      int at = cipher.processBytes(in, offset, length, out, 0);
      cipher.doFinal(out, at);
      return out;
    } catch (org.bouncycastle.crypto.CryptoException e) {
      throw new GeneralSecurityException("Wrong key or changed message", e);
    }
  }
}
