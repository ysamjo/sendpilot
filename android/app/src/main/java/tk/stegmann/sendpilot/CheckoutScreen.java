package tk.stegmann.sendpilot;

import android.graphics.Typeface;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

/**
 * Kasse als eigene native Seite: zeigt die Bestellung, meldet nativ bei
 * Klick-n-Schick an, lässt die Portal-Engine Preis und DPD im Hintergrund
 * berechnen und übergibt dann an das Portal-Fenster, in dem der letzte
 * Bezahlschritt läuft.
 */
final class CheckoutScreen {
    private final MainActivity activity;
    private final LinearLayout root;
    private final LinearLayout content;

    private JSONObject payload;
    private JSONObject prepared;
    private boolean preparing = false;
    private boolean loginBusy = false;
    private EditText usernameInput;
    private EditText passwordInput;
    private TextView loginError;
    private TextView loginButton;

    CheckoutScreen(MainActivity activity) {
        this.activity = activity;
        root = new LinearLayout(activity);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(activity.getColor(R.color.surface));
        root.setClickable(true);
        root.setFocusable(true);
        root.setVisibility(View.GONE);

        LinearLayout header = Ui.row(activity);
        header.setPadding(Ui.dp(activity, 4), Ui.dp(activity, 4), Ui.dp(activity, 16), Ui.dp(activity, 4));
        TextView back = Ui.text(activity, "‹ Zurück", 15, activity.getColor(R.color.brand_blue));
        back.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        back.setGravity(Gravity.CENTER_VERTICAL);
        back.setMinHeight(Ui.dp(activity, 48));
        back.setPadding(Ui.dp(activity, 12), 0, Ui.dp(activity, 12), 0);
        back.setClickable(true);
        back.setFocusable(true);
        back.setOnClickListener(v -> close());
        header.addView(back);
        TextView title = Ui.bold(activity, "Kasse", 18, activity.getColor(R.color.text));
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        root.addView(header, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        View divider = new View(activity);
        divider.setBackgroundColor(activity.getColor(R.color.divider));
        root.addView(divider, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, Math.max(1, Ui.dp(activity, 1))));

        ScrollView scroll = new ScrollView(activity);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(activity.getColor(R.color.bg));
        content = new Ui.ContentColumn(activity);
        int pad = Ui.dp(activity, 16);
        content.setPadding(pad, pad, pad, pad);
        ScrollView.LayoutParams contentParams = new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        contentParams.gravity = Gravity.CENTER_HORIZONTAL;
        scroll.addView(content, contentParams);
        root.addView(scroll, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
    }

    View getView() {
        return root;
    }

    boolean isOpen() {
        return root.getVisibility() == View.VISIBLE;
    }

    void open(JSONObject orderPayload) {
        payload = orderPayload;
        prepared = null;
        preparing = false;
        loginBusy = false;
        loginError = null;
        root.setVisibility(View.VISIBLE);
        prepare();
    }

    void close() {
        root.setVisibility(View.GONE);
        payload = null;
        prepared = null;
        preparing = false;
        loginBusy = false;
        content.removeAllViews();
    }

    private void prepare() {
        if (payload == null) return;
        preparing = true;
        prepared = null;
        render();
        activity.engineCallOnPage(MainActivity.LABEL_URL, "checkout.prepare", payload, result -> {
            if (!isOpen()) return;
            preparing = false;
            prepared = result;
            render();
        });
    }

    private void render() {
        content.removeAllViews();
        usernameInput = null;
        passwordInput = null;
        loginError = null;
        loginButton = null;
        if (payload == null) return;

        content.addView(buildSummaryCard(), Ui.wideMargin(0, activity, 12));

        if (preparing) {
            LinearLayout card = Ui.card(activity);
            LinearLayout row = Ui.row(activity);
            ProgressBar progress = new ProgressBar(activity);
            row.addView(progress, new LinearLayout.LayoutParams(Ui.dp(activity, 28), Ui.dp(activity, 28)));
            TextView label = Ui.text(activity, "Bestellung wird im Portal vorbereitet …", 13.5f,
                activity.getColor(R.color.muted));
            LinearLayout.LayoutParams labelParams = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
            labelParams.leftMargin = Ui.dp(activity, 10);
            row.addView(label, labelParams);
            card.addView(row);
            content.addView(card);
            return;
        }

        if (prepared == null) return;

        if (!prepared.optBoolean("ok", false)) {
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Vorbereitung fehlgeschlagen", 15, activity.getColor(R.color.text)));
            TextView message = Ui.text(activity,
                prepared.optString("error", "Das Portal hat nicht geantwortet."),
                13.5f, activity.getColor(R.color.muted));
            message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
            card.addView(message);
            TextView retry = Ui.button(activity, "Erneut versuchen", true);
            retry.setOnClickListener(v -> prepare());
            card.addView(retry, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            TextView fallback = Ui.button(activity, "Im Portal öffnen", false);
            fallback.setOnClickListener(v -> activity.openCheckoutPayment(payload));
            card.addView(fallback, Ui.wideMargin(8, activity, 0));
            content.addView(card);
            return;
        }

        content.addView(buildPriceCard(), Ui.wideMargin(0, activity, 0));
        if (prepared.optBoolean("needsLogin", false)) {
            content.addView(buildLoginCard(), Ui.wideMargin(12, activity, 0));
        }

        TextView payment = Ui.button(activity, "Weiter zur Zahlung", true);
        payment.setOnClickListener(v -> activity.openCheckoutPayment(payload));
        content.addView(payment, Ui.wideMargin(14, activity, 0));
        TextView hint = Ui.text(activity,
            "Der letzte Schritt (Bestellung abschließen und bezahlen) läuft auf Klick-n-Schick.",
            12.5f, activity.getColor(R.color.muted));
        hint.setPadding(0, Ui.dp(activity, 8), 0, 0);
        content.addView(hint);
        content.addView(Ui.spacer(activity, 24));
    }

    private LinearLayout buildSummaryCard() {
        LinearLayout card = Ui.card(activity);
        int text = activity.getColor(R.color.text);
        card.addView(Ui.bold(activity, "Bestellung", 15, text));

        JSONObject recipient = payload.optJSONObject("recipient");
        String name = recipient == null ? "" : recipient.optString("name", "");
        String extra = recipient == null ? "" : recipient.optString("extra", "");
        String street = recipient == null ? "" : recipient.optString("street", "");
        String cityLine = recipient == null ? "" : join(" ",
            recipient.optString("zip", ""), recipient.optString("city", ""));
        String country = recipient == null ? "" : recipient.optString("country", "");
        String recipientText = joinLines(name, extra, street, cityLine, country);
        addSummaryRow(card, "Empfänger", recipientText.isEmpty() ? "–" : recipientText);

        JSONObject pkg = payload.optJSONObject("pkg");
        StringBuilder pkgText = new StringBuilder();
        if (pkg != null) {
            pkgText.append(number(pkg.optDouble("laenge", 0)))
                .append(" × ").append(number(pkg.optDouble("breite", 0)))
                .append(" × ").append(number(pkg.optDouble("hoehe", 0)))
                .append(" cm · ").append(number(pkg.optDouble("gewicht", 0))).append(" kg");
            int count = pkg.optInt("anzahl", 1);
            if (count > 1) pkgText.append(" · ").append(count).append(" Stück");
        }
        addSummaryRow(card, "Paket", pkgText.length() == 0 ? "–" : pkgText.toString());
        addSummaryRow(card, "Versand", "DPD");
        return card;
    }

    private void addSummaryRow(LinearLayout card, String label, String value) {
        TextView caption = Ui.text(activity, label, 12, activity.getColor(R.color.muted));
        caption.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        caption.setPadding(0, Ui.dp(activity, 10), 0, 0);
        card.addView(caption);
        card.addView(Ui.text(activity, value, 14, activity.getColor(R.color.text)));
    }

    private LinearLayout buildPriceCard() {
        LinearLayout card = Ui.card(activity);
        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);
        String total = prepared.optString("total", "");
        String method = prepared.optString("method", "");
        boolean dpd = prepared.optBoolean("dpdSelected", false);

        card.addView(Ui.bold(activity, "Preis", 12, muted));
        if (!total.isEmpty()) {
            TextView totalView = Ui.bold(activity, total, 22, activity.getColor(R.color.brand_blue));
            totalView.setPadding(0, Ui.dp(activity, 2), 0, Ui.dp(activity, 4));
            card.addView(totalView);
        } else {
            card.addView(Ui.text(activity, "Der Preis wird im Portal angezeigt.", 13.5f, muted));
        }
        if (!method.isEmpty()) {
            card.addView(Ui.text(activity, "Methode: " + method, 13, text));
        }
        TextView dpdView = Ui.text(activity,
            dpd ? "DPD vorausgewählt"
                : "DPD konnte nicht automatisch gewählt werden. Bitte im Portal prüfen.",
            13, dpd ? 0xFF166534 : 0xFF92400E);
        dpdView.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        dpdView.setPadding(0, Ui.dp(activity, 6), 0, 0);
        card.addView(dpdView);
        return card;
    }

    private LinearLayout buildLoginCard() {
        LinearLayout card = Ui.card(activity);
        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);
        card.addView(Ui.bold(activity, "Bei Klick-n-Schick anmelden", 15, text));
        TextView hint = Ui.text(activity,
            "Zum Bestellen brauchst du deinen Portal-Zugang. Das Passwort wird nicht gespeichert.",
            13, muted);
        hint.setPadding(0, Ui.dp(activity, 4), 0, Ui.dp(activity, 8));
        card.addView(hint);

        usernameInput = Ui.textInput(activity, "Benutzername / E-Mail");
        usernameInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_EMAIL_ADDRESS);
        card.addView(Ui.field(activity, "Benutzername", usernameInput));

