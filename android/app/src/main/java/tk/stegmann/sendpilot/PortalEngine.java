package tk.stegmann.sendpilot;

import android.annotation.SuppressLint;
import android.webkit.CookieManager;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import org.json.JSONObject;

import java.util.ArrayDeque;
import java.util.HashMap;
import java.util.Map;
import java.util.Queue;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Versteckte Portal-Engine: hält die Klick-n-Schick-Sitzung, lädt den
 * Portal-Adapter (app-adapter.js) samt chrome.*-Shim (bridge.js) und pdf-lib
 * und führt Aktionsaufrufe der nativen Screens aus.
 *
 * Die sichtbare Oberfläche bleibt nativ; Portal-Seiten erscheinen nur im
 * Kassen-/Login-Fenster (MainActivity.sheetOverlay).
 */
final class PortalEngine {
    interface Callback {
        void onResult(JSONObject result);
    }

    private final MainActivity activity;
    private final WebView webView;
    private final Map<String, Callback> pending = new HashMap<>();
    private final Queue<Runnable> queue = new ArrayDeque<>();
    private final AtomicInteger nextId = new AtomicInteger(1);
    private boolean ready = false;

    @SuppressLint("SetJavaScriptEnabled")
    PortalEngine(MainActivity activity, WebView webView) {
        this.activity = activity;
        this.webView = webView;

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " SendPilotAndroid/2.0");

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.setBackgroundColor(0x00000000);
        webView.addJavascriptInterface(new NativeBridge(activity), "SendPilotNative");
        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                String url = request.getUrl().toString();
                if (activity.isPortalUrl(url)) return false;
                activity.openExternal(url);
                return true;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                inject(url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    ready = false;
                    activity.toast("Portal nicht erreichbar. Internet prüfen und neu laden.");
                }
            }
        });
        webView.loadUrl(MainActivity.PORTAL_URL);
    }

    void reload() {
        ready = false;
        webView.loadUrl(MainActivity.PORTAL_URL);
    }

    void eval(String script) {
        webView.post(() -> webView.evaluateJavascript(script, null));
    }

    private void inject(String url) {
        if (url == null || !activity.isPortalUrl(url)) return;
        ready = false;
        String bridge = activity.loadBridgeScript();
        String pdfLib = activity.loadPdfLibScript();
        String adapter = activity.loadAdapterScript();
        webView.evaluateJavascript(bridge, unused ->
            webView.evaluateJavascript(pdfLib, unused2 ->
                webView.evaluateJavascript(adapter, unused3 -> {
                    ready = true;
                    flush();
                })));
    }

    void call(String action, JSONObject payload, Callback callback) {
        Runnable task = () -> {
            String id = String.valueOf(nextId.getAndIncrement());
            if (callback != null) pending.put(id, callback);
            String payloadJson = payload == null ? "{}" : payload.toString();
            String js = "(function(){try{"
                + "if(!window.SPApp||typeof window.SPApp.dispatch!=='function')"
                + "throw new Error('Portal-Engine ist noch nicht bereit.');"
                + "window.SPApp.dispatch(" + JSONObject.quote(id) + "," + JSONObject.quote(action)
                + "," + JSONObject.quote(payloadJson) + ");"
                + "}catch(error){SendPilotNative.engineResult(" + JSONObject.quote(id)
                + ",JSON.stringify({ok:false,error:String(error&&error.message||error)}));}})()";
            webView.evaluateJavascript(js, null);
        };
        if (ready) webView.post(task);
        else queue.add(task);
    }

    private void flush() {
        while (!queue.isEmpty()) {
            Runnable task = queue.poll();
            if (task != null) webView.post(task);
        }
    }

    void handleResult(String id, String json) {
        Callback callback = pending.remove(id);
        if (callback == null) return;
        JSONObject result;
        try {
            result = new JSONObject(json == null || json.isEmpty() ? "{}" : json);
        } catch (Exception error) {
            result = new JSONObject();
            try {
                result.put("ok", false);
                result.put("error", "Ungültige Antwort der Portal-Engine.");
            } catch (Exception ignored) {
            }
        }
        callback.onResult(result);
    }
}
