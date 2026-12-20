# FrozenGPT on Android

FrozenGPT is an installable web app (PWA). There are two ways to get it on Android.

## 1. Install from Chrome

Open https://frozengpt.finux.tech in Chrome on Android, then tap **Install app** next to the logo. You can also use Chrome's menu, then **Add to home screen**.

It opens full screen with its own icon. Updates arrive the next time it opens.

## 2. Play Store app (Trusted Web Activity)

A Trusted Web Activity wraps the live site in a real Android app that you can publish on Google Play. The app shows frozengpt.finux.tech full screen, with no browser bar, once the site proves that it owns the app. The server is already set up for this: `/.well-known/assetlinks.json` turns on as soon as the two Worker settings below exist.

### Build it on GitHub (easiest from a phone)

1. In GitHub, open **FrosTether/FrostAIGPT**, then **Actions**, **Android app**, **Run workflow**.
2. Wait about 5–10 minutes. Open the finished run and download **FrozenGPT-android** under Artifacts. Inside are the `.apk` (install it on your phone) and the `.aab` (upload it to Play).
3. The run's summary shows the signing key's SHA-256 fingerprint and the exact Worker variables to set.

App settings live in `android/twa-manifest.json`: the app ID `tech.finux.frozengpt`, the name, colors and icons. Each run sets the version to `1.0.<run number>`.

**Signing key.** Without secrets, each run signs with a new one-off test key. That's fine for trying the app, but a phone won't install an update signed with a different key, and Play needs one permanent key. To make a permanent key in Termux, install Java first with `pkg install openjdk-17`, then run this:

```sh
keytool -genkeypair -keystore android.keystore -alias android -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=Jacob T. Frost" && base64 -w0 android.keystore > keystore.b64 && echo "Saved keystore.b64"
```

Then add three repository secrets under Settings, then Secrets and variables, then Actions:

- `ANDROID_KEYSTORE_B64`: the contents of `keystore.b64`
- `ANDROID_KEYSTORE_PASSWORD` and `ANDROID_KEY_PASSWORD`: the passwords you chose

Back up `android.keystore` and its passwords somewhere safe. If you lose them, you can't update the Play app.

### Build it with Bubblewrap on a computer

Google's Bubblewrap tool needs Node, a JDK and the Android SDK; it offers to download the last two itself. A PC or a GitHub Actions runner works better than Termux. Run these one at a time:

```sh
npm install -g @bubblewrap/cli
```

```sh
bubblewrap init --manifest https://frozengpt.finux.tech/manifest.webmanifest
```

When it asks for values, use:

- Application ID: `tech.finux.frozengpt`
- Name and colors: keep the defaults from the manifest
- Signing key: let it create `android.keystore`. **Back this file up.** Play updates must be signed with the same key.

```sh
bubblewrap build
```

That makes `app-release-signed.apk` (to install directly) and `app-release-bundle.aab` (to upload to Play).

### Connect the app to the site

Get the signing key's SHA-256 fingerprint:

```sh
keytool -list -v -keystore android.keystore -alias android | grep SHA256
```

If Google Play re-signs the app (Play App Signing), also copy the fingerprint shown in Play Console under Setup, then App signing.

Then add these Worker settings (variables) to `frozengpt` in Cloudflare:

| Name | Value |
|---|---|
| `ANDROID_PACKAGE` | `tech.finux.frozengpt` |
| `ANDROID_CERT_SHA256` | the fingerprint(s), comma-separated, like `AB:CD:…` (32 pairs) |

Check that https://libregpt.finux.tech/.well-known/assetlinks.json now returns your package name. Until it does, the app still works, but Chrome shows an address bar at the top.

## What the web app already does for Android

- **Manifest:** name, standalone display, black theme, 192/512 icons and a maskable icon for adaptive launchers.
- **Offline shell:** a service worker caches the app's own files so it opens instantly and shows the sign-in page offline. It never caches `/api/`, so conversations, keys and files always come fresh from the server.
- **Phone-first layout:** safe-area padding, a sticky composer, a collapsible model picker, and paste or attach for screenshots.
- **Open with (Android app only):** the APK lists LibreTY in Android's Open with menu for sound key .wav files (fills in the sign-in form), .json lesson files, and text, code and .html files (attached to your next question, up to 200,000 characters). An app installed from Chrome can't appear there. Files only reach the app after the site is linked to the APK's signing key (the two Worker settings above).
- **Share sheet:** once installed (either way above), the app shows up in Android's Share menu. Shared text and links land in the message box, and shared photos or text files are attached to the next question. Shared files stay on the phone until you send them.
- **Sign-in:** the fOTR sound key `.wav` is picked with Android's file picker, so keep it somewhere the phone can reach, like Drive or Downloads.
