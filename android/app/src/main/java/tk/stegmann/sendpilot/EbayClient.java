package tk.stegmann.sendpilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Nativer eBay-API-Client (Sell Fulfillment + OAuth) ohne Abhängigkeit von der
 * Portal-WebView. Läuft auf einem Hintergrund-Thread und liefert Ergebnisse auf
 * dem UI-Thread.
 */
final class EbayClient {
    static final String KEY_CONFIG = "sendpilot.ebay.api";
    static final String KEY_TOKENS = "sendpilot.ebay.tokens";
    static final String KEY_ORDERS = "sendpilot.ebay.orders";

    static final String SCOPE_WRITE = "https://api.ebay.com/oauth/api_scope/sell.fulfillment";
    private static final String SCOPE_READONLY = "https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly";
    private static final int ORDER_CACHE_LIMIT = 20;

    private final Context context;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    EbayClient(Context context) {
        this.context = context.getApplicationContext();
    }

    void shutdown() {
        executor.shutdownNow();
    }

    private SharedPreferences prefs() {
        return context.getSharedPreferences(NativeBridge.PREFS, Context.MODE_PRIVATE);
    }

    JSONObject readConfig() {
        return readJson(KEY_CONFIG);
    }

    JSONObject readTokens() {
        return readJson(KEY_TOKENS);
    }

    void disconnect() {
        prefs().edit().remove(KEY_TOKENS).apply();
    }

    static boolean hasWriteScope(JSONObject tokens) {
        if (tokens == null) return false;
        String scope = tokens.optString("scope", "");
        for (String part : scope.split("\\s+")) {
            if (SCOPE_WRITE.equals(part)) return true;
        }
        return false;
    }

    JSONObject statusFromPrefs() {
        JSONObject config = readConfig();
        JSONObject tokens = readTokens();
        JSONObject status = new JSONObject();
        try {
            boolean write = hasWriteScope(tokens);
            boolean configured = isConfigured(config);
            boolean connected = !tokens.optString("refreshToken", "").isEmpty();
            status.put("configured", configured);
            status.put("connected", connected);
            status.put("hasWriteScope", write);
            status.put("needsReauth", connected && !write);
            status.put("scope", tokens.optString("scope", ""));
            status.put("env", config.optString("env", "production"));
        } catch (Exception ignored) {
        }
        return status;
    }

    static boolean isConfigured(JSONObject config) {
        return config != null
            && !config.optString("clientId", "").isEmpty()
            && !config.optString("clientSecret", "").isEmpty()
            && !config.optString("ruName", "").isEmpty();
    }

    String buildAuthorizeUrl(String state) {
        JSONObject config = readConfig();
        if (!isConfigured(config)) return null;
        String authBase = "sandbox".equals(config.optString("env", "production"))
            ? "https://auth.sandbox.ebay.com"
            : "https://auth.ebay.com";
        return Uri.parse(authBase + "/oauth2/authorize").buildUpon()
            .appendQueryParameter("client_id", config.optString("clientId", ""))
            .appendQueryParameter("response_type", "code")
            .appendQueryParameter("redirect_uri", config.optString("ruName", ""))
            .appendQueryParameter("scope", SCOPE_WRITE)
            .appendQueryParameter("state", state == null || state.isEmpty() ? "sendpilot" : state)
            .build()
            .toString();
    }

