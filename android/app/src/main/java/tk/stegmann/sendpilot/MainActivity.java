package tk.stegmann.sendpilot;

import android.annotation.SuppressLint;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.ContentResolver;
import android.content.ContentValues;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.Typeface;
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
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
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
import java.util.Locale;

/**
 * SendPilot für Android – drei Bereiche:
 *  1. eBay-Import   (/portal/ebayimport)
 *  2. Paketschein   (/portal/paketschein/paketversand)
 *  3. Meine Paketscheine (/portal/meinklicknschick/meinepaketscheine)
 *
 * Die WebView lädt die Klick-n-Schick-Portalseiten und spritzt dieselben
 * Content-Scripts wie die Chrome-Extension ein (bridge.js, pdf-lib, klick-n-schick.js).
 * bridge.js ersetzt chrome.storage/chrome.runtime durch die NativeBridge.
 */
public final class MainActivity extends ComponentActivity {
    private static final String TAG = "SendPilot";
    private static final String BASE_URL = "https://www.klick-n-schick.com";
    private static final String[] TAB_PATHS = {
        "/portal/ebayimport",
        "/portal/paketschein/paketversand",
        "/portal/meinklicknschick/meinepaketscheine",
    };
    private static final String[] TAB_TITLES = {
        "eBay-Import",
        "Paketschein erstellen",
        "Meine Paketscheine",
    };
    private static final String[] TAB_SUBTITLES = {
        "Verkäufe aus eBay ins Portal holen",
        "Maße und Paketklasse vorausgefüllt",
        "Drucken, melden, Status prüfen",
    };
    private static final String KEY_CONFIG = "sendpilot.ebay.api";
    private static final String KEY_TOKENS = "sendpilot.ebay.tokens";
    private static final String PENDING_KEY = "kns_pending_destination";

    private WebView webView;
    private SwipeRefreshLayout swipeRefresh;
    private ProgressBar pageProgress;
    private TextView screenTitle;
    private TextView screenSubtitle;
    private View[] tabViews;

    private int currentTab = -1;
    private String extraLabelQuery = "";

    private boolean authInProgress = false;
    private String authReturnUrl = null;
    private String pendingAuthCode = null;
    private String pendingAuthError = null;
    private boolean expectingAuthResult = false;

    private AlertDialog settingsDialog;
    private TextView settingsStatus;

