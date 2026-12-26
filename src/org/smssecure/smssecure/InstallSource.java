package org.smssecure.smssecure;

import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;

/**
 * Android 13 and newer record how an app was installed, and block SMS for one that came from a
 * browser or a file until the user allows restricted settings. This project builds against an
 * older SDK, so the record is read by reflection.
 */
final class InstallSource {
  static final String DOWNLOAD =
      "https://raw.githubusercontent.com/FrosTether/FrostAIGPT/frosted-messenger-apk/Frosted-Messenger.apk";
  private static final int LOCAL_FILE = 3, DOWNLOADED_FILE = 4;

  private InstallSource() {}

  static boolean blocksSms(Context context) {
    if (Build.VERSION.SDK_INT < 33) return false;
    try {
      Object info = PackageManager.class.getMethod("getInstallSourceInfo", String.class)
                                        .invoke(context.getPackageManager(), context.getPackageName());
      int source = (Integer) info.getClass().getMethod("getPackageSource").invoke(info);
      return source == LOCAL_FILE || source == DOWNLOADED_FILE;
    } catch (Exception unknown) {
      return false;
    }
  }
}
