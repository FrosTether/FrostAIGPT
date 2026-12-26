#!/usr/bin/env bash
set -euo pipefail
APK="$RUNNER_TEMP/frosted-messenger/Frosted-Messenger-internal.apk"
PACKAGE=tech.finux.frosted.sms
USER_ID="$(adb shell am get-current-user | tr -d '\r')"
test -n "$USER_ID"
adb install --user "$USER_ID" "$APK"
adb shell pm path --user "$USER_ID" "$PACKAGE"
# Resolve the normal installed launcher before launching it explicitly.
# This avoids an implicit start's CATEGORY_DEFAULT restriction.
COMPONENT=""
for attempt in $(seq 1 10); do
  RESOLVED="$(adb shell cmd package resolve-activity --brief --user "$USER_ID" -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p "$PACKAGE" | tr -d '\r')"
  printf '%s\n' "$RESOLVED"
  COMPONENT="$(printf '%s\n' "$RESOLVED" | grep -E "^$PACKAGE/" | tail -1 || true)"
  if [ -n "$COMPONENT" ]; then break; fi
  sleep 1
done
if [ -z "$COMPONENT" ]; then
  echo "Installed APK exposes no resolvable launcher for current Android user"
  adb shell cmd package query-activities --brief --user "$USER_ID" -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -p "$PACKAGE" || true
  "$ANDROID_HOME/build-tools/27.0.0/aapt" dump badging "$APK" | grep -E '^package:|^application-label:|^launchable-activity:' || true
  adb shell dumpsys package "$PACKAGE" | sed -n '1,180p'
  exit 1
fi
echo "Resolved installed app launcher: $COMPONENT"
adb logcat -c
adb shell am start -W --user "$USER_ID" -a android.intent.action.MAIN -c android.intent.category.LAUNCHER -n "$COMPONENT" | tee "$RUNNER_TEMP/frosted-launch.txt"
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