        passwordInput = Ui.input(activity, "Passwort",
            InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        passwordInput.setImeOptions(EditorInfo.IME_ACTION_DONE);
        passwordInput.setOnEditorActionListener((v, actionId, event) -> {
            if (actionId == EditorInfo.IME_ACTION_DONE) {
                login();
                return true;
            }
            return false;
        });
        card.addView(Ui.field(activity, "Passwort", passwordInput), Ui.wideMargin(8, activity, 0));

        loginError = Ui.text(activity, "", 12.5f, 0xFFB91C1C);
        loginError.setVisibility(View.GONE);
        loginError.setPadding(0, Ui.dp(activity, 6), 0, 0);
        card.addView(loginError);

        loginButton = Ui.button(activity, "Anmelden", true);
        loginButton.setOnClickListener(v -> login());
        card.addView(loginButton, Ui.wideMargin(10, activity, 0));

        TextView fallback = Ui.button(activity, "Im Portal anmelden", false);
        fallback.setOnClickListener(v -> activity.openPortalLogin(() -> {
            if (isOpen()) prepare();
        }));
        card.addView(fallback, Ui.wideMargin(8, activity, 0));
        return card;
    }

    private void login() {
        if (loginBusy || usernameInput == null || passwordInput == null) return;
        String username = usernameInput.getText().toString().trim();
        String password = passwordInput.getText().toString();
        if (username.isEmpty() || password.isEmpty()) {
            showLoginError("Bitte Benutzername und Passwort eintragen.");
            return;
        }
        JSONObject credentials = new JSONObject();
        try {
            credentials.put("username", username);
            credentials.put("password", password);
        } catch (Exception ignored) {
        }
        loginBusy = true;
        showLoginError("");
        if (loginButton != null) loginButton.setText("Anmelden …");
        activity.engineCall("session.login", credentials, result -> {
            if (!isOpen()) return;
            if (result.optBoolean("ok", false) && result.optBoolean("loggedIn", true)) {
                loginBusy = false;
                prepare();
                return;
            }
            loginBusy = false;
            if (loginButton != null) loginButton.setText("Anmelden");
            showLoginError(result.optString("error", "Anmeldung fehlgeschlagen."));
        });
    }

    private void showLoginError(String message) {
        if (loginError == null) return;
        loginError.setText(message == null ? "" : message);
        loginError.setVisibility(message == null || message.isEmpty() ? View.GONE : View.VISIBLE);
    }

    private static String join(String separator, String... parts) {
        StringBuilder builder = new StringBuilder();
        for (String part : parts) {
            if (part == null || part.trim().isEmpty()) continue;
            if (builder.length() > 0) builder.append(separator);
            builder.append(part.trim());
        }
        return builder.toString();
    }

    private static String joinLines(String... parts) {
        StringBuilder builder = new StringBuilder();
        for (String part : parts) {
            if (part == null || part.trim().isEmpty()) continue;
            if (builder.length() > 0) builder.append('\n');
            builder.append(part.trim());
        }
        return builder.toString();
    }

    private static String number(double value) {
        if (Math.abs(value - Math.rint(value)) < 0.0001) return String.valueOf((long) Math.rint(value));
        return String.valueOf(value).replace('.', ',');
    }
}
