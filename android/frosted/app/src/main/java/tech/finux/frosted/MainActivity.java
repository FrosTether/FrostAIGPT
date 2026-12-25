package tech.finux.frosted;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

import androidx.webkit.WebViewAssetLoader;

/** Frosted chats: XMPP with OMEMO (Signal Protocol) encryption, from files inside the app. */
public class MainActivity extends Activity {
    private static final String APP_HOST = "appassets.androidplatform.net";
    private static final String START_URL = "https://" + APP_HOST + "/assets/www/index.html";
    private static final int PICK_FILE = 41;
    private static final int SAVE_FILE = 42;
    private static final int MAX_SAVE_BYTES = 4 * 1024 * 1024;

    private WebView web;
    private TextView idBadge;
    private ValueCallback<Uri[]> pendingFiles;
    private byte[] pendingSave;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.BLACK);

        LinearLayout bar = Ui.header(this);
        bar.addView(Ui.wordmark(this, "Frosted"));
        bar.addView(Ui.spacer(this));
        idBadge = Ui.outlinePill(this, "");
        idBadge.setVisibility(View.GONE);
        idBadge.setMaxWidth(Ui.dp(this, 150));
        idBadge.setEllipsize(android.text.TextUtils.TruncateAt.MIDDLE);
        bar.addView(idBadge, Ui.wrap(this, 8));
        TextView key = Ui.outlinePill(this, "fOTR");
        key.setOnClickListener(v -> web.evaluateJavascript("window.frostedKeys && window.frostedKeys.open()", null));
        bar.addView(key, Ui.wrap(this, 8));
        TextView fb = Ui.goldButton(this, "Facebook");
        fb.setOnClickListener(v -> openFacebook());
        bar.addView(fb, Ui.wrap(this, 8));
        root.addView(bar);

        web = new WebView(this);
        root.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setMediaPlaybackRequiresUserGesture(true);

        final WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .setDomain(APP_HOST)
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                if (APP_HOST.equals(u.getHost())) return false;
                // Links in chats open in the phone's browser, never inside Frosted.
                openOutside(u);
                return true;
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                try {
                    startActivityForResult(params.createIntent(), PICK_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingFiles = null;
                    return false;
                }
                return true;
            }
        });

        web.addJavascriptInterface(new Bridge(), "FrostedBridge");

        if (state != null) web.restoreState(state);
        if (web.getUrl() == null) web.loadUrl(START_URL);
    }

    private void openFacebook() {
        startActivity(new Intent(this, FacebookActivity.class));
    }

    private void openOutside(Uri u) {
        String scheme = u.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme) && !"mailto".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException ignored) {
        }
    }

    private void showIdentity(String jid, String fotrId) {
        String id = FrostedId.forJid(jid, fotrId);
        if (id == null) {
            idBadge.setVisibility(View.GONE);
        } else {
            idBadge.setText(id);
            idBadge.setVisibility(View.VISIBLE);
        }
    }

    /** The only things the chat page may ask the app to do. */
    private final class Bridge {
        @JavascriptInterface
        public void openFacebook() {
            runOnUiThread(MainActivity.this::openFacebook);
        }

        @JavascriptInterface
        public void setIdentity(String jid) {
            setIdentity(jid, "");
        }

        @JavascriptInterface
        public void setIdentity(String jid, String fotrId) {
            final String j = jid == null ? "" : jid;
            final String f = fotrId == null ? "" : fotrId;
            runOnUiThread(() -> showIdentity(j, f));
        }

        /** Saves a file the page made (the fOTR sound key) where the person chooses. */
        /** Reads an mQoin key sound off the UI thread; answers window.frostedKeys.sine4Result. */
        @JavascriptInterface
        public void openSine4(final String base64, final String phrase) {
            new Thread(() -> {
                String ok = "false", value;
                byte[] seed = null;
                try {
                    byte[] wav = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
                    Sine4.Audio audio = Sine4.fromWav(wav);
                    byte[] body = Sine4.decodeKey(audio.samples, audio.rate);
                    java.util.List<String> words = new java.util.ArrayList<>();
                    try (java.io.BufferedReader r = new java.io.BufferedReader(new java.io.InputStreamReader(
                            getAssets().open("bip39_english.txt"), "UTF-8"))) {
                        String line;
                        while ((line = r.readLine()) != null) if (!line.trim().isEmpty()) words.add(line.trim());
                    }
                    seed = Sine4.unlockSeed(body, phrase == null ? "" : phrase, words);
                    byte[][] id = FrostedMaster.identity(seed);
                    java.util.Arrays.fill(id[0], (byte) 0);
                    byte[] curve = new byte[33];
                    curve[0] = 0x05;
                    System.arraycopy(id[1], 0, curve, 1, 32);
                    byte[] pqSeed = FrostedPqIdentity.seedFromMaster(seed);
                    ok = "true";
                    value = FrostedPqIdentity.fotrId(curve, FrostedPqIdentity.publicKey(pqSeed));
                    java.util.Arrays.fill(pqSeed, (byte) 0);
                } catch (Sine4.Sine4Exception e) {
                    value = e.getMessage();
                } catch (Throwable e) {
                    value = "Couldn\u2019t read that key sound.";
                } finally {
                    if (seed != null) java.util.Arrays.fill(seed, (byte) 0);
                }
                final String js = "window.frostedKeys && window.frostedKeys.sine4Result(" + ok + ", "
                        + org.json.JSONObject.quote(value) + ")";
                runOnUiThread(() -> web.evaluateJavascript(js, null));
            }, "FrostedSine4").start();
        }

        @JavascriptInterface
        public void saveFile(String name, String base64, String mime) {
            if (base64 == null || base64.length() > MAX_SAVE_BYTES * 4 / 3 + 4) return;
            final byte[] bytes;
            try {
                bytes = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                return;
            }
            final String safeName = (name == null ? "Frosted-key.wav" : name).replaceAll("[^A-Za-z0-9._-]", "_");
            final String type = "audio/wav".equals(mime) ? "audio/wav" : "application/octet-stream";
            runOnUiThread(() -> {
                pendingSave = bytes;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(type)
                        .putExtra(Intent.EXTRA_TITLE, safeName);
                try {
                    startActivityForResult(i, SAVE_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingSave = null;
                }
            });
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == SAVE_FILE) {
            byte[] bytes = pendingSave;
            pendingSave = null;
            if (resultCode == RESULT_OK && data != null && data.getData() != null && bytes != null) {
                try (java.io.OutputStream out = getContentResolver().openOutputStream(data.getData())) {
                    if (out != null) out.write(bytes);
                    android.widget.Toast.makeText(this, "Sound key saved", android.widget.Toast.LENGTH_SHORT).show();
                } catch (java.io.IOException e) {
                    android.widget.Toast.makeText(this, "Couldn't save the sound key", android.widget.Toast.LENGTH_LONG).show();
                }
            }
            return;
        }
        if (requestCode == PICK_FILE && pendingFiles != null) {
            pendingFiles.onReceiveValue(WebChromeClient.FileChooserParams.parseResult(resultCode, data));
            pendingFiles = null;
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    protected void onSaveInstanceState(Bundle out) {
        super.onSaveInstanceState(out);
        web.saveState(out);
    }

    @Override
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
