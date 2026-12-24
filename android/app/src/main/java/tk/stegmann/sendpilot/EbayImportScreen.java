package tk.stegmann.sendpilot;

import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Screen 1: eBay-Import.
 * Zeigt offene eBay-Verkäufe (Sell Fulfillment API über die Engine) als native
 * Karten mit Adresse und Aktionen. Kein Portal-WebView sichtbar.
 */
final class EbayImportScreen {
    private final MainActivity activity;
    private final ScrollView root;
    private final LinearLayout content;

    private boolean loaded = false;
    private boolean loading = false;
    private long lastLoadedAt = 0;

    EbayImportScreen(MainActivity activity) {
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
        if (!loading && (!loaded || System.currentTimeMillis() - lastLoadedAt > 60000)) refresh();
    }

    void refresh() {
        if (loading) return;
        loading = true;
        showLoading();
        JSONObject options = new JSONObject();
        try {
            options.put("days", 30);
            options.put("limit", 50);
        } catch (Exception ignored) {
        }
        activity.engineCall("ebay.openOrders", options, result -> {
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
            ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT,
            android.view.Gravity.CENTER_HORIZONTAL));
        content.addView(wrapper, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        TextView label = Ui.text(activity, "Verkäufe werden von eBay geladen …", 13.5f, activity.getColor(R.color.muted));
        label.setGravity(android.view.Gravity.CENTER_HORIZONTAL);
        label.setPadding(0, Ui.dp(activity, 10), 0, 0);
        content.addView(label);
    }

    private void render(JSONObject result) {
        content.removeAllViews();
        if (!result.optBoolean("ok", false)) {
            String error = result.optString("error", "Verkäufe konnten nicht geladen werden.");
            boolean needsSetup = result.optBoolean("notConfigured", false)
                || result.optBoolean("needsReauth", false)
                || error.contains("nicht eingerichtet")
                || error.contains("Autorisierung")
                || error.contains("Schreibrechte");

            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "eBay-API", 15, activity.getColor(R.color.text)));
            TextView message = Ui.text(activity, error, 13.5f, activity.getColor(R.color.muted));
            message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
            card.addView(message);

            if (needsSetup) {
                LinearLayout buttons = Ui.row(activity);
                TextView connect = Ui.button(activity, "Mit eBay verbinden", true);
                connect.setOnClickListener(v -> activity.connectEbay());
                buttons.addView(connect, Ui.weighted(activity, 0, 4));
                TextView setup = Ui.button(activity, "Zugang einrichten", false);
                setup.setOnClickListener(v -> activity.showEbaySettingsDialog());
                buttons.addView(setup, Ui.weighted(activity, 4, 0));
                card.addView(buttons);
            } else {
                TextView retry = Ui.button(activity, "Erneut versuchen", true);
                retry.setOnClickListener(v -> refresh());
                card.addView(retry, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            }
            content.addView(card);
            return;
        }

        JSONArray orders = result.optJSONArray("orders");
        int count = orders == null ? 0 : orders.length();
        if (count == 0) {
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Keine offenen Verkäufe", 15, activity.getColor(R.color.text)));
            TextView message = Ui.text(activity,
                "In den letzten 30 Tagen wurde kein unversandter Verkauf gefunden. "
                    + "Sobald ein Verkauf bei eBay als unversandt gilt, erscheint er hier.",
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

        TextView summary = Ui.text(activity,
            count + (count == 1 ? " offener Verkauf" : " offene Verkäufe") + " · Stand " + formatDate(java.time.Instant.now().toString()),
            12.5f, activity.getColor(R.color.muted));
        summary.setPadding(0, 0, 0, Ui.dp(activity, 10));
        content.addView(summary);

        for (int i = 0; i < count; i++) {
            JSONObject order = orders.optJSONObject(i);
            if (order == null) continue;
            content.addView(buildOrderCard(order), Ui.wideMargin(0, activity, 12));
        }
    }

    private LinearLayout buildOrderCard(JSONObject order) {
        LinearLayout card = Ui.card(activity);
        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);

        String item = order.optString("item", "");
        if (item.isEmpty()) item = lineItemsTitle(order);
        if (item.isEmpty()) item = "Ohne Artikeltitel";
        card.addView(Ui.bold(activity, item, 15, text));

        String buyer = order.optString("buyer", "");
        TextView buyerView = Ui.text(activity, buyer.isEmpty() ? "Unbekannter Käufer" : buyer, 13.5f, text);
        buyerView.setPadding(0, Ui.dp(activity, 4), 0, 0);
        card.addView(buyerView);

        TextView addressView = Ui.text(activity, addressBlock(order), 12.5f, muted);
        addressView.setPadding(0, Ui.dp(activity, 2), 0, 0);
        card.addView(addressView);

        String meta = joinMeta(order.optString("total", ""), formatDate(order.optString("createdDate", "")));
        if (!meta.isEmpty()) {
            TextView metaView = Ui.text(activity, meta, 12.5f, muted);
            metaView.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 10));
            card.addView(metaView);
        }

        LinearLayout buttons = Ui.row(activity);
        TextView create = Ui.button(activity, "Paketschein erstellen", true);
        create.setOnClickListener(v -> activity.createLabelFromOrder(order));
        buttons.addView(create, Ui.weighted(activity, 0, 4));
        TextView copy = Ui.button(activity, "Adresse kopieren", false);
        copy.setOnClickListener(v -> activity.copyToClipboard(addressBlock(order)));
        buttons.addView(copy, Ui.weighted(activity, 4, 0));
        card.addView(buttons);
        return card;
    }

    private static String lineItemsTitle(JSONObject order) {
        JSONArray lineItems = order.optJSONArray("lineItems");
        if (lineItems == null) return "";
        StringBuilder builder = new StringBuilder();
        for (int i = 0; i < lineItems.length(); i++) {
            JSONObject item = lineItems.optJSONObject(i);
            String title = item == null ? "" : item.optString("title", "");
            if (title.isEmpty()) continue;
            if (builder.length() > 0) builder.append(", ");
            builder.append(title);
        }
        return builder.toString();
    }

    private static String addressBlock(JSONObject order) {
        StringBuilder builder = new StringBuilder();
        String buyer = order.optString("buyer", "");
        if (!buyer.isEmpty()) builder.append(buyer).append('\n');
        String street = order.optString("street", "");
        if (!street.isEmpty()) builder.append(street).append('\n');
        String zip = order.optString("zip", "");
        String city = order.optString("city", "");
        if (!zip.isEmpty() || !city.isEmpty()) builder.append(zip).append(' ').append(city).append('\n');
        builder.append(Ui.countryName(order.optString("country", "DE")));
        return builder.toString().trim();
    }

    private static String joinMeta(String total, String date) {
        if (total == null) total = "";
        if (date == null) date = "";
        if (!total.isEmpty() && !date.isEmpty()) return total + " · " + date;
        return total.isEmpty() ? date : total;
    }

    static String formatDate(String value) {
        if (value == null) return "";
        String trimmed = value.trim();
        if (trimmed.length() >= 10 && trimmed.charAt(4) == '-' && trimmed.charAt(7) == '-') {
            return trimmed.substring(8, 10) + "." + trimmed.substring(5, 7) + "." + trimmed.substring(0, 4);
        }
        return trimmed;
    }
}
