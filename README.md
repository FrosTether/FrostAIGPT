# Qoin.me

A small Android app with one job: make your 4-second quantum-resistant key sound and a
password-locked backup (save it to Google Drive), which Finux services (Frosted, Frosted SMS, qoin.me, My.Qoin, later LibreTY) use as
their one master key. See `KEY-FORMAT.md`.

- `android/qoin-me`: the app (Java + a bundled page in `assets/www`). No internet permission,
  no backups, screenshots blocked.
- `web/qoin-me`: the page's source. `mqoin/` is copied unchanged from frost-wownero
  (`mqoin/web`, commit 115cc4f) with its MIT licenses. `npm install && npm run build` rebuilds
  `assets/www/app.js`; `npm test` runs the format tests; `node ui-test.mjs` runs the screens.
- `.github/workflows/qoin-me-android.yml` builds the APK into the `qoin-me-apk` branch.
