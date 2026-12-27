package org.smssecure.smssecure.crypto;

import org.smssecure.smssecure.protocol.KeyExchangeMessage;
import org.whispersystems.libsignal.IdentityKey;
import org.whispersystems.libsignal.IdentityKeyPair;
import org.whispersystems.libsignal.InvalidKeyException;
import org.whispersystems.libsignal.InvalidKeyIdException;
import org.whispersystems.libsignal.SessionCipher;
import org.whispersystems.libsignal.SignalProtocolAddress;
import org.whispersystems.libsignal.StaleKeyExchangeException;
import org.whispersystems.libsignal.UntrustedIdentityException;
import org.whispersystems.libsignal.ecc.Curve;
import org.whispersystems.libsignal.ecc.ECKeyPair;
import org.whispersystems.libsignal.ecc.ECPublicKey;
import org.whispersystems.libsignal.logging.Log;
import org.whispersystems.libsignal.protocol.CiphertextMessage;
import org.whispersystems.libsignal.protocol.PreKeySignalMessage;
import org.whispersystems.libsignal.ratchet.AliceSignalProtocolParameters;
import org.whispersystems.libsignal.ratchet.BobSignalProtocolParameters;
import org.whispersystems.libsignal.ratchet.RatchetingSession;
import org.whispersystems.libsignal.ratchet.SymmetricSignalProtocolParameters;
import org.whispersystems.libsignal.state.IdentityKeyStore;
import org.whispersystems.libsignal.state.PreKeyBundle;
import org.whispersystems.libsignal.state.PreKeyStore;
import org.whispersystems.libsignal.state.SessionRecord;
import org.whispersystems.libsignal.state.SessionState;
import org.whispersystems.libsignal.state.SessionStore;
import org.whispersystems.libsignal.state.SignalProtocolStore;
import org.whispersystems.libsignal.state.SignedPreKeyStore;
import org.whispersystems.libsignal.util.KeyHelper;
import org.whispersystems.libsignal.util.Medium;
import org.whispersystems.libsignal.util.guava.Optional;

public class SessionBuilder {

  private static final String TAG = SessionBuilder.class.getSimpleName();

  private final SessionStore      sessionStore;
  private final PreKeyStore       preKeyStore;
  private final SignedPreKeyStore signedPreKeyStore;
  private final IdentityKeyStore  identityKeyStore;
  private final SignalProtocolAddress remoteAddress;

  // Frosted SMS: set to make SMS key exchanges hybrid post-quantum (ML-KEM-768).
  private PqPendingStore pqStore;

  public SessionBuilder setPqStore(PqPendingStore pqStore) {
    this.pqStore = pqStore;
    return this;
  }

  // Frosted SMS: when set, the big post-quantum parts go over the internet and the texts carry
  // only a 16-byte reference; when the internet isn't reachable they go inline in the texts.
  private PqRelay pqRelay;

  public SessionBuilder setPqRelay(PqRelay pqRelay) {
    this.pqRelay = pqRelay;
    return this;
  }

  // Off for FrostOpus invitations, which settle crossing requests themselves.
  private boolean pickOneCrossing;

  public SessionBuilder setPickOneCrossing(boolean pickOneCrossing) {
    this.pickOneCrossing = pickOneCrossing;
    return this;
  }

  private static final int PQ_SIGNATURE_LENGTH = 64;

  // Frosted: key server blobs signed with the ML-DSA-87 identity ("FQ2"). Older builds sent bare blobs.
  private static final byte[] FQ2 = {'F', 'Q', '2'};
  private static final int FQ2_INITIATE_LENGTH = 3 + FrostedPq.PUBLIC_KEY_LENGTH + PQ_SIGNATURE_LENGTH
      + FrostedPqIdentity.PUBLIC_KEY_LENGTH + FrostedPqIdentity.SIGNATURE_LENGTH;
  private static final int FQ2_RESPONSE_LENGTH = 3 + FrostedPq.CIPHERTEXT_LENGTH
      + FrostedPqIdentity.PUBLIC_KEY_LENGTH + FrostedPqIdentity.SIGNATURE_LENGTH;

  private static boolean isFq2(byte[] blob) {
    return blob != null && blob.length > 3 && blob[0] == 'F' && blob[1] == 'Q' && blob[2] == '2';
  }