    void exchangeCode(String code, PortalEngine.Callback callback) {
        executor.execute(() -> {
            JSONObject status;
            try {
                JSONObject config = readConfig();
                if (!isConfigured(config)) {
                    throw new IllegalStateException("eBay-API ist nicht eingerichtet.");
                }
                if (code == null || code.isEmpty()) {
                    throw new IllegalStateException("Kein Autorisierungscode von eBay erhalten.");
                }
                String apiBase = apiBase(config);
                String body = "grant_type=authorization_code"
                    + "&code=" + enc(code)
                    + "&redirect_uri=" + enc(config.optString("ruName", ""));
                JSONObject resp = request("POST", apiBase + "/identity/v1/oauth2/token",
                    "Basic " + basicAuth(config), "application/x-www-form-urlencoded", body);
                JSONObject data = parseJson(resp.optString("body", "{}"));
                if (!resp.optBoolean("ok", false)) {
                    throw new IllegalStateException(
                        data.optString("error_description",
                            data.optString("error", "Token-Tausch fehlgeschlagen (HTTP " + resp.optInt("status", 0) + ")"))
                    );
                }
                long expiresIn = data.optLong("expires_in", 7200L);
                JSONObject tokens = new JSONObject();
                tokens.put("accessToken", data.optString("access_token", ""));
                tokens.put("refreshToken", data.optString("refresh_token", ""));
                tokens.put("expiresAt", System.currentTimeMillis() + expiresIn * 1000L - 60000L);
                tokens.put("scope", SCOPE_WRITE);
                writeJson(KEY_TOKENS, tokens);
                status = statusFromPrefs();
            } catch (Exception error) {
                status = statusFromPrefs();
                putQuiet(status, "error", String.valueOf(error.getMessage()));
            }
            postResult(callback, status);
        });
    }

    void getOpenOrders(int days, int limit, PortalEngine.Callback callback) {
        executor.execute(() -> {
            JSONObject result = new JSONObject();
            try {
                JSONObject config = readConfig();
                JSONObject tokens = readTokens();
                if (!isConfigured(config)) {
                    putQuiet(result, "ok", false);
                    putQuiet(result, "notConfigured", true);
                    putQuiet(result, "error", "eBay-API ist nicht eingerichtet (Einstellungen → eBay-API).");
                    postResult(callback, result);
                    return;
                }
                if (tokens.optString("refreshToken", "").isEmpty()) {
                    putQuiet(result, "ok", false);
                    putQuiet(result, "needsReauth", true);
                    putQuiet(result, "error", "Keine eBay-Autorisierung – bitte in den Einstellungen verbinden.");
                    postResult(callback, result);
                    return;
                }
                String accessToken = ensureAccessToken(config, tokens);
                int clampedDays = Math.min(Math.max(days, 1), 90);
                int clampedLimit = Math.min(Math.max(limit, 1), 100);
                String from = Instant.now().minus(clampedDays, ChronoUnit.DAYS).toString();
                String filter = "creationdate:[" + from + "..],orderfulfillmentstatus:{NOT_STARTED|IN_PROGRESS}";
                String url = apiBase(config) + "/sell/fulfillment/v1/order?limit=" + clampedLimit
                    + "&filter=" + enc(filter);

                JSONObject resp = request("GET", url, "Bearer " + accessToken, null, null);
                JSONObject data = parseJson(resp.optString("body", "{}"));
                if (!resp.optBoolean("ok", false)) {
                    JSONArray errors = data.optJSONArray("errors");
                    JSONObject first = errors != null && errors.length() > 0 ? errors.optJSONObject(0) : null;
                    String msg = first != null
                        ? first.optString("longMessage", first.optString("message", ""))
                        : "";
                    if (msg.isEmpty()) msg = "getOrders fehlgeschlagen (HTTP " + resp.optInt("status", 0) + ")";
                    throw new IllegalStateException(msg);
                }

                JSONArray rawOrders = data.optJSONArray("orders");
                JSONArray mapped = new JSONArray();
                JSONArray cached = new JSONArray();
                if (rawOrders != null) {
                    for (int i = 0; i < rawOrders.length(); i++) {
                        JSONObject raw = rawOrders.optJSONObject(i);
                        if (raw == null) continue;
                        JSONObject order = mapOrder(raw);
                        if (order.optString("orderId", "").isEmpty()) continue;
                        mapped.put(order);
                        if (cached.length() < ORDER_CACHE_LIMIT) cached.put(order);
                    }
                }
                prefs().edit().putString(KEY_ORDERS, cached.toString()).apply();

                putQuiet(result, "ok", true);
                putQuiet(result, "orders", mapped);
            } catch (Exception error) {
                putQuiet(result, "ok", false);
                putQuiet(result, "error", String.valueOf(error.getMessage()));
            }
            postResult(callback, result);
        });
    }

