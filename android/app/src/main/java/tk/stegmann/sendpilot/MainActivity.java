package tk.stegmann.sendpilot;

import android.annotation.SuppressLint;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.Configuration;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.provider.MediaStore;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.CookieManager;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.ProgressBar;
import android.widget.TextView;
import android.widget.Toast;

import androidx.activity.ComponentActivity;
import androidx.activity.OnBackPressedCallback;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import androidx.swiperefreshlayout.widget.SwipeRefreshLayout;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.atomic.AtomicBoolean;

/**
 * SendPilot für Android – mobile Ansicht der drei Klick-n-Schick-Bereiche:
 *  1. eBay-Import        (/portal/ebayimport)
 *  2. Paketschein        (/portal/paketschein/paketversand)
 *  3. Meine Paketscheine (/portal/meinklicknschick/meinepaketscheine)
 *
 * Eine einzelne WebView lädt die Portalseiten mit mobile.css sowie denselben
 * Content-Scripts wie die Chrome-Extension (bridge.js, pdf-lib, klick-n-schick.js).
 * Es wird kein eBay-API-Token benötigt.
 */
public final class MainActivity extends ComponentActivity {
    private static final String TAG = "SendPilot";
    private static final String BASE_URL = "https://www.klick-n-schick.com";
    private static final String PENDING_KEY = "kns_pending_destination";

    private static final String[] TAB_PATHS = {
        "/portal/ebayimport",
        "/portal/paketschein/paketversand",
        "/portal/meinklicknschick/meinepaketscheine"
    };
    private static final String[] TAB_TITLES = {
        "eBay-Import",
        "Paketschein erstellen",
        "Meine Paketscheine"
    };
    private static final String[] TAB_SUBTITLES = {
        "Verkäufe aus eBay ins Portal holen",
        "Maße und Paketklasse vorausgefüllt",
        "Drucken, Status prüfen, verwalten"
    };
    private static final String[] DEEP_LINK_KEYS = {
        "laenge", "breite", "hoehe", "gewicht", "anzahl"
    };
    private static final Set<String> ALLOWED_EXTERNAL_SCHEMES = new HashSet<>(Arrays.asList(
        "https", "http", "mailto", "tel"
    ));

    private WebView webView;
    private SwipeRefreshLayout swipeRefresh;
    private ProgressBar pageProgress;
    private TextView screenTitle;
    private TextView screenSubtitle;
    private View[] tabViews;
    private final Handler mainHandler = new Handler(Looper.getMainLooper());

    private int currentTab = -1;
    private boolean mobileInjected = false;
    private int pageGeneration = 0;

    private String bridgeScript;
    private String klickScript;
    private String pdfLibScript;
    private String mobileCss;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        cleanupLegacyEbayPrefs();

