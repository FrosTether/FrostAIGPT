package com.takisoft.colorpicker;

import android.app.AlertDialog;
import android.content.Context;
import android.content.DialogInterface;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.support.annotation.IntDef;
import android.util.TypedValue;
import android.view.View;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;

import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.util.Arrays;

/** Frosted SMS: a simple grid of round color swatches, the part of the old library Silence used. */
public class ColorPickerDialog extends AlertDialog {
  public static final int SIZE_LARGE = 1;
  public static final int SIZE_SMALL = 2;

  @IntDef({SIZE_LARGE, SIZE_SMALL})
  @Retention(RetentionPolicy.SOURCE)
  public @interface Size {}

  private final OnColorSelectedListener listener;
  private final Params params;

  public ColorPickerDialog(Context context, OnColorSelectedListener listener, Params params) {
    super(context);
    this.listener = listener;
    this.params = params;
  }

  @Override
  protected void onCreate(Bundle savedInstanceState) {
    Context c = getContext();
    int[] colors = params.colors == null ? new int[0] : params.colors.clone();
    if (params.sortColors) {
      Integer[] boxed = new Integer[colors.length];
      for (int i = 0; i < colors.length; i++) boxed[i] = colors[i];
      Arrays.sort(boxed, (a, b) -> Float.compare(hue(a), hue(b)));
      for (int i = 0; i < colors.length; i++) colors[i] = boxed[i];
    }
    int columns = params.columns > 0 ? params.columns : 4;
    int swatch = dp(c, params.size == SIZE_SMALL ? 40 : 56);
    int gap = dp(c, 8);

    LinearLayout grid = new LinearLayout(c);
    grid.setOrientation(LinearLayout.VERTICAL);
    grid.setPadding(gap * 2, gap * 2, gap * 2, gap);
    LinearLayout row = null;
    for (int i = 0; i < colors.length; i++) {
      if (i % columns == 0) {
        row = new LinearLayout(c);
        row.setOrientation(LinearLayout.HORIZONTAL);
        grid.addView(row);
      }
      final int color = colors[i];
      ImageView v = new ImageView(c);
      GradientDrawable circle = new GradientDrawable();
      circle.setShape(GradientDrawable.OVAL);
      circle.setColor(color);
      if (color == params.selectedColor) circle.setStroke(dp(c, 3), Color.WHITE);
      v.setBackground(circle);
      if (params.descriptions != null && i < params.descriptions.length) {
        v.setContentDescription(params.descriptions[i]);
      }
      v.setOnClickListener(x -> {
        if (listener != null) listener.onColorSelected(color);
        dismiss();
      });
      LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(swatch, swatch);
      lp.setMargins(gap, gap, gap, gap);
      row.addView(v, lp);
    }
    ScrollView scroll = new ScrollView(c);
    scroll.addView(grid);
    FrameLayout wrap = new FrameLayout(c);
    wrap.addView(scroll);
    setView(wrap);
    setButton(DialogInterface.BUTTON_NEGATIVE, c.getString(android.R.string.cancel), (d, w) -> dismiss());
    super.onCreate(savedInstanceState);
  }

  private static float hue(int color) {
    float[] hsv = new float[3];
    Color.colorToHSV(color, hsv);
    return hsv[0];
  }

  private static int dp(Context c, float v) {
    return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v, c.getResources().getDisplayMetrics()));
  }

  public static class Params {
    int selectedColor;
    int[] colors;
    CharSequence[] descriptions;
    int size = SIZE_LARGE;
    boolean sortColors;
    int columns;

    public static class Builder {
      private final Params p = new Params();

      public Builder(Context context) {}

      public Builder setSelectedColor(int color) { p.selectedColor = color; return this; }
      public Builder setColors(int[] colors) { p.colors = colors; return this; }
      public Builder setColorContentDescriptions(CharSequence[] d) { p.descriptions = d; return this; }
      public Builder setSize(@Size int size) { p.size = size; return this; }
      public Builder setSortColors(boolean sort) { p.sortColors = sort; return this; }
      public Builder setColumns(int columns) { p.columns = columns; return this; }
      public Params build() { return p; }
    }
  }
}
