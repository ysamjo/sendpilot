package tk.stegmann.sendpilot;

import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

/**
 * Screen 1: Verkäufe.
 * Eine Liste für eBay-Verkäufe und Paketscheine: offene Verkäufe mit
 * „Paketschein kaufen“, Verkäufe mit Paketschein inklusive Sendungsnummer,
 * PDF, Melden und Verschickt-Status sowie weitere Paketscheine ohne Verkauf.
 */
final class EbayImportScreen {
    private final MainActivity activity;
    private final ScrollView root;
    private final LinearLayout content;

    private boolean loaded = false;
    private boolean loading = false;
    private long lastLoadedAt = 0;
    private JSONArray parcels = new JSONArray();

    EbayImportScreen(MainActivity activity) {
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
        activity.engineCall("sales.list", new JSONObject(), result -> {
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
        TextView label = Ui.text(activity, "Verkäufe und Paketscheine werden geladen …", 13.5f,
            activity.getColor(R.color.muted));
        label.setGravity(Gravity.CENTER_HORIZONTAL);
        label.setPadding(0, Ui.dp(activity, 10), 0, 0);
        content.addView(label);
    }

    private void render(JSONObject result) {
        content.removeAllViews();
        parcels = new JSONArray();

        if (!result.optBoolean("ok", false)) {
            content.addView(buildErrorCard(result.optString("error", "Verkäufe konnten nicht geladen werden.")));
            return;
        }

        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);

        JSONArray orders = result.optJSONArray("orders");
        JSONArray portalParcels = result.optJSONArray("parcels");
        if (portalParcels != null) parcels = portalParcels;

        Map<String, List<JSONObject>> labelsByOrder = new LinkedHashMap<>();
        for (int i = 0; i < parcels.length(); i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel == null) continue;
            String orderId = parcel.optString("orderId", "");
            if (orderId.isEmpty()) continue;
            List<JSONObject> list = labelsByOrder.get(orderId);
            if (list == null) {
                list = new ArrayList<>();
                labelsByOrder.put(orderId, list);
            }
            list.add(parcel);
        }

        Map<String, JSONObject> cachedOrders = new LinkedHashMap<>();
        if (orders != null) {
            for (int i = 0; i < orders.length(); i++) {
                JSONObject order = orders.optJSONObject(i);
                if (order == null) continue;
                String orderId = order.optString("orderId", "");
                if (!orderId.isEmpty()) cachedOrders.put(orderId, order);
            }
        }

        List<JSONObject> visibleOrders = new ArrayList<>();
        int withLabel = 0;
        for (JSONObject order : cachedOrders.values()) {
            String orderId = order.optString("orderId", "");
            String status = order.optString("status", "").toUpperCase(Locale.ROOT);
            boolean open = !"FULFILLED".equals(status) && !"CANCELED".equals(status);
            boolean hasLabel = labelsByOrder.containsKey(orderId);
            if (hasLabel) withLabel++;
            if (open || hasLabel) visibleOrders.add(order);
        }

        List<JSONObject> extraParcels = new ArrayList<>();
        for (int i = 0; i < parcels.length(); i++) {
            JSONObject parcel = parcels.optJSONObject(i);
            if (parcel == null) continue;
            String orderId = parcel.optString("orderId", "");
            if (orderId.isEmpty() || !cachedOrders.containsKey(orderId)) extraParcels.add(parcel);
        }

        String ebayError = result.optString("ebayError", "");
        if (!ebayError.isEmpty()) {
            boolean needsSetup = result.optBoolean("notConfigured", false)
                || result.optBoolean("needsReauth", false)
                || ebayError.contains("nicht eingerichtet")
                || ebayError.contains("Autorisierung")
                || ebayError.contains("Schreibrechte");
            content.addView(buildEbayErrorCard(ebayError, needsSetup), Ui.wideMargin(0, activity, 10));
        }

        if (result.optBoolean("needsLogin", false)) {
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Klick-n-Schick-Login", 14.5f, text));
            TextView message = Ui.text(activity,
                "Melde dich an, um Paketscheine zu deinen Verkäufen zu sehen.",
                13.5f, muted);
            message.setPadding(0, Ui.dp(activity, 4), 0, Ui.dp(activity, 10));
            card.addView(message);
            TextView login = Ui.button(activity, "Bei Klick-n-Schick anmelden", true);
            login.setOnClickListener(v -> activity.openPortalLogin(() -> {
                invalidate();
                refresh();
            }));
            card.addView(login, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            content.addView(card, Ui.wideMargin(0, activity, 10));
        }

        if (visibleOrders.isEmpty() && extraParcels.isEmpty() && ebayError.isEmpty()) {
            LinearLayout card = Ui.card(activity);
            card.addView(Ui.bold(activity, "Keine Verkäufe", 15, text));
            TextView message = Ui.text(activity,
                "In den letzten 90 Tagen wurde kein Verkauf gefunden. "
                    + "Sobald ein Verkauf bei eBay erscheint, steht er hier.",
                13.5f, muted);
            message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
            card.addView(message);
            TextView retry = Ui.button(activity, "Aktualisieren", false);
            retry.setOnClickListener(v -> refresh());
            card.addView(retry, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
            content.addView(card);
            return;
        }

        if (!visibleOrders.isEmpty()) {
            TextView summary = Ui.text(activity,
                visibleOrders.size() + (visibleOrders.size() == 1 ? " Verkauf" : " Verkäufe")
                    + " · " + withLabel + " mit Paketschein · Stand "
                    + formatDate(java.time.Instant.now().toString()),
                12.5f, muted);
            summary.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 8));
            content.addView(summary);

            if (LabelCard.hasOpen(parcels)) {
                Ui.FlowLayout batch = Ui.flow(activity);
                TextView allA4 = Ui.chip(activity, "Alle offenen A4");
                allA4.setOnClickListener(v -> LabelCard.batchDownload(activity, parcels, "a4_centered"));
                batch.addView(allA4);
                TextView allA6 = Ui.chip(activity, "Alle offenen A6");
                allA6.setOnClickListener(v -> LabelCard.batchDownload(activity, parcels, "a6_label"));
                batch.addView(allA6);
                TextView allShipped = Ui.chip(activity, "Alle offenen verschickt");
                allShipped.setOnClickListener(v -> LabelCard.batchShipped(activity, parcels, () -> {
                    invalidate();
                    refresh();
                }));
                batch.addView(allShipped);
                content.addView(batch, Ui.wideMargin(0, activity, 6));
            }

            for (JSONObject order : visibleOrders) {
                List<JSONObject> labels = labelsByOrder.get(order.optString("orderId", ""));
                content.addView(buildOrderCard(order, labels), Ui.wideMargin(0, activity, 12));
            }
        }

        if (!extraParcels.isEmpty()) {
            TextView section = Ui.sectionTitle(activity, "Weitere Paketscheine");
            section.setPadding(0, Ui.dp(activity, 14), 0, Ui.dp(activity, 4));
            content.addView(section);
            for (JSONObject parcel : extraParcels) {
                content.addView(LabelCard.card(activity, parcel, () -> {
                    invalidate();
                    refresh();
                }), Ui.wideMargin(0, activity, 12));
            }
        }

        content.addView(Ui.spacer(activity, 16));
    }

