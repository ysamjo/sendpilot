package tk.stegmann.sendpilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Iterator;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * JS-Brücke (window.SendPilotNative). Ersetzt die Extension-Dienste:
 * chrome.storage → SharedPreferences, fetch zu api.ebay.com → HttpURLConnection
 * (kein CORS in der WebView), Downloads/Druck → MediaStore, Außenlinks → Browser.
 *
 * Alle Methoden laufen auf dem JavaBridge-Thread der WebView, nicht auf dem UI-Thread.
 */
public final class NativeBridge {
    static final String PREFS = "sendpilot_store";
    private static final Set<String> ALLOWED_HTTP_HOSTS = new HashSet<>(Arrays.asList(
        "api.ebay.com",
        "api.sandbox.ebay.com",
        "auth.ebay.com",
        "auth.sandbox.ebay.com"
    ));

    private final MainActivity activity;

    NativeBridge(MainActivity activity) {
        this.activity = activity;
    }

    private SharedPreferences prefs() {
        return activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    @JavascriptInterface
    public String storageGet(String key) {
        if (key == null) return "";
        return prefs().getString(key, "");
    }

    @JavascriptInterface
    public void storageSet(String key, String valueJson) {
        if (key == null) return;
        prefs().edit().putString(key, valueJson == null ? "null" : valueJson).apply();
    }

    @JavascriptInterface
    public void storageRemove(String key) {
        if (key == null) return;
        prefs().edit().remove(key).apply();
    }

    /**
     * Synchroner HTTP-Aufruf für die eBay-API. Gibt eine JSON-Hülle zurück:
     * { ok, status, headers: { name: value }, body }.
     */
    @JavascriptInterface
    public String http(String method, String url, String headersJson, String body) {
        HttpURLConnection conn = null;
        try {
            URL target = new URL(url);
            String host = target.getHost() == null ? "" : target.getHost().toLowerCase(Locale.ROOT);
            if (!"https".equalsIgnoreCase(target.getProtocol()) || !ALLOWED_HTTP_HOSTS.contains(host)) {
                throw new SecurityException("Ziel-Host nicht erlaubt: " + host);
            }
            conn = (HttpURLConnection) target.openConnection();
            String verb = method == null || method.trim().isEmpty() ? "GET" : method.trim().toUpperCase(Locale.ROOT);
            conn.setRequestMethod(verb);
            conn.setConnectTimeout(20000);
            conn.setReadTimeout(30000);
            conn.setInstanceFollowRedirects(false);

            if (headersJson != null && !headersJson.trim().isEmpty()) {
                JSONObject headers = new JSONObject(headersJson);
                for (Iterator<String> it = headers.keys(); it.hasNext(); ) {
                    String name = it.next();
                    if (name.equalsIgnoreCase("host") || name.equalsIgnoreCase("content-length")) continue;
                    conn.setRequestProperty(name, headers.optString(name));
                }
            }
            if (body != null && !body.isEmpty() && !"GET".equals(verb) && !"HEAD".equals(verb)) {
                conn.setDoOutput(true);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(body.getBytes(StandardCharsets.UTF_8));
                }
            }

            int status = conn.getResponseCode();
            InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream();
            String text = in == null ? "" : readAll(in);

            JSONObject headerMap = new JSONObject();
            for (Map.Entry<String, List<String>> entry : conn.getHeaderFields().entrySet()) {
                if (entry.getKey() == null || entry.getValue() == null) continue;
                headerMap.put(entry.getKey().toLowerCase(Locale.ROOT), String.join(", ", entry.getValue()));
            }

            JSONObject result = new JSONObject();
            result.put("ok", status >= 200 && status < 300);
            result.put("status", status);
            result.put("headers", headerMap);
            result.put("body", text);
            return result.toString();
        } catch (Exception error) {
            try {
                JSONObject result = new JSONObject();
                result.put("ok", false);
                result.put("status", 0);
                result.put("headers", new JSONObject());
                result.put("body", "");
                result.put("error", String.valueOf(error.getMessage()));
                return result.toString();
            } catch (Exception ignored) {
                return "{\"ok\":false,\"status\":0,\"headers\":{},\"body\":\"\"}";
            }
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    @JavascriptInterface
    public String savePdf(String filename, String base64, boolean openAfter) {
        return activity.savePdf(filename, base64, openAfter);
    }

    @JavascriptInterface
    public void openUrl(String url) {
        activity.openExternal(url);
    }

    @JavascriptInterface
    public void beginAuth(String url) {
        activity.runOnUiThread(() -> activity.startAuthFlow(url));
    }

    @JavascriptInterface
    public void openEbaySettings() {
        activity.runOnUiThread(activity::showEbaySettingsDialog);
    }

    @JavascriptInterface
    public void onEbayStatus(String json) {
        activity.runOnUiThread(() -> activity.updateEbayStatus(json));
    }

    @JavascriptInterface
    public void toast(String message) {
        activity.runOnUiThread(() -> activity.toast(message));
    }

    /** Antwort einer Adapter-Aktion (Engine oder Kassen-Fenster) an Java. */
    @JavascriptInterface
    public void engineResult(String id, String json) {
        activity.runOnUiThread(() -> activity.handleEngineResult(id, json));
    }

    private static String readAll(InputStream in) throws IOException {
        try (InputStream stream = in; java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = stream.read(buffer)) != -1) out.write(buffer, 0, read);
            return out.toString("UTF-8");
        }
    }
}