  private static byte[] concat(byte[]... parts) {
    int n = 0;
    for (byte[] p : parts) n += p.length;
    byte[] out = new byte[n];
    int o = 0;
    for (byte[] p : parts) { System.arraycopy(p, 0, out, o, p.length); o += p.length; }
    return out;
  }

  private static byte[] slice(byte[] b, int from, int length) {
    return java.util.Arrays.copyOfRange(b, from, from + length);
  }

  /**
   * Constructs a SessionBuilder.
   *
   * @param sessionStore The {@link org.whispersystems.libsignal.state.SessionStore} to store the constructed session in.
   * @param preKeyStore The {@link  org.whispersystems.libsignal.state.PreKeyStore} where the client's local {@link org.whispersystems.libsignal.state.PreKeyRecord}s are stored.
   * @param identityKeyStore The {@link org.whispersystems.libsignal.state.IdentityKeyStore} containing the client's identity key information.
   * @param remoteAddress The address of the remote user to build a session with.
   */
  public SessionBuilder(SessionStore sessionStore,
                        PreKeyStore preKeyStore,
                        SignedPreKeyStore signedPreKeyStore,
                        IdentityKeyStore identityKeyStore,
                        SignalProtocolAddress remoteAddress)
  {
    this.sessionStore      = sessionStore;
    this.preKeyStore       = preKeyStore;
    this.signedPreKeyStore = signedPreKeyStore;
    this.identityKeyStore  = identityKeyStore;
    this.remoteAddress     = remoteAddress;
  }

  /**
   * Constructs a SessionBuilder
   * @param store The {@link SignalProtocolStore} to store all state information in.
   * @param remoteAddress The address of the remote user to build a session with.
   */
  public SessionBuilder(SignalProtocolStore store, SignalProtocolAddress remoteAddress) {
    this(store, store, store, store, remoteAddress);
  }

  /**
   * Build a new session from a received {@link PreKeySignalMessage}.
   *
   * After a session is constructed in this way, the embedded {@link SignalMessage}
   * can be decrypted.
   *
   * @param message The received {@link PreKeySignalMessage}.
   * @throws org.whispersystems.libsignal.InvalidKeyIdException when there is no local
   *                                                             {@link org.whispersystems.libsignal.state.PreKeyRecord}
   *                                                             that corresponds to the PreKey ID in
   *                                                             the message.
   * @throws org.whispersystems.libsignal.InvalidKeyException when the message is formatted incorrectly.
   * @throws org.whispersystems.libsignal.UntrustedIdentityException when the {@link IdentityKey} of the sender is untrusted.
   */
  /*package*/ Optional<Integer> process(SessionRecord sessionRecord, PreKeySignalMessage message)
      throws InvalidKeyIdException, InvalidKeyException, UntrustedIdentityException
  {
    IdentityKey theirIdentityKey = message.getIdentityKey();

    if (!identityKeyStore.isTrustedIdentity(remoteAddress, theirIdentityKey, IdentityKeyStore.Direction.RECEIVING)) {
      throw new UntrustedIdentityException(remoteAddress.getName(), theirIdentityKey);
    }

    Optional<Integer> unsignedPreKeyId = processV3(sessionRecord, message);

    identityKeyStore.saveIdentity(remoteAddress, theirIdentityKey);
    return unsignedPreKeyId;
  }

  private Optional<Integer> processV3(SessionRecord sessionRecord, PreKeySignalMessage message)
      throws UntrustedIdentityException, InvalidKeyIdException, InvalidKeyException
  {

    if (sessionRecord.hasSessionState(message.getMessageVersion(), message.getBaseKey().serialize())) {
      Log.w(TAG, "We've already setup a session for this V3 message, letting bundled message fall through...");
      return Optional.absent();
    }

    ECKeyPair ourSignedPreKey = signedPreKeyStore.loadSignedPreKey(message.getSignedPreKeyId()).getKeyPair();

    BobSignalProtocolParameters.Builder parameters = BobSignalProtocolParameters.newBuilder();

    parameters.setTheirBaseKey(message.getBaseKey())
              .setTheirIdentityKey(message.getIdentityKey())
              .setOurIdentityKey(identityKeyStore.getIdentityKeyPair())
              .setOurSignedPreKey(ourSignedPreKey)
              .setOurRatchetKey(ourSignedPreKey);

    if (message.getPreKeyId().isPresent()) {
      parameters.setOurOneTimePreKey(Optional.of(preKeyStore.loadPreKey(message.getPreKeyId().get()).getKeyPair()));
    } else {
      parameters.setOurOneTimePreKey(Optional.<ECKeyPair>absent());
    }

    if (!sessionRecord.isFresh()) sessionRecord.archiveCurrentState();

    RatchetingSession.initializeSession(sessionRecord.getSessionState(), parameters.create());

    sessionRecord.getSessionState().setLocalRegistrationId(identityKeyStore.getLocalRegistrationId());
    sessionRecord.getSessionState().setRemoteRegistrationId(message.getRegistrationId());
    sessionRecord.getSessionState().setAliceBaseKey(message.getBaseKey().serialize());

    if (message.getPreKeyId().isPresent() && message.getPreKeyId().get() != Medium.MAX_VALUE) {
      return message.getPreKeyId();
    } else {
      return Optional.absent();
    }
  }

