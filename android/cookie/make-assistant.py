"""Makes the generated Cookie Android app choosable as the phone's digital assistant,
and adds its hand-off screen (alarms, timers, Google) for the page's buttons.

Bubblewrap writes a plain Trusted Web Activity. This adds an activity-alias of its
launcher that answers Android's ASSIST intent (holding the home button, or the
assistant gesture), with the same settings except its page: Cookie, listening.
Run from android/cookie after `bubblewrap update`.
"""
import glob, os, re, shutil, sys

PATH = "app/src/main/AndroidManifest.xml"
ASSIST_URL = sys.argv[1] if len(sys.argv) > 1 else "https://libregpt.finux.tech/cookie?assist=1"
DEFAULT_URL = "android.support.customtabs.trusted.DEFAULT_URL"

xml = open(PATH, encoding="utf-8").read()
if "android.intent.action.ASSIST" in xml:
    print("already set up"); sys.exit(0)

# The hand-off screen: Java next to the generated LauncherActivity, plus its manifest entry.
here = os.path.dirname(os.path.abspath(__file__))
launcher = glob.glob("app/src/main/java/**/LauncherActivity.java", recursive=True)
if not launcher:
    sys.exit("LauncherActivity.java not found")
shutil.copy(os.path.join(here, "HandoffActivity.java"), os.path.join(os.path.dirname(launcher[0]), "HandoffActivity.java"))
handoff = (
    '\n        <activity android:name=".HandoffActivity" android:exported="true" android:noHistory="true"'
    ' android:excludeFromRecents="true" android:theme="@android:style/Theme.Translucent.NoTitleBar">\n'
    '            <intent-filter>\n'
    '                <action android:name="android.intent.action.VIEW" />\n'
    '                <category android:name="android.intent.category.DEFAULT" />\n'
    '                <category android:name="android.intent.category.BROWSABLE" />\n'
    '                <data android:scheme="cookie-handoff" />\n'
    '            </intent-filter>\n'
    '        </activity>\n'
)
xml = xml.replace("</application>", handoff + "    </application>", 1)
perm = '    <uses-permission android:name="com.android.alarm.permission.SET_ALARM" />\n'
xml = re.sub(r"(<manifest\b[^>]*>\n?)", lambda m: m.group(1) + perm, xml, count=1)
m = re.search(r'<activity\b[^>]*android:name="(?:[\w.]*\.)?LauncherActivity"[^>]*>(.*?)</activity>', xml, re.S)
if not m:
    sys.exit("LauncherActivity not found in the generated manifest")
metas = re.findall(r"<meta-data\b.*?/>", m.group(1), re.S)
if not any(DEFAULT_URL in x for x in metas):
    sys.exit("LauncherActivity has no DEFAULT_URL meta-data")
kept = []
for x in metas:
    if DEFAULT_URL in x:
        x = f'<meta-data android:name="{DEFAULT_URL}" android:value="{ASSIST_URL}" />'
    kept.append(x)
name = re.search(r'android:name="([^"]*LauncherActivity)"', m.group(0)).group(1)
label = re.search(r'android:label="([^"]*)"', m.group(0).split(">", 1)[0])
alias = (
    f'\n        <activity-alias android:name=".CookieAssistant" android:targetActivity="{name}"'
    ' android:exported="true"' + (f' android:label="{label.group(1)}"' if label else "") + '>\n            '
    + "\n            ".join(kept)
    + '\n            <intent-filter>\n                <action android:name="android.intent.action.ASSIST" />\n'
    '                <category android:name="android.intent.category.DEFAULT" />\n            </intent-filter>\n'
    '        </activity-alias>\n'
)
xml = xml[: m.end()] + alias + xml[m.end():]
open(PATH, "w", encoding="utf-8").write(xml)
print("Cookie can now be picked as the digital assistant app, and can hand off alarms, timers and Google")
