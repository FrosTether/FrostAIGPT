package org.smssecure.smssecure.protocol;

import com.google.protobuf.ByteString;

import org.whispersystems.libsignal.IdentityKey;
import org.whispersystems.libsignal.InvalidKeyException;
import org.whispersystems.libsignal.InvalidMessageException;
import org.whispersystems.libsignal.InvalidVersionException;
import org.whispersystems.libsignal.LegacyMessageException;
import org.whispersystems.libsignal.protocol.CiphertextMessage;
import org.whispersystems.libsignal.protocol.SignalProtos;
import org.whispersystems.libsignal.ecc.Curve;
import org.whispersystems.libsignal.ecc.ECPublicKey;
import org.whispersystems.libsignal.util.ByteUtil;

import java.io.IOException;

import static org.whispersystems.libsignal.protocol.SignalProtos.KeyExchangeMessage.Builder;

public class KeyExchangeMessage {

  public static final int INITIATE_FLAG              = 0x01;
  public static final int RESPONSE_FLAG              = 0X02;
  public static final int SIMULTAENOUS_INITIATE_FLAG = 0x04;
  public static final int PICKS_ONE_FLAG             = 0x08;

  private final int         version;
  private final int         supportedVersion;
  private final int         sequence;
  private final int         flags;

  private final ECPublicKey baseKey;
  private final byte[]      baseKeySignature;
  private final ECPublicKey ratchetKey;
  private final IdentityKey identityKey;
  private final byte[]      serialized;

  // Frosted SMS: optional post-quantum (ML-KEM-768) parts, sent as extra protobuf fields that
  // Silence ignores. Initiate carries pqKey + pqKeySignature; response carries pqCiphertext.
  static final int PQ_KEY_FIELD           = 20;
  static final int PQ_KEY_SIGNATURE_FIELD = 21;
  static final int PQ_CIPHERTEXT_FIELD    = 22;
  // Frosted SMS: 16-byte references to the same parts on the Frosted key server (shorter texts).
  static final int PQ_KEY_REF_FIELD        = 23;
  static final int PQ_CIPHERTEXT_REF_FIELD = 24;

  private final byte[] pqKey;
  private final byte[] pqKeySignature;
  private final byte[] pqCiphertext;
  private final byte[] pqKeyRef;
  private final byte[] pqCiphertextRef;

  public KeyExchangeMessage(int messageVersion, int sequence, int flags,
                            ECPublicKey baseKey, byte[] baseKeySignature,
                            ECPublicKey ratchetKey,
                            IdentityKey identityKey)
  {
    this(messageVersion, sequence, flags, baseKey, baseKeySignature, ratchetKey, identityKey, null, null, null);
  }

  public KeyExchangeMessage(int messageVersion, int sequence, int flags,
                            ECPublicKey baseKey, byte[] baseKeySignature,
                            ECPublicKey ratchetKey,
                            IdentityKey identityKey,
                            byte[] pqKey, byte[] pqKeySignature, byte[] pqCiphertext)
  {
    this(messageVersion, sequence, flags, baseKey, baseKeySignature, ratchetKey, identityKey,
         pqKey, pqKeySignature, pqCiphertext, null, null);
  }

  public KeyExchangeMessage(int messageVersion, int sequence, int flags,
                            ECPublicKey baseKey, byte[] baseKeySignature,
                            ECPublicKey ratchetKey,
                            IdentityKey identityKey,
                            byte[] pqKey, byte[] pqKeySignature, byte[] pqCiphertext,
                            byte[] pqKeyRef, byte[] pqCiphertextRef)
  {
    this.pqKeyRef         = pqKeyRef;
    this.pqCiphertextRef  = pqCiphertextRef;
    this.pqKey            = pqKey;
    this.pqKeySignature   = pqKeySignature;
    this.pqCiphertext     = pqCiphertext;
    this.supportedVersion = CiphertextMessage.CURRENT_VERSION;
    this.version          = messageVersion;
    this.sequence         = sequence;
    this.flags            = flags;
    this.baseKey          = baseKey;
    this.baseKeySignature = baseKeySignature;
    this.ratchetKey       = ratchetKey;
    this.identityKey      = identityKey;

    byte[]  version = {ByteUtil.intsToByteHighAndLow(this.version, this.supportedVersion)};
    Builder builder = SignalProtos.KeyExchangeMessage
                                   .newBuilder()
                                   .setId((sequence << 5) | flags)
                                   .setBaseKey(ByteString.copyFrom(baseKey.serialize()))
                                   .setRatchetKey(ByteString.copyFrom(ratchetKey.serialize()))
                                   .setIdentityKey(ByteString.copyFrom(identityKey.serialize()));

    if (messageVersion >= 3) {
      builder.setBaseKeySignature(ByteString.copyFrom(baseKeySignature));
    }

    byte[] body = builder.build().toByteArray();
    body = appendField(body, PQ_KEY_FIELD, pqKey);
    body = appendField(body, PQ_KEY_SIGNATURE_FIELD, pqKeySignature);
    body = appendField(body, PQ_CIPHERTEXT_FIELD, pqCiphertext);
    body = appendField(body, PQ_KEY_REF_FIELD, pqKeyRef);
    body = appendField(body, PQ_CIPHERTEXT_REF_FIELD, pqCiphertextRef);
    this.serialized = ByteUtil.combine(version, body);
  }