    private String ensureAccessToken(JSONObject config, JSONObject tokens) throws Exception {
        String existing = tokens.optString("accessToken", "");
        long expiresAt = tokens.optLong("expiresAt", 0L);
        if (!existing.isEmpty() && expiresAt > System.currentTimeMillis()) {
            return existing;
        }
        String refreshToken = tokens.optString("refreshToken", "");
        if (refreshToken.isEmpty()) {
            throw new IllegalStateException("Keine eBay-Autorisierung – bitte in den Einstellungen verbinden.");
        }
        boolean write = hasWriteScope(tokens);
        String scope = write ? SCOPE_WRITE : SCOPE_READONLY;
        String body = "grant_type=refresh_token"
            + "&refresh_token=" + enc(refreshToken)
            + "&scope=" + enc(scope);
        JSONObject resp = request("POST", apiBase(config) + "/identity/v1/oauth2/token",
            "Basic " + basicAuth(config), "application/x-www-form-urlencoded", body);
        JSONObject data = parseJson(resp.optString("body", "{}"));
        if (!resp.optBoolean("ok", false)) {
            throw new IllegalStateException(
                data.optString("error_description",
                    "Token-Erneuerung fehlgeschlagen (HTTP " + resp.optInt("status", 0) + ")"));
        }
        long expiresIn = data.optLong("expires_in", 7200L);
        JSONObject fresh = new JSONObject();
        fresh.put("accessToken", data.optString("access_token", ""));
        String nextRefresh = data.optString("refresh_token", "");
        fresh.put("refreshToken", nextRefresh.isEmpty() ? refreshToken : nextRefresh);
        fresh.put("expiresAt", System.currentTimeMillis() + expiresIn * 1000L - 60000L);
        String existingScope = tokens.optString("scope", "");
        fresh.put("scope", existingScope.isEmpty() ? scope : existingScope);
        writeJson(KEY_TOKENS, fresh);
        return fresh.optString("accessToken", "");
    }

    private static JSONObject mapOrder(JSONObject raw) {
        JSONObject out = new JSONObject();
        try {
            JSONArray instructions = raw.optJSONArray("fulfillmentStartInstructions");
            JSONObject firstInstr = instructions != null && instructions.length() > 0 ? instructions.optJSONObject(0) : null;
            JSONObject shippingStep = firstInstr != null ? firstInstr.optJSONObject("shippingStep") : null;
            JSONObject shipTo = shippingStep != null ? shippingStep.optJSONObject("shipTo") : null;
            JSONObject address = shipTo != null ? shipTo.optJSONObject("contactAddress") : null;
            JSONObject buyerObj = raw.optJSONObject("buyer");

            JSONArray rawItems = raw.optJSONArray("lineItems");
            JSONArray lineItems = new JSONArray();
            String firstTitle = "";
            int firstQty = 1;
            if (rawItems != null) {
                for (int i = 0; i < rawItems.length(); i++) {
                    JSONObject li = rawItems.optJSONObject(i);
                    if (li == null) continue;
                    String title = li.optString("title", "");
                    int qty = li.optInt("quantity", 1);
                    if (i == 0) {
                        firstTitle = title;
                        firstQty = qty;
                    }
                    String lineItemId = li.optString("lineItemId", "");
                    if (!lineItemId.isEmpty()) {
                        JSONObject itemOut = new JSONObject();
                        itemOut.put("lineItemId", lineItemId);
                        itemOut.put("quantity", Math.max(1, qty));
                        itemOut.put("title", title);
                        lineItems.put(itemOut);
                    }
                }
            }

            String line1 = address != null ? address.optString("addressLine1", "").trim() : "";
            String line2 = address != null ? address.optString("addressLine2", "").trim() : "";
            String street = (line1 + (line1.isEmpty() || line2.isEmpty() ? "" : " ") + line2).trim();

            String buyer = shipTo != null ? shipTo.optString("fullName", "") : "";
            if (buyer.isEmpty() && buyerObj != null) buyer = buyerObj.optString("username", "");

            String total = "";
            JSONObject pricing = raw.optJSONObject("pricingSummary");
            JSONObject totalObj = pricing != null ? pricing.optJSONObject("total") : null;
            if (totalObj != null && totalObj.has("value")) {
                total = totalObj.optString("value", "") + " " + totalObj.optString("currency", "EUR");
            }

            out.put("orderId", raw.optString("orderId", ""));
            out.put("buyer", buyer);
            out.put("buyerUsername", buyerObj != null ? buyerObj.optString("username", "") : "");
            out.put("legacyOrderId", raw.optString("legacyOrderId", ""));
            out.put("street", street);
            out.put("zip", address != null ? address.optString("postalCode", "") : "");
            out.put("city", address != null ? address.optString("city", "") : "");
            out.put("country", address != null ? address.optString("countryCode", "DE") : "DE");
            out.put("item", firstTitle);
            out.put("quantity", firstQty);
            out.put("lineItems", lineItems);
            out.put("total", total);
            out.put("createdDate", raw.optString("creationDate", ""));
            out.put("status", raw.optString("orderFulfillmentStatus", ""));
            out.put("source", "api");
        } catch (Exception ignored) {
        }
        return out;
    }

