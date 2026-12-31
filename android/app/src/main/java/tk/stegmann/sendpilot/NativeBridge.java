package tk.stegmann.sendpilot;

import android.content.Context;
import android.content.SharedPreferences;
import android.webkit.JavascriptInterface;

/**
 * JS-Brücke (window.SendPilotNative). Ersetzt die Extension-Dienste:
 * chrome.storage → SharedPreferences, Downloads/Druck → MediaStore,
 * Außenlinks → Browser, Adapter-Ergebnisse → MainActivity.
 *
 * Alle Methoden laufen auf dem JavaBridge-Thread der WebView, nicht auf dem UI-Thread.
 */
public final class NativeBridge {
    static final String PREFS = "sendpilot_store";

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

    @JavascriptInterface
    public String savePdf(String filename, String base64, boolean openAfter) {
        return activity.savePdf(filename, base64, openAfter);
    }

    @JavascriptInterface
    public void openUrl(String url) {
        activity.openExternal(url);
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
}