  /**
   * Build a new session from a {@link org.whispersystems.libsignal.state.PreKeyBundle} retrieved from
   * a server.
   *
   * @param preKey A PreKey for the destination recipient, retrieved from a server.
   * @throws InvalidKeyException when the {@link org.whispersystems.libsignal.state.PreKeyBundle} is
   *                             badly formatted.
   * @throws org.whispersystems.libsignal.UntrustedIdentityException when the sender's
   *                                                                  {@link IdentityKey} is not
   *                                                                  trusted.
   */
  public void process(PreKeyBundle preKey) throws InvalidKeyException, UntrustedIdentityException {
    synchronized (SessionCipher.SESSION_LOCK) {
      if (!identityKeyStore.isTrustedIdentity(remoteAddress, preKey.getIdentityKey(), IdentityKeyStore.Direction.SENDING)) {
        throw new UntrustedIdentityException(remoteAddress.getName(), preKey.getIdentityKey());
      }

      if (preKey.getSignedPreKey() != null &&
          !Curve.verifySignature(preKey.getIdentityKey().getPublicKey(),
                                 preKey.getSignedPreKey().serialize(),
                                 preKey.getSignedPreKeySignature()))
      {
        throw new InvalidKeyException("Invalid signature on device key!");
      }

      if (preKey.getSignedPreKey() == null) {
        throw new InvalidKeyException("No signed prekey!");
      }

      SessionRecord         sessionRecord        = sessionStore.loadSession(remoteAddress);
      ECKeyPair             ourBaseKey           = Curve.generateKeyPair();
      ECPublicKey           theirSignedPreKey    = preKey.getSignedPreKey();
      Optional<ECPublicKey> theirOneTimePreKey   = Optional.fromNullable(preKey.getPreKey());
      Optional<Integer>     theirOneTimePreKeyId = theirOneTimePreKey.isPresent() ? Optional.of(preKey.getPreKeyId()) :
                                                                                    Optional.<Integer>absent();

      AliceSignalProtocolParameters.Builder parameters = AliceSignalProtocolParameters.newBuilder();

      parameters.setOurBaseKey(ourBaseKey)
                .setOurIdentityKey(identityKeyStore.getIdentityKeyPair())
                .setTheirIdentityKey(preKey.getIdentityKey())
                .setTheirSignedPreKey(theirSignedPreKey)
                .setTheirRatchetKey(theirSignedPreKey)
                .setTheirOneTimePreKey(theirOneTimePreKey);

      if (!sessionRecord.isFresh()) sessionRecord.archiveCurrentState();

      RatchetingSession.initializeSession(sessionRecord.getSessionState(), parameters.create());

      sessionRecord.getSessionState().setUnacknowledgedPreKeyMessage(theirOneTimePreKeyId, preKey.getSignedPreKeyId(), ourBaseKey.getPublicKey());
      sessionRecord.getSessionState().setLocalRegistrationId(identityKeyStore.getLocalRegistrationId());
      sessionRecord.getSessionState().setRemoteRegistrationId(preKey.getRegistrationId());
      sessionRecord.getSessionState().setAliceBaseKey(ourBaseKey.getPublicKey().serialize());

      identityKeyStore.saveIdentity(remoteAddress, preKey.getIdentityKey());
      sessionStore.storeSession(remoteAddress, sessionRecord);
    }
  }

