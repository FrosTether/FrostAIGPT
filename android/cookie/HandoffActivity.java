package tech.finux.cookie;

import android.app.Activity;
import android.app.SearchManager;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.provider.AlarmClock;
import android.widget.Toast;

/**
 * Cookie's hand-off screen. Cookie's page opens cookie-handoff://alarm, //timer or //google
 * when you tap a button, and this passes it to Android's clock or to Google. The clock and
 * Google still show their own screen, so nothing happens without you seeing it.
 */
public class HandoffActivity extends Activity {
    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        Uri uri = getIntent() != null ? getIntent().getData() : null;
        try {
            if (uri != null && "cookie-handoff".equals(uri.getScheme())) run(uri);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "No app on this phone can do that yet.", Toast.LENGTH_LONG).show();
        } catch (RuntimeException e) {
            Toast.makeText(this, "Cookie couldn't hand that off.", Toast.LENGTH_LONG).show();
        }
        finish();
    }

    private static String clip(String s, int max) {
        if (s == null) return "";
        return s.length() > max ? s.substring(0, max) : s;
    }

    private static int number(Uri uri, String key, int min, int max) {
        int n = Integer.parseInt(uri.getQueryParameter(key));
        if (n < min || n > max) throw new IllegalArgumentException(key);
        return n;
    }

    private void run(Uri uri) {
        String what = uri.getHost();
        if ("alarm".equals(what)) {
            startActivity(new Intent(AlarmClock.ACTION_SET_ALARM)
                .putExtra(AlarmClock.EXTRA_HOUR, number(uri, "h", 0, 23))
                .putExtra(AlarmClock.EXTRA_MINUTES, number(uri, "m", 0, 59))
                .putExtra(AlarmClock.EXTRA_MESSAGE, clip(uri.getQueryParameter("label"), 80))
                .putExtra(AlarmClock.EXTRA_SKIP_UI, false));
        } else if ("timer".equals(what)) {
            startActivity(new Intent(AlarmClock.ACTION_SET_TIMER)
                .putExtra(AlarmClock.EXTRA_LENGTH, number(uri, "s", 1, 86400))
                .putExtra(AlarmClock.EXTRA_MESSAGE, clip(uri.getQueryParameter("label"), 80))
                .putExtra(AlarmClock.EXTRA_SKIP_UI, false));
        } else if ("google".equals(what)) {
            String q = clip(uri.getQueryParameter("q"), 300);
            Intent google = new Intent(Intent.ACTION_WEB_SEARCH)
                .putExtra(SearchManager.QUERY, q)
                .setPackage("com.google.android.googlequicksearchbox");
            try {
                startActivity(google);
            } catch (ActivityNotFoundException e) {
                startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse("https://www.google.com/search?q=" + Uri.encode(q))));
            }
        }
    }
}
