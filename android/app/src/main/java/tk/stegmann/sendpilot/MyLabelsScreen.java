package tk.stegmann.sendpilot;

import android.app.AlertDialog;
import android.graphics.Typeface;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Screen 3: Meine Paketscheine.
 * Liest die Paketscheinliste aus dem Portal (Engine-Aktion labels.list) und
 * zeigt sie nativ: Empfänger, Sendungsnummer, Artikel, Status und Aktionen
 * (PDF, Öffnen, an eBay melden, als verschickt markieren).
 */
final class MyLabelsScreen {
    private final MainActivity activity;
    private final ScrollView root;
    private final LinearLayout content;

    private boolean loaded = false;
    private boolean loading = false;
    private long lastLoadedAt = 0;
    private JSONArray parcels = new JSONArray();

    MyLabelsScreen(MainActivity activity) {
        this.activity = activity;
        root = new ScrollView(activity);
        root.setFillViewport(true);
        root.setBackgroundColor(activity.getColor(R.color.bg));
        content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        int pad = Ui.dp(activity, 16);
        content.setPadding(pad, pad, pad, pad);
        root.addView(content, new ScrollView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
    }

    View getView() {
        return root;
    }

    void invalidate() {
        loaded = false;
    }

    void onShown() {
        if (!loading && (!loaded || System.currentTimeMillis() - lastLoadedAt > 30000)) refresh();
    }

    void refresh() {
        if (loading) return;
        loading = true;
        showLoading();
        activity.engineCall("labels.list", new JSONObject(), result -> {
            loading = false;
            loaded = true;
            lastLoadedAt = System.currentTimeMillis();
            render(result);
        });
    }

    private void showLoading() {
        content.removeAllViews();
        ProgressBar progress = new ProgressBar(activity);
        FrameLayout wrapper = new FrameLayout(activity);
        wrapper.addView(progress, new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));
        content.addView(wrapper, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView label = Ui.text(activity, "Paketscheine werden vom Portal geladen …", 13.5f, activity.getColor(R.color.muted));
        label.setGravity(Gravity.CENTER_HORIZONTAL);
        label.setPadding(0, Ui.dp(activity, 10), 0, 0);
        content.addView(label);
    }

    private void render(JSONObject result) {
        content.removeAllViews();
        parcels = new JSONArray();

        if (result.optBoolean("needsLogin", false)) {
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Klick-n-Schick-Login", 15, activity.getColor(R.color.text)));
            TextView message = Ui.text(activity,
                "Für „Meine Paketscheine“ musst du bei Klick-n-Schick angemeldet sein. "
                    + "Die Anmeldung läuft im Portal-Fenster; danach erscheinen deine Paketscheine hier.",
                13.5f, activity.getColor(R.color.muted));
            message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
            card.addView(message);
            TextView login = Ui.button(activity, "Bei Klick-n-Schick anmelden", true);
            login.setOnClickListener(v -> activity.openPortalLogin());
            card.addView(login, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            content.addView(card);
            return;
        }

        if (!result.optBoolean("ok", false)) {
            String error = result.optString("error", "Paketscheine konnten nicht geladen werden.");
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Portal nicht erreichbar", 15, activity.getColor(R.color.text)));
            TextView message = Ui.text(activity, error, 13.5f, activity.getColor(R.color.muted));
            message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
            card.addView(message);
            TextView retry = Ui.button(activity, "Erneut versuchen", true);
            retry.setOnClickListener(v -> refresh());
            card.addView(retry, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            content.addView(card);
            return;
        }

        JSONArray list = result.optJSONArray("parcels");
        if (list != null) parcels = list;
        int count = parcels.length();
        if (count == 0) {
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Keine Paketscheine", 15, activity.getColor(R.color.text)));
            TextView message = Ui.text(activity,
                "Im Portal wurden keine Paketscheine gefunden. Lege zuerst einen Paketschein an.",
                13.5f, activity.getColor(R.color.muted));
            message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
            card.addView(message);
            TextView retry = Ui.button(activity, "Aktualisieren", false);
            retry.setOnClickListener(v -> refresh());
            card.addView(retry, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            content.addView(card);
            return;
        }

        int open = 0;
        int reported = 0;
        int shipped = 0;
        for (int i = 0; i < count; i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel == null) continue;
            String status = parcel.optString("status", "open");
            if ("reported".equals(status)) reported++;
            else if ("shipped".equals(status)) shipped++;
            else open++;
        }

        TextView summary = Ui.text(activity,
            count + (count == 1 ? " Paketschein" : " Paketscheine") + " · "
                + open + " offen · " + reported + " gemeldet · " + shipped + " verschickt",
            12.5f, activity.getColor(R.color.muted));
        summary.setPadding(0, 0, 0, Ui.dp(activity, 8));
        content.addView(summary);

        String syncError = result.optString("syncError", "");
        if (!syncError.isEmpty()) {
            TextView hint = Ui.text(activity, "eBay-Artikel: " + syncError, 11.5f, activity.getColor(R.color.muted));
            hint.setPadding(0, 0, 0, Ui.dp(activity, 8));
            content.addView(hint);
        }

        HorizontalScrollView batchScroll = new HorizontalScrollView(activity);
        batchScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout batchRow = Ui.row(activity);
        batchRow.addView(actionChip("Alle neuen herunterladen", () -> batchDownload("a4_centered")));
        batchRow.addView(actionChip("Alle neuen A6", () -> batchDownload("a6_label")));
        if (open > 0) {
            batchRow.addView(actionChip("Alle offenen verschickt", this::batchShipped));
        }
        batchScroll.addView(batchRow);
        content.addView(batchScroll, Ui.wideMargin(0, activity, 4));

        for (int i = 0; i < count; i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel == null) continue;
            content.addView(buildParcelCard(parcel), Ui.wideMargin(0, activity, 12));
        }
    }

    private LinearLayout buildParcelCard(JSONObject parcel) {
        LinearLayout card = Ui.card(activity);
        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);
        String status = parcel.optString("status", "open");

        LinearLayout top = Ui.row(activity);
        String article = parcel.optString("article", "");
        TextView title = Ui.bold(activity, article.isEmpty() ? "Kein eBay-Artikel zugeordnet" : article, 14.5f,
            article.isEmpty() ? muted : text);
        top.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        TextView badge = statusBadge(status);
        LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        badgeParams.leftMargin = Ui.dp(activity, 8);
        top.addView(badge, badgeParams);
        card.addView(top);

        TextView recipient = Ui.text(activity, parcel.optString("recipient", "–"), 13.5f, text);
        recipient.setPadding(0, Ui.dp(activity, 6), 0, 0);
        card.addView(recipient);

        String details = join(" · ", parcel.optString("date", ""), weightLabel(parcel.optString("weight", "")),
            parcel.optString("carrier", ""));
        if (!details.isEmpty()) {
            TextView detailView = Ui.text(activity, details, 12.5f, muted);
            card.addView(detailView);
        }

        TextView trackingView = Ui.bold(activity, parcel.optString("trackingNumber", ""), 13f, text);
        trackingView.setPadding(0, Ui.dp(activity, 4), 0, Ui.dp(activity, 10));
        trackingView.setTextIsSelectable(true);
        card.addView(trackingView);

        HorizontalScrollView scroll = new HorizontalScrollView(activity);
        scroll.setHorizontalScrollBarEnabled(false);
        LinearLayout row = Ui.row(activity);
        row.addView(actionChip("A4", () -> downloadPdf(parcel, "a4_centered", false)));
        row.addView(actionChip("A6", () -> downloadPdf(parcel, "a6_label", false)));
        row.addView(actionChip("Original", () -> downloadPdf(parcel, "original", false)));
        row.addView(actionChip("Öffnen", () -> downloadPdf(parcel, "a4_centered", true)));
        if ("open".equals(status)) {
            row.addView(actionChip("Melden", () -> startReport(parcel)));
            row.addView(actionChip("Als verschickt", () -> setShipped(parcel, true)));
        } else if ("shipped".equals(status)) {
            row.addView(actionChip("Verschickt aufheben", () -> setShipped(parcel, false)));
        }
        scroll.addView(row);
        card.addView(scroll);
        return card;
    }

    private TextView actionChip(String label, Runnable action) {
        TextView chip = Ui.chip(activity, label);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        params.rightMargin = Ui.dp(activity, 8);
        chip.setLayoutParams(params);
        chip.setOnClickListener(v -> action.run());
        return chip;
    }

    private TextView statusBadge(String status) {
        String label;
        int background;
        int foreground;
        if ("reported".equals(status)) {
            label = "✓ Gemeldet";
            background = 0xFFDCFCE7;
            foreground = 0xFF166534;
        } else if ("shipped".equals(status)) {
            label = "✓ Verschickt";
            background = 0xFFDBEAFE;
            foreground = 0xFF1E40AF;
        } else {
            label = "Offen";
            background = 0xFFFEF3C7;
            foreground = 0xFF92400E;
        }
        TextView badge = Ui.text(activity, label, 11.5f, foreground);
        badge.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        badge.setPadding(Ui.dp(activity, 8), Ui.dp(activity, 4), Ui.dp(activity, 8), Ui.dp(activity, 4));
        badge.setBackground(Ui.rounded(activity, background, 8, null, 0));
        return badge;
    }

    private void downloadPdf(JSONObject parcel, String mode, boolean openAfter) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("dataid", parcel.optString("dataid", ""));
            payload.put("href", parcel.optString("href", ""));
            payload.put("mode", mode);
            payload.put("openAfter", openAfter);
        } catch (Exception ignored) {
        }
        activity.engineCall("labels.pdf", payload, result -> {
            if (!result.optBoolean("ok", false)) {
                activity.toast(result.optString("error", "PDF konnte nicht erstellt werden."));
            }
        });
    }

    private void batchDownload(String mode) {
        JSONArray items = new JSONArray();
        for (int i = 0; i < parcels.length(); i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel == null || !"open".equals(parcel.optString("status", "open"))) continue;
            try {
                JSONObject item = new JSONObject();
                item.put("dataid", parcel.optString("dataid", ""));
                item.put("href", parcel.optString("href", ""));
                items.put(item);
            } catch (Exception ignored) {
            }
        }
        if (items.length() == 0) {
            activity.toast("Keine offenen Paketscheine vorhanden.");
            return;
        }
        JSONObject payload = new JSONObject();
        try {
            payload.put("items", items);
            payload.put("mode", mode);
        } catch (Exception ignored) {
        }
        activity.toast(items.length() + " Paketscheine werden vorbereitet …");
        activity.engineCall("labels.pdfAll", payload, result -> {
            if (!result.optBoolean("ok", false)) {
                activity.toast(result.optString("error", "Sammel-PDF konnte nicht erstellt werden."));
            }
        });
    }

    private void batchShipped() {
        JSONArray trackings = new JSONArray();
        for (int i = 0; i < parcels.length(); i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel != null && "open".equals(parcel.optString("status", "open"))) {
                trackings.put(parcel.optString("trackingNumber", ""));
            }
        }
        if (trackings.length() == 0) {
            activity.toast("Keine offenen Paketscheine vorhanden.");
            return;
        }
        JSONObject payload = new JSONObject();
        try {
            payload.put("trackings", trackings);
            payload.put("shipped", true);
        } catch (Exception ignored) {
        }
        activity.engineCall("labels.setShipped", payload, result -> {
            if (result.optBoolean("ok", false)) {
                activity.toast("Offene Paketscheine als verschickt markiert.");
                refresh();
            } else {
                activity.toast(result.optString("error", "Markieren fehlgeschlagen."));
            }
        });
    }

    private void setShipped(JSONObject parcel, boolean shipped) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("trackings", new JSONArray().put(parcel.optString("trackingNumber", "")));
            payload.put("shipped", shipped);
        } catch (Exception ignored) {
        }
        activity.engineCall("labels.setShipped", payload, result -> {
            if (result.optBoolean("ok", false)) {
                activity.toast(shipped ? "Als verschickt markiert." : "Markierung aufgehoben.");
                refresh();
            } else {
                activity.toast(result.optString("error", "Markieren fehlgeschlagen."));
            }
        });
    }

    private void startReport(JSONObject parcel) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("recipient", parcel.optString("recipient", ""));
        } catch (Exception ignored) {
        }
        activity.toast("Passende eBay-Bestellung wird gesucht …");
        activity.engineCall("labels.candidates", payload, result -> {
            JSONArray candidates = result.optJSONArray("candidates");
            int count = candidates == null ? 0 : candidates.length();
            if (!result.optBoolean("ok", true) || count == 0) {
                new AlertDialog.Builder(activity)
                    .setTitle("An eBay melden")
                    .setMessage("Keine passende eBay-Bestellung zu „" + parcel.optString("recipient", "")
                        + "“ gefunden. Prüfe den Empfängernamen oder verbinde eBay in den Einstellungen.")
                    .setPositiveButton("OK", null)
                    .show();
                return;
            }
            String[] labels = new String[count];
            final int[] selected = {0};
            for (int i = 0; i < count; i++) {
                JSONObject candidate = candidates.optJSONObject(i);
                if (candidate == null) {
                    labels[i] = "–";
                    continue;
                }
                labels[i] = candidate.optString("item", "Ohne Titel") + "\n"
                    + candidate.optString("buyer", "") + " · "
                    + EbayImportScreen.formatDate(candidate.optString("createdDate", "")) + " · "
                    + candidate.optString("orderId", "");
            }
            String carrier = parcel.optString("carrier", "");
            String carrierText = carrier.isEmpty() ? "DPD (Standard)" : carrier;
            new AlertDialog.Builder(activity)
                .setTitle("An eBay melden")
                .setMessage("Sendungsnummer " + parcel.optString("trackingNumber", "")
                    + " · Versanddienst " + carrierText)
                .setSingleChoiceItems(labels, 0, (dialog, which) -> selected[0] = which)
                .setNegativeButton("Abbrechen", null)
                .setPositiveButton("Melden", (dialog, which) -> {
                    JSONObject candidate = candidates.optJSONObject(selected[0]);
                    if (candidate != null) sendReport(parcel, candidate);
                })
                .show();
        });
    }

    private void sendReport(JSONObject parcel, JSONObject candidate) {
        String detectedCarrier = parcel.optString("carrier", "");
        final String carrier = detectedCarrier.isEmpty() ? "DPD" : detectedCarrier;
        JSONObject payload = new JSONObject();
        try {
            payload.put("orderId", candidate.optString("orderId", ""));
            payload.put("trackingNumber", parcel.optString("trackingNumber", ""));
            payload.put("shippingCarrierCode", carrier);
            payload.put("pdfDataId", parcel.optString("dataid", ""));
            String item = parcel.optString("article", "");
            if (item.isEmpty()) item = candidate.optString("item", "");
            payload.put("item", item);
        } catch (Exception ignored) {
        }
        activity.toast("Sendung wird an eBay gemeldet …");
        activity.engineCall("labels.report", payload, result -> {
            if (result.optBoolean("ok", false)) {
                activity.toast("✓ An eBay gemeldet (" + carrier + ").");
                refresh();
            } else {
                activity.toast(result.optString("error", "Melden fehlgeschlagen."));
            }
        });
    }

    private static String weightLabel(String weight) {
        String value = weight == null ? "" : weight.trim();
        if (value.isEmpty()) return "";
        String lower = value.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("kg") || lower.contains("g")) return value;
        return value + " kg";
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
}