  /**
   * Build a new session from a {@link org.whispersystems.libsignal.protocol.KeyExchangeMessage}
   * received from a remote client.
   *
   * @param message The received KeyExchangeMessage.
   * @return The KeyExchangeMessage to respond with, or null if no response is necessary.
   * @throws InvalidKeyException if the received KeyExchangeMessage is badly formatted.
   */
  public KeyExchangeMessage process(KeyExchangeMessage message)
      throws InvalidKeyException, UntrustedIdentityException, StaleKeyExchangeException
  {
    synchronized (SessionCipher.SESSION_LOCK) {
      if (!identityKeyStore.isTrustedIdentity(remoteAddress, message.getIdentityKey(), IdentityKeyStore.Direction.SENDING)) {
        throw new UntrustedIdentityException(remoteAddress.getName(), message.getIdentityKey());
      }

      KeyExchangeMessage responseMessage = null;

      if (message.isInitiate()) responseMessage = processInitiate(message);
      else                      processResponse(message);

      return responseMessage;
    }
  }

  private KeyExchangeMessage processInitiate(KeyExchangeMessage message) throws InvalidKeyException {
    int           flags         = KeyExchangeMessage.RESPONSE_FLAG;
    SessionRecord sessionRecord = sessionStore.loadSession(remoteAddress);

    if (!Curve.verifySignature(message.getIdentityKey().getPublicKey(),
                               message.getBaseKey().serialize(),
                               message.getBaseKeySignature()))
    {
      throw new InvalidKeyException("Bad signature!");
    }

    SymmetricSignalProtocolParameters.Builder builder = SymmetricSignalProtocolParameters.newBuilder();

    // Two requests that cross would leave a session without ML-KEM. Both phones pick the same one instead.
    boolean pending = sessionRecord.getSessionState().hasPendingKeyExchange();
    if (pending && pickOneCrossing && pqStore != null && message.picksOneCrossingRequest()) {
      if (SessionLife.ourRequestWins(sessionRecord.getSessionState().getPendingKeyExchangeBaseKey().getPublicKey().serialize(),
                                     message.getBaseKey().serialize(), pqStore.requestAge(remoteAddress.getName())))
      {
        return null; // They answer ours.
      }
      pqStore.removePending(remoteAddress.getName(), sessionRecord.getSessionState().getPendingKeyExchangeSequence());
      pending = false;
    }

    if (!pending) {
      builder.setOurIdentityKey(identityKeyStore.getIdentityKeyPair())
             .setOurBaseKey(Curve.generateKeyPair())
             .setOurRatchetKey(Curve.generateKeyPair());
    } else {
      builder.setOurIdentityKey(sessionRecord.getSessionState().getPendingKeyExchangeIdentityKey())
             .setOurBaseKey(sessionRecord.getSessionState().getPendingKeyExchangeBaseKey())
             .setOurRatchetKey(sessionRecord.getSessionState().getPendingKeyExchangeRatchetKey());
      flags |= KeyExchangeMessage.SIMULTAENOUS_INITIATE_FLAG;
    }

    builder.setTheirBaseKey(message.getBaseKey())
           .setTheirRatchetKey(message.getRatchetKey())
           .setTheirIdentityKey(message.getIdentityKey());

    SymmetricSignalProtocolParameters parameters = builder.create();

    // Frosted SMS: answer a post-quantum initiate with an ML-KEM ciphertext. Skipped for a
    // simultaneous initiate, where both sides must derive the same classic session.
    byte[] pqSecret     = null;
    byte[] pqCiphertext = null;
    boolean simultaneous = (flags & KeyExchangeMessage.SIMULTAENOUS_INITIATE_FLAG) != 0;
    boolean starterSignedFq2     = false;
    byte[] offeredPqKey          = message.getPqKey();
    byte[] offeredPqKeySignature = message.getPqKeySignature();
    if (pqStore != null && !simultaneous && offeredPqKey == null && message.getPqKeyRef() != null && pqRelay != null) {
      byte[] blob = pqRelay.fetch(message.getPqKeyRef());
      if (blob != null && blob.length == FrostedPq.PUBLIC_KEY_LENGTH + PQ_SIGNATURE_LENGTH) {
        offeredPqKey          = java.util.Arrays.copyOfRange(blob, 0, FrostedPq.PUBLIC_KEY_LENGTH);
        offeredPqKeySignature = java.util.Arrays.copyOfRange(blob, FrostedPq.PUBLIC_KEY_LENGTH, blob.length);
      } else if (isFq2(blob) && blob.length == FQ2_INITIATE_LENGTH) {
        int o = 3;
        offeredPqKey          = slice(blob, o, FrostedPq.PUBLIC_KEY_LENGTH);  o += FrostedPq.PUBLIC_KEY_LENGTH;
        offeredPqKeySignature = slice(blob, o, PQ_SIGNATURE_LENGTH);          o += PQ_SIGNATURE_LENGTH;
        byte[] theirPqId      = slice(blob, o, FrostedPqIdentity.PUBLIC_KEY_LENGTH); o += FrostedPqIdentity.PUBLIC_KEY_LENGTH;
        byte[] theirPqIdSig   = slice(blob, o, FrostedPqIdentity.SIGNATURE_LENGTH);
        byte[] signed = FrostedPqIdentity.transcript(false, message.getSequence(), message.getBaseKey().serialize(),
                                                     message.getRatchetKey().serialize(), message.getIdentityKey().serialize(),
                                                     offeredPqKey);
        if (!FrostedPqIdentity.verify(theirPqId, signed, theirPqIdSig)) {
          throw new InvalidKeyException("Bad quantum-resistant identity signature!");
        }
        pqStore.storePeerPqIdentity(remoteAddress.getName(), theirPqId);
        starterSignedFq2 = true;
      }
      // If it can't be fetched, answer with the classic exchange; the other side handles that.
    }
    if (pqStore != null && !simultaneous && offeredPqKey != null && offeredPqKeySignature != null) {
      if (!Curve.verifySignature(message.getIdentityKey().getPublicKey(), offeredPqKey, offeredPqKeySignature)) {
        throw new InvalidKeyException("Bad post-quantum key signature!");
      }
      try {
        byte[][] encapsulated = FrostedPq.encapsulate(offeredPqKey);
        pqSecret     = encapsulated[0];
        pqCiphertext = encapsulated[1];
      } catch (IllegalArgumentException e) {
        throw new InvalidKeyException(e);
      }
    }

    refuseDowngrade(message.getIdentityKey(), pqSecret);

    if (!sessionRecord.isFresh()) sessionRecord.archiveCurrentState();

    FrostedRatchetingSession.initializeSession(sessionRecord.getSessionState(), parameters, pqSecret);

    // Reply through the key server only if the starter used it too, so an offline starter can still finish.
    boolean starterUsedRelay  = message.getPqKey() == null && message.getPqKeyRef() != null;
    byte[] pqCiphertextRef    = null;
    if (pqCiphertext != null && pqRelay != null && starterUsedRelay) {
      byte[] replyBlob = pqCiphertext;
      if (starterSignedFq2) {
        byte[] ourPqSeed = pqStore.loadOwnPqIdentitySeed();
        byte[] signed = FrostedPqIdentity.transcript(true, message.getSequence(),
                                                     parameters.getOurBaseKey().getPublicKey().serialize(),
                                                     parameters.getOurRatchetKey().getPublicKey().serialize(),
                                                     parameters.getOurIdentityKey().getPublicKey().serialize(),
                                                     pqCiphertext);
        replyBlob = concat(FQ2, pqCiphertext, FrostedPqIdentity.publicKey(ourPqSeed), FrostedPqIdentity.sign(ourPqSeed, signed));
        java.util.Arrays.fill(ourPqSeed, (byte) 0);
      }
      pqCiphertextRef = pqRelay.upload(replyBlob);
    }
    byte[] pqCiphertextInline = (pqCiphertextRef == null) ? pqCiphertext : null;

    identityKeyStore.saveIdentity(remoteAddress, message.getIdentityKey());
    sessionStore.storeSession(remoteAddress, sessionRecord);
    started(parameters.getOurBaseKey().getPublicKey(), message, pqSecret);

    byte[] baseKeySignature = Curve.calculateSignature(parameters.getOurIdentityKey().getPrivateKey(),
                                                       parameters.getOurBaseKey().getPublicKey().serialize());

    return new KeyExchangeMessage(sessionRecord.getSessionState().getSessionVersion(),
                                  message.getSequence(), flags,
                                  parameters.getOurBaseKey().getPublicKey(),
                                  baseKeySignature, parameters.getOurRatchetKey().getPublicKey(),
                                  parameters.getOurIdentityKey().getPublicKey(),
                                  null, null, pqCiphertextInline, null, pqCiphertextRef);
  }

