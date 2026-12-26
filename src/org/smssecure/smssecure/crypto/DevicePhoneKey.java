package org.smssecure.smssecure.crypto;

import android.util.Base64;

import org.smssecure.smssecure.relay.PhoneKey;

/** This phone's keystore key, as the relay code uses it. */
public final class DevicePhoneKey implements PhoneKey {
  @Override public byte[] publicKey() throws Exception { return Base64.decode(DeviceKey.publicKey(), Base64.NO_WRAP); }
  @Override public byte[] sign(String prefix, byte[] rest) throws Exception { return DeviceKey.signWithPrefix(prefix, rest); }
}
