package tech.finux.frosted;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebStorage;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.ByteArrayInputStream;
import java.util.Locale;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Facebook in a private tab. Runs in its own process with its own storage folder, so its
 * cookies never mix with the chats, Chrome or the Facebook app. Ad and tracker requests are
 * dropped, outside links skip Facebook's link tracker, and one tap wipes everything.
 * Jacob signs in himself on Facebook's own page; Frosted never sees or stores the password.
 */
public class FacebookActivity extends Activity {
    private static final String HOME = "https://www.facebook.com/";
    private static final String MESSAGES = "https://www.facebook.com/messages/";

    /** Facebook's own sites that may open inside this tab. */
    private static final String[] FACEBOOK_HOSTS = {
            "facebook.com", "fb.com", "fb.me", "fbcdn.net", "messenger.com", "fbsbx.com", "facebook.net"
    };

    /** Ad and tracking hosts that never load here. */
    private static final String[] BLOCKED_HOSTS = {
            "pixel.facebook.com", "an.facebook.com", "connect.facebook.net",
            "doubleclick.net", "googlesyndication.com", "googleadservices.com", "google-analytics.com",
            "googletagmanager.com", "googletagservices.com", "adservice.google.com", "app-measurement.com",
            "scorecardresearch.com", "quantserve.com", "adnxs.com", "criteo.com", "taboola.com",
            "outbrain.com", "amazon-adsystem.com", "moatads.com", "bluekai.com", "krxd.net"
    };

    private static final Pattern CHROME_VERSION = Pattern.compile("Chrome/([0-9.]+)");

    private WebView web;
    private SharedPreferences prefs;
    private String phoneAgent;

    @Override
    protected void onCreate(Bundle state) {
        // Must run before any WebView exists in this process: gives Facebook its own storage folder.
        try {
            WebView.setDataDirectorySuffix("facebook");
        } catch (IllegalStateException ignored) {
        }
        super.onCreate(state);
        prefs = getSharedPreferences("facebook_tab", MODE_PRIVATE);

        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(Ui.BLACK);

        LinearLayout bar = Ui.header(this);
        TextView mark = Ui.wordmark(this, "Frosted");
        mark.setOnClickListener(v -> finish());
        bar.addView(mark);
        bar.addView(Ui.spacer(this));
        TextView messages = Ui.outlinePill(this, "Messages");
        messages.setOnClickListener(v -> openMessages());
        bar.addView(messages, Ui.wrap(this, 6));
        final TextView desktop = Ui.outlinePill(this, desktopLabel());
        desktop.setOnClickListener(v -> {
            prefs.edit().putBoolean("desktop", !isDesktop()).apply();
            desktop.setText(desktopLabel());
            applyAgent();
            web.reload();
        });
        bar.addView(desktop, Ui.wrap(this, 6));
        TextView wipe = Ui.goldButton(this, "Wipe");
        wipe.setOnClickListener(v -> confirmWipe());
        bar.addView(wipe, Ui.wrap(this, 6));
        root.addView(bar);

        web = new WebView(this);
        root.addView(web, new LinearLayout.LayoutParams(LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(root);

        WebSettings s = web.getSettings();
        phoneAgent = s.getUserAgentString();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setGeolocationEnabled(false);
        s.setSafeBrowsingEnabled(true);
        s.setSupportMultipleWindows(false);
        s.setJavaScriptCanOpenWindowsAutomatically(false);
        applyAgent();

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(web, false);

        web.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                String host = request.getUrl().getHost();
                if (host != null && matches(host.toLowerCase(Locale.ROOT), BLOCKED_HOSTS)) {
                    return new WebResourceResponse("text/plain", "utf-8", 204, "Blocked", null,
                            new ByteArrayInputStream(new byte[0]));
                }
                return null;
            }

            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri u = request.getUrl();
                String scheme = u.getScheme();
                String host = u.getHost() == null ? "" : u.getHost().toLowerCase(Locale.ROOT);
                if (!"https".equals(scheme) && !"http".equals(scheme)) return true; // no jumping to other apps
                // Facebook's link tracker (l.facebook.com/l.php?u=...): open the real link directly.
                if ((host.equals("l.facebook.com") || host.equals("lm.facebook.com")) && u.getQueryParameter("u") != null) {
                    openOutside(Uri.parse(u.getQueryParameter("u")));
                    return true;
                }
                if (matches(host, FACEBOOK_HOSTS)) return false;
                openOutside(u);
                return true;
            }
        });

        if (state != null) web.restoreState(state);
        if (web.getUrl() == null) web.loadUrl(HOME);
    }

    private static boolean matches(String host, String[] list) {
        for (String d : list) {
            if (host.equals(d) || host.endsWith("." + d)) return true;
        }
        return false;
    }

    private boolean isDesktop() {
        return prefs.getBoolean("desktop", false);
    }

    private String desktopLabel() {
        return isDesktop() ? "Phone view" : "Desktop view";
    }

    /** Desktop view sends a desktop browser's name, like Chrome's "Desktop site" switch. */
    private void applyAgent() {
        WebSettings s = web.getSettings();
        if (isDesktop()) {
            Matcher m = CHROME_VERSION.matcher(phoneAgent);
            String chrome = m.find() ? m.group(1) : "120.0.0.0";
            s.setUserAgentString("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/"
                    + chrome + " Safari/537.36");
            s.setUseWideViewPort(true);
            s.setLoadWithOverviewMode(true);
        } else {
            s.setUserAgentString(null);
            s.setUseWideViewPort(false);
            s.setLoadWithOverviewMode(false);
        }
    }

    private void openMessages() {
        web.loadUrl(MESSAGES);
    }

    private void openOutside(Uri u) {
        String scheme = u.getScheme();
        if (!"https".equals(scheme) && !"http".equals(scheme)) return;
        try {
            startActivity(new Intent(Intent.ACTION_VIEW, u).addCategory(Intent.CATEGORY_BROWSABLE));
        } catch (ActivityNotFoundException ignored) {
        }
    }

    private void confirmWipe() {
        new AlertDialog.Builder(this)
                .setTitle("Wipe Facebook from Frosted?")
                .setMessage("This signs you out of Facebook here and deletes its cookies, saved data and history in this tab. Your Frosted chats stay.")
                .setPositiveButton("Wipe", (d, w) -> wipe())
                .setNegativeButton("Cancel", null)
                .show();
    }

    private void wipe() {
        CookieManager cm = CookieManager.getInstance();
        WebStorage.getInstance().deleteAllData();
        web.clearCache(true);
        web.clearHistory();
        web.clearFormData();
        cm.removeAllCookies(done -> {
            cm.flush();
            web.loadUrl(HOME);
        });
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
    protected void onPause() {
        CookieManager.getInstance().flush();
        super.onPause();
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }
}