    private LinearLayout buildEbayErrorCard(String error, boolean needsSetup) {
        LinearLayout card = Ui.card(activity);
        card.addView(Ui.bold(activity, "eBay-API", 15, activity.getColor(R.color.text)));
        TextView message = Ui.text(activity, error, 13.5f, activity.getColor(R.color.muted));
        message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
        card.addView(message);

        if (needsSetup) {
            Ui.FlowLayout buttons = Ui.flow(activity);
            TextView connect = Ui.button(activity, "Mit eBay verbinden", true);
            connect.setOnClickListener(v -> activity.connectEbay());
            buttons.addView(connect);
            TextView setup = Ui.button(activity, "Zugang einrichten", false);
            setup.setOnClickListener(v -> activity.showEbaySettingsDialog());
            buttons.addView(setup);
            card.addView(buttons);
        } else {
            TextView retry = Ui.button(activity, "Erneut versuchen", true);
            retry.setOnClickListener(v -> refresh());
            card.addView(retry, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        }
        return card;
    }

    private LinearLayout buildErrorCard(String error) {
        LinearLayout card = Ui.card(activity);
        card.addView(Ui.bold(activity, "Liste nicht verfügbar", 15, activity.getColor(R.color.text)));
        TextView message = Ui.text(activity, error, 13.5f, activity.getColor(R.color.muted));
        message.setPadding(0, Ui.dp(activity, 6), 0, Ui.dp(activity, 12));
        card.addView(message);
        TextView retry = Ui.button(activity, "Erneut versuchen", true);
        retry.setOnClickListener(v -> refresh());
        card.addView(retry, new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        return card;
    }

    private LinearLayout buildOrderCard(JSONObject order, List<JSONObject> labels) {
        LinearLayout card = Ui.card(activity);
        int text = activity.getColor(R.color.text);
        int muted = activity.getColor(R.color.muted);

        String rawTitle = order.optString("item", "");
        if (rawTitle.isEmpty()) rawTitle = lineItemsTitle(order);
        final String orderTitle = rawTitle.trim();
        String item = orderTitle.isEmpty() ? "Ohne Artikeltitel" : orderTitle;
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

        if (labels != null && !labels.isEmpty()) {
            for (final JSONObject parcel : labels) {
                card.addView(LabelCard.detail(activity, parcel, orderTitle, () -> {
                    invalidate();
                    refresh();
                }));
            }
            Ui.FlowLayout buttons = Ui.flow(activity);
            TextView copy = Ui.button(activity, "Adresse kopieren", false);
            copy.setOnClickListener(v -> activity.copyToClipboard(addressBlock(order)));
            buttons.addView(copy);
            card.addView(buttons, Ui.wideMargin(6, activity, 0));
            return card;
        }

        Ui.FlowLayout buttons = Ui.flow(activity);
        TextView create = Ui.button(activity, "Paketschein kaufen", true);
        create.setOnClickListener(v -> activity.createLabelFromOrder(order));
        buttons.addView(create);
        TextView copy = Ui.button(activity, "Adresse kopieren", false);
        copy.setOnClickListener(v -> activity.copyToClipboard(addressBlock(order)));
        buttons.addView(copy);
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
