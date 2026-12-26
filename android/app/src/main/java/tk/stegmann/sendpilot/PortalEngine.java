package tk.stegmann.sendpilot;

import android.annotation.SuppressLint;
import android.os.Handler;
import android.os.Looper;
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
    private static final long READY_TIMEOUT_MS = 25000L;

    interface Callback {
        void onResult(JSONObject result);
    }

    private final MainActivity activity;
    private final WebView webView;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final Map<String, Callback> pending = new HashMap<>();
    private final Queue<PendingCall> queue = new ArrayDeque<>();
    private final AtomicInteger nextId = new AtomicInteger(1);
    private boolean ready = false;
    private int injectGeneration = 0;

    private static final class PendingCall {
        final String action;
        final JSONObject payload;
        final Callback callback;

        PendingCall(String action, JSONObject payload, Callback callback) {
            this.action = action;
            this.payload = payload;
            this.callback = callback;
        }
    }

    private final Runnable readyTimeoutTask = () -> {
        if (!ready && !queue.isEmpty()) {
            failQueued("Portal-Engine hat nicht rechtzeitig geantwortet. Internet prüfen und neu laden.");
        }
    };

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
                    injectGeneration++;
                    mainHandler.removeCallbacks(readyTimeoutTask);
                    String message = "Portal nicht erreichbar. Internet prüfen und neu laden.";
                    failAll(message);
                    activity.toast(message);
                }
            }
        });
        webView.loadUrl(MainActivity.PORTAL_URL);
    }

    void reload() {
        ready = false;
        injectGeneration++;
        mainHandler.removeCallbacks(readyTimeoutTask);
        failAll("Portal wird neu geladen.");
        webView.loadUrl(MainActivity.PORTAL_URL);
    }

    void eval(String script) {
        webView.post(() -> webView.evaluateJavascript(script, null));
    }

    void destroy() {
        ready = false;
        injectGeneration++;
        mainHandler.removeCallbacks(readyTimeoutTask);
        pending.clear();
        queue.clear();
    }

    private void inject(String url) {
        if (url == null || !activity.isPortalUrl(url)) return;
        ready = false;
        final int gen = ++injectGeneration;
        String bridge = activity.loadBridgeScript();
        String pdfLib = activity.loadPdfLibScript();
        String adapter = activity.loadAdapterScript();
        String pdfGuard = "if(!window.PDFLib){" + pdfLib + "}";
        webView.evaluateJavascript(bridge, unused -> {
            if (gen != injectGeneration) return;
            webView.evaluateJavascript(pdfGuard, unused2 -> {
                if (gen != injectGeneration) return;
                webView.evaluateJavascript(adapter, unused3 -> {
                    if (gen != injectGeneration) return;
                    ready = true;
                    mainHandler.removeCallbacks(readyTimeoutTask);
                    flush();
                });
            });
        });
    }

    void call(String action, JSONObject payload, Callback callback) {
        PendingCall call = new PendingCall(action, payload, callback);
        mainHandler.post(() -> {
            if (ready) {
                dispatchCall(call);
            } else {
                queue.add(call);
                mainHandler.removeCallbacks(readyTimeoutTask);
                mainHandler.postDelayed(readyTimeoutTask, READY_TIMEOUT_MS);
            }
        });
    }

    /** Lädt eine Portalseite in der Engine und führt danach die Aktion aus. */
    void callOnPage(String url, String action, JSONObject payload, Callback callback) {
        PendingCall call = new PendingCall(action, payload, callback);
        mainHandler.post(() -> {
            ready = false;
            injectGeneration++;
            mainHandler.removeCallbacks(readyTimeoutTask);
            queue.add(call);
            mainHandler.postDelayed(readyTimeoutTask, READY_TIMEOUT_MS);
            webView.loadUrl(url);
        });
    }

    private void dispatchCall(PendingCall call) {
        String id = String.valueOf(nextId.getAndIncrement());
        if (call.callback != null) pending.put(id, call.callback);
        String payloadJson = call.payload == null ? "{}" : call.payload.toString();
        String js = "(function(){try{"
            + "if(!window.SPApp||typeof window.SPApp.dispatch!=='function')"
            + "throw new Error('Portal-Engine ist noch nicht bereit.');"
            + "window.SPApp.dispatch(" + JSONObject.quote(id) + "," + JSONObject.quote(call.action)
            + "," + JSONObject.quote(payloadJson) + ");"
            + "}catch(error){SendPilotNative.engineResult(" + JSONObject.quote(id)
            + ",JSON.stringify({ok:false,error:String(error&&error.message||error)}));}})()";
        webView.evaluateJavascript(js, null);
    }

    private void flush() {
        while (!queue.isEmpty()) {
            PendingCall call = queue.poll();
            if (call != null) dispatchCall(call);
        }
    }

    private void failQueued(String message) {
        JSONObject error = errorJson(message);
        while (!queue.isEmpty()) {
            PendingCall call = queue.poll();
            if (call != null && call.callback != null) call.callback.onResult(error);
        }
    }

    private void failAll(String message) {
        JSONObject error = errorJson(message);
        while (!queue.isEmpty()) {
            PendingCall call = queue.poll();
            if (call != null && call.callback != null) call.callback.onResult(error);
        }
        Map<String, Callback> snapshot = new HashMap<>(pending);
        pending.clear();
        for (Callback callback : snapshot.values()) {
            if (callback != null) callback.onResult(error);
        }
    }

    private static JSONObject errorJson(String message) {
        JSONObject result = new JSONObject();
        try {
            result.put("ok", false);
            result.put("error", message);
        } catch (Exception ignored) {
        }
        return result;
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
