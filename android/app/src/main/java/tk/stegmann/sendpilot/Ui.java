package tk.stegmann.sendpilot;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.util.AttributeSet;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.HashMap;
import java.util.Map;

/** Kleine Fabrik für die nativen Bausteine der drei Screens. */
final class Ui {
    /** Maximale Breite der Formulare, damit sie im Querformat/Tablet lesbar bleiben. */
    static final float MAX_CONTENT_WIDTH_DP = 560f;

    private Ui() {
    }

    static final Map<String, String> COUNTRY_NAMES = createCountryNames();

    private static Map<String, String> createCountryNames() {
        Map<String, String> map = new HashMap<>();
        map.put("DE", "Deutschland");
        map.put("AT", "Österreich");
        map.put("BE", "Belgien");
        map.put("DK", "Dänemark");
        map.put("FR", "Frankreich");
        map.put("IT", "Italien");
        map.put("LU", "Luxemburg");
        map.put("NL", "Niederlande");
        map.put("PL", "Polen");
        map.put("RO", "Rumänien");
        map.put("SE", "Schweden");
        map.put("SK", "Slowakei");
        map.put("SI", "Slowenien");
        map.put("CZ", "Tschechien");
        map.put("HU", "Ungarn");
        return map;
    }

    static final String[] COUNTRIES = {
        "Deutschland", "Belgien", "Dänemark", "Frankreich", "Italien", "Luxemburg",
        "Niederlande", "Österreich", "Polen", "Rumänien", "Schweden", "Slowakei",
        "Slowenien", "Tschechien", "Ungarn"
    };

    static int dp(Context context, float value) {
        return Math.round(value * context.getResources().getDisplayMetrics().density);
    }

    static String countryName(String code) {
        String raw = code == null ? "" : code.trim();
        if (raw.isEmpty()) return "Deutschland";
        String key = raw.toUpperCase(java.util.Locale.ROOT);
        if (key.equals("GERMANY") || key.equals("DEUTSCHLAND") || key.equals("DE")) return "Deutschland";
        String name = COUNTRY_NAMES.get(key);
        if (name != null) return name;
        for (String value : COUNTRY_NAMES.values()) {
            if (value.equalsIgnoreCase(raw)) return value;
        }
        return "Deutschland";
    }

