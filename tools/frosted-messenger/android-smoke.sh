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
# A first-run Android compatibility modal can cover WelcomeActivity for this
# legacy target SDK. On this disposable device dismiss only that specific
# warning and require Frosted's own Welcome screen, not just a live process.
VISIBLE=false
for attempt in $(seq 1 8); do
  sleep 3
  adb shell uiautomator dump /sdcard/frosted-window.xml >/dev/null || continue
  adb pull /sdcard/frosted-window.xml "$RUNNER_TEMP/frosted-window.xml" >/dev/null
  RESULT="$(python3 - "$RUNNER_TEMP/frosted-window.xml" <<'PY'
import re, sys, xml.etree.ElementTree as ET
nodes = list(ET.parse(sys.argv[1]).getroot().iter("node"))
for node in nodes:
    rid = node.get("resource-id", "")
    if rid.endswith(":id/welcome_continue_button") and node.get("text", "").strip().casefold() == "continue" and node.get("package", "") == "tech.finux.frosted.sms":
        print("WELCOME"); break
else:
    text = " ".join(n.get("text", "") for n in nodes).lower()
    if "older version of android" in text or "built for an older" in text:
        for n in nodes:
            if n.get("resource-id", "").endswith(":id/button1") and n.get("text", "").lower() in ("ok", "continue"):
                coords = [int(i) for i in re.findall(r"\d+", n.get("bounds", ""))]
                if len(coords) == 4:
                    print("TAP", (coords[0]+coords[2])//2, (coords[1]+coords[3])//2); break
        else: print("WAIT")
    elif "allow frosted messenger to send you notifications" in text:
        for n in nodes:
            if n.get("resource-id","").endswith(":id/permission_allow_button") and n.get("text","").lower() == "allow":
                coords = [int(i) for i in re.findall(r"\d+", n.get("bounds",""))]
                if len(coords) == 4:
                    print("TAP", (coords[0]+coords[2])//2, (coords[1]+coords[3])//2); break
        else: print("WAIT")
    else: print("WAIT")
PY
)"
  if [ "$RESULT" = "WELCOME" ]; then VISIBLE=true; break; fi
  if [[ "$RESULT" == TAP\ * ]]; then
    read -r _ X Y <<< "$RESULT"
    echo "Handling known disposable Android first-launch prompt"
    adb shell input tap "$X" "$Y"
  fi
done
if [ "$VISIBLE" != true ]; then
  echo "Frosted Welcome screen not found after fresh install"
  adb shell dumpsys activity activities | grep -E 'mResumedActivity|topResumedActivity' || true
  python3 - "$RUNNER_TEMP/frosted-window.xml" <<'PY'
import sys, xml.etree.ElementTree as ET
for node in ET.parse(sys.argv[1]).getroot().iter("node"):
    if node.get("text") or node.get("resource-id"):
        print(node.get("package"), node.get("resource-id"), node.get("text"))
PY
  exit 1
fi
adb shell pidof "$PACKAGE"
echo "Frosted's Continue button is visible on the Welcome screen."
if adb logcat -d -s AndroidRuntime:E | grep -F "Process: $PACKAGE,"; then
  echo "Frosted Messenger crashed during startup"
  exit 1
fi
echo "Fresh install, app launch and visible app window passed (emulator only)."
