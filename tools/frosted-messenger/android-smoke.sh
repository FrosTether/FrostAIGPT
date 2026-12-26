#!/usr/bin/env bash
set -euo pipefail
APK="$RUNNER_TEMP/frosted-messenger/Frosted-Messenger-internal.apk"
PACKAGE=tech.finux.frosted.sms
adb install "$APK"
adb logcat -c
adb shell am start -W -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p "$PACKAGE" | tee "$RUNNER_TEMP/frosted-launch.txt"
grep -q 'Status: ok' "$RUNNER_TEMP/frosted-launch.txt"
sleep 6
adb shell pidof "$PACKAGE"
adb shell uiautomator dump /sdcard/frosted-window.xml >/dev/null
adb pull /sdcard/frosted-window.xml "$RUNNER_TEMP/frosted-window.xml" >/dev/null
grep -F "$PACKAGE" "$RUNNER_TEMP/frosted-window.xml" >/dev/null
if adb logcat -d -s AndroidRuntime:E | grep -F "Process: $PACKAGE,"; then
  echo "Frosted Messenger crashed during startup"
  exit 1
fi
echo "Fresh install, app launch and visible app window passed (emulator only)."
