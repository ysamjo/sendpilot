package tk.stegmann.sendpilot;

import android.app.AlertDialog;
import android.graphics.Typeface;
import android.view.ViewGroup;
import android.widget.LinearLayout;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Paketschein-Anzeige und -Aktionen (PDF, Melden, Verschickt) als Bausteine
 * für die gemeinsame Verkaufsliste.
 */
final class LabelCard {
    private LabelCard() {
    }

    /** Paketschein-Block innerhalb einer Verkaufszeile. */
    static LinearLayout detail(MainActivity activity, JSONObject parcel, Runnable onChanged) {
        return detail(activity, parcel, "", onChanged);
    }

    /** Paketschein-Block innerhalb einer Verkaufszeile mit optionalem Ersatz-Titel für das PDF. */
    static LinearLayout detail(MainActivity activity, JSONObject parcel, String fallbackTitle, Runnable onChanged) {
        LinearLayout box = Ui.column(activity);
        addContent(activity, box, parcel, fallbackTitle, onChanged, false);
        return box;
    }

    /** Eigene Karte für einen Paketschein ohne eBay-Verkauf. */
    static LinearLayout card(MainActivity activity, JSONObject parcel, Runnable onChanged) {
        LinearLayout card = Ui.card(activity);
        addContent(activity, card, parcel, "", onChanged, true);
        return card;
    }

    private static void addContent(MainActivity activity, LinearLayout container, JSONObject parcel,
                                   String fallbackTitle, Runnable onChanged, boolean fullCard) {
        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);
        String status = parcel.optString("status", "open");

        if (fullCard) {
            LinearLayout top = Ui.row(activity);
            String article = parcel.optString("article", "");
            TextView title = Ui.bold(activity, article.isEmpty() ? "Kein eBay-Artikel zugeordnet" : article, 14.5f,
                article.isEmpty() ? muted : text);
            top.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
            TextView badge = statusBadge(activity, status);
            LinearLayout.LayoutParams badgeParams = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            badgeParams.leftMargin = Ui.dp(activity, 8);
            top.addView(badge, badgeParams);
            container.addView(top);

            TextView recipient = Ui.text(activity, parcel.optString("recipient", "–"), 13.5f, text);
            recipient.setPadding(0, Ui.dp(activity, 6), 0, 0);
            container.addView(recipient);
        } else {
            TextView caption = Ui.text(activity, "Paketschein", 12, muted);
            caption.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
            caption.setPadding(0, Ui.dp(activity, 8), 0, Ui.dp(activity, 2));
            container.addView(caption);
            container.addView(statusBadge(activity, status));
        }

        String details = join(" · ", parcel.optString("date", ""), weightLabel(parcel.optString("weight", "")),
            parcel.optString("carrier", ""));
        if (!details.isEmpty()) {
            TextView detailView = Ui.text(activity, details, 12.5f, muted);
            detailView.setPadding(0, Ui.dp(activity, 4), 0, 0);
            container.addView(detailView);
        }

        TextView trackingView = Ui.bold(activity, parcel.optString("trackingNumber", ""), 13f, text);
        trackingView.setPadding(0, Ui.dp(activity, 4), 0, Ui.dp(activity, 10));
        trackingView.setTextIsSelectable(true);
        container.addView(trackingView);

        Ui.FlowLayout row = Ui.flow(activity);
        row.addView(actionChip(activity, "A4", () -> downloadPdf(activity, parcel, "a4_centered", false, fallbackTitle)));
        row.addView(actionChip(activity, "A6", () -> downloadPdf(activity, parcel, "a6_label", false, fallbackTitle)));
        row.addView(actionChip(activity, "Original", () -> downloadPdf(activity, parcel, "original", false, fallbackTitle)));
        row.addView(actionChip(activity, "Öffnen", () -> downloadPdf(activity, parcel, "a4_centered", true, fallbackTitle)));
        if ("open".equals(status)) {
            row.addView(actionChip(activity, "Melden", () -> startReport(activity, parcel, onChanged)));
            row.addView(actionChip(activity, "Als verschickt", () -> setShipped(activity, parcel, true, onChanged)));
        } else if ("shipped".equals(status)) {
            row.addView(actionChip(activity, "Verschickt aufheben", () -> setShipped(activity, parcel, false, onChanged)));
        }
        container.addView(row);
    }

    private static TextView actionChip(MainActivity activity, String label, Runnable action) {
        TextView chip = Ui.chip(activity, label);
        chip.setOnClickListener(v -> action.run());
        return chip;
    }

    private static TextView statusBadge(MainActivity activity, String status) {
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

    static boolean hasOpen(JSONArray parcels) {
        for (int i = 0; i < parcels.length(); i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel != null && "open".equals(parcel.optString("status", "open"))) return true;
        }
        return false;
    }

    static void batchDownload(MainActivity activity, JSONArray parcels, String mode) {
        JSONArray items = new JSONArray();
        for (int i = 0; i < parcels.length(); i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel == null || !"open".equals(parcel.optString("status", "open"))) continue;
            try {
                JSONObject item = new JSONObject();
                item.put("dataid", parcel.optString("dataid", ""));
                item.put("href", parcel.optString("href", ""));
                String title = parcel.optString("pdfTitle", "").trim();
                if (title.isEmpty()) title = parcel.optString("article", "").trim();
                if (!title.isEmpty()) item.put("title", title);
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

    static void batchShipped(MainActivity activity, JSONArray parcels, Runnable onChanged) {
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
                if (onChanged != null) onChanged.run();
            } else {
                activity.toast(result.optString("error", "Markieren fehlgeschlagen."));
            }
        });
    }

    private static void downloadPdf(MainActivity activity, JSONObject parcel, String mode, boolean openAfter,
                                    String fallbackTitle) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("dataid", parcel.optString("dataid", ""));
            payload.put("href", parcel.optString("href", ""));
            payload.put("mode", mode);
            payload.put("openAfter", openAfter);
            String title = parcel.optString("pdfTitle", "").trim();
            if (title.isEmpty()) title = parcel.optString("article", "").trim();
            if (title.isEmpty() && fallbackTitle != null) title = fallbackTitle.trim();
            if (!title.isEmpty()) payload.put("title", title);
        } catch (Exception ignored) {
        }
        activity.engineCall("labels.pdf", payload, result -> {
            if (!result.optBoolean("ok", false)) {
                activity.toast(result.optString("error", "PDF konnte nicht erstellt werden."));
            }
        });
    }

    private static void setShipped(MainActivity activity, JSONObject parcel, boolean shipped, Runnable onChanged) {
        JSONObject payload = new JSONObject();
        try {
            payload.put("trackings", new JSONArray().put(parcel.optString("trackingNumber", "")));
            payload.put("shipped", shipped);
        } catch (Exception ignored) {
        }
        activity.engineCall("labels.setShipped", payload, result -> {
            if (result.optBoolean("ok", false)) {
                activity.toast(shipped ? "Als verschickt markiert." : "Markierung aufgehoben.");
                if (onChanged != null) onChanged.run();
            } else {
                activity.toast(result.optString("error", "Markieren fehlgeschlagen."));
            }
        });
    }

    private static void startReport(MainActivity activity, JSONObject parcel, Runnable onChanged) {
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
                    if (candidate != null) sendReport(activity, parcel, candidate, onChanged);
                })
                .show();
        });
    }

    private static void sendReport(MainActivity activity, JSONObject parcel, JSONObject candidate, Runnable onChanged) {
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
                if (onChanged != null) onChanged.run();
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