        View root = findViewById(R.id.root);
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
            findViewById(R.id.tab_label),
            findViewById(R.id.tab_mine)
        };
        for (int i = 0; i < tabViews.length; i++) {
            final int index = i;
            tabViews[i].setOnClickListener(v -> selectTab(index, true));
        }

        findViewById(R.id.btn_refresh).setOnClickListener(v -> {
            if (webView != null) webView.reload();
        });

        swipeRefresh = findViewById(R.id.swipe_refresh);
        swipeRefresh.setColorSchemeColors(0xFF1E40AF);
        swipeRefresh.setOnRefreshListener(() -> {
            if (webView != null) webView.reload();
        });
        swipeRefresh.setOnChildScrollUpCallback((parent, child) ->
            webView != null && webView.canScrollVertically(-1));

        webView = findViewById(R.id.webview);
        setupWebView();
        configureBackNavigation();

        if (!handleDeepLink(getIntent())) {
            selectTab(0, true);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    private void cleanupLegacyEbayPrefs() {
        SharedPreferences prefs = getSharedPreferences(NativeBridge.PREFS, MODE_PRIVATE);
        if (prefs.contains("sendpilot.ebay.api")
            || prefs.contains("sendpilot.ebay.tokens")
            || prefs.contains("sendpilot.ebay.orders")
            || prefs.contains("sendpilot.ebay.ordersAll")) {
            prefs.edit()
                .remove("sendpilot.ebay.api")
                .remove("sendpilot.ebay.tokens")
                .remove("sendpilot.ebay.orders")
                .remove("sendpilot.ebay.ordersAll")
                .apply();
        }
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void setupWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(true);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setUserAgentString(settings.getUserAgentString() + " SendPilotAndroid/2.0");

        CookieManager cookies = CookieManager.getInstance();
        cookies.setAcceptCookie(true);
        cookies.setAcceptThirdPartyCookies(webView, true);

        webView.setBackgroundColor(getColor(R.color.surface));
        webView.addJavascriptInterface(new NativeBridge(this), "SendPilotNative");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                return handleNavigation(request.getUrl());
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                pageProgress.setVisibility(View.VISIBLE);
                pageProgress.setProgress(0);
                mobileInjected = false;
                pageGeneration++;
                syncTabForUrl(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageProgress.setVisibility(View.INVISIBLE);
                swipeRefresh.setRefreshing(false);
                syncTabForUrl(url);
                injectPageScripts(view, url, pageGeneration);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request != null && request.isForMainFrame()) {
                    swipeRefresh.setRefreshing(false);
                    pageProgress.setVisibility(View.INVISIBLE);
                    toast("Portal nicht erreichbar. Internet prüfen und neu laden.");
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                pageProgress.setProgress(newProgress);
                pageProgress.setVisibility(newProgress >= 100 ? View.INVISIBLE : View.VISIBLE);
                if (!mobileInjected && newProgress >= 30 && isPortalUrl(view.getUrl())) {
                    final int gen = pageGeneration;
                    view.evaluateJavascript(mobilePrepareScript(false), result -> {
                        if (gen == pageGeneration && "true".equals(result)) {
                            mobileInjected = true;
                        }
                    });
                }
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                if (resultMsg == null || !(resultMsg.obj instanceof WebView.WebViewTransport)) {
                    return false;
                }
                final WebView temp = new WebView(MainActivity.this);
                final AtomicBoolean cleaned = new AtomicBoolean(false);
                final Runnable cleanup = () -> {
                    if (!cleaned.compareAndSet(false, true)) return;
                    temp.post(() -> {
                        temp.setWebViewClient(null);
                        temp.stopLoading();
                        temp.destroy();
                    });
                };
                mainHandler.postDelayed(cleanup, 5000);
                temp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                        String url = request.getUrl() == null ? "" : request.getUrl().toString();
                        if (isPortalUrl(url)) {
                            if (webView != null) webView.loadUrl(url);
                        } else if (!url.isEmpty() && !"about:blank".equalsIgnoreCase(url)) {
                            openExternal(url);
                        }
                        cleanup.run();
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

    private boolean handleNavigation(Uri uri) {
        if (uri == null) return true;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (scheme.equals("about") || scheme.equals("blob")) {
            return false;
        }
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);
        if ("https".equals(scheme) && isPortalHost(host)) {
            return false;
        }
        openExternal(uri.toString());
        return true;
    }

    // --- Tabs & Navigation --------------------------------------------------

    private void selectTab(int index, boolean loadUrl) {
        if (index < 0 || index >= TAB_PATHS.length) return;
        currentTab = index;
        for (int i = 0; i < tabViews.length; i++) {
            tabViews[i].setSelected(i == index);
        }
        screenTitle.setText(TAB_TITLES[index]);
        screenSubtitle.setText(TAB_SUBTITLES[index]);
        if (loadUrl && webView != null) {
            String url = BASE_URL + TAB_PATHS[index];
            rememberPendingDestination(url);
            webView.loadUrl(url);
        }
    }

    private void syncTabForUrl(String url) {
        if (url == null) return;
        try {
            Uri uri = Uri.parse(url);
            if (!isPortalHost(uri.getHost())) return;
            String path = uri.getPath() == null ? "" : uri.getPath().toLowerCase(Locale.ROOT);
            for (int i = 0; i < TAB_PATHS.length; i++) {
                if (path.startsWith(TAB_PATHS[i])) {
                    if (currentTab != i) {
                        selectTab(i, false);
                    }
                    return;
                }
            }
        } catch (Exception ignored) {
        }
    }

    private void rememberPendingDestination(String url) {
        if (url == null) return;
        String lower = url.toLowerCase(Locale.ROOT);
        boolean portal = lower.startsWith("https://www.klick-n-schick.com/portal/")
            || lower.startsWith("https://klick-n-schick.com/portal/");
        if (!portal) return;
        if (lower.matches(".*/portal/(default\\.aspx|login(\\.aspx)?)?([?#].*)?$")) return;
        try {
            SharedPreferences prefs = getSharedPreferences(NativeBridge.PREFS, MODE_PRIVATE);
            String value = "{\"url\":" + JSONObject.quote(url) + ",\"ts\":" + System.currentTimeMillis() + "}";
            prefs.edit().putString(PENDING_KEY, value).apply();
        } catch (Exception ignored) {
        }
    }

    private boolean handleDeepLink(Intent intent) {
        if (intent == null || intent.getData() == null) return false;
        Uri uri = intent.getData();
        String scheme = uri.getScheme();
        String host = uri.getHost();
        if (scheme == null || host == null) return false;
        if (!"sendpilot".equalsIgnoreCase(scheme) || !"label".equalsIgnoreCase(host)) return false;

        Uri.Builder builder = Uri.parse(BASE_URL + TAB_PATHS[1]).buildUpon();
        for (String key : DEEP_LINK_KEYS) {
            String raw = uri.getQueryParameter(key);
            if (raw == null || raw.trim().isEmpty()) continue;
            String normalized = raw.trim().replace(',', '.');
            try {
                double value = Double.parseDouble(normalized);
                if (!Double.isFinite(value) || value <= 0) continue;
                if ("anzahl".equals(key)) {
                    int count = Math.min(10, Math.max(1, (int) Math.round(value)));
                    builder.appendQueryParameter(key, String.valueOf(count));
                } else {
                    builder.appendQueryParameter(key, normalized);
                }
            } catch (NumberFormatException ignored) {
            }
        }

        String targetUrl = builder.build().toString();
        selectTab(1, false);
        rememberPendingDestination(targetUrl);
        if (webView != null) webView.loadUrl(targetUrl);
        return true;
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView != null && webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                if (currentTab != 0) {
                    selectTab(0, true);
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
            }
        });
    }

    /** Im Querformat die Unterzeile ausblenden, damit mehr Platz für das Portal bleibt. */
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

    // --- Script- & CSS-Injektion --------------------------------------------

    private String mobilePrepareScript(boolean wrapTables) {
        StringBuilder js = new StringBuilder();
        js.append("(function(){try{")
            .append("var h=document.head||document.getElementsByTagName('head')[0];if(!h)return false;")
            .append("var m=document.querySelector('meta[name=viewport]');")
            .append("if(!m){m=document.createElement('meta');m.name='viewport';")
            .append("m.content='width=device-width, initial-scale=1';h.appendChild(m);}")
            .append("if(!document.getElementById('sp-mobile-style')){")
            .append("var s=document.createElement('style');s.id='sp-mobile-style';s.textContent=")
            .append(JSONObject.quote(loadMobileCss())).append(";h.appendChild(s);}");
        if (wrapTables) {
            js.append("var ts=document.querySelectorAll('table');")
                .append("for(var i=0;i<ts.length;i++){var t=ts[i],p=t.parentNode;if(!p)continue;")
                .append("if(t.classList&&t.classList.contains('tablecontent'))continue;")
                .append("if(t.closest&&t.closest('.sp-table-wrap'))continue;")
                .append("var anc=p;var nested=false;")
                .append("while(anc&&anc!==document.body){if(anc.tagName==='TABLE'&&!(anc.classList&&anc.classList.contains('tablecontent'))){nested=true;break;}anc=anc.parentNode;}")
                .append("if(nested)continue;")
                .append("var w=document.createElement('div');w.className='sp-table-wrap';")
                .append("var next=t.nextElementSibling;")
                .append("var isHeader=t.classList&&t.classList.contains('listheader')&&next&&next.tagName==='TABLE';")
                .append("p.insertBefore(w,t);w.appendChild(t);if(isHeader)w.appendChild(next);}")
                .append("var mark=function(){var ws=document.querySelectorAll('.sp-table-wrap');")
                .append("for(var j=0;j<ws.length;j++){var e=ws[j];")
                .append("if(e.scrollWidth>e.clientWidth+4)e.classList.add('sp-scrollable');")
                .append("else e.classList.remove('sp-scrollable');}};")
                .append("mark();setTimeout(mark,350);")
                .append("if(!window.__spMobileResize){window.__spMobileResize=true;")
                .append("window.addEventListener('resize',mark);}");
        }
        js.append("return true;}catch(e){return false;}})()");
        return js.toString();
    }

    private void injectPageScripts(WebView view, String url, int gen) {
        if (url == null || !isPortalUrl(url)) return;
        Uri uri = Uri.parse(url);
        String path = uri.getPath() == null ? "/" : uri.getPath().toLowerCase(Locale.ROOT);
        boolean withPdfLib = path.startsWith("/portal");

        mobileInjected = true;
        String bridge = loadBridgeScript();
        String klick = loadKlickScript();
        String pdfLib = withPdfLib ? loadPdfLibScript() : "";
        if (bridge.isEmpty() || klick.isEmpty()) return;

        String klickGuard = "if(!window.__knsPowerToolsLoaded){" + klick + "}";
        view.evaluateJavascript(mobilePrepareScript(true), unused -> {
            if (!isInjectionValid(view, gen)) return;
            view.evaluateJavascript(bridge, unused2 -> {
                if (!isInjectionValid(view, gen)) return;
                if (withPdfLib && !pdfLib.isEmpty()) {
                    String pdfGuard = "if(!window.PDFLib){" + pdfLib + "}";
                    view.evaluateJavascript(pdfGuard, unused3 -> {
                        if (!isInjectionValid(view, gen)) return;
                        view.evaluateJavascript(klickGuard, null);
                    });
                } else {
                    view.evaluateJavascript(klickGuard, null);
                }
            });
        });
    }

    private boolean isInjectionValid(WebView view, int gen) {
        return gen == pageGeneration && !isFinishing() && !isDestroyed() && isPortalUrl(view.getUrl());
    }

    private boolean isPortalUrl(String url) {
        if (url == null) return false;
        try {
            Uri uri = Uri.parse(url);
            if (!"https".equalsIgnoreCase(uri.getScheme())) return false;
            return isPortalHost(uri.getHost());
        } catch (Exception error) {
            return false;
        }
    }

    private static boolean isPortalHost(String host) {
        if (host == null) return false;
        String lower = host.toLowerCase(Locale.ROOT);
        return lower.equals("klick-n-schick.com") || lower.equals("www.klick-n-schick.com");
    }

    // --- Dateien & PDF ------------------------------------------------------

    String savePdf(String filename, String base64, boolean openAfter) {
        Uri createdUri = null;
        ContentResolver resolver = getContentResolver();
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

            createdUri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (createdUri == null) throw new IOException("MediaStore-Eintrag fehlgeschlagen");
            try (OutputStream out = resolver.openOutputStream(createdUri)) {
                if (out == null) throw new IOException("Kein Ausgabestrom");
                out.write(bytes);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            resolver.update(createdUri, values, null, null);

            toast("PDF gespeichert: Download/SendPilot/" + name);
            if (openAfter) openPdf(createdUri);
            return "{\"ok\":true,\"uri\":" + JSONObject.quote(createdUri.toString()) + "}";
        } catch (Exception error) {
            if (createdUri != null) {
                try {
                    resolver.delete(createdUri, null, null);
                } catch (Exception ignored) {
                }
            }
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

    private String loadBridgeScript() {
        if (bridgeScript == null || bridgeScript.isEmpty()) bridgeScript = loadAsset("bridge.js");
        return bridgeScript;
    }

    private String loadKlickScript() {
        if (klickScript == null || klickScript.isEmpty()) klickScript = loadAsset("src/klick-n-schick.js");
        return klickScript;
    }

    private String loadPdfLibScript() {
        if (pdfLibScript == null || pdfLibScript.isEmpty()) pdfLibScript = loadAsset("src/vendor/pdf-lib.min.js");
        return pdfLibScript;
    }

    private String loadMobileCss() {
        if (mobileCss == null || mobileCss.isEmpty()) mobileCss = loadAsset("mobile.css");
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
        Uri uri;
        try {
            uri = Uri.parse(url);
        } catch (Exception error) {
            return;
        }
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        if (!ALLOWED_EXTERNAL_SCHEMES.contains(scheme)) {
            return;
        }
        final Uri safeUri = uri;
        runOnUiThread(() -> {
            try {
                Intent intent = new Intent(Intent.ACTION_VIEW, safeUri);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                startActivity(intent);
            } catch (ActivityNotFoundException error) {
                toast("Keine App für diesen Link gefunden.");
            }
        });
    }

    void toast(String message) {
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_SHORT).show());
    }

    @Override
    protected void onDestroy() {
        mainHandler.removeCallbacksAndMessages(null);
        if (webView != null) {
            webView.stopLoading();
            webView.setWebViewClient(null);
            webView.setWebChromeClient(null);
            webView.removeJavascriptInterface("SendPilotNative");
            if (webView.getParent() instanceof ViewGroup) {
                ((ViewGroup) webView.getParent()).removeView(webView);
            }
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }
}
