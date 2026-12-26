package org.smssecure.smssecure.protocol;

import android.util.Log;

import com.google.i18n.phonenumbers.NumberParseException;
import com.google.i18n.phonenumbers.Phonenumber.PhoneNumber;
import com.google.i18n.phonenumbers.PhoneNumberUtil;
import com.google.i18n.phonenumbers.PhoneNumberUtil.PhoneNumberType;

import org.smssecure.smssecure.recipients.Recipients;

import org.smssecure.smssecure.BuildConfig;

import java.util.Locale;

public class AutoInitiate {
  private static final String TAG = AutoInitiate.class.getSimpleName();

  public static final String WHITESPACE_TAG = "             ";

  public static boolean isTaggableMessage(String message) {
    return message.matches(".*[^\\s].*") &&
           message.replaceAll("\\s+$", "").length() + WHITESPACE_TAG.length() <= 158;
  }

  public static boolean isTaggableDestination(Recipients recipients){
    // Be safe - err on the side of not tagging

    if (recipients.isGroupRecipient())
      return false;

    // Emulators text each other on made-up numbers that aren't valid anywhere.
    if (BuildConfig.DEBUG && recipients.getPrimaryRecipient().getNumber().contains("555521555"))
      return true;

    PhoneNumberUtil util = PhoneNumberUtil.getInstance();
    try {
      PhoneNumber num = util.parse(recipients.getPrimaryRecipient().getNumber(),
                                   Locale.getDefault().getCountry());
      PhoneNumberType type = util.getNumberType(num);

      Log.d(TAG, "Number type: " + type.toString());

      return type == PhoneNumberType.FIXED_LINE ||
             type == PhoneNumberType.MOBILE     ||
             type == PhoneNumberType.FIXED_LINE_OR_MOBILE;
    }
    catch (NumberParseException e){
      Log.w(TAG, "Couldn't get number type (country: " + Locale.getDefault().getCountry() + ")");
      return false;
    }
  }

  public static boolean isTagged(String message) {
    return message != null && message.matches(".*[^\\s]" + WHITESPACE_TAG + "$");
  }

  public static String getTaggedMessage(String message) {
    return message.replaceAll("\\s+$", "") + WHITESPACE_TAG;
  }

  public static String stripTag(String message) {
    if (isTagged(message))
      return message.substring(0, message.length() - WHITESPACE_TAG.length());

    return message;
  }
}