  private void processResponse(KeyExchangeMessage message)
      throws StaleKeyExchangeException, InvalidKeyException
  {
    SessionRecord sessionRecord                  = sessionStore.loadSession(remoteAddress);
    SessionState  sessionState                   = sessionRecord.getSessionState();
    boolean       hasPendingKeyExchange          = sessionState.hasPendingKeyExchange();
    boolean       isSimultaneousInitiateResponse = message.isResponseForSimultaneousInitiate();

    if (!hasPendingKeyExchange || sessionState.getPendingKeyExchangeSequence() != message.getSequence()) {
      Log.w(TAG, "No matching sequence for response. Is simultaneous initiate response: " + isSimultaneousInitiateResponse);
      if (!isSimultaneousInitiateResponse) throw new StaleKeyExchangeException();
      else                                 return;
    }

    if (!Curve.verifySignature(message.getIdentityKey().getPublicKey(),
                               message.getBaseKey().serialize(),
                               message.getBaseKeySignature()))
    {
      throw new InvalidKeyException("Base key signature doesn't match!");
    }

    ECPublicKey ourBaseKey = sessionState.getPendingKeyExchangeBaseKey().getPublicKey();
    SymmetricSignalProtocolParameters.Builder parameters = SymmetricSignalProtocolParameters.newBuilder();

    parameters.setOurBaseKey(sessionRecord.getSessionState().getPendingKeyExchangeBaseKey())
              .setOurRatchetKey(sessionRecord.getSessionState().getPendingKeyExchangeRatchetKey())
              .setOurIdentityKey(sessionRecord.getSessionState().getPendingKeyExchangeIdentityKey())
              .setTheirBaseKey(message.getBaseKey())
              .setTheirRatchetKey(message.getRatchetKey())
              .setTheirIdentityKey(message.getIdentityKey());

    // Frosted SMS: if the reply carries an ML-KEM ciphertext, open it with the key we kept.
    byte[] pqSecret = null;
    if (pqStore != null) {
      byte[] pending = pqStore.loadPending(remoteAddress.getName(), message.getSequence());
      byte[] ciphertext = message.getPqCiphertext();
      if (ciphertext == null && message.getPqCiphertextRef() != null) {
        if (pqRelay == null) throw new InvalidKeyException("Post-quantum reply needs the internet");
        ciphertext = pqRelay.fetch(message.getPqCiphertextRef());
        if (ciphertext == null) throw new InvalidKeyException("Couldn't fetch the post-quantum reply");
        if (isFq2(ciphertext)) {
          if (ciphertext.length != FQ2_RESPONSE_LENGTH) throw new InvalidKeyException("Bad post-quantum reply");
          int o = 3;
          byte[] ct         = slice(ciphertext, o, FrostedPq.CIPHERTEXT_LENGTH); o += FrostedPq.CIPHERTEXT_LENGTH;
          byte[] theirPqId  = slice(ciphertext, o, FrostedPqIdentity.PUBLIC_KEY_LENGTH); o += FrostedPqIdentity.PUBLIC_KEY_LENGTH;
          byte[] theirSig   = slice(ciphertext, o, FrostedPqIdentity.SIGNATURE_LENGTH);
          byte[] signed = FrostedPqIdentity.transcript(true, message.getSequence(), message.getBaseKey().serialize(),
                                                       message.getRatchetKey().serialize(), message.getIdentityKey().serialize(), ct);
          if (!FrostedPqIdentity.verify(theirPqId, signed, theirSig)) {
            throw new InvalidKeyException("Bad quantum-resistant identity signature!");
          }
          pqStore.storePeerPqIdentity(remoteAddress.getName(), theirPqId);
          ciphertext = ct;
        }
      }
      if (ciphertext != null) {
        if (pending == null) throw new InvalidKeyException("Post-quantum reply without a matching key");
        try {
          pqSecret = FrostedPq.decapsulate(pending, ciphertext);
        } catch (IllegalArgumentException e) {
          throw new InvalidKeyException(e);
        }
      }
      refuseDowngrade(message.getIdentityKey(), pqSecret);
      pqStore.removePending(remoteAddress.getName(), message.getSequence());
    }

    if (!sessionRecord.isFresh()) sessionRecord.archiveCurrentState();

    FrostedRatchetingSession.initializeSession(sessionRecord.getSessionState(), parameters.create(), pqSecret);

    identityKeyStore.saveIdentity(remoteAddress, message.getIdentityKey());
    sessionStore.storeSession(remoteAddress, sessionRecord);
    started(ourBaseKey, message, pqSecret);
  }