  public KeyExchangeMessage(byte[] serialized)
      throws InvalidMessageException, InvalidVersionException, LegacyMessageException
  {
    try {
      byte[][] parts        = ByteUtil.split(serialized, 1, serialized.length - 1);
      this.version          = ByteUtil.highBitsToInt(parts[0][0]);
      this.supportedVersion = ByteUtil.lowBitsToInt(parts[0][0]);

      if (this.version < CiphertextMessage.CURRENT_VERSION) {
        throw new LegacyMessageException("Unsupported legacy version: " + this.version);
      }

      if (this.version > CiphertextMessage.CURRENT_VERSION) {
        throw new InvalidVersionException("Unknown version: " + this.version);
      }

      SignalProtos.KeyExchangeMessage message = SignalProtos.KeyExchangeMessage.parseFrom(parts[1]);

      if (!message.hasId()           || !message.hasBaseKey()     ||
          !message.hasRatchetKey()   || !message.hasIdentityKey() ||
          !message.hasBaseKeySignature())
      {
        throw new InvalidMessageException("Some required fields missing!");
      }

      this.sequence         = message.getId() >> 5;
      this.flags            = message.getId() & 0x1f;
      this.serialized       = serialized;
      this.baseKey          = Curve.decodePoint(message.getBaseKey().toByteArray(), 0);
      this.baseKeySignature = message.getBaseKeySignature().toByteArray();
      this.ratchetKey       = Curve.decodePoint(message.getRatchetKey().toByteArray(), 0);
      this.identityKey      = new IdentityKey(message.getIdentityKey().toByteArray(), 0);
      this.pqKey            = readField(parts[1], PQ_KEY_FIELD);
      this.pqKeySignature   = readField(parts[1], PQ_KEY_SIGNATURE_FIELD);
      this.pqCiphertext     = readField(parts[1], PQ_CIPHERTEXT_FIELD);
      this.pqKeyRef         = readField(parts[1], PQ_KEY_REF_FIELD);
      this.pqCiphertextRef  = readField(parts[1], PQ_CIPHERTEXT_REF_FIELD);
    } catch (InvalidKeyException | IOException e) {
      throw new InvalidMessageException(e);
    }
  }

  public int getVersion() {
    return version;
  }

  public ECPublicKey getBaseKey() {
    return baseKey;
  }

  public byte[] getBaseKeySignature() {
    return baseKeySignature;
  }

  public ECPublicKey getRatchetKey() {
    return ratchetKey;
  }

  public IdentityKey getIdentityKey() {
    return identityKey;
  }

  public boolean hasIdentityKey() {
    return true;
  }

  public int getMaxVersion() {
    return supportedVersion;
  }

  public boolean isResponse() {
    return ((flags & RESPONSE_FLAG) != 0);
  }

  public boolean isInitiate() {
    return (flags & INITIATE_FLAG) != 0;
  }

  public boolean isResponseForSimultaneousInitiate() {
    return (flags & SIMULTAENOUS_INITIATE_FLAG) != 0;
  }

  /** The sender follows SessionLife's rule for two requests that cross. Older versions don't send this. */
  public boolean picksOneCrossingRequest() {
    return (flags & PICKS_ONE_FLAG) != 0;
  }

  public int getFlags() {
    return flags;
  }

  public int getSequence() {
    return sequence;
  }

  public byte[] serialize() {
    return serialized;
  }

  public byte[] getPqKey()          { return pqKey; }
  public byte[] getPqKeySignature() { return pqKeySignature; }
  public byte[] getPqCiphertext()   { return pqCiphertext; }
  public byte[] getPqKeyRef()       { return pqKeyRef; }
  public byte[] getPqCiphertextRef(){ return pqCiphertextRef; }

  /** Appends one length-delimited protobuf field (wire type 2). */
  static byte[] appendField(byte[] body, int field, byte[] value) {
    if (value == null) return body;
    java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
    out.write(body, 0, body.length);
    writeVarint(out, (field << 3) | 2);
    writeVarint(out, value.length);
    out.write(value, 0, value.length);
    return out.toByteArray();
  }

  private static void writeVarint(java.io.ByteArrayOutputStream out, long v) {
    while ((v & ~0x7FL) != 0) {
      out.write((int) ((v & 0x7F) | 0x80));
      v >>>= 7;
    }
    out.write((int) v);
  }

  /** Finds a length-delimited field in protobuf bytes; null if absent. */
  static byte[] readField(byte[] body, int wantedField) throws IOException {
    int[] pos = {0};
    byte[] found = null;
    while (pos[0] < body.length) {
      long tag   = readVarint(body, pos);
      int  field = (int) (tag >>> 3);
      int  type  = (int) (tag & 7);
      switch (type) {
        case 0: readVarint(body, pos); break;
        case 1: pos[0] += 8; break;
        case 5: pos[0] += 4; break;
        case 2: {
          long len = readVarint(body, pos);
          if (len < 0 || len > body.length - pos[0]) throw new IOException("Bad field length");
          if (field == wantedField) found = java.util.Arrays.copyOfRange(body, pos[0], pos[0] + (int) len);
          pos[0] += (int) len;
          break;
        }
        default: throw new IOException("Unsupported wire type " + type);
      }
      if (pos[0] > body.length) throw new IOException("Truncated message");
    }
    return found;
  }

  private static long readVarint(byte[] body, int[] pos) throws IOException {
    long result = 0;
    for (int shift = 0; shift < 64; shift += 7) {
      if (pos[0] >= body.length) throw new IOException("Truncated varint");
      int b = body[pos[0]++] & 0xFF;
      result |= (long) (b & 0x7F) << shift;
      if ((b & 0x80) == 0) return result;
    }
    throw new IOException("Varint too long");
  }
}
