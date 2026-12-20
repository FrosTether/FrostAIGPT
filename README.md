# Finux Wrist — Frost.it coding companion

Native Wear OS source for Pixel Watch (API 30+). Voice or keyboard prompts, project/mode/model selection, encrypted drafts, explicit send approval, recent private Finux answers, and watch grant revocation.

## Build

Use Android Studio with Android SDK 35, JDK 17, and Gradle 8.10.2, or build through the repository's isolated `wear/pixel-watch` workflow. Run:

```sh
gradle --no-daemon :app:assembleDebug
```

APK: `app/build/outputs/apk/debug/app-debug.apk`. Debug signing is for personal sideload testing, not Play Store releases. To install, connect to your Pixel Watch via its Developer options → Wireless debugging, pair and connect with Android platform-tools, then `adb install -r app-debug.apk`. Do not expose debug ports publicly; disable wireless debugging after installation.

## Connect to Frost.it

The app targets `https://frozengpt.finux.tech` and has **no embedded keys**. The existing production site does not yet accept wearable grants. Review the included bridge, apply it to a current local checkout of FrostAIGPT, run its normal tests and migration procedure, and deploy through the owner's normal verified release process:

```sh
python3 backend/install-bridge.py /path/to/FrostAIGPT
```

The installer compares exact source anchors from the reviewed stripe-first-sale branch; if they changed it stops. It copies a local D1 migration and route adapter, and does not deploy or push. Before production deployment, check migration order, test the existing login/payment/ask flows, review auth limits and privilege separation, and apply the migration to the intended D1 binding. Pair on the watch, sign in on browser using your existing sound key, visit `/wear`, enter the watch code and explicitly approve. Return to the watch to check pairing. Revoke watch grants on `/wear` or on the watch. Pairing code expires in five minutes; grants expire in 30 days.

Native code uses Android Keystore AES-GCM for device token and stored draft/answers, HTTPS with normal OS cert verification, and a fixed server origin. The bridge hashes random 256-bit device secrets, requires existing logged-in membership and same-origin explicit approval, is scoped to private coding questions/history, and reuses Finux's billing-aware ask path. It rejects code reuse and retries; abandoned requests may require checking history. The bridge has not been audited, and isn't a wallet, shell, repository-write client, or deployment tool. Source is a prototype pending actual watch and live integration testing. Voice recognition availability and data handling depend on the watch's speech-input service; type instead if preferred.

No phone app is needed; initial pairing can use any signed-in phone/computer web browser. No app-specific external library dependencies beyond the Android build toolchain.
