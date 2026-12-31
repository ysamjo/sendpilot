package tk.stegmann.sendpilot;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Message;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.TextView;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Locale;

/**
 * SendPilot für Android – App-Rahmen mit zwei nativen Screens:
 *  1. EbayImportScreen  (eBay-Verkäufe mit Paketschein-Spalte)
 *  2. LabelScreen       (Maße, Empfänger, Absender)
 *
 * Die Klick-n-Schick-Portalseiten laufen im Hintergrund (PortalEngine) und in
 * einem sichtbaren Fenster (sheetOverlay) für Zahlung, Login-Fallback und den
 * Klick-n-Schick eBay-Import.
 * Die Kasse selbst ist die native Seite CheckoutScreen.
 */
public final class MainActivity extends ComponentActivity {
    private static final String TAG = "SendPilot";
    static final String BASE_URL = "https://www.klick-n-schick.com";
    static final String PORTAL_URL = BASE_URL + "/portal/";
    static final String EBAY_IMPORT_URL = BASE_URL + "/portal/ebayimport";
    static final String LABEL_URL = BASE_URL + "/portal/paketschein/paketversand";

    private static final String[] TAB_TITLES = {
        "Verkäufe",
        "Paketschein erstellen"
    };
    private static final String[] TAB_SUBTITLES = {
        "eBay-Verkäufe und Paketscheine",
        "Maße, Empfänger und Versand"
    };

    private PortalEngine engine;
    private WebView engineWebView;

    private View sheetOverlay;
    private WebView sheetWebView;
    private TextView sheetTitleView;
    private ProgressBar sheetProgress;

    private ProgressBar pageProgress;
    private TextView screenTitle;
    private TextView screenSubtitle;
    private View[] tabViews;
    private View[] screenViews;

    private EbayImportScreen ebayScreen;
    private LabelScreen labelScreen;
    private CheckoutScreen checkoutScreen;

    private int currentTab = -1;

    // --- sichtbares Portal-Fenster (Zahlung/Login-Fallback/eBay-Import) ---
    private String pendingSheetAction = null;
    private JSONObject pendingSheetPayload = null;
    private Runnable sheetOnClosed = null;
    private boolean sheetAdapterReady = false;
    private boolean pendingSheetSent = false;
    private boolean sheetBridgeAttached = false;
    private boolean sheetMobileInjected = false;

    // --- Skript-Caches ---
    private String bridgeScript;
    private String adapterScript;
    private String pdfLibScript;
    private String mobileCss;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        SharedPreferences prefs = getSharedPreferences(NativeBridge.PREFS, MODE_PRIVATE);
        if (prefs.contains("sendpilot.ebay.api") || prefs.contains("sendpilot.ebay.tokens")) {
            prefs.edit()
                .remove("sendpilot.ebay.api")
                .remove("sendpilot.ebay.tokens")
                .apply();
        }