    private String bridgeScript;
    private String klickScript;
    private String pdfLibScript;
    private String mobileCss;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_main);

        View root = findViewById(R.id.root);
        swipeRefresh = findViewById(R.id.swipe_refresh);
        webView = findViewById(R.id.webview);
        pageProgress = findViewById(R.id.page_progress);
        screenTitle = findViewById(R.id.screen_title);
        screenSubtitle = findViewById(R.id.screen_subtitle);
        tabViews = new View[] {
            findViewById(R.id.tab_ebay),
            findViewById(R.id.tab_label),
            findViewById(R.id.tab_mine),
        };

        ViewCompat.setOnApplyWindowInsetsListener(root, (view, windowInsets) -> {
            Insets insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars()
                    | WindowInsetsCompat.Type.displayCutout()
                    | WindowInsetsCompat.Type.ime()
            );
            view.setPadding(insets.left, insets.top, insets.right, insets.bottom);
            return WindowInsetsCompat.CONSUMED;
        });

        findViewById(R.id.btn_refresh).setOnClickListener(v -> reloadPage());
        findViewById(R.id.btn_settings).setOnClickListener(v -> showEbaySettingsDialog());
        for (int i = 0; i < tabViews.length; i++) {
            final int index = i;
            tabViews[i].setOnClickListener(v -> selectTab(index));
        }

        swipeRefresh.setColorSchemeColors(getColor(R.color.brand_blue));
        swipeRefresh.setOnRefreshListener(this::reloadPage);

        configureWebView();
        configureBackNavigation();

        Intent intent = getIntent();
        if (!handleDeepLink(intent)) {
            selectTab(0);
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        handleDeepLink(intent);
    }

    @SuppressLint("SetJavaScriptEnabled")
    private void configureWebView() {
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setUseWideViewPort(true);
        settings.setLoadWithOverviewMode(false);
        settings.setSupportMultipleWindows(true);
        settings.setJavaScriptCanOpenWindowsAutomatically(true);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setUserAgentString(settings.getUserAgentString() + " SendPilotAndroid/1.0");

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
                if (url != null) rememberPendingDestination(url);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                pageProgress.setVisibility(View.INVISIBLE);
                swipeRefresh.setRefreshing(false);
                int tab = tabIndexFromUrl(url);
                if (tab >= 0) {
                    currentTab = tab;
                    updateTabUi(tab);
                    setHeader(tab);
                }
                injectPageScripts(view, url);
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
                if (request.isForMainFrame()) {
                    pageProgress.setVisibility(View.INVISIBLE);
                    swipeRefresh.setRefreshing(false);
                    toast("Seite konnte nicht geladen werden. Internet prüfen und neu laden.");
                }
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                pageProgress.setProgress(newProgress);
                pageProgress.setVisibility(newProgress >= 100 ? View.INVISIBLE : View.VISIBLE);
            }

            @Override
            public boolean onCreateWindow(WebView view, boolean isDialog, boolean isUserGesture, Message resultMsg) {
                WebView.HitTestResult hit = view.getHitTestResult();
                String data = hit != null ? hit.getExtra() : null;
                if (data != null && !data.isEmpty()) {
                    Uri uri = Uri.parse(data);
                    if (isPortalHost(uri.getHost())) {
                        view.loadUrl(data);
                    } else {
                        openExternal(data);
                    }
                    return false;
                }
                // window.open ohne Ziel-URL: temporäre WebView fängt die Navigation ab.
                final WebView temp = new WebView(MainActivity.this);
                temp.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest request) {
                        String url = request.getUrl().toString();
                        if (isPortalHost(request.getUrl().getHost())) {
                            webView.loadUrl(url);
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

        webView.setDownloadListener((url, userAgent, contentDisposition, mimetype, contentLength) -> {
            if (url == null || url.startsWith("blob:")) return;
            openExternal(url);
        });
    }

    private void configureBackNavigation() {
        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (authInProgress) {
                    cancelAuth();
                    return;
                }
                if (webView.canGoBack()) {
                    webView.goBack();
                    return;
                }
                setEnabled(false);
                getOnBackPressedDispatcher().onBackPressed();
            }
        });
    }

    // --- Navigation & Tabs -------------------------------------------------

    private String tabUrl(int index) {
        String url = BASE_URL + TAB_PATHS[index];
        if (index == 1 && !extraLabelQuery.isEmpty()) return url + "?" + extraLabelQuery;
        return url;
    }

    private void selectTab(int index) {
        if (index < 0 || index >= TAB_PATHS.length) return;
        currentTab = index;
        updateTabUi(index);
        setHeader(index);
        webView.loadUrl(tabUrl(index));
    }

    private void reloadPage() {
        if (webView.getUrl() != null) {
            webView.reload();
        } else if (currentTab >= 0) {
            webView.loadUrl(tabUrl(currentTab));
        }
    }

    private void updateTabUi(int index) {
        for (int i = 0; i < tabViews.length; i++) {
            tabViews[i].setSelected(i == index);
        }
    }

    private void setHeader(int index) {
        if (index < 0 || index >= TAB_TITLES.length) return;
        screenTitle.setText(TAB_TITLES[index]);
        screenSubtitle.setText(TAB_SUBTITLES[index]);
    }

    private int tabIndexFromUrl(String url) {
        if (url == null) return -1;
        String path = Uri.parse(url).getPath();
        if (path == null) return -1;
        path = path.toLowerCase(Locale.ROOT);
        if (path.contains("ebayimport")) return 0;
        if (path.contains("meinepaketscheine")) return 2;
        if (path.contains("paketversand")
            || path.contains("paketschein")
            || path.contains("warenkorb")
            || path.contains("orderfinish")
            || path.contains("showfile")
            || path.contains("showdata")
            || path.contains("payment")) {
            return 1;
        }
        return -1;
    }

    private boolean handleDeepLink(Intent intent) {
        if (intent == null) return false;
        Uri data = intent.getData();
        if (data == null || !"sendpilot".equalsIgnoreCase(data.getScheme())
            || !"label".equalsIgnoreCase(data.getHost())) {
            return false;
        }
        android.net.Uri.Builder query = new android.net.Uri.Builder();
        boolean any = false;
        for (String key : new String[] {"laenge", "breite", "hoehe", "gewicht", "anzahl"}) {
            String value = data.getQueryParameter(key);
            if (value != null && value.matches("[0-9]{1,4}([.,][0-9]{1,2})?")) {
                query.appendQueryParameter(key, value.replace(',', '.'));
                any = true;
            }
        }
        extraLabelQuery = any && query.build().getEncodedQuery() != null ? query.build().getEncodedQuery() : "";
        selectTab(1);
        return true;
    }

    private static boolean isPortalHost(String host) {
        if (host == null) return false;
        String lower = host.toLowerCase(Locale.ROOT);
        return lower.equals("klick-n-schick.com") || lower.endsWith(".klick-n-schick.com");
    }

    private boolean handleNavigation(Uri uri) {
        if (uri == null) return false;
        String scheme = uri.getScheme() == null ? "" : uri.getScheme().toLowerCase(Locale.ROOT);
        String host = uri.getHost() == null ? "" : uri.getHost().toLowerCase(Locale.ROOT);

        if (scheme.equals("about") || scheme.equals("javascript") || scheme.equals("data") || scheme.equals("blob")) {
            return false;
        }
        if ("https".equals(scheme) && isPortalHost(host)) return false;
        if ("https".equals(scheme) && host.endsWith(".chromiumapp.org")) {
            completeAuth(uri.toString());
            return true;
        }
        if (authInProgress && "https".equals(scheme) && (host.equals("ebay.com") || host.endsWith(".ebay.com"))) {
            return false;
        }
        openExternal(uri.toString());
        return true;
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

    // --- Content-Script-Injektion & Auth-Rückweg ---------------------------

    private void injectPageScripts(WebView view, String url) {
        if (url == null) return;
        Uri uri = Uri.parse(url);
        if (!isPortalHost(uri.getHost())) return;

        String path = uri.getPath() == null ? "/" : uri.getPath().toLowerCase(Locale.ROOT);

        String css = loadAsset("mobile.css");
        String cssScript = "(function(){if(document.getElementById('sp-mobile-style'))return;"
            + "var h=document.head||document.getElementsByTagName('head')[0];if(!h)return;"
            + "var m=document.querySelector('meta[name=viewport]');"
            + "if(!m){m=document.createElement('meta');m.name='viewport';m.content='width=device-width, initial-scale=1';h.appendChild(m);}"
            + "var s=document.createElement('style');s.id='sp-mobile-style';s.textContent="
            + JSONObject.quote(css) + ";h.appendChild(s);})()";
        view.evaluateJavascript(cssScript, null);

        String bridge = loadBridgeScript();
        String klick = loadKlickScript();
        boolean withPdfLib = path.startsWith("/portal");
        view.evaluateJavascript(bridge, unused -> {
            if (withPdfLib) {
                String pdfLib = loadPdfLibScript();
                view.evaluateJavascript(pdfLib, unused2 ->
                    view.evaluateJavascript(klick, unused4 -> deliverPendingAuth(view)));
            } else {
                view.evaluateJavascript(klick, unused4 -> deliverPendingAuth(view));
            }
        });
    }

    private void deliverPendingAuth(WebView view) {
        if (pendingAuthError != null || pendingAuthCode != null) {
            String code = pendingAuthCode == null ? "" : pendingAuthCode;
            String error = pendingAuthError == null ? "" : pendingAuthError;
            pendingAuthCode = null;
            pendingAuthError = null;
            view.evaluateJavascript(
                "window.__spHandleAuthCode && window.__spHandleAuthCode("
                    + JSONObject.quote(code) + "," + JSONObject.quote(error) + ")",
                null
            );
        } else {
            view.evaluateJavascript("window.__spPushEbayStatus && window.__spPushEbayStatus()", null);
        }
    }

    void startAuthFlow(String url) {
        if (url == null || !url.startsWith("https://")) {
            toast("Ungültige eBay-Anmeldeadresse.");
            return;
        }
        if (settingsDialog != null && settingsDialog.isShowing()) settingsDialog.dismiss();
        authInProgress = true;
        authReturnUrl = webView.getUrl() != null ? webView.getUrl() : (currentTab >= 0 ? tabUrl(currentTab) : tabUrl(0));
        expectingAuthResult = true;
        webView.loadUrl(url);
    }

    private void completeAuth(String redirectUrl) {
        Uri uri = Uri.parse(redirectUrl);
        String code = uri.getQueryParameter("code");
        String error = uri.getQueryParameter("error_description");
        if (error == null || error.isEmpty()) error = uri.getQueryParameter("error");
        pendingAuthCode = code == null ? "" : code;
        pendingAuthError = error == null ? "" : error;
        authInProgress = false;
        String back = authReturnUrl != null ? authReturnUrl : (currentTab >= 0 ? tabUrl(currentTab) : tabUrl(0));
        authReturnUrl = null;
        webView.loadUrl(back);
    }

    private void cancelAuth() {
        authInProgress = false;
        pendingAuthCode = null;
        pendingAuthError = "Anmeldung abgebrochen.";
        String back = authReturnUrl != null ? authReturnUrl : (currentTab >= 0 ? tabUrl(currentTab) : tabUrl(0));
        authReturnUrl = null;
        webView.loadUrl(back);
    }

    // --- eBay-API-Einstellungen --------------------------------------------

    void showEbaySettingsDialog() {
        JSONObject config = readJsonPref(KEY_CONFIG);

        int pad = dp(20);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(pad, dp(4), pad, 0);

        TextView hint = new TextView(this);
        hint.setText("Zugang aus dem eBay-Entwicklerkonto (Produktions-Keyset). Die RuName nutzt die Rücksprung-URL der Extension.");
        hint.setTextSize(13);
        hint.setTextColor(getColor(R.color.muted));
        hint.setPadding(0, 0, 0, dp(10));
        content.addView(hint);

        EditText clientId = makeInput("App-ID (Client-ID)", config.optString("clientId", ""), false);
        content.addView(fieldLabel("App-ID (Client-ID)"));
        content.addView(clientId);

        EditText clientSecret = makeInput("Cert-ID (Client-Secret)", config.optString("clientSecret", ""), true);
        content.addView(fieldLabel("Cert-ID (Client-Secret)"));
        content.addView(clientSecret);

        EditText ruName = makeInput("RuName", config.optString("ruName", ""), false);
        content.addView(fieldLabel("RuName"));
        content.addView(ruName);

        content.addView(fieldLabel("Umgebung"));
        RadioGroup envGroup = new RadioGroup(this);
        envGroup.setOrientation(RadioGroup.HORIZONTAL);
        RadioButton prod = new RadioButton(this);
        prod.setId(View.generateViewId());
        prod.setText("Produktion");
        RadioButton sandbox = new RadioButton(this);
        sandbox.setId(View.generateViewId());
        sandbox.setText("Sandbox");
        envGroup.addView(prod);
        envGroup.addView(sandbox);
        if ("sandbox".equals(config.optString("env", "production"))) envGroup.check(sandbox.getId());
        else envGroup.check(prod.getId());
        content.addView(envGroup);

        Button save = new Button(this);
        save.setText("Speichern");
        save.setAllCaps(false);
        content.addView(withTopMargin(save, dp(12)));

        Button connect = new Button(this);
        connect.setText("Mit eBay verbinden");
        connect.setAllCaps(false);
        connect.setBackgroundTintList(ColorStateList.valueOf(getColor(R.color.brand_blue)));
        connect.setTextColor(getColor(R.color.surface));
        content.addView(withTopMargin(connect, dp(8)));

        Button disconnect = new Button(this);
        disconnect.setText("Verbindung trennen");
        disconnect.setAllCaps(false);
        content.addView(withTopMargin(disconnect, dp(4)));

        settingsStatus = new TextView(this);
        settingsStatus.setTextSize(13);
        settingsStatus.setTextColor(getColor(R.color.text));
        settingsStatus.setPadding(0, dp(10), 0, dp(4));
        settingsStatus.setText(formatEbayStatus(statusFromPrefs()));
        content.addView(settingsStatus);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(content);

        settingsDialog = new AlertDialog.Builder(this)
            .setTitle("eBay-API")
            .setView(scroll)
            .setNegativeButton("Schließen", null)
            .create();

        save.setOnClickListener(v -> {
            if (saveEbayConfig(clientId, clientSecret, ruName, envGroup, prod)) {
                toast("eBay-Zugang gespeichert.");
                webView.evaluateJavascript("window.__spPushEbayStatus && window.__spPushEbayStatus()", null);
            }
        });

        connect.setOnClickListener(v -> {
            if (!saveEbayConfig(clientId, clientSecret, ruName, envGroup, prod)) return;
            settingsStatus.setText("Weiterleitung zu eBay …");
            webView.evaluateJavascript("window.__spConnectEbay && window.__spConnectEbay()", null);
        });

        disconnect.setOnClickListener(v -> {
            getSharedPreferences(NativeBridge.PREFS, MODE_PRIVATE).edit().remove(KEY_TOKENS).apply();
            settingsStatus.setText("Verbindung getrennt. Nicht verbunden.");
            webView.evaluateJavascript("window.__spDisconnectEbay && window.__spDisconnectEbay()", null);
        });

        settingsDialog.show();
        webView.evaluateJavascript("window.__spPushEbayStatus && window.__spPushEbayStatus()", null);
    }

    private boolean saveEbayConfig(EditText clientId, EditText clientSecret, EditText ruName,
                                   RadioGroup envGroup, RadioButton prod) {
        String cid = clientId.getText().toString().trim();
        String secret = clientSecret.getText().toString().trim();
        String ru = ruName.getText().toString().trim();
        if (cid.isEmpty() || secret.isEmpty() || ru.isEmpty()) {
            toast("App-ID, Cert-ID und RuName sind Pflicht.");
            return false;
        }
        try {
            JSONObject config = new JSONObject();
            config.put("clientId", cid);
            config.put("clientSecret", secret);
            config.put("ruName", ru);
            config.put("env", envGroup.getCheckedRadioButtonId() == prod.getId() ? "production" : "sandbox");
            getSharedPreferences(NativeBridge.PREFS, MODE_PRIVATE)
                .edit().putString(KEY_CONFIG, config.toString()).apply();
            return true;
        } catch (Exception error) {
            toast("Speichern fehlgeschlagen: " + error.getMessage());
            return false;
        }
    }

    void updateEbayStatus(String json) {
        try {
            JSONObject status = new JSONObject(json == null ? "{}" : json);
            String text = formatEbayStatus(status);
            if (settingsStatus != null) settingsStatus.setText(text);
            if (expectingAuthResult) {
                expectingAuthResult = false;
                String error = status.optString("error", "");
                if (!error.isEmpty()) toast("eBay: " + error);
                else if (status.optBoolean("connected", false)) toast("Mit eBay verbunden.");
            }
        } catch (Exception error) {
            Log.w(TAG, "eBay-Status nicht lesbar", error);
        }
    }

    /** Status aus den gespeicherten Werten, falls die Seite noch keine Bridge geladen hat. */
    private JSONObject statusFromPrefs() {
        JSONObject config = readJsonPref(KEY_CONFIG);
        JSONObject tokens = readJsonPref(KEY_TOKENS);
        JSONObject status = new JSONObject();
        try {
            String scope = tokens.optString("scope", "");
            boolean write = false;
            for (String part : scope.split("\\s+")) {
                if ("https://api.ebay.com/oauth/api_scope/sell.fulfillment".equals(part)) write = true;
            }
            boolean connected = tokens.has("refreshToken") && !tokens.optString("refreshToken", "").isEmpty();
            status.put("configured", config.has("clientId") && config.has("clientSecret") && config.has("ruName"));
            status.put("connected", connected);
            status.put("hasWriteScope", write);
            status.put("needsReauth", connected && !write);
        } catch (Exception ignored) {
        }
        return status;
    }

    private String formatEbayStatus(JSONObject status) {
        String error = status.optString("error", "");
        if (!error.isEmpty()) return "Fehler: " + error;
        boolean configured = status.optBoolean("configured", false);
        boolean connected = status.optBoolean("connected", false);
        boolean write = status.optBoolean("hasWriteScope", false);
        if (!configured) return "Noch nicht eingerichtet. App-ID, Cert-ID und RuName eintragen.";
        if (!connected) return "Konfiguriert, aber nicht verbunden. Auf „Mit eBay verbinden“ tippen.";
        if (write) return "Verbunden mit Schreibrechten (Bestellungen lesen, Sendungen melden).";
        return "Verbunden, aber nur Lese-Rechte. Bitte neu verbinden.";
    }

    private JSONObject readJsonPref(String key) {
        try {
            String raw = getSharedPreferences(NativeBridge.PREFS, MODE_PRIVATE).getString(key, "");
            return raw == null || raw.isEmpty() ? new JSONObject() : new JSONObject(raw);
        } catch (Exception ignored) {
            return new JSONObject();
        }
    }

    private TextView fieldLabel(String text) {
        TextView label = new TextView(this);
        label.setText(text);
        label.setTextSize(12);
        label.setTextColor(getColor(R.color.muted));
        label.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        label.setPadding(0, dp(8), 0, dp(2));
        return label;
    }

    private EditText makeInput(String hint, String value, boolean password) {
        EditText edit = new EditText(this);
        edit.setHint(hint);
        edit.setText(value);
        edit.setSingleLine(true);
        edit.setTextSize(15);
        edit.setInputType(android.text.InputType.TYPE_CLASS_TEXT
            | (password ? android.text.InputType.TYPE_TEXT_VARIATION_PASSWORD : 0));
        return edit;
    }

    private View withTopMargin(View view, int topDp) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT
        );
        params.topMargin = topDp;
        view.setLayoutParams(params);
        return view;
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

    private String loadBridgeScript() {
        if (bridgeScript == null) bridgeScript = loadAsset("bridge.js");
        return bridgeScript;
    }

    private String loadKlickScript() {
        if (klickScript == null) klickScript = loadAsset("src/klick-n-schick.js");
        return klickScript;
    }

    private String loadPdfLibScript() {
        if (pdfLibScript == null) pdfLibScript = loadAsset("src/vendor/pdf-lib.min.js");
        return pdfLibScript;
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
        runOnUiThread(() -> Toast.makeText(this, message, Toast.LENGTH_SHORT).show());
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    @Override
    protected void onDestroy() {
        if (settingsDialog != null && settingsDialog.isShowing()) settingsDialog.dismiss();
        if (webView != null) {
            webView.removeJavascriptInterface("SendPilotNative");
            webView.destroy();
        }
        super.onDestroy();
    }
}
