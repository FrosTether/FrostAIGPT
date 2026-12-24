package tech.finux.frosted;

import android.content.Context;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.util.TypedValue;
import android.view.Gravity;
import android.widget.LinearLayout;
import android.widget.TextView;

/** Frosted look: black glass, gold pills, serif gold wordmark. */
final class Ui {
    static final int BLACK = Color.parseColor("#0A0A0A");
    static final int GOLD = Color.parseColor("#FFCC1A");
    static final int GOLD_LIGHT = Color.parseColor("#FFE066");
    static final int GOLD_DARK = Color.parseColor("#E6A800");

    private Ui() {}

    static int dp(Context c, float v) {
        return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
    }

    static LinearLayout header(Context c) {
        LinearLayout bar = new LinearLayout(c);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);
        bar.setBackgroundColor(BLACK);
        bar.setPadding(dp(c, 12), dp(c, 8), dp(c, 12), dp(c, 8));
        return bar;
    }

    /** The "Frosted" serif gold wordmark inside a thin gold pill. */
    static TextView wordmark(Context c, String text) {
        TextView t = new TextView(c);
        t.setText(text);
        t.setTextColor(GOLD_LIGHT);
        t.setTypeface(Typeface.create(Typeface.SERIF, Typeface.BOLD));
        t.setTextSize(TypedValue.COMPLEX_UNIT_SP, 22);
        t.setPadding(dp(c, 16), dp(c, 4), dp(c, 16), dp(c, 6));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(BLACK);
        bg.setCornerRadius(dp(c, 999));
        bg.setStroke(dp(c, 1), Color.parseColor("#B8901A"));
        t.setBackground(bg);
        return t;
    }

    /** Gold gradient pill button with dark text. */
    static TextView goldButton(Context c, String text) {
        TextView b = new TextView(c);
        b.setText(text);
        b.setTextColor(Color.parseColor("#111111"));
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 14);
        b.setGravity(Gravity.CENTER);
        b.setPadding(dp(c, 14), dp(c, 8), dp(c, 14), dp(c, 8));
        GradientDrawable bg = new GradientDrawable(GradientDrawable.Orientation.TOP_BOTTOM,
                new int[] {GOLD_LIGHT, GOLD, GOLD_DARK});
        bg.setCornerRadius(dp(c, 999));
        b.setBackground(bg);
        b.setClickable(true);
        b.setFocusable(true);
        return b;
    }

    /** Outlined gold pill, for quieter actions and the user ID badge. */
    static TextView outlinePill(Context c, String text) {
        TextView b = new TextView(c);
        b.setText(text);
        b.setTextColor(Color.parseColor("#FFD23F"));
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setTextSize(TypedValue.COMPLEX_UNIT_SP, 12);
        b.setGravity(Gravity.CENTER);
        b.setSingleLine(true);
        b.setPadding(dp(c, 12), dp(c, 6), dp(c, 12), dp(c, 6));
        GradientDrawable bg = new GradientDrawable();
        bg.setColor(BLACK);
        bg.setCornerRadius(dp(c, 999));
        bg.setStroke(dp(c, 1), Color.parseColor("#8C6E14"));
        b.setBackground(bg);
        return b;
    }

    static LinearLayout.LayoutParams wrap(Context c, int leftMarginDp) {
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        lp.leftMargin = dp(c, leftMarginDp);
        return lp;
    }

    static android.view.View spacer(Context c) {
        android.view.View v = new android.view.View(c);
        v.setLayoutParams(new LinearLayout.LayoutParams(0, 1, 1f));
        return v;
    }
}
