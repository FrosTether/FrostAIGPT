package tech.finux.qoinme;

import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.util.Base64;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import androidx.webkit.WebViewAssetLoader;

import java.io.OutputStream;

/**
 * Qoin.me: makes the one Finux master key, an mQoin SINE4 v3 key sound (four seconds of sine
 * tones), and a backup file locked with the user's password that they can save to Google Drive. All the key work happens in the bundled page (assets/www).
 * The app has no internet permission, keeps nothing on the phone, and blocks screenshots so
 * the 25 words can't end up in a screenshot or the recent-apps preview.
 */
public class MainActivity extends Activity {
    private static final String START_URL = "https://appassets.androidplatform.net/assets/www/index.html";
    private static final int PICK_FILE = 1, SAVE_FILE = 2;

    private WebView web;
    private ValueCallback<Uri[]> pendingFiles;
    private byte[] pendingSave;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);

        web = new WebView(this);
        web.setBackgroundColor(0xFF0A0A0A);
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(false);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setSaveFormData(false);
        s.setMediaPlaybackRequiresUserGesture(true);

        final WebViewAssetLoader assets = new WebViewAssetLoader.Builder()
                .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
                .build();

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return assets.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return !"appassets.androidplatform.net".equals(request.getUrl().getHost());
            }
        });

        web.setWebChromeClient(new WebChromeClient() {
            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (pendingFiles != null) pendingFiles.onReceiveValue(null);
                pendingFiles = callback;
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType("*/*"); // .wav files often arrive as application/octet-stream
                try {
                    startActivityForResult(i, PICK_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingFiles = null;
                    return false;
                }
                return true;
            }
        });

        web.addJavascriptInterface(new Bridge(), "QoinBridge");
        web.loadUrl(START_URL);
    }

    private class Bridge {
        /** Asks where to save a file (the key sound or the backup), then writes it there. Calls qoinSaved(ok). */
        @JavascriptInterface
        public void saveFile(final String name, final String base64, final String mime) {
            final String type = "application/json".equals(mime) ? "application/json" : "audio/wav";
            final byte[] bytes;
            try {
                bytes = Base64.decode(base64, Base64.DEFAULT);
            } catch (IllegalArgumentException e) {
                reportSaved(false);
                return;
            }
            runOnUiThread(() -> {
                pendingSave = bytes;
                Intent i = new Intent(Intent.ACTION_CREATE_DOCUMENT)
                        .addCategory(Intent.CATEGORY_OPENABLE)
                        .setType(type)
                        .putExtra(Intent.EXTRA_TITLE, name);
                try {
                    startActivityForResult(i, SAVE_FILE);
                } catch (ActivityNotFoundException e) {
                    pendingSave = null;
                    reportSaved(false);
                }
            });
        }
    }

    private void reportSaved(boolean ok) {
        runOnUiThread(() -> web.evaluateJavascript("window.qoinSaved && window.qoinSaved(" + ok + ")", null));
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == PICK_FILE) {
            if (pendingFiles != null) {
                Uri u = (resultCode == RESULT_OK && data != null) ? data.getData() : null;
                pendingFiles.onReceiveValue(u == null ? null : new Uri[] {u});
                pendingFiles = null;
            }
            return;
        }
        if (requestCode == SAVE_FILE) {
            byte[] bytes = pendingSave;
            pendingSave = null;
            Uri u = (resultCode == RESULT_OK && data != null) ? data.getData() : null;
            boolean ok = false;
            if (u != null && bytes != null) {
                try (OutputStream out = getContentResolver().openOutputStream(u, "wt")) {
                    if (out != null) { out.write(bytes); ok = true; }
                } catch (Exception e) {
                    ok = false;
                }
            }
            if (bytes != null) java.util.Arrays.fill(bytes, (byte) 0);
            reportSaved(ok);
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        // Back goes to the start screen first; a second back closes the app.
        web.evaluateJavascript("window.qoinBack ? window.qoinBack() : false", v -> {
            if (!"true".equals(v)) MainActivity.super.onBackPressed();
        });
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