        View root = findViewById(R.id.root_container);
        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout()
                    | WindowInsetsCompat.Type.ime()
            );
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        pageProgress = findViewById(R.id.page_progress);
        screenTitle = findViewById(R.id.screen_title);
        screenSubtitle = findViewById(R.id.screen_subtitle);
        applyCompactHeader();
        tabViews = new View[] {
            findViewById(R.id.tab_ebay),
            findViewById(R.id.tab_label)
        };

        findViewById(R.id.btn_refresh).setOnClickListener(v -> refreshCurrentTab());
        for (int i = 0; i < tabViews.length; i++) {
            final int index = i;
            tabViews[i].setOnClickListener(v -> selectTab(index));
        }

        FrameLayout container = findViewById(R.id.screen_container);
        ebayScreen = new EbayImportScreen(this);
        labelScreen = new LabelScreen(this);
        screenViews = new View[] { ebayScreen.getView(), labelScreen.getView() };
        for (View screenView : screenViews) {
            screenView.setVisibility(View.GONE);
            container.addView(screenView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }

        setupEngine();
        setupSheet();
        setupCheckout();
        configureBackNavigation();

        if (!handleDeepLink(getIntent())) {
            selectTab(0);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    private void setupEngine() {
        engineWebView = findViewById(R.id.engine_webview);
        engine = new PortalEngine(this, engineWebView);
    }

    private void setupCheckout() {
        checkoutScreen = new CheckoutScreen(this);
        View checkoutView = checkoutScreen.getView();
        FrameLayout rootContainer = findViewById(R.id.root_container);
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT);
        int sheetIndex = rootContainer.indexOfChild(sheetOverlay);
        if (sheetIndex >= 0) rootContainer.addView(checkoutView, sheetIndex, params);
        else rootContainer.addView(checkoutView, params);
    }

    private PortalEngine.Callback progressCallback(PortalEngine.Callback callback) {
        return result -> {
            pageProgress.setVisibility(View.INVISIBLE);
            callback.onResult(result);
        };
    }

    void engineCall(String action, JSONObject payload, PortalEngine.Callback callback) {
        pageProgress.setVisibility(View.VISIBLE);
        engine.call(action, payload, progressCallback(callback));
    }

    void engineCallOnPage(String url, String action, JSONObject payload, PortalEngine.Callback callback) {
        pageProgress.setVisibility(View.VISIBLE);
        engine.callOnPage(url, action, payload, progressCallback(callback));
    }

    void handleEngineResult(String id, String json) {
        if ("sheet".equals(id)) {
            handleSheetResult(json);
            return;
        }
        if (engine != null) engine.handleResult(id, json);
    }

    private void handleSheetResult(String json) {
        JSONObject result;
        try {
            result = new JSONObject(json == null || json.isEmpty() ? "{}" : json);
        } catch (Exception error) {
            result = new JSONObject();
        }
        if (!result.optBoolean("ok", false)) {
            toast(result.optString("error", "Aktion im Portal-Fenster fehlgeschlagen."));
            return;
        }
        String total = result.optString("total", "");
        if (!total.isEmpty()) {
            toast("Preise berechnet: " + total + (result.optBoolean("dpdSelected", false) ? " · DPD vorausgewählt" : " · DPD bitte prüfen"));
        } else if (!result.optBoolean("dpdSelected", true)) {
            toast("Hinweis: DPD konnte nicht automatisch gewählt werden.");
        }
    }

    // --- Screens ------------------------------------------------------------

    private void selectTab(int index) {
        if (index < 0 || index >= screenViews.length) return;
        currentTab = index;
        for (int i = 0; i < screenViews.length; i++) {
            screenViews[i].setVisibility(i == index ? View.VISIBLE : View.GONE);
            tabViews[i].setSelected(i == index);
        }
        screenTitle.setText(TAB_TITLES[index]);
        screenSubtitle.setText(TAB_SUBTITLES[index]);
        if (index == 0) ebayScreen.onShown();
    }

    private void refreshCurrentTab() {
        if (currentTab == 0) {
            ebayScreen.refresh();
        } else if (currentTab == 1) {
            toast("Maße und Empfänger stehen direkt im Formular.");
        }
    }

    void createLabelFromOrder(JSONObject order) {
        selectTab(1);
        labelScreen.prefillFromOrder(order);
    }

    void startLabelOrder(JSONObject payload) {
        checkoutScreen.open(payload);
    }

    /** Letzter Schritt: Bestellung abschließen und bezahlen im Portal-Fenster. */
    void openCheckoutPayment(JSONObject payload) {
        if (checkoutScreen != null) checkoutScreen.close();
        openSheet("Zahlung · Klick-n-Schick", LABEL_URL, "sheet.prepareLabel", payload, () -> {
            ebayScreen.invalidate();
            if (currentTab == 0) ebayScreen.refresh();
        });
    }

    void openPortalLogin() {
        openPortalLogin(null);
    }

    void openPortalLogin(Runnable onClosed) {
        openSheet("Klick-n-Schick Login", PORTAL_URL, null, null, () -> {
            if (onClosed != null) {
                onClosed.run();
            } else {
                ebayScreen.invalidate();
                if (currentTab == 0) ebayScreen.refresh();
            }
        });
    }

    void openPortalEbayImport(Runnable onClosed) {
        openSheet("eBay-Import · Klick-n-Schick", EBAY_IMPORT_URL, null, null, () -> {
            ebayScreen.invalidate();
            if (currentTab == 0) ebayScreen.refresh();
            if (onClosed != null) onClosed.run();
        });
    }

    // --- Sichtbares Portal-Fenster -----------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    private void setupSheet() {
        sheetOverlay = findViewById(R.id.sheet_overlay);
        sheetWebView = findViewById(R.id.sheet_webview);
        sheetTitleView = findViewById(R.id.sheet_title);
        sheetProgress = findViewById(R.id.sheet_progress);
        findViewById(R.id.sheet_close).setOnClickListener(v -> closeSheet());

        WebSettings settings = sheetWebView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + " SendPilotAndroid/2.0");

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(sheetWebView, true);

        sheetWebView.setBackgroundColor(getColor(R.color.surface));

        sheetWebView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleSheetNavigation(request.getUrl().toString());
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                sheetProgress.setVisibility(View.VISIBLE);
                sheetProgress.setProgress(0);
                sheetAdapterReady = false;
                pendingSheetSent = false;
                sheetMobileInjected = false;
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                sheetProgress.setVisibility(View.INVISIBLE);
                injectSheetScripts(view, url);
            }
        });

        sheetWebView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                sheetProgress.setProgress(newProgress);
                sheetProgress.setVisibility(newProgress >= 100 ? View.INVISIBLE : View.VISIBLE);
                // Viewport + mobile.css schon während des Ladens setzen, damit die
                // Desktop-Portalseite nicht erst breit aufgebaut und dann umfließt.
                if (!sheetMobileInjected && newProgress >= 30 && isPortalUrl(view.getUrl())) {
                    sheetMobileInjected = true;
                    view.evaluateJavascript(mobilePrepareScript(false), null);
                }
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                final WebView temp = new WebView(MainActivity.this);
                temp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                        String url = request.getUrl().toString();
                        if (isPortalUrl(url)) {
                            sheetWebView.loadUrl(url);
                        } else {
                            openExternal(url);
                        }
                        temp.destroy();
                        return true;
                    }
                });
                WebView.WebViewTransport transport = (WebView.WebViewTransport) resultMsg.obj;
                transport.setWebView(temp);
                resultMsg.sendToTarget();
                return true;
            }
        });
    }

    private boolean handleSheetNavigation(String url) {
        if (url == null) return true;
        if (isPortalUrl(url)) return false;
        openExternal(url);
        return true;
    }

    /**
     * Skript für das Portal-Fenster: Viewport-Meta und mobile.css sicherstellen.
     * Mit wrapTables werden zusätzlich breite Tabellen in scrollbare Hüllen gelegt.
     */
    private String mobilePrepareScript(boolean wrapTables) {
        StringBuilder js = new StringBuilder();
        js.append("(function(){try{")
            .append("var h=document.head||document.getElementsByTagName('head')[0];if(!h)return;")
            .append("var m=document.querySelector('meta[name=viewport]');")
            .append("if(!m){m=document.createElement('meta');m.name='viewport';")
            .append("m.content='width=device-width, initial-scale=1';h.appendChild(m);}")
            .append("if(!document.getElementById('sp-mobile-style')){")
            .append("var s=document.createElement('style');s.id='sp-mobile-style';s.textContent=")
            .append(JSONObject.quote(loadMobileCss())).append(";h.appendChild(s);}");
        if (wrapTables) {
            js.append("var ts=document.querySelectorAll('table');")
                .append("for(var i=0;i<ts.length;i++){var t=ts[i],p=t.parentNode;if(!p)continue;")
                .append("if(p.classList&&p.classList.contains('sp-table-wrap'))continue;")
                .append("var w=document.createElement('div');w.className='sp-table-wrap';")
                .append("p.insertBefore(w,t);w.appendChild(t);}")
                .append("var mark=function(){var ws=document.querySelectorAll('.sp-table-wrap');")
                .append("for(var j=0;j<ws.length;j++){var e=ws[j];")
                .append("if(e.scrollWidth>e.clientWidth+4)e.classList.add('sp-scrollable');")
                .append("else e.classList.remove('sp-scrollable');}};")
                .append("mark();setTimeout(mark,350);")
                .append("if(!window.__spMobileResize){window.__spMobileResize=true;")
                .append("window.addEventListener('resize',mark);}");
        }
        js.append("}catch(e){}})()");
        return js.toString();
    }

    private void injectSheetScripts(WebView view, String url) {
        if (url == null || !isPortalUrl(url)) return;
        sheetMobileInjected = true;
        view.evaluateJavascript(mobilePrepareScript(true), unused ->
            view.evaluateJavascript(loadBridgeScript(), unused2 ->
                view.evaluateJavascript(loadAdapterScript(), unused3 -> {
                    sheetAdapterReady = true;
                    sendPendingSheetAction();
                })));
    }

    private void sendPendingSheetAction() {
        if (!sheetAdapterReady || pendingSheetAction == null || pendingSheetSent) return;
        pendingSheetSent = true;
        String payloadJson = pendingSheetPayload == null ? "{}" : pendingSheetPayload.toString();
        String js = "(function(){try{"
            + "if(!window.SPApp||typeof window.SPApp.dispatch!=='function')"
            + "throw new Error('Portal-Adapter ist nicht geladen.');"
            + "window.SPApp.dispatch('sheet'," + JSONObject.quote(pendingSheetAction)
            + "," + JSONObject.quote(payloadJson) + ");"
            + "}catch(error){SendPilotNative.engineResult('sheet',JSON.stringify({ok:false,error:String(error&&error.message||error)}));}})()";
        sheetWebView.evaluateJavascript(js, null);
    }

    private void setSheetBridgeEnabled(boolean enabled) {
        if (sheetWebView == null || sheetBridgeAttached == enabled) return;
        if (enabled) {
            sheetWebView.addJavascriptInterface(new NativeBridge(this), "SendPilotNative");
        } else {
            sheetWebView.removeJavascriptInterface("SendPilotNative");
        }
        sheetBridgeAttached = enabled;
    }

    void openSheet(String title, String url, String action, JSONObject payload, Runnable onClosed) {
        sheetTitleView.setText(title);
        pendingSheetAction = action;
        pendingSheetPayload = payload;
        sheetOnClosed = onClosed;
        sheetAdapterReady = false;
        sheetMobileInjected = false;
        pendingSheetSent = false;
        // JS-Brücke nur an Portal-Seiten mit auszuführender Aktion hängen (Minimal-Rechte).
        setSheetBridgeEnabled(isPortalUrl(url) && action != null);
        sheetOverlay.setVisibility(View.VISIBLE);
        sheetProgress.setVisibility(View.VISIBLE);
        sheetWebView.loadUrl(url);
    }

    void closeSheet() {
        if (sheetOverlay.getVisibility() != View.VISIBLE) return;
        sheetOverlay.setVisibility(View.GONE);
        sheetWebView.stopLoading();
        sheetWebView.loadUrl("about:blank");
        setSheetBridgeEnabled(false);
        pendingSheetAction = null;
        pendingSheetPayload = null;
        sheetAdapterReady = false;
        pendingSheetSent = false;
        Runnable callback = sheetOnClosed;
        sheetOnClosed = null;
        if (callback != null) callback.run();
    }

    // --- Navigation, Hilfen -------------------------------------------------

    private boolean handleDeepLink(Intent intent) {
        if (intent == null || intent.getData() == null) return false;
        Uri uri = intent.getData();
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || host == null) return false;
        if (!"sendpilot".equalsIgnoreCase(scheme) || !"label".equalsIgnoreCase(host)) return false;
        selectTab(1);
        labelScreen.setDimensions(
            queryDouble(uri, "laenge"),
            queryDouble(uri, "breite"),
            queryDouble(uri, "hoehe"),
            queryDouble(uri, "gewicht")
        );
        return true;
    }

    private static double queryDouble(Uri uri, String key) {
        String value = uri.getQueryParameter(key);
        if (value == null || value.trim().isEmpty()) return 0;
        try {
            return Double.parseDouble(value.trim().replace(',', '.'));
        } catch (Exception error) {
            return 0;
        }
    }

    /** Im Querformat die Unterzeile ausblenden, damit mehr Inhalt sichtbar bleibt. */
    private void applyCompactHeader() {
        if (screenSubtitle == null) return;
        int heightDp = getResources().getConfiguration().screenHeightDp;
        screenSubtitle.setVisibility(heightDp > 0 && heightDp < 480 ? View.GONE : View.VISIBLE);
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyCompactHeader();
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (sheetOverlay.getVisibility() == View.VISIBLE) {
                    closeSheet();
                    return;
                }
                if (checkoutScreen != null && checkoutScreen.isOpen()) {
                    checkoutScreen.close();
                    return;
                }
                if (currentTab != 0) {
                    selectTab(0);
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
            }
        });
    }

    boolean isPortalUrl(String url) {
        if (url == null) return false;
        try {
            Uri uri = Uri.parse(url);
            String host = uri.getHost();
            if (host == null) return false;
            host = host.toLowerCase(Locale.ROOT);
            return host.equals("klick-n-schick.com") || host.endsWith(".klick-n-schick.com");
        } catch (Exception error) {
            return false;
        }
    }

    void copyToClipboard(String text) {
        try {
            ClipboardManager manager = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager != null) manager.setPrimaryClip(ClipData.newPlainText("Adresse", text));
            toast("Adresse kopiert.");
        } catch (Exception error) {
            toast("Kopieren fehlgeschlagen.");
        }
    }

    // --- Dateien & PDF ------------------------------------------------------

    String savePdf(String filename, String base64, boolean openAfter) {
        try {
            String name = filename == null || filename.trim().isEmpty() ? "Paketschein.pdf" : filename.trim();
            name = name.replaceAll("[^A-Za-z0-9._-]", "_");
            if (!name.toLowerCase(Locale.ROOT).endsWith(".pdf")) name = name + ".pdf";

            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.MIME_TYPE, "application/pdf");
            values.put(MediaStore.Downloads.RELATIVE_PATH, "Download/SendPilot");
            values.put(MediaStore.Downloads.IS_PENDING, 1);

            ContentResolver resolver = getContentResolver();
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new IOException("MediaStore-Eintrag fehlgeschlagen");
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new IOException("Kein Ausgabestrom");
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(uri, values, null, null);

            toast("PDF gespeichert: Download/SendPilot/" + name);
            if (openAfter) openPdf(uri);
            return "{\"ok\":true,\"uri\":" + JSONObject.quote(uri.toString()) + "}";
        } catch (Exception error) {
            String message = String.valueOf(error.getMessage());
            toast("PDF konnte nicht gespeichert werden: " + message);
            return "{\"ok\":false,\"error\":" + JSONObject.quote(message) + "}";
        }
    }

    private void openPdf(Uri uri) {
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW);
                intent.setDataAndType(uri, "application/pdf");
                intent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(intent, "PDF öffnen"));
            } catch (ActivityNotFoundException error) {
                toast("Keine App zum Öffnen von PDFs gefunden.");
            }
        });
    }

    // --- Assets & Hilfen ----------------------------------------------------

    String loadBridgeScript() {
        if (bridgeScript == null) bridgeScript = loadAsset("bridge.js");
        return bridgeScript;
    }

    String loadAdapterScript() {
        if (adapterScript == null) adapterScript = loadAsset("app-adapter.js");
        return adapterScript;
    }

    String loadPdfLibScript() {
        if (pdfLibScript == null) pdfLibScript = loadAsset("src/vendor/pdf-lib.min.js");
        return pdfLibScript;
    }

    String loadMobileCss() {
        if (mobileCss == null) mobileCss = loadAsset("mobile.css");
        return mobileCss;
    }

    private String loadAsset(String path) {
        try (InputStream in = getAssets().open(path);
             ByteArrayOutputStream out = new ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            int read;
            while ((read = in.read(buffer)) != -1) out.write(buffer, 0, read);
            return out.toString("UTF-8");
        } catch (IOException error) {
            Log.e(TAG, "Asset fehlt: " + path, error);
            return "";
        }
    }

    void openExternal(String url) {
        if (url == null || url.isEmpty()) return;
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (ActivityNotFoundException error) {
                toast("Keine App für diesen Link gefunden.");
            }
        });
    }

    void toast(String message) {
        runOnUiThread(() -> android.widget.Toast.makeText(this, message, android.widget.Toast.LENGTH_SHORT).show());
    }

    @Override
    protected void onDestroy() {
        if (engine != null) engine.destroy();
        if (engineWebView != null) {
            engineWebView.removeJavascriptInterface("SendPilotNative");
            engineWebView.destroy();
        }
        if (sheetWebView != null) {
            sheetWebView.removeJavascriptInterface("SendPilotNative");
            sheetWebView.destroy();
        }
        super.onDestroy();
    }
}