  /** A contact whose texts were quantum-resistant doesn't go back to classic keys unnoticed. The old session stays. */
  private void refuseDowngrade(IdentityKey theirIdentity, byte[] pqSecret) throws InvalidKeyException {
    if (pqSecret == null && pqStore != null &&
        pqStore.wasQuantumResistant(remoteAddress.getName(), theirIdentity.serialize()))
    {
      throw new InvalidKeyException("Refused to replace a quantum-resistant session with a classic one");
    }
  }

  private void started(ECPublicKey ourBaseKey, KeyExchangeMessage theirs, byte[] pqSecret) {
    if (pqStore == null) return;
    pqStore.sessionStarted(remoteAddress.getName(),
                           SessionLife.sessionId(ourBaseKey.serialize(), theirs.getBaseKey().serialize()),
                           theirs.getIdentityKey().serialize(), pqSecret != null);
  }

  /**
   * Initiate a new session by sending an initial KeyExchangeMessage to the recipient.
   *
   * @return the KeyExchangeMessage to deliver.
   */
  public KeyExchangeMessage process() {
    synchronized (SessionCipher.SESSION_LOCK) {
      try {
        int             sequence         = KeyHelper.getRandomSequence(65534) + 1;
        int             flags            = KeyExchangeMessage.INITIATE_FLAG | (pickOneCrossing ? KeyExchangeMessage.PICKS_ONE_FLAG : 0);
        ECKeyPair       baseKey          = Curve.generateKeyPair();
        ECKeyPair       ratchetKey       = Curve.generateKeyPair();
        IdentityKeyPair identityKey      = identityKeyStore.getIdentityKeyPair();
        byte[]          baseKeySignature = Curve.calculateSignature(identityKey.getPrivateKey(), baseKey.getPublicKey().serialize());
        SessionRecord   sessionRecord    = sessionStore.loadSession(remoteAddress);

        sessionRecord.getSessionState().setPendingKeyExchange(sequence, baseKey, ratchetKey, identityKey);
        sessionStore.storeSession(remoteAddress, sessionRecord);

        // Frosted SMS: offer an ML-KEM-768 key, signed with our identity key.
        byte[] pqKey = null, pqKeySignature = null;
        if (pqStore != null) {
          byte[][] pq = FrostedPq.generateKeyPair();
          pqStore.storePending(remoteAddress.getName(), sequence, pq[1]);
          pqKey          = pq[0];
          pqKeySignature = Curve.calculateSignature(identityKey.getPrivateKey(), pqKey);
        }

        byte[] pqKeyRef = null;
        if (pqKey != null && pqRelay != null) {
          // Frosted: sign the whole start with our ML-DSA-87 identity, so the fOTR ID is quantum-resistant.
          byte[] ourPqSeed = pqStore.loadOwnPqIdentitySeed();
          byte[] signed = FrostedPqIdentity.transcript(false, sequence, baseKey.getPublicKey().serialize(),
                                                       ratchetKey.getPublicKey().serialize(),
                                                       identityKey.getPublicKey().serialize(), pqKey);
          byte[] blob = concat(FQ2, pqKey, pqKeySignature, FrostedPqIdentity.publicKey(ourPqSeed),
                               FrostedPqIdentity.sign(ourPqSeed, signed));
          java.util.Arrays.fill(ourPqSeed, (byte) 0);
          pqKeyRef = pqRelay.upload(blob);
          if (pqKeyRef != null) { pqKey = null; pqKeySignature = null; }
        }

        return new KeyExchangeMessage(CiphertextMessage.CURRENT_VERSION,
                                      sequence, flags, baseKey.getPublicKey(), baseKeySignature,
                                      ratchetKey.getPublicKey(), identityKey.getPublicKey(),
                                      pqKey, pqKeySignature, null, pqKeyRef, null);
      } catch (InvalidKeyException e) {
        throw new AssertionError(e);
      }
    }
  }
}
