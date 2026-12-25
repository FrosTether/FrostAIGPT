package com.takisoft.colorpicker;

import android.graphics.Color;
import android.graphics.PorterDuff;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.LayerDrawable;

/** A swatch drawable tinted with one color, a little darker while pressed or focused. */
public class ColorStateDrawable extends LayerDrawable {
  private final int color;

  public ColorStateDrawable(Drawable[] layers, int color) {
    super(layers);
    this.color = color;
  }

  @Override
  protected boolean onStateChange(int[] states) {
    boolean pressed = false;
    for (int s : states) {
      if (s == android.R.attr.state_pressed || s == android.R.attr.state_focused) pressed = true;
    }
    setColorFilter(pressed ? darker(color) : color, PorterDuff.Mode.SRC_ATOP);
    return super.onStateChange(states);
  }

  @Override
  public boolean isStateful() {
    return true;
  }

  private static int darker(int c) {
    float[] hsv = new float[3];
    Color.colorToHSV(c, hsv);
    hsv[2] *= 0.75f;
    return Color.HSVToColor(Color.alpha(c), hsv);
  }
}