    static GradientDrawable rounded(Context context, int fill, float radiusDp, Integer stroke, float strokeDp) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setColor(fill);
        drawable.setCornerRadius(dp(context, radiusDp));
        if (stroke != null) drawable.setStroke(Math.max(1, dp(context, strokeDp)), stroke);
        return drawable;
    }

    static LinearLayout column(Context context) {
        LinearLayout view = new LinearLayout(context);
        view.setOrientation(LinearLayout.VERTICAL);
        return view;
    }

    static LinearLayout row(Context context) {
        LinearLayout view = new LinearLayout(context);
        view.setOrientation(LinearLayout.HORIZONTAL);
        view.setGravity(Gravity.CENTER_VERTICAL);
        return view;
    }

    static TextView text(Context context, String value, float sizeSp, int color) {
        TextView view = new TextView(context);
        view.setText(value == null ? "" : value);
        view.setTextSize(sizeSp);
        view.setTextColor(color);
        view.setLineSpacing(0, 1.2f);
        return view;
    }

    static TextView bold(Context context, String value, float sizeSp, int color) {
        TextView view = text(context, value, sizeSp, color);
        view.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        return view;
    }

    /** Primär- oder Sekundär-Knopf (klickbare TextView, damit das Styling einheitlich bleibt). */
    static TextView button(Context context, String label, boolean primary) {
        int blue = context.getColor(R.color.brand_blue);
        int white = context.getColor(R.color.surface);
        TextView button = text(context, label, 14.5f, primary ? white : blue);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setGravity(Gravity.CENTER);
        button.setMinHeight(dp(context, 48));
        button.setPadding(dp(context, 16), dp(context, 12), dp(context, 16), dp(context, 12));
        button.setBackground(rounded(context, primary ? blue : context.getColor(R.color.brand_blue_soft),
            12, primary ? null : 0xFFC7D2FE, 1));
        button.setClickable(true);
        button.setFocusable(true);
        return button;
    }

    /** Kleiner Chip für Zeilenaktionen (min. 44 dp hoch für Finger). */
    static TextView chip(Context context, String label) {
        TextView chip = text(context, label, 13, 0xFF334155);
        chip.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        chip.setGravity(Gravity.CENTER);
        chip.setMinHeight(dp(context, 44));
        chip.setPadding(dp(context, 14), dp(context, 10), dp(context, 14), dp(context, 10));
        chip.setBackground(rounded(context, 0xFFF1F5F9, 10, 0xFFCBD5E1, 1));
        chip.setClickable(true);
        chip.setFocusable(true);
        return chip;
    }

    static EditText input(Context context, String hint, int inputType) {
        EditText edit = new EditText(context);
        edit.setHint(hint);
        edit.setTextSize(16);
        edit.setSingleLine(true);
        edit.setInputType(inputType);
        edit.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        edit.setMinHeight(dp(context, 48));
        edit.setPadding(dp(context, 14), dp(context, 12), dp(context, 14), dp(context, 12));
        edit.setBackground(rounded(context, 0xFFFFFFFF, 10, 0xFFCBD5E1, 1));
        edit.setTextColor(context.getColor(R.color.text));
        edit.setHintTextColor(0xFF94A3B8);
        return edit;
    }

    static EditText textInput(Context context, String hint) {
        return input(context, hint, InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_CAP_WORDS);
    }

    static EditText numberInput(Context context, String hint, boolean decimal) {
        int type = InputType.TYPE_CLASS_NUMBER;
        if (decimal) type |= InputType.TYPE_NUMBER_FLAG_DECIMAL;
        return input(context, hint, type);
    }

    static LinearLayout field(Context context, String label, View input) {
        LinearLayout box = column(context);
        TextView caption = text(context, label, 12.5f, context.getColor(R.color.muted));
        caption.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        caption.setPadding(0, 0, 0, dp(context, 5));
        box.addView(caption);
        box.addView(input, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return box;
    }

    static LinearLayout card(Context context) {
        LinearLayout card = column(context);
        int pad = dp(context, 14);
        card.setPadding(pad, pad, pad, pad);
        card.setBackground(rounded(context, context.getColor(R.color.surface), 14, context.getColor(R.color.divider), 1));
        return card;
    }

    static View spacer(Context context, int heightDp) {
        View view = new View(context);
        view.setLayoutParams(new ViewGroup.LayoutParams(1, dp(context, heightDp)));
        return view;
    }

    static LinearLayout.LayoutParams wideMargin(int topDp, Context context, int bottomDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.topMargin = dp(context, topDp);
        params.bottomMargin = dp(context, bottomDp);
        return params;
    }

    static LinearLayout.LayoutParams weighted(Context context, int startDp, int endDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        params.setMargins(dp(context, startDp), 0, dp(context, endDp), 0);
        return params;
    }

    static TextView sectionTitle(Context context, String text) {
        TextView title = text(context, text, 15, context.getColor(R.color.text));
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setPadding(0, dp(context, 6), 0, dp(context, 8));
        return title;
    }

    /** Zeilenumbruch für Chips und Buttons: alle Aktionen bleiben sichtbar. */
    static FlowLayout flow(Context context) {
        return new FlowLayout(context);
    }

    static final class FlowLayout extends ViewGroup {
        private final int hGap;
        private final int vGap;

        FlowLayout(Context context) {
            super(context);
            hGap = dp(context, 8);
            vGap = dp(context, 8);
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int widthMode = MeasureSpec.getMode(widthMeasureSpec);
            int widthSize = MeasureSpec.getSize(widthMeasureSpec);
            int available = widthMode == MeasureSpec.UNSPECIFIED
                ? Integer.MAX_VALUE
                : Math.max(0, widthSize - getPaddingLeft() - getPaddingRight());
            int x = 0;
            int y = 0;
            int rowHeight = 0;
            int maxRowWidth = 0;

            for (int i = 0; i < getChildCount(); i++) {
                View child = getChildAt(i);
                if (child.getVisibility() == GONE) continue;
                MarginLayoutParams lp = (MarginLayoutParams) child.getLayoutParams();
                int childWidthLimit = Math.max(0, available - lp.leftMargin - lp.rightMargin);
                int childWidthSpec = widthMode == MeasureSpec.UNSPECIFIED
                    ? MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED)
                    : MeasureSpec.makeMeasureSpec(childWidthLimit, MeasureSpec.AT_MOST);
                int childHeightSpec = MeasureSpec.makeMeasureSpec(0, MeasureSpec.UNSPECIFIED);
                child.measure(childWidthSpec, childHeightSpec);

                int childWidth = child.getMeasuredWidth() + lp.leftMargin + lp.rightMargin;
                int childHeight = child.getMeasuredHeight() + lp.topMargin + lp.bottomMargin;

                if (x > 0 && x + childWidth > available) {
                    maxRowWidth = Math.max(maxRowWidth, x - hGap);
                    x = 0;
                    y += rowHeight + vGap;
                    rowHeight = 0;
                }
                x += childWidth + hGap;
                rowHeight = Math.max(rowHeight, childHeight);
            }

            int contentWidth = Math.max(maxRowWidth, x > 0 ? x - hGap : 0);
            int measuredWidth = contentWidth + getPaddingLeft() + getPaddingRight();
            int measuredHeight = y + rowHeight + getPaddingTop() + getPaddingBottom();
            if (widthMode == MeasureSpec.EXACTLY) {
                measuredWidth = widthSize;
            } else if (widthMode == MeasureSpec.AT_MOST) {
                measuredWidth = Math.min(measuredWidth, widthSize);
            }
            setMeasuredDimension(measuredWidth, resolveSize(measuredHeight, heightMeasureSpec));
        }

        @Override
        protected void onLayout(boolean changed, int left, int top, int right, int bottom) {
            int available = Math.max(0, right - left - getPaddingLeft() - getPaddingRight());
            int x = getPaddingLeft();
            int y = getPaddingTop();
            int rowHeight = 0;

            for (int i = 0; i < getChildCount(); i++) {
                View child = getChildAt(i);
                if (child.getVisibility() == GONE) continue;
                MarginLayoutParams lp = (MarginLayoutParams) child.getLayoutParams();
                int childWidth = child.getMeasuredWidth() + lp.leftMargin + lp.rightMargin;
                int childHeight = child.getMeasuredHeight() + lp.topMargin + lp.bottomMargin;

                if (x > getPaddingLeft() && x - getPaddingLeft() + childWidth > available) {
                    x = getPaddingLeft();
                    y += rowHeight + vGap;
                    rowHeight = 0;
                }
                int childLeft = x + lp.leftMargin;
                int childTop = y + lp.topMargin;
                child.layout(childLeft, childTop,
                    childLeft + child.getMeasuredWidth(), childTop + child.getMeasuredHeight());
                x += childWidth + hGap;
                rowHeight = Math.max(rowHeight, childHeight);
            }
        }

        @Override
        protected LayoutParams generateDefaultLayoutParams() {
            return new MarginLayoutParams(LayoutParams.WRAP_CONTENT, LayoutParams.WRAP_CONTENT);
        }

        @Override
        public LayoutParams generateLayoutParams(AttributeSet attrs) {
            return new MarginLayoutParams(getContext(), attrs);
        }

        @Override
        protected LayoutParams generateLayoutParams(LayoutParams params) {
            return params instanceof MarginLayoutParams
                ? new MarginLayoutParams((MarginLayoutParams) params)
                : new MarginLayoutParams(params);
        }

        @Override
        protected boolean checkLayoutParams(LayoutParams params) {
            return params instanceof MarginLayoutParams;
        }
    }

    /** Inhaltsfläche: volle Breite auf dem Handy, begrenzt und zentriert im Querformat. */
    static final class ContentColumn extends LinearLayout {
        private final int maxWidthPx;

        ContentColumn(Context context) {
            super(context);
            setOrientation(LinearLayout.VERTICAL);
            maxWidthPx = dp(context, MAX_CONTENT_WIDTH_DP);
        }

        @Override
        protected void onMeasure(int widthMeasureSpec, int heightMeasureSpec) {
            int mode = MeasureSpec.getMode(widthMeasureSpec);
            int size = MeasureSpec.getSize(widthMeasureSpec);
            if (mode != MeasureSpec.UNSPECIFIED && size > maxWidthPx) {
                widthMeasureSpec = MeasureSpec.makeMeasureSpec(maxWidthPx, MeasureSpec.EXACTLY);
            }
            super.onMeasure(widthMeasureSpec, heightMeasureSpec);
        }
    }
}
