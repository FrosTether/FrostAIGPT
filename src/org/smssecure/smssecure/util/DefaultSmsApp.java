package org.smssecure.smssecure.util;

import android.content.Context;
import android.content.Intent;
import android.os.Build;
import android.provider.Telephony;

/**
 * Frosted SMS: asks Android to make this the default texting app. Android 10 and newer ignore the
 * old ACTION_CHANGE_DEFAULT intent and only take a RoleManager request. This project builds
 * against an older SDK, so RoleManager is reached by reflection.
 */
public final class DefaultSmsApp {
  private static final String ROLE_SMS = "android.app.role.SMS";

  private DefaultSmsApp() {}

  /**
   * True once Android has given this app the SMS role. Telephony.Sms.getDefaultSmsPackage() can still
   * leave this app out for a while after the role is granted, so ask RoleManager itself.
   */
  public static boolean holdsRole(Context context) {
    if (Build.VERSION.SDK_INT < 29) return false;
    try {
      Object roleManager = context.getSystemService("role");
      return roleManager != null &&
             Boolean.TRUE.equals(roleManager.getClass().getMethod("isRoleHeld", String.class).invoke(roleManager, ROLE_SMS));
    } catch (Exception unavailable) {
      return false;
    }
  }

  public static Intent requestIntent(Context context) {
    if (Build.VERSION.SDK_INT >= 29) {
      try {
        Object roleManager = context.getSystemService("role");
        if (roleManager != null) {
          Object intent = roleManager.getClass()
                                     .getMethod("createRequestRoleIntent", String.class)
                                     .invoke(roleManager, ROLE_SMS);
          if (intent instanceof Intent) return (Intent) intent;
        }
      } catch (Exception ignored) {
        // Fall back to the old intent below.
      }
    }
    Intent intent = new Intent(Telephony.Sms.Intents.ACTION_CHANGE_DEFAULT);
    intent.putExtra(Telephony.Sms.Intents.EXTRA_PACKAGE_NAME, context.getPackageName());
    return intent;
  }
}
