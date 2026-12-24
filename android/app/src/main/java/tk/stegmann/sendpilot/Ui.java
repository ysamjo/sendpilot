package tk.stegmann.sendpilot;

import android.content.Context;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.HashMap;
import java.util.Map;

/** Kleine Fabrik für die nativen Bausteine der drei Screens. */
final class Ui {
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
        String key = code == null ? "" : code.trim().toUpperCase(java.util.Locale.ROOT);
        if (key.isEmpty() || key.equals("GERMANY") || key.equals("DEUTSCHLAND")) return "Deutschland";
        if (key.equals("DE")) return "Deutschland";
        String name = COUNTRY_NAMES.get(key);
        return name == null ? "Deutschland" : name;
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
        view.setLineSpacing(0, 1.15f);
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
        TextView button = text(context, label, 13.5f, primary ? white : blue);
        button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setGravity(Gravity.CENTER);
        button.setPadding(dp(context, 14), dp(context, 11), dp(context, 14), dp(context, 11));
        button.setBackground(rounded(context, primary ? blue : context.getColor(R.color.brand_blue_soft),
            12, primary ? null : 0xFFC7D2FE, 1));
        button.setClickable(true);
        button.setFocusable(true);
        return button;
    }

    /** Kleiner Chip für Zeilenaktionen. */
    static TextView chip(Context context, String label) {
        TextView chip = text(context, label, 12, 0xFF334155);
        chip.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        chip.setGravity(Gravity.CENTER);
        chip.setPadding(dp(context, 12), dp(context, 8), dp(context, 12), dp(context, 8));
        chip.setBackground(rounded(context, 0xFFF1F5F9, 10, 0xFFCBD5E1, 1));
        chip.setClickable(true);
        chip.setFocusable(true);
        return chip;
    }

    static EditText input(Context context, String hint, int inputType) {
        EditText edit = new EditText(context);
        edit.setHint(hint);
        edit.setTextSize(15);
        edit.setSingleLine(true);
        edit.setInputType(inputType);
        edit.setPadding(dp(context, 12), dp(context, 12), dp(context, 12), dp(context, 12));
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
        TextView caption = text(context, label, 11.5f, context.getColor(R.color.muted));
        caption.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        caption.setPadding(0, 0, 0, dp(context, 4));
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
        TextView title = text(context, text, 14, context.getColor(R.color.text));
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setPadding(0, dp(context, 6), 0, dp(context, 8));
        return title;
    }
}
