package tk.stegmann.sendpilot;

import android.content.SharedPreferences;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.ArrayAdapter;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Spinner;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.Locale;

/**
 * Screen 2: Paketschein erstellen.
 * Natives Formular für Maße, Empfänger und Absender. „Weiter zur Kasse“
 * öffnet die native Kasse-Seite (CheckoutScreen); dort bereitet die Engine
 * die Bestellung im Portal vor und wählt DPD.
 */
final class LabelScreen {
    private static final String KEY_SENDER = "sendpilot.sender";
    private static final String[] SALUTATIONS = {"Herr", "Frau", "Firma", "Familie"};
    private static final String[][] PRESETS = {
        {"Klein 30×20×15", "30", "20", "15", "1"},
        {"Mittel 60×39×10", "60", "39", "10", "2.5"},
        {"Groß 59×49×18", "59", "49", "18", "5"},
        {"XL 60×50×39", "60", "50", "39", "12"}
    };

    private final MainActivity activity;
    private final ScrollView root;
    private final LinearLayout content;

    private final TextView banner;
    private EditText laengeInput;
    private EditText breiteInput;
    private EditText hoeheInput;
    private EditText gewichtInput;
    private EditText anzahlInput;

    private final Spinner recipientSalutation;
    private final EditText recipientName;
    private final EditText recipientExtra;
    private final EditText recipientStreet;
    private final EditText recipientZip;
    private final EditText recipientCity;
    private final Spinner recipientCountry;

    private final Spinner senderSalutation;
    private final EditText senderName;
    private final EditText senderExtra;
    private final EditText senderStreet;
    private final EditText senderZip;
    private final EditText senderCity;
    private final Spinner senderCountry;

