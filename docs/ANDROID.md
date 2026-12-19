# FrozenGPT on Android

FrozenGPT is an installable web app (PWA). There are two ways to get it on Android.

## 1. Install from Chrome

Open https://frozengpt.finux.tech in Chrome on Android, then tap **Install app** next to the logo. You can also use Chrome's menu, then **Add to home screen**.

It opens full screen with its own icon. Updates arrive the next time it opens.

## 2. Play Store app (Trusted Web Activity)

A Trusted Web Activity wraps the live site in a real Android app that you can publish on Google Play. The app shows frozengpt.finux.tech full screen, with no browser bar, once the site proves that it owns the app. The server is already set up for this: `/.well-known/assetlinks.json` turns on as soon as the two Worker settings below exist.

### Build it with Bubblewrap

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

Check that https://frozengpt.finux.tech/.well-known/assetlinks.json now returns your package name. Until it does, the app still works, but Chrome shows an address bar at the top.

## What the web app already does for Android

- **Manifest:** name, standalone display, black theme, 192/512 icons and a maskable icon for adaptive launchers.
- **Offline shell:** a service worker caches the app's own files so it opens instantly and shows the sign-in page offline. It never caches `/api/`, so conversations, keys and files always come fresh from the server.
- **Phone-first layout:** safe-area padding, a sticky composer, a collapsible model picker, and paste or attach for screenshots.
- **Sign-in:** the fOTR sound key `.wav` is picked with Android's file picker, so keep it somewhere the phone can reach, like Drive or Downloads.