    private JSONObject request(String method, String url, String authorization, String contentType, String body) throws IOException {
        HttpURLConnection conn = null;
        try {
            URL target = new URL(url);
            conn = (HttpURLConnection) target.openConnection();
            conn.setRequestMethod(method);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(false);
            conn.setRequestProperty("Accept", "application/json");
            if (authorization != null && !authorization.isEmpty()) {
                conn.setRequestProperty("Authorization", authorization);
            }
            if (contentType != null && !contentType.isEmpty()) {
                conn.setRequestProperty("Content-Type", contentType);
            }
            if (body != null && !body.isEmpty() && !"GET".equals(method)) {
                conn.setDoOutput(true);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }
            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = in == null ? "" : readAll(in);
            JSONObject resp = new JSONObject();
            putQuiet(resp, "ok", status >= 200 && status < 300);
            putQuiet(resp, "status", status);
            putQuiet(resp, "body", text);
            return resp;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    private void postResult(PortalEngine.Callback callback, JSONObject result) {
        if (callback == null) return;
        mainHandler.post(() -> callback.onResult(result));
    }

    private JSONObject readJson(String key) {
        try {
            String raw = prefs().getString(key, "");
            return raw == null || raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private void writeJson(String key, JSONObject value) {
        prefs().edit().putString(key, value == null ? "{}" : value.toString()).apply();
    }

    private static String apiBase(JSONObject config) {
        return "sandbox".equals(config.optString("env", "production"))
            ? "https://api.sandbox.ebay.com"
            : "https://api.ebay.com";
    }

    private static String basicAuth(JSONObject config) {
        String raw = config.optString("clientId", "") + ":" + config.optString("clientSecret", "");
        return Base64.encodeToString(raw.getBytes(StandardCharsets.UTF_8), Base64.NO_WRAP);
    }

    private static String enc(String value) {
        try {
            return URLEncoder.encode(value == null ? "" : value, "UTF-8");
        } catch (Exception ignored) {
            return "";
        }
    }

    private static JSONObject parseJson(String raw) {
        try {
            return raw == null || raw.trim().isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private static void putQuiet(JSONObject obj, String key, Object value) {
        try {
            obj.put(key, value);
        } catch (Exception ignored) {
        }
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream stream = in; ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = stream.read(buffer)) != -1) out.write(buffer, 0, read);
            return out.toString("UTF-8");
        }
    }
}