    LabelScreen(MainActivity activity) {
        this.activity = activity;
        root = new ScrollView(activity);
        root.setFillViewport(true);
        root.setBackgroundColor(activity.getColor(R.color.bg));
        content = new Ui.ContentColumn(activity);
        int pad = Ui.dp(activity, 16);
        content.setPadding(pad, pad, pad, pad);
        ScrollView.LayoutParams contentParams = new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        contentParams.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(content, contentParams);

        banner = Ui.text(activity, "", 12.5f, activity.getColor(R.color.brand_blue));
        banner.setBackground(Ui.rounded(activity, activity.getColor(R.color.brand_blue_soft), 10, null, 0));
        banner.setPadding(Ui.dp(activity, 12), Ui.dp(activity, 8), Ui.dp(activity, 12), Ui.dp(activity, 8));
        banner.setVisibility(View.GONE);
        content.addView(banner, Ui.wideMargin(0, activity, 10));

        // --- Paket ------------------------------------------------------------
        content.addView(Ui.sectionTitle(activity, "Paket"));

        Ui.FlowLayout presetRow = Ui.flow(activity);
        for (String[] preset : PRESETS) {
            TextView chip = Ui.chip(activity, preset[0]);
            final String l = preset[1];
            final String b = preset[2];
            final String h = preset[3];
            final String g = preset[4];
            chip.setOnClickListener(v -> {
                laengeInput.setText(l);
                breiteInput.setText(b);
                hoeheInput.setText(h);
                gewichtInput.setText(g);
            });
            presetRow.addView(chip);
        }
        content.addView(presetRow, Ui.wideMargin(0, activity, 4));

        laengeInput = Ui.numberInput(activity, "Länge", false);
        breiteInput = Ui.numberInput(activity, "Breite", false);
        hoeheInput = Ui.numberInput(activity, "Höhe", false);
        LinearLayout dimsRow = Ui.row(activity);
        dimsRow.addView(Ui.field(activity, "Länge (cm)", laengeInput), Ui.weighted(activity, 0, 6));
        dimsRow.addView(Ui.field(activity, "Breite (cm)", breiteInput), Ui.weighted(activity, 6, 6));
        dimsRow.addView(Ui.field(activity, "Höhe (cm)", hoeheInput), Ui.weighted(activity, 6, 0));
        content.addView(dimsRow);

        gewichtInput = Ui.numberInput(activity, "Gewicht", true);
        anzahlInput = Ui.numberInput(activity, "Anzahl", false);
        anzahlInput.setText("1");
        LinearLayout weightRow = Ui.row(activity);
        weightRow.addView(Ui.field(activity, "Gewicht (kg)", gewichtInput), Ui.weighted(activity, 0, 6));
        weightRow.addView(Ui.field(activity, "Anzahl (1–10)", anzahlInput), Ui.weighted(activity, 6, 0));
        content.addView(weightRow, Ui.wideMargin(10, activity, 0));

        // --- Empfänger --------------------------------------------------------
        content.addView(Ui.sectionTitle(activity, "Empfänger"), Ui.wideMargin(18, activity, 0));
        recipientSalutation = spinner(SALUTATIONS);
        recipientName = Ui.textInput(activity, "Vor- und Nachname");
        recipientExtra = Ui.textInput(activity, "optional");
        recipientStreet = Ui.textInput(activity, "Straße und Hausnummer");
        recipientZip = Ui.textInput(activity, "PLZ");
        recipientZip.setInputType(InputType.TYPE_CLASS_TEXT
            | InputType.TYPE_TEXT_FLAG_CAP_CHARACTERS
            | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        recipientCity = Ui.textInput(activity, "Ort");
        recipientCountry = spinner(Ui.COUNTRIES);

        LinearLayout recipientRow1 = Ui.row(activity);
        recipientRow1.addView(Ui.field(activity, "Anrede *", recipientSalutation), Ui.weighted(activity, 0, 6));
        recipientRow1.addView(Ui.field(activity, "Name *", recipientName), Ui.weighted(activity, 6, 0));
        content.addView(recipientRow1);
        content.addView(Ui.field(activity, "Zusatz", recipientExtra), Ui.wideMargin(10, activity, 0));
        content.addView(Ui.field(activity, "Straße *", recipientStreet), Ui.wideMargin(10, activity, 0));
        LinearLayout recipientRow2 = Ui.row(activity);
        recipientRow2.addView(Ui.field(activity, "PLZ *", recipientZip), Ui.weighted(activity, 0, 6));
        recipientRow2.addView(Ui.field(activity, "Ort *", recipientCity), Ui.weighted(activity, 6, 0));
        content.addView(recipientRow2, Ui.wideMargin(10, activity, 0));
        content.addView(Ui.field(activity, "Land *", recipientCountry), Ui.wideMargin(10, activity, 0));

        // --- Absender ---------------------------------------------------------
        content.addView(Ui.sectionTitle(activity, "Absender"), Ui.wideMargin(18, activity, 0));
        senderSalutation = spinner(SALUTATIONS);
        senderName = Ui.textInput(activity, "Vor- und Nachname");
        senderExtra = Ui.textInput(activity, "optional");
        senderStreet = Ui.textInput(activity, "Straße und Hausnummer");
        senderZip = Ui.numberInput(activity, "PLZ", false);
        senderCity = Ui.textInput(activity, "Ort");
        senderCity.setImeOptions(EditorInfo.IME_ACTION_DONE);
        senderCountry = spinner(Ui.COUNTRIES);

        keepInViewOnFocus(laengeInput, breiteInput, hoeheInput, gewichtInput, anzahlInput,
            recipientName, recipientExtra, recipientStreet, recipientZip, recipientCity,
            senderName, senderExtra, senderStreet, senderZip, senderCity);

        LinearLayout senderRow1 = Ui.row(activity);
        senderRow1.addView(Ui.field(activity, "Anrede *", senderSalutation), Ui.weighted(activity, 0, 6));
        senderRow1.addView(Ui.field(activity, "Name *", senderName), Ui.weighted(activity, 6, 0));
        content.addView(senderRow1);
        content.addView(Ui.field(activity, "Zusatz", senderExtra), Ui.wideMargin(10, activity, 0));
        content.addView(Ui.field(activity, "Straße *", senderStreet), Ui.wideMargin(10, activity, 0));
        LinearLayout senderRow2 = Ui.row(activity);
        senderRow2.addView(Ui.field(activity, "PLZ *", senderZip), Ui.weighted(activity, 0, 6));
        senderRow2.addView(Ui.field(activity, "Ort *", senderCity), Ui.weighted(activity, 6, 0));
        content.addView(senderRow2, Ui.wideMargin(10, activity, 0));
        content.addView(Ui.field(activity, "Land *", senderCountry), Ui.wideMargin(10, activity, 0));

        TextView hint = Ui.text(activity,
            "Beim Weiter zur Kasse werden Maße, Absender und Empfänger an Klick-n-Schick übergeben. "
                + "Das Packstück wird angelegt und DPD vorausgewählt. Preis und Anmeldung stehen auf der Kasse-Seite; "
                + "bezahlt wird im letzten Schritt im Portal-Fenster.",
            12.5f, activity.getColor(R.color.muted));
        hint.setPadding(0, Ui.dp(activity, 14), 0, Ui.dp(activity, 10));
        content.addView(hint);

        TextView submit = Ui.button(activity, "Weiter zur Kasse", true);
        submit.setOnClickListener(v -> submit());
        content.addView(submit, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        content.addView(Ui.spacer(activity, 24));

        loadSender();
    }

    View getView() {
        return root;
    }

    private void keepInViewOnFocus(EditText... inputs) {
        for (EditText input : inputs) {
            input.setOnFocusChangeListener((v, hasFocus) -> {
                if (!hasFocus) return;
                root.postDelayed(() -> {
                    if (!v.isFocused()) return;
                    int[] inputLoc = new int[2];
                    int[] rootLoc = new int[2];
                    v.getLocationInWindow(inputLoc);
                    root.getLocationInWindow(rootLoc);
                    int top = inputLoc[1] - rootLoc[1];
                    int bottom = top + v.getHeight();
                    int breathing = Ui.dp(activity, 110);
                    if (bottom + breathing > root.getHeight()) {
                        root.smoothScrollBy(0, bottom + breathing - root.getHeight());
                    } else if (top - breathing < 0) {
                        root.smoothScrollBy(0, top - breathing);
                    }
                }, 280);
            });
        }
    }

    private Spinner spinner(String[] values) {
        Spinner spinner = new Spinner(activity);
        ArrayAdapter<String> adapter = new ArrayAdapter<String>(activity, android.R.layout.simple_spinner_item, values) {
            @Override
            public View getView(int position, View convertView, ViewGroup parent) {
                TextView view = (TextView) super.getView(position, convertView, parent);
                view.setTextSize(15);
                view.setTextColor(activity.getColor(R.color.text));
                view.setGravity(Gravity.CENTER_VERTICAL);
                view.setMinHeight(Ui.dp(activity, 48));
                return view;
            }

            @Override
            public View getDropDownView(int position, View convertView, ViewGroup parent) {
                TextView view = (TextView) super.getDropDownView(position, convertView, parent);
                view.setTextSize(16);
                view.setTextColor(activity.getColor(R.color.text));
                view.setGravity(Gravity.CENTER_VERTICAL);
                view.setMinHeight(Ui.dp(activity, 48));
                view.setPadding(Ui.dp(activity, 14), Ui.dp(activity, 12), Ui.dp(activity, 14), Ui.dp(activity, 12));
                return view;
            }
        };
        adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
        spinner.setAdapter(adapter);
        spinner.setMinimumHeight(Ui.dp(activity, 48));
        return spinner;
    }

    void prefillFromOrder(JSONObject order) {
        if (order == null) return;
        String buyer = order.optString("buyer", "");
        String salutation = "Herr";
        String name = buyer;
        String lower = buyer.toLowerCase(Locale.ROOT);
        if (lower.startsWith("frau ")) {
            salutation = "Frau";
            name = buyer.substring(5).trim();
        } else if (lower.startsWith("herr ")) {
            name = buyer.substring(5).trim();
        }
        selectSpinner(recipientSalutation, salutation);
        recipientName.setText(name);
        recipientExtra.setText("");
        recipientStreet.setText(order.optString("street", ""));
        recipientZip.setText(order.optString("zip", ""));
        recipientCity.setText(order.optString("city", ""));
        selectSpinner(recipientCountry, Ui.countryName(order.optString("country", "DE")));

        String item = order.optString("item", "");
        if (item.isEmpty()) {
            JSONArray lineItems = order.optJSONArray("lineItems");
            if (lineItems != null && lineItems.length() > 0) {
                JSONObject first = lineItems.optJSONObject(0);
                if (first != null) item = first.optString("title", "");
            }
        }
        if (!item.isEmpty()) {
            banner.setText("Aus eBay-Verkauf: " + item);
            banner.setVisibility(View.VISIBLE);
        }
        root.post(() -> root.smoothScrollTo(0, 0));
    }

    void setDimensions(double laenge, double breite, double hoehe, double gewicht) {
        if (laenge > 0) laengeInput.setText(formatNumber(laenge));
        if (breite > 0) breiteInput.setText(formatNumber(breite));
        if (hoehe > 0) hoeheInput.setText(formatNumber(hoehe));
        if (gewicht > 0) gewichtInput.setText(formatNumber(gewicht));
    }

    private void submit() {
        double laenge = parseDouble(laengeInput.getText().toString());
        double breite = parseDouble(breiteInput.getText().toString());
        double hoehe = parseDouble(hoeheInput.getText().toString());
        double gewicht = parseDouble(gewichtInput.getText().toString());
        if (laenge <= 0 || breite <= 0 || hoehe <= 0 || gewicht <= 0) {
            activity.toast("Bitte Länge, Breite, Höhe und Gewicht eintragen.");
            return;
        }
        int anzahl = 1;
        try {
            String raw = anzahlInput.getText().toString().trim();
            if (!raw.isEmpty()) anzahl = Integer.parseInt(raw);
        } catch (Exception ignored) {
        }
        anzahl = Math.min(10, Math.max(1, anzahl));

        String name = value(recipientName);
        String street = value(recipientStreet);
        String zip = value(recipientZip);
        String city = value(recipientCity);
        if (name.isEmpty() || street.isEmpty() || zip.isEmpty() || city.isEmpty()) {
            activity.toast("Bitte Empfänger vollständig eintragen (Name, Straße, PLZ, Ort).");
            return;
        }
        String senderNameValue = value(senderName);
        String senderStreetValue = value(senderStreet);
        String senderZipValue = value(senderZip);
        String senderCityValue = value(senderCity);
        if (senderNameValue.isEmpty() || senderStreetValue.isEmpty() || senderZipValue.isEmpty() || senderCityValue.isEmpty()) {
            activity.toast("Bitte Absender vollständig eintragen (Name, Straße, PLZ, Ort).");
            return;
        }

        try {
            JSONObject sender = partyJson(senderSalutation, senderNameValue, value(senderExtra),
                senderStreetValue, senderZipValue, senderCityValue, senderCountry);
            JSONObject recipient = partyJson(recipientSalutation, name, value(recipientExtra),
                street, zip, city, recipientCountry);
            JSONObject pkg = new JSONObject();
            pkg.put("laenge", laenge);
            pkg.put("breite", breite);
            pkg.put("hoehe", hoehe);
            pkg.put("gewicht", gewicht);
            pkg.put("anzahl", anzahl);

            JSONObject payload = new JSONObject();
            payload.put("sender", sender);
            payload.put("recipient", recipient);
            payload.put("pkg", pkg);

            saveSender(sender);
            activity.startLabelOrder(payload);
        } catch (Exception error) {
            activity.toast("Eingaben konnten nicht verarbeitet werden.");
        }
    }

    private JSONObject partyJson(Spinner salutation, String name, String extra, String street,
                                 String zip, String city, Spinner country) throws Exception {
        JSONObject party = new JSONObject();
        party.put("salutation", selected(salutation));
        party.put("name", name);
        party.put("extra", extra);
        party.put("street", street);
        party.put("zip", zip);
        party.put("city", city);
        party.put("country", selected(country));
        return party;
    }

    private void loadSender() {
        SharedPreferences prefs = activity.getSharedPreferences(NativeBridge.PREFS, android.content.Context.MODE_PRIVATE);
        String raw = prefs.getString(KEY_SENDER, "");
        if (raw == null || raw.isEmpty()) return;
        try {
            JSONObject sender = new JSONObject(raw);
            selectSpinner(senderSalutation, sender.optString("salutation", "Herr"));
            senderName.setText(sender.optString("name", ""));
            senderExtra.setText(sender.optString("extra", ""));
            senderStreet.setText(sender.optString("street", ""));
            senderZip.setText(sender.optString("zip", ""));
            senderCity.setText(sender.optString("city", ""));
            selectSpinner(senderCountry, sender.optString("country", "Deutschland"));
        } catch (Exception ignored) {
        }
    }

    private void saveSender(JSONObject sender) {
        activity.getSharedPreferences(NativeBridge.PREFS, android.content.Context.MODE_PRIVATE)
            .edit().putString(KEY_SENDER, sender.toString()).apply();
    }

    private void selectSpinner(Spinner spinner, String value) {
        if (spinner == null || spinner.getAdapter() == null) return;
        String wanted = value == null ? "" : value.trim();
        for (int i = 0; i < spinner.getAdapter().getCount(); i++) {
            Object item = spinner.getAdapter().getItem(i);
            if (item != null && item.toString().equalsIgnoreCase(wanted)) {
                spinner.setSelection(i);
                return;
            }
        }
    }

    private String selected(Spinner spinner) {
        Object item = spinner == null ? null : spinner.getSelectedItem();
        return item == null ? "" : item.toString();
    }

    private static String value(EditText input) {
        return input.getText() == null ? "" : input.getText().toString().trim();
    }

    private static double parseDouble(String raw) {
        if (raw == null) return 0;
        try {
            return Double.parseDouble(raw.trim().replace(',', '.'));
        } catch (Exception error) {
            return 0;
        }
    }

    private static String formatNumber(double value) {
        if (Math.abs(value - Math.rint(value)) < 0.0001) return String.valueOf((long) Math.rint(value));
        return String.valueOf(value).replace('.', ',');
    }
}
