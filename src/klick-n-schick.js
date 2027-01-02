/* Teil 1/2 – Klick-n-Schick PowerTools (Chrome-Extension-Variante)
 *
 * Portiert aus dem Userscript `Klick-n-Schick.user.js` v1.4.2.
 * Unterschiede zur Userscript-Fassung:
 *  - `GM_*`-APIs durch `chrome.storage.local` / `chrome.cookies` / `fetch` ersetzt
 *  - `pdf-lib` wird lokal gebündelt (`src/vendor/pdf-lib.min.js`) im Isolated World geladen
 *  - Maße aus URL-Parametern werden an SendPilot zurückgemeldet (gleiche Session)
 */

(function () {
    'use strict';

    // Verhindert Doppel-Injektion durch das alte Tampermonkey-Skript
    if (window.__knsPowerToolsLoaded) return;
    if (document.documentElement) document.documentElement.dataset.spKnsActive = '1';
    // Extension-APIs können in Sonderfällen (z. B. sehr früher Injektion, Sandbox-Scope)
    // fehlen. Dann läuft alles ohne Persistenz weiter, statt zu crashen.
    const extension = (typeof chrome !== 'undefined' && chrome.runtime && chrome.storage)
        ? chrome
        : null;

    // --- 1. Konfiguration & Persistente Speicherung ---
    const STORAGE_PREFIX = 'kns_powertools_';

    const defaults = {
        saveLogin: true,
        autoLogin: true,
        sessionKeepAlive: true,
        defaultSperrgutNo: true,
        urlDimensions: true,
        autoImportEbay: true,
        autoCheckout: true,
        alwaysDpd: true,
        autoDownloadPdf: true,
        autoCropPdf: true,
        autoPrintPdf: false,
        printFormat: 'a4_centered',
        enablePresets: true,
        enableCopyTools: true,
        autoCheckAGB: true,
        autoAcceptCookies: true,
        showPanel: false
    };

    const config = Object.assign({}, defaults);
    let configReady = false;

    function readLocalStorageValue(key, fallback) {
        try {
            const raw = localStorage.getItem(STORAGE_PREFIX + key);
            return raw !== null ? JSON.parse(raw) : fallback;
        } catch (e) {
            return fallback;
        }
    }

    function bootstrapConfig() {
        // 1. Sofort aus localStorage spiegeln (Extension-Storage ist asynchron)
        Object.keys(defaults).forEach((key) => {
            config[key] = readLocalStorageValue(key, defaults[key]);
        });

        // 2. Danach autoritativ aus chrome.storage.local laden und Änderungen live übernehmen
        if (!extension) {
            configReady = true;
            applyConfig();
            return;
        }
        try {
            chrome.storage.local.get(STORAGE_PREFIX + 'config', (result) => {
                const stored = result?.[STORAGE_PREFIX + 'config'];
                if (stored && typeof stored === 'object') {
                    Object.keys(defaults).forEach((key) => {
                        if (typeof stored[key] === 'boolean' || typeof stored[key] === 'string') {
                            config[key] = stored[key];
                        }
                    });
                }
                configReady = true;
                applyConfig();
            });

            chrome.storage.onChanged.addListener((changes, area) => {
                if (area !== 'local' || !changes[STORAGE_PREFIX + 'config']) return;
                const next = changes[STORAGE_PREFIX + 'config'].newValue || {};
                Object.keys(defaults).forEach((key) => {
                    if (key in next) config[key] = next[key];
                });
                applyConfig();
            });
        } catch (e) {
            configReady = true;
        }
    }

    const isIframe = window.self !== window.top;
    const currentPath = window.location.pathname.toLowerCase();

    // --- 2. URL-Parameter für Maße & Gewicht auslesen ---
    function parseDimensionParams(searchStr) {
        if (!searchStr) return null;
        const params = new URLSearchParams(searchStr);

        function getNum(keys) {
            for (const k of keys) {
                if (params.has(k)) {
                    const val = Number.parseFloat(String(params.get(k)).replace(',', '.'));
                    if (Number.isFinite(val) && val > 0) return val;
                }
            }
            return null;
        }

        const laenge = getNum(['laenge', 'länge', 'length', 'l']);
        const breite = getNum(['breite', 'width', 'b', 'w']);
        const hoehe = getNum(['hoehe', 'höhe', 'height', 'h']);
        const gewicht = getNum(['gewicht', 'weight', 'gew', 'g']);
        const anzahl = getNum(['anzahl', 'count', 'qty']);

        if (laenge || breite || hoehe || gewicht || anzahl) {
            return { laenge, breite, hoehe, gewicht, anzahl };
        }
        return null;
    }

    function resolveDimensions() {
        let dims = parseDimensionParams(window.location.search);
        if (dims) {
            try {
                sessionStorage.setItem('kns_active_dimensions', JSON.stringify(dims));
            } catch (e) {}
            return dims;
        }

        if (isIframe) {
            try {
                if (window.parent && window.parent.location) {
                    dims = parseDimensionParams(window.parent.location.search);
                    if (dims) return dims;
                }
            } catch (e) {}
        }

        try {
            const raw = sessionStorage.getItem('kns_active_dimensions');
            if (raw) return JSON.parse(raw);
        } catch (e) {}

        return null;
    }

    if (!isIframe) {
        const topDims = parseDimensionParams(window.location.search);
        if (topDims) {
            try {
                sessionStorage.setItem('kns_active_dimensions', JSON.stringify(topDims));
            } catch (e) {}
            // An SendPilot melden, damit die Verlaufseinträge vollständig bleiben
            try {
                if (extension) {
                    extension.runtime.sendMessage({ type: 'SENDPILOT_PACKAGE', package: topDims }, () => void extension.runtime.lastError);
                }
            } catch (e) {}
        }
    }

    // --- 3. UI-Hinweis-Banner (Toast) ---
    function showToast(message, type = 'info', duration = 3000, key = '') {
        const id = 'kns-toast-container';
        let container = document.getElementById(id);
        if (!container) {
            container = document.createElement('div');
            container.id = id;
            container.style.cssText = `
                position: fixed;
                bottom: 20px;
                right: 20px;
                z-index: 999999;
                display: flex;
                flex-direction: column;
                gap: 8px;
                pointer-events: none;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            `;
            document.body.appendChild(container);
        }

        const background = type === 'success' ? '#10b981' : type === 'warn' ? '#f59e0b' : '#1e40af';
        let toast = key ? document.getElementById(`kns-toast-${key}`) : null;
        if (toast) {
            if (toast._knsHideTimer) clearTimeout(toast._knsHideTimer);
            if (toast._knsRemoveTimer) clearTimeout(toast._knsRemoveTimer);
            toast.style.background = background;
            toast.style.opacity = '1';
            toast.style.transform = 'translateY(0)';
        } else {
            toast = document.createElement('div');
            if (key) toast.id = `kns-toast-${key}`;
            toast.style.cssText = `
                pointer-events: auto;
                background: ${background};
                color: #ffffff;
                padding: 9px 14px;
                border-radius: 6px;
                box-shadow: 0 4px 12px rgba(0,0,0,0.25);
                font-size: 13px;
                font-weight: 500;
                display: flex;
                align-items: center;
                gap: 10px;
                opacity: 0;
                transform: translateY(10px);
                transition: all 0.25s ease-out;
            `;
            container.appendChild(toast);
            requestAnimationFrame(() => {
                toast.style.opacity = '1';
                toast.style.transform = 'translateY(0)';
            });
        }
        toast.innerHTML = `<span>⚡ <strong>Klick-n-Schick:</strong> ${message}</span>`;

        toast._knsHideTimer = setTimeout(() => {
            toast.style.opacity = '0';
            toast.style.transform = 'translateY(10px)';
            toast._knsRemoveTimer = setTimeout(() => toast.remove(), 300);
        }, duration);
    }

    // --- 4. Zugriff auf lokal gebündelte pdf-lib (src/vendor/pdf-lib.min.js) ---
    function loadPdfLib() {
        const lib = window.PDFLib || (typeof PDFLib !== 'undefined' ? PDFLib : null);
        if (lib) return Promise.resolve(lib);
        return Promise.reject(new Error('pdf-lib ist nicht geladen (src/vendor/pdf-lib.min.js fehlt)'));
    }

    // --- Feature-Platzhalter, siehe Teil 2 ---
    const features = {
        ready: false,
        apply() {}
    };

    function applyConfig() {
        // Erst laufen lassen, wenn Teil 2 alle Funktionen definiert hat
        if (!features.ready) return;
        try {
            features.apply();
        } catch (error) {
            console.warn('[Klick-n-Schick] applyConfig:', error);
        }
    }

    bootstrapConfig();

    // Weiter in Teil 2
    window.__knsPowerToolsLoaded = true;
    window.__knsPowerTools = {
        loadPdfLib,
        showToast,
        resolveDimensions,
        features,
        config,
        defaults,
        isIframe,
        currentPath,
        extension
    };
})();
/* Teil 2/2 – Klick-n-Schick PowerTools (Chrome-Extension-Variante)
 *
 * Feature-Blöcke 4–16, übernommen aus dem Userscript v1.4.2.
 * Nötige Anpassungen: chrome.storage / chrome.cookies statt GM_*, lokal gebündelte pdf-lib,
 * Konfigurations-Sync über den Storage-Listener aus Teil 1.
 */

(function () {
    'use strict';

    const api = window.__knsPowerTools;
    if (!api) return;

    const {
        loadPdfLib,
        showToast,
        resolveDimensions,
        config,
        isIframe,
        currentPath,
        extension
    } = api;

    // --- Persistenz-Helfer (Ersatz für GM_setValue/GM_getValue) ---
    const CONFIG_KEY = 'kns_powertools_config';
    const CRED_KEY = 'kns_powertools_credentials';

    function saveConfig() {
        try {
            const value = {};
            Object.keys(api.defaults).forEach((key) => {
                value[key] = config[key];
            });
            extension?.storage.local.set({ [CONFIG_KEY]: value });
        } catch (e) {
            console.warn('[Klick-n-Schick] saveConfig:', e);
        }
    }

    function saveCredentials(creds) {
        try {
            extension?.storage.local.set({ [CRED_KEY]: creds });
        } catch (e) {}
        try {
            sessionStorage.setItem('kns_credentials_cached', JSON.stringify(creds));
        } catch (e) {}
        savedCredentials = creds;
    }

    function removeCredentials() {
        savedCredentials = null;
        try {
            extension?.storage.local.remove(CRED_KEY);
        } catch (e) {}
        try {
            sessionStorage.removeItem('kns_credentials_cached');
        } catch (e) {}
    }

    // Zugangsdaten: sofort aus dem sessionStorage (synchron), danach aus chrome.storage.local
    let savedCredentials = null;
    try {
        const cached = sessionStorage.getItem('kns_credentials_cached');
        if (cached) savedCredentials = JSON.parse(cached);
    } catch (e) {}

    try {
        extension?.storage.local.get(CRED_KEY, (result) => {
            const stored = result?.[CRED_KEY];
            if (stored && stored.username) {
                savedCredentials = stored;
                try {
                    sessionStorage.setItem('kns_credentials_cached', JSON.stringify(stored));
                } catch (e) {}
                setupLoginEnhancements();
            }
        });

        extension?.storage.onChanged.addListener((changes, area) => {
            if (area !== 'local' || !changes[CRED_KEY]) return;
            const next = changes[CRED_KEY].newValue || null;
            savedCredentials = next;
            try {
                if (next) sessionStorage.setItem('kns_credentials_cached', JSON.stringify(next));
                else sessionStorage.removeItem('kns_credentials_cached');
            } catch (e) {}
        });
    } catch (e) {}

    // --- 4. FEATURE: Login speichern & lückenloser Auto-Login ---
    function bindLogoutCooldown() {
        if (isIframe) return;
        const logoutBtn = document.querySelector('#ContentPlaceHolder1_loginpanel_btnLogout, input[name*="btnLogout"]');
        if (logoutBtn && logoutBtn.dataset.knsLogoutBound !== 'true') {
            logoutBtn.dataset.knsLogoutBound = 'true';
            logoutBtn.addEventListener('click', () => {
                try {
                    sessionStorage.setItem('kns_manual_logout', '1');
                } catch (e) {}
            });
        }
    }

    let postLoginRedirectInFlight = false;

    function isRedirectablePortalUrl(url) {
        if (!url || typeof url !== 'string') return false;
        if (!/^https?:\/\/(www\.)?klick-n-schick\.com\/portal\/.+/i.test(url)) return false;
        if (/\/portal\/(default\.aspx|login(\.aspx)?)?([?#].*)?$/i.test(url)) return false;
        return true;
    }

    function extractReturnUrl(search) {
        try {
            const params = new URLSearchParams(search || '');
            const raw = params.get('ReturnUrl') || params.get('returnurl') || params.get('returnUrl');
            if (!raw) return null;
            const resolved = new URL(raw, window.location.origin).href;
            return isRedirectablePortalUrl(resolved) ? resolved : null;
        } catch (e) {
            return null;
        }
    }

    function normalizePortalUrl(url) {
        try {
            const parsed = new URL(url, window.location.origin);
            return `${parsed.pathname.toLowerCase().replace(/\/+$/, '')}${parsed.search}`;
        } catch (e) {
            return String(url || '').toLowerCase();
        }
    }

    function handlePostLoginRedirect() {
        if (isIframe || postLoginRedirectInFlight) return;
        const isLoggedIn = !!document.querySelector('#ContentPlaceHolder1_loginpanel_btnLogout, input[name*="btnLogout"]');
        if (!isLoggedIn) {
            const targetUrl = isRedirectablePortalUrl(window.location.href)
                ? window.location.href
                : extractReturnUrl(window.location.search);
            if (targetUrl) {
                try {
                    sessionStorage.setItem('kns_intended_destination', targetUrl);
                } catch (e) {}
            }
            return;
        }

        bindLogoutCooldown();
        try {
            sessionStorage.removeItem('kns_manual_logout');
        } catch (e) {}

        const intended = (() => {
            try { return sessionStorage.getItem('kns_intended_destination'); } catch (e) { return null; }
        })();
        if (intended) {
            try { sessionStorage.removeItem('kns_intended_destination'); } catch (e) {}
            if (isRedirectablePortalUrl(intended)) {
                try { extension?.storage?.local?.remove('kns_pending_destination'); } catch (e) {}
                if (normalizePortalUrl(window.location.href) !== normalizePortalUrl(intended)) {
                    postLoginRedirectInFlight = true;
                    showToast('⚡ Zurück zum gewünschten Bereich...', 'info', 1500);
                    setTimeout(() => {
                        window.location.replace(intended);
                    }, 250);
                }
                return;
            }
        }

        if (extension?.storage?.local) {
            postLoginRedirectInFlight = true;
            try {
                extension.storage.local.get('kns_pending_destination', (data) => {
                    const pending = data?.kns_pending_destination;
                    if (!pending?.url || Date.now() - (pending.ts || 0) > 300000) {
                        if (pending) {
                            try { extension.storage.local.remove('kns_pending_destination'); } catch (e) {}
                        }
                        postLoginRedirectInFlight = false;
                        return;
                    }
                    try { extension.storage.local.remove('kns_pending_destination'); } catch (e) {}
                    if (isRedirectablePortalUrl(pending.url) && normalizePortalUrl(window.location.href) !== normalizePortalUrl(pending.url)) {
                        let label = pending.url;
                        try { label = new URL(pending.url).pathname; } catch (e) {}
                        showToast('⚡ Weiter zu ' + label + '...', 'info', 1500);
                        setTimeout(() => {
                            window.location.replace(pending.url);
                        }, 250);
                    } else {
                        postLoginRedirectInFlight = false;
                    }
                });
            } catch (e) {
                postLoginRedirectInFlight = false;
            }
        }
    }

    function setupLoginEnhancements() {
        handlePostLoginRedirect();
        if (!config.saveLogin) return;

        const userInputs = document.querySelectorAll(`
            input[name*="txtBenutzername"],
            input[id*="txtBenutzername"],
            input.textloginuser
        `);
        const passInputs = document.querySelectorAll(`
            input[name*="txtPasswort"],
            input[id*="txtPasswort"],
            input.textloginpass
        `);

        if (userInputs.length === 0 || passInputs.length === 0) return;

        userInputs.forEach((userInput, idx) => {
            const passInput = passInputs[idx] || passInputs[0];
            const form = userInput.closest('form');

            userInput.setAttribute('autocomplete', 'username');
            passInput.setAttribute('autocomplete', 'current-password');
            if (form) form.setAttribute('autocomplete', 'on');

            const savedCreds = savedCredentials;
            if (savedCreds && savedCreds.username && userInput.dataset.knsCredsApplied !== 'true') {
                userInput.dataset.knsCredsApplied = 'true';
                if (!userInput.value) {
                    userInput.value = savedCreds.username;
                    userInput.dispatchEvent(new Event('input', { bubbles: true }));
                    userInput.dispatchEvent(new Event('change', { bubbles: true }));
                }
                if (savedCreds.password && !passInput.value) {
                    passInput.value = savedCreds.password;
                    passInput.dispatchEvent(new Event('input', { bubbles: true }));
                    passInput.dispatchEvent(new Event('change', { bubbles: true }));
                }

                // Lückenloser Auto-Login im Top-Frame (nicht nach manuellem Logout)
                const manualLogout = sessionStorage.getItem('kns_manual_logout') === '1';
                if (!isIframe && !manualLogout && config.autoLogin && savedCreds.username && savedCreds.password) {
                    const submitBtn = document.querySelector(`
                        #ContentPlaceHolder1_loginpanel_btnLogin,
                        input[type="submit"][name*="btnLogin"],
                        input[type="submit"][id*="btnLogin"],
                        input[type="submit"][value*="anmelden" i]
                    `);
                    const lblError = document.querySelector('#ContentPlaceHolder1_loginpanel_lblError');
                    const hasError = lblError && lblError.innerText.trim().length > 0;
                    const alreadyLoggedIn = !!document.querySelector('#ContentPlaceHolder1_loginpanel_btnLogout, input[name*="btnLogout"]');

                    if (submitBtn && !alreadyLoggedIn && !hasError) {
                        const lastAttempt = Number.parseInt(sessionStorage.getItem('kns_last_autologin_time') || '0', 10);
                        const now = Date.now();
                        // 8 Sekunden Throttle gegen Endlosschleifen
                        if (now - lastAttempt > 8000) {
                            sessionStorage.setItem('kns_last_autologin_time', String(now));

                            const currentHref = window.location.href;
                            const targetUrl = isRedirectablePortalUrl(currentHref)
                                ? currentHref
                                : extractReturnUrl(window.location.search);
                            if (targetUrl) {
                                sessionStorage.setItem('kns_intended_destination', targetUrl);
                            }

                            showToast('⚡ Automatischer Login läuft...', 'info', 1500);
                            setTimeout(() => {
                                submitBtn.click();
                            }, 350);
                        }
                    }
                }
            }

            if (userInput.dataset.knsInitialized === 'true') return;
            userInput.dataset.knsInitialized = 'true';

            const container = document.createElement('div');
            container.className = 'kns-login-save-wrapper';
            container.style.cssText = `
                margin: 6px 0 8px 0;
                font-size: 12px;
                color: #2c5282;
                display: flex;
                align-items: center;
                gap: 6px;
                user-select: none;
            `;

            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.id = `kns_save_cred_${idx}`;
            checkbox.style.cursor = 'pointer';
            checkbox.checked = true;

            const label = document.createElement('label');
            label.htmlFor = checkbox.id;
            label.textContent = 'Zugangsdaten merken (SendPilot Auto-Fill)';
            label.style.cursor = 'pointer';
            label.style.fontWeight = '600';

            container.appendChild(checkbox);
            container.appendChild(label);

            if (savedCreds && savedCreds.username) {
                const deleteLink = document.createElement('a');
                deleteLink.href = '#';
                deleteLink.textContent = '[Löschen]';
                deleteLink.style.cssText = 'color:#e53e3e;text-decoration:underline;margin-left:6px;cursor:pointer;';
                deleteLink.title = 'Gespeicherte Zugangsdaten aus SendPilot entfernen';
                deleteLink.addEventListener('click', (e) => {
                    e.preventDefault();
                    if (confirm('Gespeicherte Zugangsdaten wirklich entfernen?')) {
                        removeCredentials();
                        userInput.value = '';
                        passInput.value = '';
                        deleteLink.remove();
                        showToast('Zugangsdaten gelöscht', 'warn');
                    }
                });
                container.appendChild(deleteLink);
            }

            const parentRow = passInput.closest('tr, li, div');
            if (parentRow && parentRow.parentNode) {
                parentRow.parentNode.insertBefore(container, parentRow.nextSibling);
            } else {
                passInput.after(container);
            }

            const saveHandler = () => {
                if (checkbox.checked && userInput.value.trim() && passInput.value) {
                    saveCredentials({
                        username: userInput.value.trim(),
                        password: passInput.value
                    });
                } else if (!checkbox.checked) {
                    removeCredentials();
                }
            };

            const submitBtn = form?.querySelector('#ContentPlaceHolder1_loginpanel_btnLogin, input[type="submit"][name*="btnLogin"], input.btncheck, input.btncheckblue');
            if (submitBtn) {
                submitBtn.addEventListener('click', saveHandler);
            }
            if (form) {
                form.addEventListener('submit', saveHandler);
            }
        });
    }

    // --- 4.5 FEATURE: Session Keep-Alive & Cookie-Persistenz ---
    function setupSessionKeepAlive() {
        if (window._knsKeepAliveStarted || isIframe) return;
        window._knsKeepAliveStarted = true;

        // Alle 8 Minuten Hintergrund-Request senden, damit die ASP.NET-Session (20 min Timeout) nicht verfällt
        const KEEP_ALIVE_INTERVAL = 8 * 60 * 1000;

        setInterval(async () => {
            if (!config.sessionKeepAlive) return;
            const isLoggedIn = !!document.querySelector('#ContentPlaceHolder1_loginpanel_btnLogout, input[name*="btnLogout"]');
            if (!isLoggedIn) return;

            try {
                await fetch('/portal/', {
                    method: 'GET',
                    credentials: 'same-origin',
                    headers: { 'X-Requested-With': 'XMLHttpRequest' },
                    cache: 'no-store'
                });
                console.log('[KnS] Session Keep-Alive Ping erfolgreich gesendet');
            } catch (err) {
                console.warn('[KnS] Session Keep-Alive fehlgeschlagen:', err);
            }
        }, KEEP_ALIVE_INTERVAL);

        persistCookiesLongTerm();
    }

    function persistCookiesLongTerm() {
        if (config.autoAcceptCookies) {
            try {
                const expires = 'expires=' + new Date(Date.now() + 365 * 86400000).toUTCString();
                document.cookie = `bpscookiesaccept=1; path=/; ${expires}; SameSite=Lax`;
                document.cookie = `bpscookiesfunktional=1; path=/; ${expires}; SameSite=Lax`;
                document.cookie = `bpscookiesstatistiken=1; path=/; ${expires}; SameSite=Lax`;
                document.cookie = `bpscookiesmarketing=1; path=/; ${expires}; SameSite=Lax`;
            } catch (e) {}
        }

        if (config.sessionKeepAlive) {
            try {
                if (extension) {
                    extension.runtime.sendMessage({ type: 'SENDPILOT_PERSIST_COOKIES' }, () => void extension.runtime.lastError);
                }
            } catch (e) {}
        }
    }

    // --- 5. FEATURE: Sperrgut standardmäßig auf NEIN ---
    function setupDefaultSperrgutNo() {
        if (!config.defaultSperrgutNo) return;

        const rbYes = document.querySelector('#ContentPlaceHolder1_rbSperrgutYes');
        const rbNo = document.querySelector('#ContentPlaceHolder1_rbSperrgutNo');
        const hfSperrgut = document.querySelector('#ContentPlaceHolder1_hfSperrgut');

        if (rbNo && !rbNo.checked) {
            rbNo.checked = true;
            if (rbYes) rbYes.checked = false;
            if (hfSperrgut) hfSperrgut.value = 'false';

            rbNo.dispatchEvent(new Event('change', { bubbles: true }));

            if (window.$) {
                try {
                    window.$('#ContentPlaceHolder1_rbSperrgutNo').prop('checked', true).trigger('change');
                    window.$('#ContentPlaceHolder1_hfSperrgut').val('false');
                } catch (e) {}
            }
        }
    }

    // --- 6. POPUP-HÖHE ANPASSEN (Kein Abschneiden mehr!) ---
    function fixPopupHeight() {
        if (!isIframe) return;
        try {
            document.body.style.setProperty('overflow-y', 'auto', 'important');
            document.documentElement.style.setProperty('overflow-y', 'auto', 'important');

            if (window.parent && window.parent.document) {
                const pc = window.parent.document.querySelector('.popupcontent');
                const iframe = window.parent.document.querySelector('.popupcontent iframe');
                if (pc && iframe) {
                    pc.style.setProperty('min-height', '520px', 'important');
                    iframe.style.setProperty('min-height', '520px', 'important');
                    iframe.style.setProperty('height', '520px', 'important');
                }
            }
        } catch (e) {}
    }

    // Auf der Hauptseite Modal-Container für Packstücke vergrößern
    function ensureParentPopupHeight() {
        if (isIframe) return;
        const pc = document.querySelector('.popupcontent');
        const iframe = pc?.querySelector('iframe');
        if (pc && iframe) {
            const src = (iframe.getAttribute('src') || iframe.src || '').toLowerCase();
            if (src.includes('packstueck') || src.includes('addpack') || src === '' || src === 'about:blank') {
                const currentH = Number.parseInt(pc.style.height || iframe.getAttribute('height') || '0', 10);
                if (currentH < 520) {
                    pc.style.setProperty('min-height', '520px', 'important');
                    iframe.style.setProperty('min-height', '520px', 'important');
                    iframe.style.setProperty('height', '520px', 'important');
                }
            }
        }
    }

    // --- 7. FEATURE: 1-Klick Paket-Presets (LEGO RTS Kartons) ---
    function setupPresetsInPopup() {
        if (!config.enablePresets) return;

        const txtLaenge = document.querySelector('#ContentPlaceHolder1_txtpoplaenge, .txtpoplaenge');
        const txtBreite = document.querySelector('#ContentPlaceHolder1_txtpopbreite, .txtpopbreite');
        const txtHoehe = document.querySelector('#ContentPlaceHolder1_txtpophoehe, .txtpophoehe');
        const txtGewicht = document.querySelector('#ContentPlaceHolder1_txtpopgewicht, .txtpopgewicht');

        if (!txtLaenge || !txtBreite || !txtHoehe || document.getElementById('kns-presets-toolbar')) return;

        // Overflow-Sicherung im Iframe
        try {
            document.body.style.overflowY = 'auto';
            document.documentElement.style.overflowY = 'auto';
        } catch (e) {}

        const toolbar = document.createElement('div');
        toolbar.id = 'kns-presets-toolbar';
        toolbar.style.cssText = `
            margin: 4px 0 8px 0;
            padding: 5px 8px;
            background: #f0fdf4;
            border: 1px solid #bbf7d0;
            border-radius: 6px;
            display: flex;
            align-items: center;
            flex-wrap: wrap;
            gap: 5px;
            font-size: 11px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        `;

        const label = document.createElement('span');
        label.style.cssText = 'font-weight: 700; color: #15803d; margin-right: 2px; white-space: nowrap;';
        label.textContent = '📦 LEGO-Presets:';
        toolbar.appendChild(label);

        // RTS-Kartonmaße wie gewünscht
        const presets = [
            { label: 'Klein (30×20×15 / 1kg)', l: 30, b: 20, h: 15, g: 1.0, title: 'Kleine Sets / Speed Champions' },
            { label: 'Mittel (60×39×10 / 2.5kg)', l: 60, b: 39, h: 10, g: 2.5, title: 'AT-AT 75288 u. ä. (OVP ca. 58,2×37,8×8,7)' },
            { label: 'Groß / UCS (59×49×18 / 5kg)', l: 59, b: 49, h: 18, g: 5.0, title: 'Motorisierter Leuchtturm / Ideas Sets' },
            { label: 'XL / Titanic (60×50×39 / 12kg)', l: 60, b: 50, h: 39, g: 12.0, title: 'Titanic, Millennium Falcon (große RTS)' }
        ];

        presets.forEach((preset) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.textContent = preset.label;
            btn.title = preset.title;
            btn.style.cssText = `
                background: #ffffff;
                color: #166534;
                border: 1px solid #86efac;
                padding: 3px 6px;
                border-radius: 4px;
                cursor: pointer;
                font-weight: 600;
                font-size: 11px;
                transition: all 0.15s ease;
                white-space: nowrap;
            `;
            btn.addEventListener('mouseenter', () => {
                btn.style.background = '#dcfce7';
                btn.style.borderColor = '#4ade80';
            });
            btn.addEventListener('mouseleave', () => {
                btn.style.background = '#ffffff';
                btn.style.borderColor = '#86efac';
            });
            btn.addEventListener('click', (e) => {
                e.preventDefault();
                txtLaenge.value = String(preset.l);
                txtBreite.value = String(preset.b);
                txtHoehe.value = String(preset.h);
                if (txtGewicht) txtGewicht.value = String(preset.g);

                [txtLaenge, txtBreite, txtHoehe, txtGewicht].forEach((el) => {
                    if (el) {
                        el.dispatchEvent(new Event('input', { bubbles: true }));
                        el.dispatchEvent(new Event('keyup', { bubbles: true }));
                        el.dispatchEvent(new Event('change', { bubbles: true }));
                        el.dispatchEvent(new Event('blur', { bubbles: true }));
                    }
                });

                if (typeof window.tryCalc === 'function') {
                    try { window.tryCalc(); } catch (err) {}
                }

                // Sperrgut auf NEIN belassen
                setupDefaultSperrgutNo();
                fixPopupHeight();

                const origText = btn.textContent;
                btn.textContent = '✓ Gesetzt';
                btn.style.background = '#15803d';
                btn.style.color = '#fff';
                setTimeout(() => {
                    btn.textContent = origText;
                    btn.style.background = '#ffffff';
                    btn.style.color = '#166534';
                }, 1000);
            });
            toolbar.appendChild(btn);
        });

        const target = txtLaenge.closest('table') || txtLaenge.closest('div');
        if (target && target.parentNode) {
            target.parentNode.insertBefore(toolbar, target);
        }

        // Direkt nach Einfügen Höhe im Parent nachjustieren
        fixPopupHeight();
        setTimeout(fixPopupHeight, 200);
    }

    // --- 8. FEATURE: Maße aus URL übernehmen ---
    function applyDimensions() {
        if (!config.urlDimensions) return;
        const dims = resolveDimensions();
        if (!dims) return;

        const txtHoehe = document.querySelector('#ContentPlaceHolder1_txtpophoehe, .txtpophoehe');
        const txtBreite = document.querySelector('#ContentPlaceHolder1_txtpopbreite, .txtpopbreite');
        const txtLaenge = document.querySelector('#ContentPlaceHolder1_txtpoplaenge, .txtpoplaenge');
        const txtGewicht = document.querySelector('#ContentPlaceHolder1_txtpopgewicht, .txtpopgewicht');
        const ddlAnzahl = document.querySelector('#ContentPlaceHolder1_ddlAnzahl');

        let filled = false;

        function fillInput(el, val) {
            if (!el || val === null || val === undefined) return;
            const current = el.value ? Number.parseFloat(el.value.replace(',', '.')) : null;
            if (current !== val) {
                el.value = String(val);
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('keyup', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
                el.dispatchEvent(new Event('blur', { bubbles: true }));
                filled = true;
            }
        }

        if (txtHoehe && dims.hoehe) fillInput(txtHoehe, dims.hoehe);
        if (txtBreite && dims.breite) fillInput(txtBreite, dims.breite);
        if (txtLaenge && dims.laenge) fillInput(txtLaenge, dims.laenge);
        if (txtGewicht && dims.gewicht) fillInput(txtGewicht, dims.gewicht);
        if (ddlAnzahl && dims.anzahl) {
            ddlAnzahl.value = String(dims.anzahl);
            ddlAnzahl.dispatchEvent(new Event('change', { bubbles: true }));
            filled = true;
        }

        if (filled) {
            if (typeof window.tryCalc === 'function') {
                try {
                    window.tryCalc();
                } catch (e) {}
            }
            setupDefaultSperrgutNo();
            fixPopupHeight();
            showToast(`Maße eingetragen: ${dims.laenge || '?'}×${dims.breite || '?'}×${dims.hoehe || '?'} cm, ${dims.gewicht || '?'} kg`, 'success');
        }

        const rows = document.querySelectorAll('tr.ebaypakdatarow');
        rows.forEach((row) => {
            const dataid = row.getAttribute('dataid');
            if (!dataid) return;

            const l = document.querySelector(`#laenge_${dataid}`);
            const b = document.querySelector(`#breite_${dataid}`);
            const h = document.querySelector(`#hoehe_${dataid}`);
            const g = document.querySelector(`#gewicht_${dataid}`);

            if (l && dims.laenge && (!l.value || l.value === '0')) fillInput(l, dims.laenge);
            if (b && dims.breite && (!b.value || b.value === '0')) fillInput(b, dims.breite);
            if (h && dims.hoehe && (!h.value || h.value === '0')) fillInput(h, dims.hoehe);
            if (g && dims.gewicht && (!g.value || g.value === '0')) fillInput(g, dims.gewicht);
        });
    }

    function patchPopupOpenerLinks() {
        const dims = resolveDimensions();

        const addLinks = document.querySelectorAll('.hlPaketAdd, a.pakadd');
        addLinks.forEach((link) => {
            if (link.dataset.knsPatched === 'true') return;
            link.dataset.knsPatched = 'true';

            link.addEventListener('click', () => {
                setTimeout(() => {
                    const iframe = document.querySelector('.popupcontent iframe');
                    const pc = document.querySelector('.popupcontent');
                    if (pc && iframe) {
                        pc.style.height = '510px';
                        iframe.style.height = '510px';
                        iframe.setAttribute('height', '510');
                    }
                    if (dims && iframe && iframe.src && !iframe.src.includes('laenge=')) {
                        const url = new URL(iframe.src, window.location.href);
                        if (dims.laenge) url.searchParams.set('laenge', dims.laenge);
                        if (dims.breite) url.searchParams.set('breite', dims.breite);
                        if (dims.hoehe) url.searchParams.set('hoehe', dims.hoehe);
                        if (dims.gewicht) url.searchParams.set('gewicht', dims.gewicht);
                        if (dims.anzahl) url.searchParams.set('anzahl', dims.anzahl);
                        iframe.src = url.toString();
                    }
                }, 50);
            }, true);
        });
    }

    // --- 9. FEATURE: eBay automatisch importieren ---
    function setupAutoEbayImport() {
        if (!config.autoImportEbay || isIframe) return;
        if (!currentPath.includes('ebayimport')) return;

        const importBtn = document.querySelector('#ContentPlaceHolder1_btnImport');
        if (!importBtn) return;

        const now = Date.now();
        const lastImport = Number.parseInt(sessionStorage.getItem('kns_last_ebay_autoimport') || '0', 10);
        if (now - lastImport < 45000) return;

        sessionStorage.setItem('kns_last_ebay_autoimport', String(now));
        showToast('eBay-Verkäufe werden automatisch importiert...', 'info');

        setTimeout(() => {
            if (importBtn && !importBtn.disabled) {
                importBtn.click();
            }
        }, 600);
    }

    // --- 10. FEATURE: Immer DPD als Versanddienstleister vorauswählen ---
    let dpdPostBackTimer = null;

    function setupAlwaysDpd() {
        if (!config.alwaysDpd) return;

        const isInsideModal = (el) => Boolean(el && el.closest && el.closest('#kns-powertools-modal'));
        const getItemText = (el) => ((el && (el.innerText || el.textContent)) || '').toUpperCase();
        const hasPostBackHandler = (el) => {
            if (!el || !el.getAttribute) return false;
            const onClick = el.getAttribute('onclick') || '';
            const onChange = el.getAttribute('onchange') || '';
            const href = el.getAttribute('href') || '';
            const matches = (s) => s.includes('__doPostBack') || s.includes('WebForm_DoPostBackWithOptions');
            return matches(onClick) || matches(onChange) || matches(href);
        };

        let selectedCount = 0;
        let pendingPostBack = false;

        // 1) Alle Versandmethoden-Kacheln (div.methodesitem) paketweise gruppieren
        //    (funktioniert sowohl bei Einzelpaketen als auch bei Multi-Paket-Tabellen wie /portal/ebayimport)
        const allMethodItems = Array.from(document.querySelectorAll('div.methodesitem'))
            .filter((item) => !isInsideModal(item));

        const methodGroups = new Map();
        allMethodItems.forEach((item) => {
            const radio = item.querySelector('input[type="radio"]');
            const groupKey = (radio && radio.name)
                ? `radio:${radio.name}`
                : (item.parentElement || item.closest('td, tr, [id*="divMethoden"]') || document.body);
            if (!methodGroups.has(groupKey)) methodGroups.set(groupKey, []);
            methodGroups.get(groupKey).push(item);
        });

        const isMethodItemSelected = (item) => {
            if (item.classList.contains('methodesitem_sel')) return true;
            const radio = item.querySelector('input[type="radio"]');
            return Boolean(radio && radio.checked);
        };

        for (const items of methodGroups.values()) {
            const groupHasDpdSelected = items.some((item) =>
                isMethodItemSelected(item) && getItemText(item).includes('DPD')
            );
            if (groupHasDpdSelected) continue;

            const dpdItem = items.find((item) => {
                if (!getItemText(item).includes('DPD')) return false;
                if (item.classList.contains('disabled')) return false;
                const radio = item.querySelector('input[type="radio"]');
                return !(radio && radio.disabled);
            });
            if (!dpdItem) continue;

            const tries = Number(dpdItem.dataset.knsDpdTries || '0');
            if (tries >= 2) continue;
            dpdItem.dataset.knsDpdTries = String(tries + 1);

            const radio = dpdItem.querySelector('input[type="radio"]');
            const tileHasPostBack = hasPostBackHandler(dpdItem);
            const radioHasPostBack = hasPostBackHandler(radio);
            const triggersPostBack = tileHasPostBack || radioHasPostBack;
            if (radioHasPostBack && radio && !radio.disabled) {
                radio.click();
            } else {
                dpdItem.click();
                if (!triggersPostBack && radio && !radio.checked && !radio.disabled && !dpdItem.classList.contains('methodesitem_sel')) {
                    radio.click();
                }
            }
            selectedCount += 1;

            if (triggersPostBack) {
                pendingPostBack = true;
                break;
            }
        }

        // 2) Fallback: Radio-Gruppen außerhalb von div.methodesitem (pro Radio-Name / Paket)
        if (!pendingPostBack) {
            const radioGroups = new Map();
            document.querySelectorAll('input[type="radio"]').forEach((radio) => {
                if (isInsideModal(radio)) return;
                if (radio.closest && radio.closest('div.methodesitem')) return;
                const key = radio.name || `__unnamed_${radio.id || radioGroups.size}`;
                if (!radioGroups.has(key)) radioGroups.set(key, []);
                radioGroups.get(key).push(radio);
            });

            const getRadioOptionText = (radio) => {
                const parts = [radio.value || '', radio.id || ''];
                if (radio.id) {
                    const escapedId = (typeof CSS !== 'undefined' && typeof CSS.escape === 'function')
                        ? CSS.escape(radio.id)
                        : radio.id.replace(/([^\w-])/g, '\\$1');
                    const label = document.querySelector(`label[for="${escapedId}"]`);
                    if (label) parts.push(label.innerText || label.textContent || '');
                }
                const parentLabel = radio.closest && radio.closest('label');
                if (parentLabel) parts.push(parentLabel.innerText || parentLabel.textContent || '');
                const row = radio.closest && radio.closest('tr, li, div');
                if (row && row.querySelectorAll('input[type="radio"]').length === 1) {
                    parts.push(row.innerText || row.textContent || '');
                }
                return parts.join(' ').toUpperCase();
            };

            for (const radios of radioGroups.values()) {
                const hasDpdChecked = radios.some((r) => r.checked && getRadioOptionText(r).includes('DPD'));
                if (hasDpdChecked) continue;

                const dpdRadio = radios.find((r) => !r.disabled && getRadioOptionText(r).includes('DPD'));
                if (!dpdRadio) continue;

                const tries = Number(dpdRadio.dataset.knsDpdTries || '0');
                if (tries >= 2) continue;
                dpdRadio.dataset.knsDpdTries = String(tries + 1);

                const triggersPostBack = hasPostBackHandler(dpdRadio);
                dpdRadio.click();
                if (!triggersPostBack && !dpdRadio.checked) {
                    dpdRadio.checked = true;
                    dpdRadio.dispatchEvent(new Event('change', { bubbles: true }));
                    dpdRadio.dispatchEvent(new Event('click', { bubbles: true }));
                }
                selectedCount += 1;

                if (triggersPostBack) {
                    pendingPostBack = true;
                    break;
                }
            }
        }

        // 3) Legacy-Checkbox-Fallback (ohne eigenes Einstellungs-Modal und nicht während laufendem PostBack)
        if (!pendingPostBack) {
            document.querySelectorAll('input[type="checkbox"][id*="dpd" i]').forEach((cb) => {
                if (isInsideModal(cb)) return;
                if (cb.closest && cb.closest('div.methodesitem')) return;
                if (!cb.checked && !cb.disabled) {
                    cb.checked = true;
                    cb.dispatchEvent(new Event('change', { bubbles: true }));
                    cb.dispatchEvent(new Event('click', { bubbles: true }));
                    selectedCount += 1;
                }
            });
        }

        if (selectedCount > 0) {
            const msg = selectedCount > 1
                ? `DPD für ${selectedCount} Pakete als Versandmethode vorausgewählt`
                : 'DPD als Versandmethode vorausgewählt';
            showToast(msg, 'info', 1800);
        }

        clearTimeout(dpdPostBackTimer);
        if (pendingPostBack) {
            dpdPostBackTimer = setTimeout(setupAlwaysDpd, 600);
        } else {
            dpdPostBackTimer = null;
        }
    }

    // --- 10.5 FEATURE: Paketschein-Zuschnitt & Druck-Engine (pdf-lib) ---
    const ensurePdfLib = loadPdfLib;

    /**
     * Bereinigt Text für Standard-PDF-Schriften (WinAnsi-Kodierung):
     * entfernt nicht darstellbare Zeichen (z. B. Emojis) statt einen
     * Kodierungsfehler auszulösen.
     */
    function sanitizePdfText(text, font) {
        const normalized = String(text == null ? '' : text)
            .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
            .replace(/[\u00A0\s]+/g, ' ')
            .replace(/[\u2010-\u2012\u2212]/g, '-')
            .trim();
        if (!normalized || !font || typeof font.encodeText !== 'function') return normalized;
        try {
            font.encodeText(normalized);
            return normalized;
        } catch (err) {
            let out = '';
            for (const ch of Array.from(normalized)) {
                try {
                    font.encodeText(ch);
                    out += ch;
                } catch (_) {
                    const ascii = ch.normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
                    if (ascii) {
                        for (const sub of Array.from(ascii)) {
                            try {
                                font.encodeText(sub);
                                out += sub;
                            } catch (__) {
                            }
                        }
                    }
                }
            }
            return out.replace(/\s+/g, ' ').trim();
        }
    }

    /**
     * Bricht einen Titel auf maxLines Zeilen innerhalb von maxWidth um und
     * kürzt überlange Texte sauber mit "...".
     */
    function wrapPdfText(text, font, fontSize, maxWidth, maxLines) {
        const clean = String(text || '').trim();
        if (!clean || maxWidth <= 0 || maxLines <= 0) return [];
        const measure = (value) => (font && typeof font.widthOfTextAtSize === 'function'
            ? font.widthOfTextAtSize(value, fontSize)
            : value.length * fontSize * 0.55);

        const truncateLine = (line) => {
            if (measure(line) <= maxWidth) return line;
            const ellipsis = '...';
            const ellipsisWidth = measure(ellipsis);
            if (ellipsisWidth > maxWidth) return '';
            let cut = line;
            while (cut.length > 0 && measure(cut) + ellipsisWidth > maxWidth) {
                cut = cut.slice(0, -1).trimEnd();
            }
            return cut ? `${cut}${ellipsis}` : ellipsis;
        };

        const words = clean.split(' ').filter(Boolean);
        const lines = [];
        let current = '';

        for (let i = 0; i < words.length; i++) {
            const word = words[i];
            const candidate = current ? `${current} ${word}` : word;
            if (measure(candidate) <= maxWidth) {
                current = candidate;
                continue;
            }
            if (current) {
                if (lines.length + 1 >= maxLines) {
                    const rest = `${current} ${words.slice(i).join(' ')}`;
                    lines.push(truncateLine(rest));
                    return lines;
                }
                lines.push(current);
                current = '';
            }
            if (measure(word) <= maxWidth) {
                current = word;
            } else if (lines.length + 1 >= maxLines) {
                const rest = words.slice(i).join(' ');
                lines.push(truncateLine(rest));
                return lines;
            } else {
                // Einzelnes überlanges Wort zeichenweise umbrechen
                const chars = Array.from(word);
                let chunk = '';
                for (let cIdx = 0; cIdx < chars.length; cIdx++) {
                    const ch = chars[cIdx];
                    if (chunk && measure(chunk + ch) > maxWidth) {
                        lines.push(chunk);
                        if (lines.length + 1 >= maxLines) {
                            const remaining = chars.slice(cIdx).join('')
                                + (i + 1 < words.length ? ` ${words.slice(i + 1).join(' ')}` : '');
                            lines.push(truncateLine(remaining));
                            return lines;
                        }
                        chunk = ch;
                    } else {
                        chunk += ch;
                    }
                }
                current = chunk;
            }
        }
        if (current) lines.push(truncateLine(current));
        return lines.filter(Boolean).slice(0, maxLines);
    }

    /**
     * Extrahiert bei LEGO-Artikeln die Setnummer aus dem Auktionstitel
     * (bevorzugt 5-stellige, dann 6-stellige / 500xxxx-Promos, dann 4-stellige
     * Nicht-Jahreszahlen). Ignoriert Teile-/Gewichts-/Preisangaben.
     */
    function extractLegoSetNumber(title) {
        const text = String(title == null ? '' : title)
            .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
            .trim();
        if (!text || !/\blego\b/i.test(text)) return '';

        const unitFollow = /^(?:\+?\s*|-)(?:teile|steine|st(?:ü|ue)ck|stk\.?|tlg\.?|teilig|pcs\.?|pieces|parts|eur|euro|€|cm|mm|kg|gramm|gr\.?|jahre?)(?=$|[^A-Za-z0-9])/i;
        const setPrefix = /(?:set[\s-]*(?:nr\.?|no\.?)?|nr\.?|no\.?|#)[\s:]*$/i;
        const numberOnlyPrefix = /(?:nr\.?|no\.?|#)[\s:]*$/i;
        const regex = /(?:^|[^A-Za-z0-9])(\d{4,7})(?=$|[^A-Za-z0-9])/g;

        const candidates = [];
        let match;
        while ((match = regex.exec(text)) !== null) {
            const num = match[1];
            const numStart = match.index + match[0].length - num.length;
            const after = text.slice(numStart + num.length);
            if (unitFollow.test(after)) continue;

            const before = text.slice(0, numStart);
            const hasSetPrefix = setPrefix.test(before);
            const hasNumberPrefix = numberOnlyPrefix.test(before);
            const numeric = Number(num);

            if (num.length === 5) {
                candidates.push({ num, priority: hasSetPrefix ? 0 : 1 });
            } else if (num.length === 6) {
                candidates.push({ num, priority: hasSetPrefix ? 2 : 3 });
            } else if (num.length === 7) {
                if (num.startsWith('500') || hasNumberPrefix) {
                    candidates.push({ num, priority: 4 });
                }
            } else if (num.length === 4) {
                const looksLikeYear = numeric >= 1970 && numeric <= 2039;
                if (!looksLikeYear) {
                    candidates.push({ num, priority: hasSetPrefix ? 5 : 6 });
                } else if (hasNumberPrefix) {
                    candidates.push({ num, priority: 7 });
                }
            }
        }

        if (!candidates.length) return '';
        candidates.sort((a, b) => a.priority - b.priority);
        return candidates[0].num;
    }

    /**
     * Kürzt bei LEGO-Auktionen den PDF-Randtitel auf die Setnummer
     * (Stückzahl-Präfix wie "2x " und Mehrfach-Positionen mit " | " bleiben erhalten).
     * Nicht-LEGO-Titel und LEGO-Titel ohne Setnummer bleiben unverändert.
     */
    function formatPdfMarginTitle(rawTitle) {
        const clean = String(rawTitle == null ? '' : rawTitle).trim();
        if (!clean) return '';
        return clean
            .split(/\s*\|\s*/)
            .map((segment) => {
                const part = segment.trim();
                if (!part) return '';
                const qtyMatch = part.match(/^(\d+)\s*[x×]\s+(.+)$/i);
                const prefix = qtyMatch ? `${qtyMatch[1]}x ` : '';
                const body = qtyMatch ? qtyMatch[2].trim() : part;
                const setNumber = extractLegoSetNumber(body);
                return setNumber ? `${prefix}${setNumber}` : part;
            })
            .filter(Boolean)
            .join(' | ');
    }

    /**
     * Zeichnet den eBay-Auktionstitel (bei LEGO nur die Setnummer) dezent am
     * oberen Seitenrand, außerhalb des ausgeschnittenen Paketscheins.
     */
    function drawTitleOnLabelPage(page, pdfLib, font, rawTitle, mode, layout) {
        if (!page || !font || !rawTitle || typeof page.drawText !== 'function') return;
        const safeTitle = sanitizePdfText(formatPdfMarginTitle(rawTitle), font);
        if (!safeTitle) return;

        const pageW = layout.pageW;
        const pageH = layout.pageH;
        if (!(pageW > 40 && pageH > 24)) return;

        const color = typeof pdfLib.rgb === 'function' ? pdfLib.rgb(0.18, 0.18, 0.18) : undefined;

        if (mode === 'a6_label') {
            const marginX = 8;
            const fontSize = 6.5;
            const maxWidth = pageW - marginX * 2;
            if (!(maxWidth > 0)) return;
            const lines = wrapPdfText(safeTitle, font, fontSize, maxWidth, 1);
            if (!lines.length) return;
            const y = Math.max(2, pageH - 10);
            page.drawText(lines[0], { x: marginX, y, size: fontSize, font, color });
            return;
        }

        // A4 zentriert: oberer Rand oberhalb des zentrierten Etiketts
        const topSpace = Math.max(0, pageH - layout.labelTop);
        if (topSpace < 22) return;
        const marginX = Math.max(18, Math.min(28, pageW * 0.04));
        const maxWidth = pageW - marginX * 2;
        if (!(maxWidth > 0)) return;
        const marginTop = Math.max(16, Math.min(26, topSpace * 0.2));
        const fontSize = 10;
        const lineHeight = 13.5;
        const availableHeight = topSpace - marginTop - 8;
        if (availableHeight < fontSize) return;
        const maxLines = Math.max(1, Math.min(3, Math.floor(availableHeight / lineHeight)));
        const lines = wrapPdfText(safeTitle, font, fontSize, maxWidth, maxLines);
        lines.forEach((line, idx) => {
            const y = pageH - marginTop - fontSize - idx * lineHeight;
            if (y >= layout.labelTop + 6) {
                page.drawText(line, { x: marginX, y, size: fontSize, font, color });
            }
        });
    }

    /**
     * Schneidet den DPD-Paketschein aus dem Klick-n-Schick JasperReports-A4-Bogen aus.
     * Entfernt die Kundenquittung auf der rechten Seite und zentriert das Etikett
     * auf DIN A4 (fuer normales Druckerpapier - Keynote-Workflow)
     * oder liefert ein reines DIN A6 Etikett (fuer Thermodrucker).
     * Optional wird der Titel der eBay-Auktion am oberen Rand mitgedruckt.
     */
    async function processLabelPdf(pdfBytesOrBuffer, mode = 'a4_centered', options = {}) {
        const pdfLib = await ensurePdfLib();
        const srcDoc = await pdfLib.PDFDocument.load(pdfBytesOrBuffer);
        const outDoc = await pdfLib.PDFDocument.create();
        const pages = srcDoc.getPages();
        const rawTitle = options && typeof options === 'object' ? String(options.title || '').trim() : '';
        let titleFont = null;
        if (rawTitle && pdfLib.StandardFonts && typeof outDoc.embedFont === 'function') {
            try {
                titleFont = await outDoc.embedFont(pdfLib.StandardFonts.Helvetica);
            } catch (err) {
                console.warn('[KnS] Konnte Schriftart für PDF-Titel nicht einbetten:', err);
            }
        }

        for (let i = 0; i < pages.length; i++) {
            const srcPage = pages[i];
            const { width: srcW, height: srcH } = srcPage.getSize();

            // JasperReports LabelBogenA4_A6New Layout:
            // Linker Quadrant = DPD Paketschein
            // Rechter Quadrant = Quittung fuer Kunden
            // In PDF-Koordinaten (Ursprung unten links):
            // Left: 0, Bottom: Math.floor(srcH / 2), Right: Math.ceil(srcW / 2), Top: srcH
            const boundingBox = {
                left: 0,
                bottom: Math.floor(srcH / 2),
                right: Math.ceil(srcW / 2),
                top: srcH
            };

            const embeddedPage = await outDoc.embedPage(srcPage, boundingBox);

            if (mode === 'a6_label') {
                const a6Page = outDoc.addPage([embeddedPage.width, embeddedPage.height]);
                a6Page.drawPage(embeddedPage, { x: 0, y: 0 });
                if (titleFont) {
                    drawTitleOnLabelPage(a6Page, pdfLib, titleFont, rawTitle, 'a6_label', {
                        pageW: embeddedPage.width,
                        pageH: embeddedPage.height,
                        labelTop: embeddedPage.height
                    });
                }
            } else {
                // A4 zentriert (Standard: ersetzt den manuellen Keynote-Schritt komplett!)
                const a4Page = outDoc.addPage([srcW, srcH]);
                const centerX = (srcW - embeddedPage.width) / 2;
                const centerY = (srcH - embeddedPage.height) / 2;
                a4Page.drawPage(embeddedPage, {
                    x: centerX,
                    y: centerY,
                    width: embeddedPage.width,
                    height: embeddedPage.height
                });
                if (titleFont) {
                    drawTitleOnLabelPage(a4Page, pdfLib, titleFont, rawTitle, 'a4_centered', {
                        pageW: srcW,
                        pageH: srcH,
                        labelTop: centerY + embeddedPage.height
                    });
                }
            }
        }

        return await outDoc.save();
    }

    async function fetchPdfBuffer(url) {
        const res = await fetch(url, { credentials: 'same-origin' });
        if (!res.ok) throw new Error(`HTTP ${res.status} beim Laden des PDFs`);
        return await res.arrayBuffer();
    }

    function printPdfBlob(pdfBlob) {
        const blobUrl = URL.createObjectURL(pdfBlob);
        const iframe = document.createElement('iframe');
        iframe.style.position = 'fixed';
        iframe.style.right = '0';
        iframe.style.bottom = '0';
        iframe.style.width = '0';
        iframe.style.height = '0';
        iframe.style.border = '0';
        iframe.style.zIndex = '-9999';
        iframe.src = blobUrl;
        document.body.appendChild(iframe);

        let printed = false;
        const trigger = () => {
            if (printed) return;
            printed = true;
            try {
                iframe.contentWindow.focus();
                iframe.contentWindow.print();
            } catch (e) {
                console.warn('[KnS] Iframe print fallback:', e);
                window.open(blobUrl, '_blank');
            }
            setTimeout(() => {
                iframe.remove();
                URL.revokeObjectURL(blobUrl);
            }, 60000);
        };

        iframe.onload = () => setTimeout(trigger, 300);
        setTimeout(trigger, 1800);
    }

    function downloadPdfBlob(blob, filename) {
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => {
            a.remove();
            URL.revokeObjectURL(url);
        }, 15000);
    }

    async function printLabelDirect(pdfUrl, dataid, mode = 'a4_centered', options = {}) {
        showToast('🖨️ Paketschein wird vorbereitet (Zentriert)...', 'info', 2500);
        try {
            const explicitTitle = options && typeof options === 'object' ? String(options.title || '').trim() : '';
            const parcel = options && typeof options === 'object' ? options.parcel : null;
            const [rawBytes, resolvedTitle] = await Promise.all([
                fetchPdfBuffer(pdfUrl),
                explicitTitle
                    ? Promise.resolve(explicitTitle)
                    : (typeof resolveEbayTitleForPdf === 'function'
                        ? resolveEbayTitleForPdf(dataid, parcel).catch(() => '')
                        : Promise.resolve(''))
            ]);
            const processedBytes = await processLabelPdf(
                rawBytes,
                mode,
                resolvedTitle ? { title: resolvedTitle } : undefined
            );
            const blob = new Blob([processedBytes], { type: 'application/pdf' });
            printPdfBlob(blob);
            showToast('✓ Druckdialog gestartet!', 'success', 2500);
        } catch (err) {
            console.error('[KnS] Print error:', err);
            showToast('Druckfehler: ' + err.message, 'warn', 5000);
        }
    }

    async function downloadLabelProcessed(pdfUrl, dataid, mode = 'a4_centered', options = {}) {
        const suffix = mode === 'a6_label' ? 'A6' : 'zentriert';
        showToast(`⬇ Paketschein wird vorbereitet (${suffix})...`, 'info', 2500);
        try {
            const explicitTitle = options && typeof options === 'object' ? String(options.title || '').trim() : '';
            const parcel = options && typeof options === 'object' ? options.parcel : null;
            const [rawBytes, resolvedTitle] = await Promise.all([
                fetchPdfBuffer(pdfUrl),
                explicitTitle
                    ? Promise.resolve(explicitTitle)
                    : (typeof resolveEbayTitleForPdf === 'function'
                        ? resolveEbayTitleForPdf(dataid, parcel).catch(() => '')
                        : Promise.resolve(''))
            ]);
            const processedBytes = await processLabelPdf(
                rawBytes,
                mode,
                resolvedTitle ? { title: resolvedTitle } : undefined
            );
            const blob = new Blob([processedBytes], { type: 'application/pdf' });
            downloadPdfBlob(blob, `Paketschein_${dataid}_${suffix}.pdf`);
            showToast('✓ Download gestartet!', 'success', 2000);
        } catch (err) {
            console.error('[KnS] Download error:', err);
            showToast('Downloadfehler: ' + err.message, 'warn', 5000);
        }
    }

    function setupShowfileToolbar() {
        if (document.getElementById('kns-pdf-topbar')) return;
        const dataIframe = document.querySelector('iframe[src*="showdata.aspx"]');
        if (!dataIframe || !dataIframe.src) return;

        const url = dataIframe.src;
        const match = url.match(/dataid=(\d+)/i);
        const dataid = match ? match[1] : 'pdf';

        const toolbar = document.createElement('div');
        toolbar.id = 'kns-pdf-topbar';
        toolbar.style.cssText = `
            position: fixed;
            top: 0;
            left: 0;
            right: 0;
            z-index: 999999;
            background: linear-gradient(135deg, #1e3a8a, #2563eb);
            color: #ffffff;
            padding: 8px 16px;
            display: flex;
            align-items: center;
            justify-content: space-between;
            box-shadow: 0 4px 12px rgba(0,0,0,0.25);
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            font-size: 13px;
        `;

        toolbar.innerHTML = `
            <div style="display:flex;align-items:center;gap:10px;">
                <span style="font-weight:700;display:flex;align-items:center;gap:6px;">
                    ⚡ Paketschein Power-Tools
                </span>
                <span style="background:rgba(255,255,255,0.2);padding:2px 8px;border-radius:12px;font-size:11px;">
                    #${dataid}
                </span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;">
                <button id="kns-toolbar-print" style="
                    background: #10b981;
                    color: #fff;
                    border: none;
                    padding: 6px 12px;
                    border-radius: 4px;
                    font-size: 12px;
                    font-weight: bold;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    gap: 5px;
                    box-shadow: 0 2px 4px rgba(0,0,0,0.2);
                ">🖨️ Drucken (Zentriert)</button>
                <button id="kns-toolbar-a4" style="
                    background: #ffffff;
                    color: #1e3a8a;
                    border: none;
                    padding: 6px 12px;
                    border-radius: 4px;
                    font-size: 12px;
                    font-weight: 600;
                    cursor: pointer;
                ">⬇ A4 Zentriert</button>
                <button id="kns-toolbar-a6" style="
                    background: rgba(255,255,255,0.15);
                    color: #fff;
                    border: 1px solid rgba(255,255,255,0.3);
                    padding: 6px 10px;
                    border-radius: 4px;
                    font-size: 12px;
                    cursor: pointer;
                ">🏷️ A6 Label</button>
                <a id="kns-toolbar-orig" href="${url}" target="_blank" download="Paketschein_${dataid}_original.pdf" style="
                    color: #cbd5e1;
                    font-size: 11px;
                    text-decoration: underline;
                    padding-left: 6px;
                ">Original</a>
            </div>
        `;

        document.body.prepend(toolbar);
        document.body.style.paddingTop = '46px';

        toolbar.querySelector('#kns-toolbar-print').addEventListener('click', (e) => {
            e.preventDefault();
            printLabelDirect(url, dataid, 'a4_centered');
        });

        toolbar.querySelector('#kns-toolbar-a4').addEventListener('click', (e) => {
            e.preventDefault();
            downloadLabelProcessed(url, dataid, 'a4_centered');
        });

        toolbar.querySelector('#kns-toolbar-a6').addEventListener('click', (e) => {
            e.preventDefault();
            downloadLabelProcessed(url, dataid, 'a6_label');
        });

        if (config.autoPrintPdf && !sessionStorage.getItem(`kns_autoprinted_${dataid}`)) {
            sessionStorage.setItem(`kns_autoprinted_${dataid}`, 'true');
            setTimeout(() => {
                printLabelDirect(url, dataid, config.printFormat);
            }, 600);
        }
    }

    // --- 11. FEATURE: Paketschein-PDF Auto-Download & Toolbar ---
    function setupAutoPdfDownload() {
        if (currentPath.includes('showfile.aspx') || isIframe) {
            setupShowfileToolbar();
        }

        if (!config.autoDownloadPdf) return;

        if (currentPath.includes('showfile.aspx') || isIframe) {
            const dataIframe = document.querySelector('iframe[src*="showdata.aspx"]');
            if (dataIframe && dataIframe.src) {
                const url = dataIframe.src;
                const match = url.match(/dataid=(\d+)/i);
                const dataid = match ? match[1] : 'pdf';
                if (!sessionStorage.getItem(`kns_autodownloaded_pdf_${dataid}`)) {
                    sessionStorage.setItem(`kns_autodownloaded_pdf_${dataid}`, 'true');
                    if (config.autoCropPdf) {
                        downloadLabelProcessed(url, dataid, config.printFormat);
                    } else {
                        const a = document.createElement('a');
                        a.href = url;
                        a.download = `Paketschein_${dataid}.pdf`;
                        a.target = '_blank';
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                    }
                }
            }
            return;
        }

        const isSuccessPage = currentPath.includes('orderfinish') ||
            currentPath.includes('success') ||
            window.location.search.includes('status=ok') ||
            document.body.innerText.includes('Vielen Dank für Ihre Bestellung') ||
            document.body.innerText.includes('Auftrag erfolgreich erteilt');

        if (isSuccessPage) {
            const pdfLinks = document.querySelectorAll('a.openpdf, a[href*="showdata.aspx"], a[href*="showfile.aspx"], a[href$=".pdf"]');
            pdfLinks.forEach((link) => {
                const dataid = link.getAttribute('dataid') || link.href;
                if (dataid && !sessionStorage.getItem(`kns_autodownloaded_pdf_${dataid}`)) {
                    sessionStorage.setItem(`kns_autodownloaded_pdf_${dataid}`, 'true');
                    if (config.autoCropPdf) {
                        const targetUrl = link.href && link.href.includes('showdata.aspx')
                            ? link.href
                            : `../popups/showdata.aspx?type=pakete&dataid=${dataid}`;
                        downloadLabelProcessed(targetUrl, dataid, config.printFormat);
                    } else {
                        showToast('Neuer Paketschein erstellt: PDF-Download startet...', 'success');
                        link.click();
                    }
                }
            });
        }
    }

    // --- 12. FEATURE: 1-Klick Adress- & Tracking-Kopierer ---
    function setupCopyTools() {
        if (!config.enableCopyTools) return;

        // A) eBay-Käuferadressen auf /portal/ebayimport kopieren
        const ebayAddressSpans = document.querySelectorAll('table.tblebaydata td.datarow span[title*="::"]');
        ebayAddressSpans.forEach((span) => {
            if (span.dataset.knsCopyAdded === 'true') return;
            span.dataset.knsCopyAdded = 'true';

            const rawTitle = span.getAttribute('title') || '';
            const parts = rawTitle.split('::').map((s) => s.trim());
            if (parts.length < 3) return;

            const name = parts[1] || '';
            const street = parts[2] || '';
            const city = parts[3] || '';
            let country = parts[4] || 'Deutschland';
            if (country.toLowerCase() === 'germany' || country.toLowerCase() === 'de') country = 'Deutschland';

            const cleanAddress = [name, street, city, country].filter(Boolean).join('\n');

            const copyBtn = document.createElement('button');
            copyBtn.type = 'button';
            copyBtn.innerHTML = '📋';
            copyBtn.title = `Adresse sauber formatieren & kopieren:\n${cleanAddress}`;
            copyBtn.style.cssText = `
                margin-left: 6px;
                padding: 1px 5px;
                font-size: 11px;
                background: #f1f5f9;
                border: 1px solid #cbd5e1;
                border-radius: 4px;
                cursor: pointer;
                transition: all 0.15s ease;
                display: inline-block;
                vertical-align: middle;
            `;

            copyBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                try {
                    await navigator.clipboard.writeText(cleanAddress);
                    copyBtn.innerHTML = '✓';
                    copyBtn.style.background = '#dcfce7';
                    copyBtn.style.borderColor = '#86efac';
                    showToast('Käuferadresse in Zwischenablage kopiert!', 'success', 2000);
                    setTimeout(() => {
                        copyBtn.innerHTML = '📋';
                        copyBtn.style.background = '#f1f5f9';
                        copyBtn.style.borderColor = '#cbd5e1';
                    }, 1500);
                } catch (err) {
                    showToast('Kopieren fehlgeschlagen: ' + err.message, 'warn');
                }
            });

            span.after(copyBtn);
        });

        // B) Paket-/Sendungsnummern in Tabellen – Multi-Carrier-Erkennung (DPD, DHL, Hermes, GLS, UPS)
        const trackingSpans = document.querySelectorAll('td.tdoverflow span[title]');
        trackingSpans.forEach((span) => {
            const text = span.getAttribute('title')?.trim() || '';
            const carrier = detectCarrierFromTracking(text);
            if (!carrier) return;
            if (span.dataset.knsTrackingAdded === 'true') return;
            span.dataset.knsTrackingAdded = 'true';

            const trackingNumber = text;
            const container = document.createElement('span');
            container.style.cssText = 'display: inline-flex; align-items: center; gap: 4px; margin-left: 6px;';

            const copyBtn = document.createElement('a');
            copyBtn.href = '#';
            copyBtn.innerHTML = '📋';
            copyBtn.title = `Sendungsnummer ${trackingNumber} kopieren`;
            copyBtn.style.cssText = 'cursor:pointer; text-decoration:none; font-size:12px;';
            copyBtn.addEventListener('click', async (e) => {
                e.preventDefault();
                e.stopPropagation();
                try {
                    await navigator.clipboard.writeText(trackingNumber);
                    showToast(`Tracking #${trackingNumber} kopiert!`, 'success', 2000);
                } catch (err) {
                    showToast('Kopieren fehlgeschlagen', 'warn');
                }
            });

            const trackingLink = document.createElement('a');
            trackingLink.href = getTrackingUrl(carrier, trackingNumber);
            trackingLink.target = '_blank';
            trackingLink.rel = 'noopener noreferrer';
            trackingLink.innerHTML = '🔗';
            trackingLink.title = `Live ${carrier}-Sendungsverfolgung für ${trackingNumber} öffnen`;
            trackingLink.style.cssText = 'cursor:pointer; text-decoration:none; font-size:12px;';

            const carrierLabel = document.createElement('span');
            carrierLabel.textContent = carrier;
            carrierLabel.title = `Erkannter Versanddienstleister: ${carrier}`;
            carrierLabel.style.cssText = 'font-size:10px;font-weight:600;color:#475569;';

            container.append(copyBtn, trackingLink, carrierLabel);
            span.after(container);
        });

        // C) Direkter PDF-Download- & Druck-Buttons in meinepaketscheine
        // Das alte Tampermonkey-Skript setzt dasselbe Flag und gewinnt sonst das Rennen –
        // deshalb eigene Kennung, und dessen Leiste wird ersetzt.
        // Die Portal-CSS stylt Buttons global; eigene Regeln mit !important halten die Leiste
        // einzeilig, unabhängig von Änderungen am Portal-Stylesheet.
        if (!document.getElementById('sp-kns-pdf-style')) {
            const style = document.createElement('style');
            style.id = 'sp-kns-pdf-style';
            style.textContent = `
                div.divgreyblock:has(.sp-kns-pdf-table) {
                    box-sizing: border-box !important;
                    inline-size: 100% !important;
                    overflow-x: auto !important;
                }
                .sp-kns-pdf-table,
                .sp-kns-pdf-header {
                    inline-size: 100% !important;
                    table-layout: fixed !important;
                    border-collapse: separate !important;
                    border-spacing: 2px 0 !important;
                }
                .sp-kns-pdf-table td,
                .sp-kns-pdf-header td,
                .sp-kns-pdf-table th,
                .sp-kns-pdf-header th {
                    box-sizing: border-box !important;
                }
                .sp-kns-pdf-table tr > td:not(:last-child),
                .sp-kns-pdf-header tr > td:not(:last-child) {
                    min-inline-size: 0 !important;
                    overflow: hidden !important;
                    text-overflow: ellipsis !important;
                    white-space: nowrap !important;
                }
                .sp-kns-pdf-table td.tdoverflow > span[data-kns-tracking-added] {
                    display: inline !important;
                }
                .sp-kns-pdf-table tr > td:last-child,
                .sp-kns-pdf-header tr > td:last-child,
                .sp-kns-pdf-table tr > th:last-child,
                .sp-kns-pdf-header tr > th:last-child,
                td.sp-kns-pdf-cell {
                    white-space: nowrap !important;
                    text-align: end !important;
                    vertical-align: middle !important;
                    padding-inline: 4px !important;
                    overflow: visible !important;
                }
                td.sp-kns-pdf-cell a.openpdf,
                .kns-pdf-actions,
                .kns-pdf-actions > * {
                    align-items: safe center !important;
                }
                td.sp-kns-pdf-cell a.openpdf {
                    display: inline-flex !important;
                    float: none !important;
                    vertical-align: middle !important;
                    margin-inline: 0 5px !important;
                }
                .kns-pdf-actions {
                    display: inline-flex !important;
                    flex-wrap: nowrap !important;
                    align-items: safe center !important;
                    gap: 4px !important;
                    margin-inline-start: 0 !important;
                    vertical-align: middle !important;
                    white-space: nowrap !important;
                }
                .kns-pdf-actions > * {
                    flex: 0 0 auto !important;
                    inline-size: auto !important;
                    min-inline-size: 0 !important;
                    block-size: auto !important;
                    min-block-size: 0 !important;
                    box-sizing: border-box !important;
                    padding: 3px 6px !important;
                    font-size: 11px !important;
                    line-height: 1.2 !important;
                    white-space: nowrap !important;
                    border-radius: 4px !important;
                    float: none !important;
                    display: inline-flex !important;
                    align-items: safe center !important;
                    justify-content: center !important;
                }
                .kns-pdf-actions > button {
                    border: 0 !important;
                    background-image: none !important;
                    color: #ffffff !important;
                    cursor: pointer !important;
                }
                .kns-pdf-actions > button.kns-pdf-btn-print {
                    background: #059669 !important;
                    font-weight: 700 !important;
                    padding-inline: 5px !important;
                }
                /* Einheitliche Schriftgröße in der gesamten Paketschein-Tabelle */
                .sp-kns-pdf-table td,
                .sp-kns-pdf-table th,
                .sp-kns-pdf-header td,
                .sp-kns-pdf-header th,
                .sp-kns-pdf-table td *,
                .sp-kns-pdf-header th * {
                    font-size: 12px !important;
                    line-height: 1.35 !important;
                }
                .kns-pdf-actions > button.kns-pdf-btn-a4 {
                    background: #2563eb !important;
                    font-weight: 600 !important;
                }
                .kns-pdf-actions > button.kns-pdf-btn-a6 {
                    background: #475569 !important;
                    font-weight: 600 !important;
                }
                .kns-pdf-actions > button:hover {
                    filter: brightness(0.92) !important;
                }
                .kns-pdf-actions > a {
                    color: #64748b !important;
                    text-decoration: underline !important;
                    padding: 2px 3px !important;
                }
            `;
            document.head.appendChild(style);
        }

        const markedPdfTables = new Set();
        const openPdfLinks = document.querySelectorAll('a.openpdf[dataid]');
        openPdfLinks.forEach((link) => {
            // Rechnungen-Seite: keine Paketschein-Leiste und keine Spaltenumverteilung
            const isInvoicesContext = currentPath.includes('meinerechnungen')
                || Boolean(link.closest('#ContentPlaceHolder1_divRechnungenResult'));
            if (isInvoicesContext) {
                link.style.float = 'none';
                link.parentElement?.querySelectorAll('.kns-pdf-actions').forEach((node) => node.remove());
                return;
            }

            const cell = link.closest('td');
            const table = cell?.closest('table');

            if (cell && table) {
                cell.classList.add('sp-kns-pdf-cell');
                table.classList.add('sp-kns-pdf-table');

                if (!markedPdfTables.has(table)) {
                    markedPdfTables.add(table);

                    const container = table.closest('.divgreyblock') || table.parentElement;
                    let headerTable = table.previousElementSibling;
                    if (!(headerTable && headerTable.matches('table.listheader'))) {
                        headerTable = container ? container.querySelector('table.listheader') : null;
                    }
                    if (headerTable) headerTable.classList.add('sp-kns-pdf-header');

                    const tblWidth = table.getBoundingClientRect().width
                        || headerTable?.getBoundingClientRect().width
                        || 918;
                    // Aktionsspalte: Druck-Knopf ist ein Icon, deshalb reichen ~150 px.
                    const actionPct = Math.min(30, Math.max(11, Math.ceil((150 / tblWidth) * 1000) / 10));
                    const restPct = Math.max(50, 100 - actionPct);

                    const applyWidths = (tbl) => {
                        if (!tbl || tbl.dataset.spWidthsApplied === 'true') return;
                        const rows = Array.from(tbl.querySelectorAll('tr'));
                        if (!rows.length) return;
                        const firstRow = rows[0];
                        const firstCells = Array.from(firstRow.children)
                            .filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
                        const N = firstCells.length;
                        if (N < 2) return;

                        // Feste Spalten (z. B. eBay-Artikel, eBay-Status) behalten ihre
                        // Breite, ausgeblendete Spalten (Absender) bekommen 0 % und der
                        // Rest verteilt sich auf den verbleibenden Platz.
                        const forcedPcts = firstCells.slice(0, N - 1).map((c) => {
                            if (c.classList && c.classList.contains('sp-ebay-sender-hidden')) return 0;
                            const value = Number.parseFloat(c.dataset && c.dataset.spWidthPct);
                            return Number.isFinite(value) && value > 0 ? value : null;
                        });
                        const isForced = (index) => forcedPcts[index] !== null;
                        const fixedSum = forcedPcts.reduce((a, b) => a + (b === null ? 0 : b), 0);
                        const flexibleRest = Math.max(20, restPct - fixedSum);

                        let pcts = [];
                        if (tbl.dataset.spOrigWidthPct) {
                            try { pcts = JSON.parse(tbl.dataset.spOrigWidthPct); } catch (e) { pcts = []; }
                        }
                        const cacheValid = Array.isArray(pcts)
                            && pcts.length === N - 1
                            && pcts.every((value, i) => (isForced(i)
                                ? value === -1
                                : Number.isFinite(value) && value > 0));
                        if (!cacheValid) {
                            let allValid = true;
                            pcts = [];
                            for (let i = 0; i < N - 1; i++) {
                                if (isForced(i)) {
                                    pcts.push(-1);
                                    continue;
                                }
                                const c = firstCells[i];
                                const w = c.style.width || c.getAttribute('width') || '';
                                const pct = parseFloat(w);
                                if (!Number.isFinite(pct) || pct <= 0) {
                                    pcts.push(1);
                                    allValid = false;
                                } else {
                                    pcts.push(pct);
                                }
                            }
                            if (!allValid) {
                                pcts = pcts.map((value) => (value === -1 ? -1 : 1));
                            }
                            tbl.dataset.spOrigWidthPct = JSON.stringify(pcts);
                        }
                        const S = pcts.reduce((a, b) => (b === -1 ? a : a + b), 0) || 1;
                        const scaledPcts = pcts.map((p, i) => (p === -1
                            ? forcedPcts[i].toFixed(2) + '%'
                            : (flexibleRest * (p / S)).toFixed(2) + '%'));
                        const actionPctStr = actionPct.toFixed(2) + '%';

                        rows.forEach((row) => {
                            const cells = Array.from(row.children)
                                .filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
                            if (cells.length !== N) return;
                            for (let i = 0; i < N - 1; i++) {
                                const c = cells[i];
                                c.removeAttribute('width');
                                c.style.width = scaledPcts[i];
                            }
                            const lastCell = cells[N - 1];
                            lastCell.removeAttribute('width');
                            lastCell.style.width = actionPctStr;
                            lastCell.style.minWidth = '';
                            lastCell.style.maxWidth = '';
                        });

                        const cols = Array.from(tbl.querySelectorAll('col'));
                        // Nur indexieren, wenn die Spaltenzahl exakt passt (die eingefügte
                        // Artikelspalte hat kein eigenes <col>, sonst würden alle rutschen).
                        if (cols.length === N) {
                            for (let i = 0; i < cols.length - 1 && i < scaledPcts.length; i++) {
                                const col = cols[i];
                                col.removeAttribute('width');
                                col.style.width = scaledPcts[i];
                            }
                            const lastCol = cols[cols.length - 1];
                            if (lastCol) {
                                lastCol.removeAttribute('width');
                                lastCol.style.width = actionPctStr;
                            }
                        }
                        tbl.dataset.spWidthsApplied = 'true';
                    };

                    [table, headerTable].filter(Boolean).forEach(applyWidths);
                }
            }

            link.parentElement?.querySelectorAll('.kns-pdf-actions:not([data-sp-pdf-tools])')
                .forEach((node) => node.remove());

            if (link.dataset.spPdfToolsAdded === 'true') return;
            link.dataset.spPdfToolsAdded = 'true';
            link.dataset.knsPdfToolsAdded = 'true';

            const dataid = link.getAttribute('dataid');
            if (!dataid) return;

            const pdfUrl = `../popups/showdata.aspx?type=pakete&dataid=${dataid}`;
            const container = document.createElement('span');
            container.className = 'kns-pdf-actions';
            container.dataset.spPdfTools = '';
            container.style.cssText = 'display: inline-flex; flex-wrap: nowrap; align-items: center; gap: 4px; margin-left: 0; vertical-align: middle; white-space: nowrap;';

            const readCurrentParcel = () => {
                const row = link.closest('tr');
                return row && typeof readParcelFromRow === 'function' ? readParcelFromRow(row, link) : null;
            };

            // 1. Drucken (Zentriert A4) – nur als Icon, damit die Aktionsspalte schmal bleibt
            const printBtn = document.createElement('button');
            printBtn.type = 'button';
            printBtn.className = 'kns-pdf-btn-print';
            printBtn.textContent = '\u{1F5A8}\uFE0F';
            printBtn.setAttribute('aria-label', 'Drucken');
            printBtn.title = 'Paketschein zuschneiden (ohne Quittung), zentrieren & sofort drucken';
            printBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                printLabelDirect(pdfUrl, dataid, 'a4_centered', { parcel: readCurrentParcel() });
            });

            // 2. A4 Zentriert Download
            const dlA4Btn = document.createElement('button');
            dlA4Btn.type = 'button';
            dlA4Btn.className = 'kns-pdf-btn-a4';
            dlA4Btn.textContent = 'A4';
            dlA4Btn.title = 'Paketschein zuschneiden & als zentriertes DIN A4 PDF herunterladen (Keynote-Workflow)';
            dlA4Btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                downloadLabelProcessed(pdfUrl, dataid, 'a4_centered', { parcel: readCurrentParcel() });
            });

            // 3. A6 Label Download
            const dlA6Btn = document.createElement('button');
            dlA6Btn.type = 'button';
            dlA6Btn.className = 'kns-pdf-btn-a6';
            dlA6Btn.textContent = 'A6';
            dlA6Btn.title = 'Als reines DIN A6 Etikett für Thermodrucker herunterladen';
            dlA6Btn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                downloadLabelProcessed(pdfUrl, dataid, 'a6_label', { parcel: readCurrentParcel() });
            });

            // 4. Original-Download
            const dlOrigLink = document.createElement('a');
            dlOrigLink.href = pdfUrl;
            dlOrigLink.download = `Paketschein_${dataid}_original.pdf`;
            dlOrigLink.target = '_blank';
            dlOrigLink.innerHTML = 'Orig.';
            dlOrigLink.title = 'Original unbeschnittenes PDF mit Kundenquittung herunterladen';
            dlOrigLink.style.cssText = `
                color: #64748b;
                font-size: 10px;
                line-height: 1.4;
                text-decoration: underline;
                white-space: nowrap;
                flex: 0 0 auto;
                margin-left: 2px;
            `;

            container.append(printBtn, dlA4Btn, dlA6Btn, dlOrigLink);
            link.after(container);
        });
    }

    // --- 12.5 FEATURE: eBay-Reporting (Multi-Carrier-Erkennung & Sammel-Dialog) ---
    const KNS_EBAY_CARRIERS = [
        { value: 'DPD', label: 'DPD' },
        { value: 'DHL', label: 'DHL' },
        { value: 'Hermes', label: 'Hermes' },
        { value: 'GLS', label: 'GLS' },
        { value: 'UPS', label: 'UPS' },
        { value: 'DeutschePost', label: 'Deutsche Post' }
    ];

    const KNS_CARRIER_TRACKING = [
        {
            carrier: 'DPD',
            pattern: /^\d{14}$/,
            url: (nr) => `https://tracking.dpd.de/status/de_DE/parcel/${nr}`
        },
        {
            carrier: 'UPS',
            pattern: /^1Z[0-9A-Z]{16}$/i,
            url: (nr) => `https://www.ups.com/track?tracknum=${encodeURIComponent(nr)}`
        },
        {
            carrier: 'DHL',
            pattern: /^(?:0034\d{16}|JJD\d{12,18}|[A-Z]{2}\d{9}DE|\d{12}|\d{20})$/i,
            url: (nr) => `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${encodeURIComponent(nr)}`
        },
        {
            carrier: 'Hermes',
            pattern: /^(?:H\d{19}|\d{16}|\d{19})$/i,
            url: (nr) => `https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#${encodeURIComponent(nr)}`
        },
        {
            carrier: 'GLS',
            pattern: /^\d{11}$/,
            url: (nr) => `https://www.gls-pakete.de/sendungsverfolgung?match=${encodeURIComponent(nr)}`
        }
    ];

    const KNS_NAME_SALUTATIONS = ['herr', 'frau', 'dr', 'prof', 'firma', 'dipl', 'ing'];

    // Cache der bereits an eBay gemeldeten Sendungen: normalisierte trackingNumber -> reported-Eintrag
    let knsReportedIndex = null;
    let knsReportedRequested = false;
    let knsResultOverlayTimer = null;
    // Lokal als "verschickt" markierte Sendungsnummern (normalisierte Keys).
    // Diese Paketscheine werden nicht mehr abgerufen, heruntergeladen oder für
    // das eBay-Tracking-Matching vorgeschlagen – bis die Markierung aufgehoben wird.
    let knsShippedSet = null;
    let knsShippedRequested = false;
    // Titel-Abruf nur einmal pro Seitenaufbau automatisch ausführen (runAll läuft
    // bei jeder DOM-Mutation, der Abruf soll nicht bei jedem Umbau neu anfangen).
    let knsTitlesAutoFetched = false;
    let knsLatestOrders = [];
    let knsTitlesFetchPromise = null;
    const knsTitleByDataId = new Map();
    const KNS_PDF_TITLES_STORAGE_KEY = 'kns_powertools_pdf_titles';
    const KNS_PDF_TITLES_MAX_ENTRIES = 200;

    /** Formatiert den eBay-Auktionstitel einer Bestellung (inkl. Mehrfach-Positionen). */
    function formatEbayOrderTitle(order) {
        if (!order) return '';
        const lineItems = Array.isArray(order.lineItems)
            ? order.lineItems.filter((li) => li && String(li.title || '').trim())
            : [];
        if (lineItems.length > 1) {
            return lineItems
                .map((li) => {
                    const qty = Number(li.quantity) || 1;
                    const title = String(li.title).trim();
                    return qty > 1 ? `${qty}x ${title}` : title;
                })
                .join(' | ');
        }
        if (lineItems.length === 1) {
            const li = lineItems[0];
            const qty = Number(li.quantity) || 1;
            const title = String(li.title).trim();
            return qty > 1 ? `${qty}x ${title}` : title;
        }
        const item = String(order.item || '').trim();
        if (!item) return '';
        const qty = Number(order.quantity) || 1;
        return qty > 1 ? `${qty}x ${item}` : item;
    }

    function readStoredPdfTitleMap() {
        try {
            if (typeof localStorage === 'undefined' || !localStorage) return {};
            const raw = localStorage.getItem(KNS_PDF_TITLES_STORAGE_KEY);
            if (!raw) return {};
            const parsed = JSON.parse(raw);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
        } catch (err) {
            return {};
        }
    }

    function rememberPdfTitle(dataid, title) {
        const key = String(dataid == null ? '' : dataid).trim();
        const clean = String(title == null ? '' : title).trim();
        if (!key || !clean) return;
        knsTitleByDataId.set(key, clean);
        try {
            if (typeof localStorage !== 'undefined' && localStorage) {
                const map = readStoredPdfTitleMap();
                // Reihenfolge aktualisieren (LRU/FIFO-Begrenzung auf max. 200 Einträge)
                delete map[key];
                map[key] = clean;
                const keys = Object.keys(map);
                if (keys.length > KNS_PDF_TITLES_MAX_ENTRIES) {
                    keys.slice(0, keys.length - KNS_PDF_TITLES_MAX_ENTRIES).forEach((oldKey) => {
                        delete map[oldKey];
                    });
                }
                localStorage.setItem(KNS_PDF_TITLES_STORAGE_KEY, JSON.stringify(map));
            }
        } catch (err) {
        }
    }

    function readStoredPdfTitle(dataid) {
        const key = String(dataid == null ? '' : dataid).trim();
        if (!key) return '';
        if (knsTitleByDataId.has(key)) return knsTitleByDataId.get(key) || '';
        const map = readStoredPdfTitleMap();
        return typeof map[key] === 'string' ? map[key].trim() : '';
    }

    function findReportedEntryByDataId(dataid) {
        const key = String(dataid == null ? '' : dataid).trim();
        if (!key || !knsReportedIndex) return null;
        for (const entry of knsReportedIndex.values()) {
            if (entry && String(entry.pdfDataId || '').trim() === key && entry.item) {
                return entry;
            }
        }
        return null;
    }

    /** Ermittelt den zugehörigen eBay-Auktionstitel synchron aus DOM, Cache oder Protokoll. */
    function resolveEbayTitleSync(dataid, parcel) {
        if (parcel && parcel.title) {
            const direct = String(parcel.title).trim();
            if (direct) return direct;
        }
        const row = parcel && parcel.row;
        if (row && typeof row.querySelector === 'function') {
            const cell = row.querySelector('.sp-ebay-article-cell');
            const fromCell = cell && cell.dataset && cell.dataset.spEbayTitle
                ? String(cell.dataset.spEbayTitle).trim() : '';
            if (fromCell) return fromCell;
        }
        const id = String((dataid != null ? dataid : (parcel && parcel.dataid)) || '').trim();
        if (id && knsTitleByDataId.has(id)) {
            const cached = String(knsTitleByDataId.get(id) || '').trim();
            if (cached) return cached;
        }
        if (parcel && knsLatestOrders.length) {
            const match = matchParcelToOrders(parcel, knsLatestOrders);
            if (match.order) {
                const formatted = formatEbayOrderTitle(match.order);
                if (formatted) {
                    if (id) rememberPdfTitle(id, formatted);
                    return formatted;
                }
            }
        }
        if (parcel && parcel.trackingNumber) {
            const reported = knsReportedEntry(parcel.trackingNumber);
            if (reported && reported.item) {
                const item = String(reported.item).trim();
                if (item) {
                    if (id) rememberPdfTitle(id, item);
                    return item;
                }
            }
        }
        if (id) {
            const byDataId = findReportedEntryByDataId(id);
            if (byDataId && byDataId.item) {
                const item = String(byDataId.item).trim();
                if (item) {
                    rememberPdfTitle(id, item);
                    return item;
                }
            }
            const stored = readStoredPdfTitle(id);
            if (stored) return stored;
        }
        return '';
    }

    /** Wartet kurz auf laufenden Titel-Abruf oder lädt lokal gecachte Bestellungen. */
    async function ensureEbayTitlesLoadedForBatch() {
        if (knsTitlesFetchPromise) {
            await Promise.race([
                knsTitlesFetchPromise.catch(() => {}),
                new Promise((resolve) => setTimeout(resolve, 3000))
            ]);
        }
        if (!knsLatestOrders.length) {
            try {
                const cached = await knsSendMessage({ type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
                if (cached && cached.ok && Array.isArray(cached.orders) && cached.orders.length) {
                    knsLatestOrders = mergeEbayOrders(knsLatestOrders, cached.orders);
                }
            } catch (err) {
            }
        }
        if (!knsReportedIndex) {
            try {
                const resp = await knsSendMessage({ type: 'SENDPILOT_EBAY_GET_REPORTED' });
                if (resp && resp.ok && Array.isArray(resp.reported)) {
                    knsReportedIndex = knsMergeReportedIndex(knsReportedIndex, resp.reported);
                }
            } catch (err) {
            }
        }
    }

    /** Ermittelt den eBay-Auktionstitel für den PDF-Druck (inkl. Cache-/Protokoll-Fallback). */
    async function resolveEbayTitleForPdf(dataid, parcel) {
        const immediate = resolveEbayTitleSync(dataid, parcel);
        if (immediate) return immediate;
        await ensureEbayTitlesLoadedForBatch();
        return resolveEbayTitleSync(dataid, parcel);
    }

    /**
     * Sendungsnummern werden von der Seite, aus dem Protokoll und aus eBay
     * unterschiedlich formatiert (Leerzeichen, Kleinschreibung). Der Index
     * vergleicht deshalb nur die bereinigte Form, damit ein bereits gemeldeter
     * Paketschein sein ✓ eBay nicht wieder verliert.
     */
    function knsNormalizeTracking(value) {
        return String(value == null ? '' : value).toUpperCase().replace(/[^0-9A-Z]/g, '');
    }

    function knsMergeReportedIndex(base, list) {
        const map = base instanceof Map ? new Map(base) : new Map();
        (Array.isArray(list) ? list : []).forEach((entry) => {
            if (!entry) return;
            const key = knsNormalizeTracking(entry.trackingNumber);
            if (!key) return;
            map.set(key, entry);
        });
        return map;
    }

    function knsReportedHas(index, trackingNumber) {
        if (!index) return false;
        const key = knsNormalizeTracking(trackingNumber);
        if (!key) return false;
        return index.has(key) || index.has(trackingNumber);
    }

    function knsReportedEntry(trackingNumber) {
        const key = knsNormalizeTracking(trackingNumber);
        if (!key) return null;
        if (knsReportedIndex && knsReportedIndex.has(key)) return knsReportedIndex.get(key);
        if (knsReportedIndex && knsReportedIndex.has(trackingNumber)) {
            return knsReportedIndex.get(trackingNumber);
        }
        return null;
    }

    function detectCarrierFromTracking(trackingNumber) {
        const value = String(trackingNumber == null ? '' : trackingNumber).trim();
        if (!value) return null;
        for (const entry of KNS_CARRIER_TRACKING) {
            if (entry.pattern.test(value)) return entry.carrier;
        }
        return null;
    }

    function getTrackingUrl(carrier, trackingNumber) {
        const value = String(trackingNumber == null ? '' : trackingNumber).trim();
        const name = String(carrier == null ? '' : carrier).trim();
        const entry = KNS_CARRIER_TRACKING.find(
            (item) => item.carrier.toLowerCase() === name.toLowerCase()
        );
        if (entry) return entry.url(value);
        if (name.toLowerCase() === 'deutsche post') {
            return `https://www.deutschepost.de/sendung/simpleQuery.html?form.sendungsnummer=${encodeURIComponent(value)}`;
        }
        return KNS_CARRIER_TRACKING[0].url(value);
    }

    function normalizeRecipientName(name) {
        let value = String(name == null ? '' : name)
            .trim()
            .toLowerCase()
            .replace(/ä/g, 'ae')
            .replace(/ö/g, 'oe')
            .replace(/ü/g, 'ue')
            .replace(/ß/g, 'ss');
        // Satzzeichen zu Leerzeichen, damit "Dr." und "Firma," sauber getrennt werden
        value = value.replace(/[.,;:()/\\-]/g, ' ');
        value = value.replace(/[^a-z0-9\s]/g, ' ');
        value = value.replace(/\s+/g, ' ').trim();

        let changed = true;
        while (changed && value) {
            changed = false;
            for (const salutation of KNS_NAME_SALUTATIONS) {
                if (value === salutation) {
                    value = '';
                    changed = true;
                    break;
                }
                if (value.startsWith(salutation + ' ')) {
                    value = value.slice(salutation.length + 1).trim();
                    changed = true;
                    break;
                }
            }
        }
        return value.replace(/\s+/g, ' ').trim();
    }

    function isFuzzyNameMatch(normalizedA, normalizedB) {
        if (!normalizedA || !normalizedB) return false;
        if (normalizedA === normalizedB) return true;

        const aTokens = normalizedA.split(' ').filter(Boolean);
        const bTokens = normalizedB.split(' ').filter(Boolean);
        if (!aTokens.length || !bTokens.length) return false;

        // Vertauschte Wortreihenfolge ("Tubbesing Michael" <-> "Michael Tubbesing")
        if (aTokens.slice().reverse().join(' ') === bTokens.join(' ')) return true;

        const aLast = aTokens[aTokens.length - 1];
        const bLast = bTokens[bTokens.length - 1];
        if (!aLast || aLast !== bLast) return false;

        const aFirst = aTokens[0];
        const bFirst = bTokens[0];
        if (!aFirst || !bFirst) return false;

        // Nachname gleich + erster Buchstabe des Vornamens passt ("M Tubbesing" <-> "Michael Tubbesing")
        return aFirst.charAt(0) === bFirst.charAt(0) && aFirst.charAt(0) !== '';
    }

    function matchParcelToOrders(parcel, openOrders) {
        const orders = Array.isArray(openOrders) ? openOrders : [];
        const rawName = parcel && (parcel.recipient || parcel.recipientName || parcel.buyer) || '';
        const target = normalizeRecipientName(rawName);
        if (!target) return { confidence: 'none', order: null, candidates: [] };

        const exactMatches = orders.filter(
            (order) => order && normalizeRecipientName(order.buyer) === target
        );
        if (exactMatches.length === 1) {
            return { confidence: 'exact', order: exactMatches[0], candidates: exactMatches };
        }
        if (exactMatches.length > 1) {
            return { confidence: 'ambiguous', order: exactMatches[0], candidates: exactMatches };
        }

        const fuzzyMatches = orders.filter(
            (order) => order && isFuzzyNameMatch(target, normalizeRecipientName(order.buyer))
        );
        if (fuzzyMatches.length > 0) {
            return { confidence: 'fuzzy', order: fuzzyMatches[0], candidates: fuzzyMatches };
        }

        return { confidence: 'none', order: null, candidates: [] };
    }

    function knsSendMessage(message) {
        return new Promise((resolve) => {
            try {
                if (!extension || !extension.runtime || typeof extension.runtime.sendMessage !== 'function') {
                    resolve({ ok: false, error: 'SendPilot-Extension ist nicht verfügbar.' });
                    return;
                }
                extension.runtime.sendMessage(message, (response) => {
                    const lastError = extension.runtime.lastError;
                    if (lastError) {
                        resolve({ ok: false, error: lastError.message || String(lastError) });
                        return;
                    }
                    resolve(response || { ok: false, error: 'Keine Antwort von SendPilot.' });
                });
            } catch (error) {
                resolve({ ok: false, error: error && error.message ? error.message : String(error) });
            }
        });
    }

    function knsCreate(tag, options) {
        const element = document.createElement(tag);
        const opts = options || {};
        if (opts.id) element.id = opts.id;
        if (opts.className) element.className = opts.className;
        if (opts.text != null) element.textContent = String(opts.text);
        if (opts.title != null) element.title = String(opts.title);
        if (opts.type) element.type = opts.type;
        if (opts.name) element.name = opts.name;
        if (opts.value != null) element.value = opts.value;
        if (opts.checked != null) element.checked = Boolean(opts.checked);
        if (opts.selected != null) element.selected = Boolean(opts.selected);
        if (opts.disabled != null) element.disabled = Boolean(opts.disabled);
        if (opts.style) element.style.cssText = opts.style;
        if (opts.dataset) {
            Object.keys(opts.dataset).forEach((key) => {
                element.dataset[key] = opts.dataset[key];
            });
        }
        if (opts.attrs) {
            Object.keys(opts.attrs).forEach((key) => {
                element.setAttribute(key, opts.attrs[key]);
            });
        }
        if (opts.children) {
            opts.children.forEach((child) => {
                if (child) element.appendChild(child);
            });
        }
        return element;
    }

    function formatKnsDate(value) {
        if (!value) return '';
        const parsed = new Date(value);
        if (!Number.isNaN(parsed.getTime())) {
            try {
                return parsed.toLocaleDateString('de-DE');
            } catch (error) {
                return String(value);
            }
        }
        return String(value);
    }

    function readParcelFromRow(row, link) {
        const cells = [];
        if (row && row.children) {
            for (const child of row.children) {
                if (!child || String(child.tagName || '').toUpperCase() !== 'TD') continue;
                // Die eingefügten eBay-Spalten dürfen die Spaltenindizes nicht verschieben.
                if (child.classList && (child.classList.contains('sp-ebay-article-cell')
                    || child.classList.contains('sp-ebay-status-cell'))) continue;
                cells.push(child);
            }
        }
        const readCell = (index) => {
            const cell = cells[index];
            if (!cell) return '';
            const span = cell.querySelector('span[title]');
            const raw = span ? span.getAttribute('title') : cell.textContent;
            return String(raw == null ? '' : raw).trim();
        };
        return {
            row,
            link,
            dataid: (link && link.getAttribute('dataid')) || '',
            trackingNumber: readCell(0),
            date: readCell(1),
            sender: readCell(2),
            recipient: readCell(3),
            weight: readCell(4)
        };
    }

    function collectEbayParcels() {
        const parcels = [];
        document.querySelectorAll('a.openpdf[dataid]').forEach((link) => {
            const row = link.closest('tr');
            if (!row) return;
            const parcel = readParcelFromRow(row, link);
            if (parcel.trackingNumber) parcels.push(parcel);
        });
        return parcels;
    }

    function ensureEbayBatchBar(anchorTable, anchorNode) {
        const existing = document.getElementById('sp-ebay-batch-bar');
        if (existing) return existing;
        const firstLink = anchorTable ? null : document.querySelector('a.openpdf[dataid]');
        if (!anchorTable && !firstLink) return null;

        const bar = knsCreate('div', { id: 'sp-ebay-batch-bar', className: 'sp-ebay-batch-bar' });
        const info = knsCreate('span', { className: 'sp-ebay-batch-info', text: '📦 eBay-Reporting' });
        const button = knsCreate('button', {
            id: 'sp-ebay-batch-open',
            type: 'button',
            className: 'sp-ebay-batch-open',
            text: '📦 Offene an eBay melden',
            title: 'Alle noch nicht gemeldeten Paketscheine dieser Seite an eBay melden'
        });
        button.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            openEbayBatchModal(null);
        });
        const shippedButton = knsCreate('button', {
            id: 'sp-ebay-batch-ship',
            type: 'button',
            className: 'sp-ebay-batch-ship',
            text: '📦 Alle als verschickt markieren',
            title: 'Alle noch nicht an eBay gemeldeten Paketscheine dieser Seite lokal als verschickt markieren. Markierte Pakete werden nicht mehr abgerufen, heruntergeladen oder für das eBay-Tracking-Matching vorgeschlagen.'
        });
        shippedButton.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            void markAllEbayShipped();
        });
        const printReportButton = knsCreate('button', {
            id: 'sp-ebay-batch-print-report',
            type: 'button',
            className: 'sp-ebay-batch-print-report',
            text: '🖨️+📦 Drucken & melden',
            title: 'Alle neuen Paketscheine drucken und die gedruckten Sendungsnummern direkt im eBay-Melde-Dialog übernehmen'
        });
        printReportButton.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            void printAndReportNewEbayLabels();
        });
        const downloadButton = knsCreate('button', {
            id: 'sp-ebay-batch-download',
            type: 'button',
            className: 'sp-ebay-batch-download',
            text: '⬇ Alle neuen herunterladen',
            title: 'Alle noch nicht an eBay gemeldeten Paketscheine dieser Seite als ein PDF herunterladen (Format aus den Einstellungen: A4 zentriert oder A6-Thermo)'
        });
        downloadButton.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            void downloadNewEbayLabels();
        });
        const titlesButton = knsCreate('button', {
            id: 'sp-ebay-batch-titles',
            type: 'button',
            className: 'sp-ebay-batch-titles',
            text: '🏷 Alle Titel abrufen',
            title: 'Artikeltitel laden: Ebay-Import-Seite des Portals (/portal/ebayimport) und eBay-API (90 Tage) werden gelesen, die Titel in die Tabelle nachgetragen (Zuordnung über den Empfängernamen). Bereits an eBay gemeldete Sendungen werden dabei erkannt.'
        });
        titlesButton.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            void refreshEbayArticleTitles();
        });
        bar.appendChild(info);
        bar.appendChild(button);
        bar.appendChild(shippedButton);
        bar.appendChild(titlesButton);
        bar.appendChild(printReportButton);
        bar.appendChild(downloadButton);

        if (anchorNode && anchorNode.parentElement) {
            anchorNode.parentElement.insertBefore(bar, anchorNode);
            return bar;
        }
        const table = anchorTable || (firstLink && firstLink.closest ? firstLink.closest('table') : null);
        if (table && table.parentElement) {
            table.parentElement.insertBefore(bar, table);
        } else {
            document.body.appendChild(bar);
        }
        return bar;
    }

    const EBAY_ARTICLE_WIDTH_PCT = '17';
    const EBAY_STATUS_WIDTH_PCT = '12';

    /** Zellen einer Zeile ohne die von SendPilot eingefügten Spalten. */
    function knsDataCells(row) {
        const cells = [];
        if (!row || !row.children) return cells;
        for (const child of row.children) {
            if (!child || String(child.tagName || '').toUpperCase() !== 'TD') continue;
            if (child.classList && (child.classList.contains('sp-ebay-article-cell')
                || child.classList.contains('sp-ebay-status-cell'))) continue;
            cells.push(child);
        }
        return cells;
    }

    function ebayTableContext() {
        const firstLink = document.querySelector('a.openpdf[dataid]');
        const table = firstLink && firstLink.closest ? firstLink.closest('table') : null;
        if (!table) return null;
        const container = table.closest('.divgreyblock') || table.parentElement;
        let headerTable = table.previousElementSibling;
        if (!(headerTable && headerTable.matches && headerTable.matches('table.listheader'))) {
            headerTable = container && container.querySelector
                ? container.querySelector('table.listheader') : null;
        }
        return { table, headerTable, container };
    }

    /** Spaltenbreiten neu verteilen lassen (nach Umbauten an den Zellen). */
    function invalidateTableWidths(table) {
        if (!table) return;
        const container = table.closest('.divgreyblock') || table.parentElement;
        const tables = [
            table,
            table.previousElementSibling,
            container && container.querySelector ? container.querySelector('table.listheader') : null
        ].filter(Boolean);
        tables.forEach((tbl) => {
            if (!tbl.dataset) return;
            delete tbl.dataset.spWidthsApplied;
            delete tbl.dataset.spOrigWidthPct;
        });
    }

    /**
     * Blendet die Absender-Spalte aus: sie ist immer derselbe Absender und
     * kostet nur Platz. Die Zellen bleiben im DOM (Indizes für readCell bleiben
     * stabil) und werden per CSS ausgeblendet.
     */
    function hideSenderColumn() {
        let changed = false;
        const hide = (cells) => {
            const cell = cells[2];
            if (!cell || !cell.classList) return;
            if (cell.classList.contains('sp-ebay-sender-hidden')) return;
            cell.classList.add('sp-ebay-sender-hidden');
            changed = true;
        };
        collectEbayParcels().forEach((parcel) => hide(knsDataCells(parcel.row)));
        const ctx = ebayTableContext();
        if (ctx && ctx.headerTable) {
            const headerRow = ctx.headerTable.querySelector('tr');
            if (headerRow) {
                hide(Array.from(headerRow.children).filter((cell) => (cell.tagName === 'TD'
                    || cell.tagName === 'TH')
                    && !(cell.classList && (cell.classList.contains('sp-ebay-article-header')
                        || cell.classList.contains('sp-ebay-status-header')))));
            }
        }
        // Ohne Absender-Spalte muss sich der Rest neu verteilen.
        if (changed && ctx) {
            invalidateTableWidths(ctx.table);
            if (typeof setupCopyTools === 'function') setupCopyTools();
        }
        return changed;
    }

    /**
     * Status-Spalte "eBay-Status": zeigt ✓ Gemeldet (mit Datum) oder offen plus
     * Melde-Knopf. Sie ersetzt das kleine Badge neben der Sendungsnummer.
     */
    function renderEbayStatusCell(parcel) {
        const actionCell = parcel.link.closest('td');
        if (!actionCell || !actionCell.parentElement) return;
        const row = actionCell.parentElement;
        let cell = row.querySelector('.sp-ebay-status-cell');
        if (!cell) {
            cell = document.createElement('td');
            cell.className = 'sp-ebay-status-cell';
            cell.dataset.spWidthPct = EBAY_STATUS_WIDTH_PCT;
            row.insertBefore(cell, actionCell);
        }

        const reported = knsReportedEntry(parcel.trackingNumber);
        cell.textContent = '';

        if (reported) {
            const status = knsCreate('span', {
                className: 'sp-ebay-reported-badge',
                text: '✓ Gemeldet'
            });
            status.title = [
                'An eBay gemeldet',
                reported.reportedAt ? `Datum: ${formatKnsDate(reported.reportedAt)}` : '',
                `Order-ID: ${reported.orderId || '–'}`,
                `Carrier: ${reported.carrier || '–'}`
            ].filter(Boolean).join(' · ');
            cell.appendChild(status);
            return;
        }

        // Lokal als verschickt markiert: kein Abruf, kein Download, kein
        // Melde-/Matching-Vorschlag mehr. Klick auf das Badge hebt es wieder auf.
        if (knsShippedHas(parcel.trackingNumber)) {
            const shipped = knsCreate('span', {
                className: 'sp-ebay-shipped-badge',
                text: '✓ Verschickt'
            });
            shipped.title = 'Lokal als verschickt markiert – wird nicht mehr abgerufen, heruntergeladen oder zum Melden vorgeschlagen. Klick: Markierung aufheben.';
            shipped.setAttribute('role', 'button');
            shipped.setAttribute('tabindex', '0');
            const capturedRow = parcel.row;
            const capturedLink = parcel.link;
            shipped.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                const fresh = readParcelFromRow(capturedRow, capturedLink);
                toggleEbayShipped(fresh.trackingNumber);
            });
            cell.appendChild(shipped);
            return;
        }

        const open = knsCreate('span', {
            className: 'sp-ebay-status-open',
            text: 'offen'
        });
        open.title = 'Noch nicht an eBay gemeldet';
        const capturedRow = parcel.row;
        const capturedLink = parcel.link;
        const rowButton = knsCreate('button', {
            type: 'button',
            className: 'sp-ebay-row-btn',
            text: 'melden',
            title: 'Diesen Paketschein an eBay melden'
        });
        rowButton.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            if (event && event.stopPropagation) event.stopPropagation();
            openEbayBatchModal(readParcelFromRow(capturedRow, capturedLink));
        });
        cell.appendChild(open);
        cell.appendChild(rowButton);
    }

    function annotateEbayRows() {
        collectEbayParcels().forEach((parcel) => {
            renderEbayStatusCell(parcel);
            // Alte Badges/Buttons aus der Sendungsnummer-Zelle entfernen.
            const firstCell = knsDataCells(parcel.row)[0];
            if (!firstCell || !firstCell.querySelectorAll) return;
            firstCell.querySelectorAll('.sp-ebay-reported-badge, .sp-ebay-row-btn')
                .forEach((node) => node.remove());
        });
    }

    /**
     * Kopfzelle der Artikelspalte. Sie übernimmt Klassen und Inline-Styles einer
     * vorhandenen Kopfzelle, damit Hintergrund, Schrift und Höhe exakt dem
     * Portal-Header entsprechen – nur Inhalt und Ausrichtung werden gesetzt.
     */
    function buildColumnHeaderCell(label, template, className, widthPct, titleText) {
        // Gleicher Zelltyp wie das Portal (td oder th), damit Tabellenlayout und
        // Portal-Styles unverändert greifen.
        const tag = template && template.tagName ? template.tagName : 'TH';
        const headerCell = document.createElement(tag);
        if (template) {
            if (template.className) headerCell.className = template.className;
            const style = template.getAttribute('style');
            if (style) headerCell.setAttribute('style', style);
            const width = template.getAttribute('width');
            if (width) headerCell.setAttribute('width', width);
        }
        headerCell.classList.add(className);
        headerCell.dataset.spWidthPct = widthPct;
        headerCell.style.width = `${widthPct}%`;
        headerCell.textContent = label;
        if (titleText) headerCell.title = titleText;
        return headerCell;
    }

    /** Kopfzelle der Status-Spalte, direkt vor der PDF-Aktionsspalte. */
    function insertEbayStatusHeader() {
        const ctx = ebayTableContext();
        if (!ctx || !ctx.headerTable) return;
        if (ctx.headerTable.querySelector('.sp-ebay-status-header')) return;
        const firstRow = ctx.headerTable.querySelector('tr');
        if (!firstRow) return;
        const cells = Array.from(firstRow.children)
            .filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
        const actionCell = cells[cells.length - 1] || null;
        const template = cells[cells.length - 1] || cells[0] || null;
        const headerCell = buildColumnHeaderCell(
            'eBay-Status', template, 'sp-ebay-status-header', EBAY_STATUS_WIDTH_PCT,
            'Ob dieser Paketschein bereits an eBay gemeldet wurde'
        );
        if (actionCell) firstRow.insertBefore(headerCell, actionCell);
        else firstRow.appendChild(headerCell);
    }

    /** Zieht die Kopfzeile der Paketscheinliste um die neue Artikelspalte nach.
     *  Die Spalte steht jetzt am Anfang der Tabelle (vor der Paketnummer). */
    function insertEbayArticleHeader(bodyTable, width) {
        if (!bodyTable) return;
        const previous = bodyTable.previousElementSibling;
        let headerTable = previous && previous.matches && previous.matches('table.listheader')
            ? previous : null;
        if (!headerTable) {
            const container = bodyTable.closest('.divgreyblock') || bodyTable.parentElement;
            headerTable = container && container.querySelector
                ? container.querySelector('table.listheader') : null;
        }
        if (!headerTable) return;
        const firstRow = headerTable.querySelector('tr');
        if (!firstRow) return;
        if (headerTable.querySelector('.sp-ebay-article-header')) return;
        const cells = Array.from(firstRow.children)
            .filter((c) => c.tagName === 'TD' || c.tagName === 'TH');
        const template = cells[0] || cells[cells.length - 1] || null;
        const headerCell = buildColumnHeaderCell(
            'Artikel (eBay)', template, 'sp-ebay-article-header', EBAY_ARTICLE_WIDTH_PCT,
            'Verkaufter eBay-Artikel zum Paketschein'
        );
        if (width) headerCell.style.width = width;
        const firstCell = firstRow.children && firstRow.children.length ? firstRow.children[0] : null;
        firstRow.insertBefore(headerCell, firstCell);
    }

    /**
     * Ergänzt die Paketscheinliste um eine Artikelspalte aus den gecachten
     * eBay-Verkäufen. Die Zelle kommt direkt vor die PDF-Aktionsspalte, damit
     * readCell(0..4) und die :last-child-Regeln unverändert bleiben.
     */
    /**
     * Füllt eine Artikelzelle: Titel (gekürzt) und – nur solange kein Titel
     * bekannt ist – ein ⟳-Knopf zum Nachladen der eBay-Titel. Der Titel kann
     * auch aus dem Melde-Protokoll stammen (gemeldete Bestellungen sind nicht
     * mehr "offen" und verschwinden sonst aus der Zuordnung).
     */
    function renderEbayArticleCell(cell, parcel, orders) {
        // Titel auch für bereits verschickte Zeilen für den PDF-Druck merken,
        // ohne das UI-Verhalten der Tabelle zu ändern.
        const orderMatch = matchParcelToOrders(parcel, orders);
        const matchedTitle = orderMatch.order ? formatEbayOrderTitle(orderMatch.order) : '';
        const reportedFallback = knsReportedEntry(parcel.trackingNumber);
        const reportedTitle = reportedFallback && reportedFallback.item
            ? String(reportedFallback.item).trim() : '';

        // Als verschickt markierte Zeilen bekommen keine eBay-Bestellung mehr
        // vorgeschlagen und keinen ⟳-Abruf – sie sind lokal abgeschlossen.
        if (knsShippedHas(parcel.trackingNumber)) {
            cell.dataset.confidence = 'shipped';
            const shippedPdfTitle = reportedTitle || matchedTitle;
            cell.dataset.spEbayTitle = shippedPdfTitle;
            if (shippedPdfTitle) rememberPdfTitle(parcel.dataid, shippedPdfTitle);
            cell.textContent = '';
            const shippedTitle = document.createElement('span');
            shippedTitle.className = 'sp-ebay-article-title';
            shippedTitle.textContent = '–';
            cell.appendChild(shippedTitle);
            cell.title = 'Lokal als verschickt markiert – es wird keine eBay-Bestellung mehr vorgeschlagen.';
            return;
        }

        const match = orderMatch;
        const order = match.order;
        const reportedItem = order ? '' : reportedTitle;
        const article = order ? (order.item || '–') : (reportedItem || '–');
        const pdfTitle = order ? (matchedTitle || '') : reportedItem;
        const source = order ? match.confidence : (reportedItem ? 'reported' : 'none');
        cell.dataset.confidence = source;
        cell.dataset.spEbayTitle = pdfTitle;
        if (pdfTitle) rememberPdfTitle(parcel.dataid, pdfTitle);
        cell.textContent = '';

        const titleSpan = document.createElement('span');
        titleSpan.className = 'sp-ebay-article-title';
        titleSpan.textContent = order && order.orderId
            ? `${article} · #${order.orderId}` : article;
        cell.appendChild(titleSpan);

        if (!order && !reportedItem) {
            const reloadButton = knsCreate('button', {
                type: 'button',
                className: 'sp-ebay-title-btn',
                text: '⟳',
                title: 'eBay-Titel für diesen Paketschein laden'
            });
            reloadButton.setAttribute('aria-label', 'eBay-Titel laden');
            reloadButton.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                void refreshEbayArticleTitles();
            });
            cell.appendChild(reloadButton);
            cell.title = 'Kein eBay-Artikel zugeordnet – ⟳ lädt die eBay-Titel neu';
        } else {
            cell.title = order
                ? `Artikel: ${article}\nOrder-ID: ${order.orderId || '–'}\nZuordnung: ${confidenceBadge(match.confidence).text}`
                : `Artikel: ${article}\n(an eBay gemeldet)`;
        }
    }

    /** Lädt eine Portal-Seite (gleiche Origin, mit Login-Cookies). */
    function knsPortalFetch(path) {
        return fetch(path, { credentials: 'same-origin' }).then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status} für ${path}`);
            return response.text();
        });
    }

    /**
     * Parst die Tabelle der Ebay-Import-Seite (table.tblebaydata): pro Zeile
     * Käufername (aus dem Adress-Span "…::Name::Straße::Ort::Land") und
     * Artikeltitel. Die Titelspalte wird vorzugsweise über die Kopfzeile
     * ("Artikel"/"Titel") bestimmt, sonst die längste Textzelle der Zeile.
     */
    function parsePortalEbayOrders(root) {
        const orders = [];
        if (!root || typeof root.querySelectorAll !== 'function') return orders;

        const rowCells = (row) => Array.from(row.children)
            .filter((cell) => cell.tagName === 'TD' || cell.tagName === 'TH');
        const cellText = (cell) => String((cell && (cell.textContent || '')) || '').trim();
        const findAddress = (row) => {
            const spans = Array.from(row.querySelectorAll ? row.querySelectorAll('span') : []);
            for (const span of spans) {
                const title = span.getAttribute ? String(span.getAttribute('title') || '') : '';
                if (!title.includes('::')) continue;
                const parts = title.split('::').map((part) => part.trim());
                if (parts.length >= 3 && parts[1]) {
                    return { buyer: parts[1], span };
                }
            }
            return null;
        };

        Array.from(root.querySelectorAll('table.tblebaydata')).forEach((table) => {
            const rows = Array.from(table.querySelectorAll('tr'));
            let titleIndex = -1;
            const dataRows = [];
            rows.forEach((row) => {
                if (findAddress(row)) {
                    dataRows.push(row);
                    return;
                }
                const cells = rowCells(row);
                if (cells.length < 2) return;
                cells.forEach((cell, index) => {
                    if (titleIndex === -1 && /artikel|titel|produkt/i.test(cellText(cell))) {
                        titleIndex = index;
                    }
                });
            });

            dataRows.forEach((row) => {
                const address = findAddress(row);
                if (!address || !address.buyer) return;
                const cells = rowCells(row);
                let title = '';
                if (titleIndex >= 0 && cells[titleIndex] && cells[titleIndex] !== address.span.closest('td')) {
                    title = cellText(cells[titleIndex]);
                }
                if (!title) {
                    // Fallback: längste Textzelle außerhalb der Adresszelle
                    const addressCell = address.span.closest ? address.span.closest('td') : null;
                    cells.forEach((cell) => {
                        if (cell === addressCell) return;
                        const text = cellText(cell);
                        if (text.length > title.length && /[a-zA-Z]/.test(text)) title = text;
                    });
                }
                if (!title) return;
                orders.push({ buyer: address.buyer, item: title, orderId: '' });
            });
        });
        return orders;
    }

    /** Führt Portal- und API-Verkäufe zusammen (ohne doppelte Einträge). */
    function mergeEbayOrders() {
        const merged = [];
        const indexByKey = new Map();
        Array.prototype.slice.call(arguments).forEach((list) => {
            (Array.isArray(list) ? list : []).forEach((order) => {
                if (!order || (!order.buyer && !order.item)) return;
                const key = order.orderId
                    ? `id:${order.orderId}`
                    : `name:${normalizeRecipientName(order.buyer)}|${normalizeRecipientName(order.item)}`;
                if (indexByKey.has(key)) {
                    const existing = merged[indexByKey.get(key)];
                    ['orderId', 'status', 'item', 'buyer'].forEach((field) => {
                        if (!existing[field] && order[field]) existing[field] = order[field];
                    });
                    return;
                }
                indexByKey.set(key, merged.length);
                merged.push({ ...order });
            });
        });
        return merged;
    }

    /**
     * Erkennt als "offen" geführte Zeilen, die tatsächlich schon an eBay
     * gemeldet wurden (z. B. direkt auf ebay.de): Die zugeordnete Bestellung
     * ist erfüllt und ihre Sendungsnummer bei eBay deckt sich mit der der
     * Zeile. Solche Zeilen kommen ins Melde-Protokoll (auch persistent),
     * damit sie beim nächsten Laden als ✓ Gemeldet erscheinen.
     */
    async function reconcileEbayReportedFromOrders(orders) {
        const candidates = [];
        collectEbayParcels().forEach((parcel) => {
            if (knsReportedEntry(parcel.trackingNumber)) return;
            // Lokal als verschickt markiert: kein automatischer eBay-Abgleich mehr.
            if (knsShippedHas(parcel.trackingNumber)) return;
            const match = matchParcelToOrders(parcel, orders);
            if (!match.order || !match.order.orderId) return;
            if (match.candidates.length > 1) return;
            if (String(match.order.status || '').toUpperCase() !== 'FULFILLED') return;
            candidates.push({ parcel, order: match.order });
        });
        if (!candidates.length) return 0;

        const orderIds = [...new Set(candidates.map((candidate) => candidate.order.orderId))];
        const response = await knsSendMessage({
            type: 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS',
            orderIds
        });
        if (!response || response.ok !== true || !Array.isArray(response.fulfillments)) return 0;

        const byTracking = new Map();
        response.fulfillments.forEach((fulfillment) => {
            const key = knsNormalizeTracking(fulfillment && fulfillment.trackingNumber);
            if (key) byTracking.set(key, fulfillment);
        });

        let reconciled = 0;
        candidates.forEach(({ parcel, order }) => {
            const fulfillment = byTracking.get(knsNormalizeTracking(parcel.trackingNumber));
            if (!fulfillment || fulfillment.orderId !== order.orderId) return;
            const entry = {
                orderId: order.orderId,
                trackingNumber: parcel.trackingNumber,
                carrier: fulfillment.carrier || '',
                fulfillmentId: fulfillment.fulfillmentId || '',
                item: order.item || '',
                reportedAt: fulfillment.shippedDate || new Date().toISOString(),
                source: 'ebay-api'
            };
            markEbayReported(parcel.trackingNumber, entry);
            void knsSendMessage({ type: 'SENDPILOT_EBAY_ADD_REPORTED', entry });
            reconciled += 1;
        });
        return reconciled;
    }

    /**
     * Holt die Artikeltitel aus beiden Quellen: der Ebay-Import-Seite des
     * Portals (/portal/ebayimport, tblebaydata) und der eBay-API (alle
     * Bestellungen der letzten 90 Tage). Das Portal allein reicht nicht:
     * Dort stehen nur noch nicht importierte Verkäufe – bereits importierte
     * (und damit die meisten Paketscheine dieser Seite) fehlen. Nebenbei
     * gleicht der Abruf bereits an eBay gemeldete Sendungen ab.
     */
    async function refreshEbayArticleTitles(options) {
        if (knsTitlesFetchPromise) return knsTitlesFetchPromise;
        const opts = options || {};
        const quiet = Boolean(opts.quiet);
        const titlesButton = document.getElementById('sp-ebay-batch-titles');
        if (titlesButton && titlesButton.disabled) return;
        if (titlesButton) titlesButton.disabled = true;
        if (!quiet) showToast('Titel werden geladen (Portal + eBay-API) …', 'info', 3000);
        const task = (async () => {
            try {
                let portalOrders = [];
                try {
                    const html = await knsPortalFetch('/portal/ebayimport');
                    const doc = new DOMParser().parseFromString(html, 'text/html');
                    portalOrders = parsePortalEbayOrders(doc);
                } catch (error) {
                    portalOrders = [];
                }

                let apiOrders = [];
                let apiError = '';
                const syncResponse = await knsSendMessage({
                    type: 'SENDPILOT_EBAY_SYNC',
                    options: { unfulfilledOnly: false, days: 90, limit: 100 }
                });
                if (!(syncResponse && syncResponse.ok === true)) {
                    apiError = (syncResponse && syncResponse.error) || 'unbekannter Fehler';
                }
                // Gecachte Verkäufe immer nachladen: Ohne frischen Sync (z. B. API nicht
                // verbunden) stehen hier zuletzt synchronisierte bzw. von der eBay-Seite
                // erfasste Bestellungen – die Titel bleiben dann trotzdem sichtbar.
                const cached = await knsSendMessage({ type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
                if (cached && cached.ok && Array.isArray(cached.orders)) apiOrders = cached.orders;

                const orders = mergeEbayOrders(portalOrders, apiOrders);
                if (orders.length) knsLatestOrders = mergeEbayOrders(knsLatestOrders, orders);
                // Spalte immer aufbauen: Auch ohne offene Bestellungen liefert das
                // Melde-Protokoll Titel für bereits gemeldete Sendungen.
                addEbayArticleColumn(orders);
                if (!orders.length) {
                    if (!quiet) {
                        showToast(
                            'Keine Titel geladen: keine Verkäufe gefunden – weder auf „Ebay Import“ im Portal'
                            + ' noch über die eBay-API' + (apiError ? ` (${apiError})` : '')
                            + '. Bitte die Ebay-Import-Seite einmal im Portal öffnen oder die eBay-API in den Einstellungen verbinden.',
                            'warn',
                            7000
                        );
                    }
                    return;
                }

                const reconciled = await reconcileEbayReportedFromOrders(orders).catch(() => 0);

                const parcels = collectEbayParcels();
                let matched = 0;
                parcels.forEach((parcel) => {
                    const cell = parcel.row.querySelector('.sp-ebay-article-cell');
                    if (cell && cell.dataset.confidence && cell.dataset.confidence !== 'none') {
                        matched += 1;
                    }
                });
                if (!quiet) {
                    showToast(
                        `${orders.length} Titel geladen (Portal: ${portalOrders.length} · eBay-API: ${apiOrders.length})`
                        + ` · ${matched} von ${parcels.length} Paketscheinen zugeordnet (Abgleich über Empfängername)`
                        + (reconciled ? ` · ${reconciled} als bereits gemeldet erkannt` : ''),
                        matched > 0 ? 'success' : 'warn',
                        5000
                    );
                }
            } catch (error) {
                const message = error && error.message ? error.message : String(error);
                showToast(`Titel konnten nicht geladen werden: ${message}`, 'warn', 6000);
            } finally {
                if (titlesButton) titlesButton.disabled = false;
                if (knsTitlesFetchPromise === task) knsTitlesFetchPromise = null;
            }
        })();
        knsTitlesFetchPromise = task;
        return task;
    }

    function addEbayArticleColumn(orders) {
        // Spalte auch ohne gecachte Bestellungen aufbauen, solange das
        // Melde-Protokoll Titel liefert (gemeldete Bestellungen sind nicht mehr offen).
        const hasOrders = Array.isArray(orders) && orders.length > 0;
        if (hasOrders) knsLatestOrders = mergeEbayOrders(knsLatestOrders, orders);
        const hasReportedTitles = !hasOrders && collectEbayParcels().some((parcel) => {
            const entry = knsReportedEntry(parcel.trackingNumber);
            return Boolean(entry && entry.item);
        });
        if (!hasOrders && !hasReportedTitles) return;
        const width = `${EBAY_ARTICLE_WIDTH_PCT}%`;
        const patchedTables = new Set();
        collectEbayParcels().forEach((parcel) => {
            const actionCell = parcel.link.closest('td');
            if (!actionCell || !actionCell.parentElement) return;
            const row = actionCell.parentElement;

            let cell = row.querySelector('.sp-ebay-article-cell');
            if (cell) {
                // Schon vorhanden: nur Inhalt aktualisieren (z. B. nach ⟳).
                renderEbayArticleCell(cell, parcel, orders);
                return;
            }

            cell = document.createElement('td');
            cell.className = 'sp-ebay-article-cell';
            cell.style.width = width;
            cell.dataset.spWidthPct = EBAY_ARTICLE_WIDTH_PCT;
            renderEbayArticleCell(cell, parcel, orders);
            // Artikel zuerst: die interessanteste Info steht ganz links.
            const firstRowCell = row.children && row.children.length ? row.children[0] : null;
            row.insertBefore(cell, firstRowCell);

            const table = actionCell.closest('table');
            if (table && !patchedTables.has(table)) {
                patchedTables.add(table);
                insertEbayArticleHeader(table, width);
                // Spaltenbreiten neu verteilen, damit die neue Spalte Platz bekommt
                // und die Summe bei 100 % bleibt.
                invalidateTableWidths(table);
            }
        });
    }

    function ensureEbayReportingStyle() {
        if (document.getElementById('sp-ebay-reporting-style')) return;
        if (!document.head) return;
        const style = document.createElement('style');
        style.id = 'sp-ebay-reporting-style';
        style.textContent = `
            /* Strikt einzeilig: Info-Label und Knöpfe bleiben in einer Reihe.
               Bei schmalem Viewport schrumpfen und kürzen sich Einträge sauber
               per Ellipsis, statt in eine zweite Zeile umzubrechen. */
            #sp-ebay-batch-bar {
                display: flex;
                flex-wrap: nowrap;
                align-items: center;
                gap: 5px;
                box-sizing: border-box;
                max-width: 100%;
                margin: 6px 0 8px 0;
                padding: 5px 8px;
                overflow: hidden;
                background: #f8fafc;
                border: 1px solid #e2e8f0;
                border-radius: 6px;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 12px;
            }
            #sp-ebay-batch-bar .sp-ebay-batch-info {
                flex: 0 1 auto;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                margin-right: auto;
                font-weight: 700;
                white-space: nowrap;
                color: #334155;
            }
            #sp-ebay-batch-bar button {
                flex: 0 1 auto;
                min-width: 0;
                white-space: nowrap;
                overflow: hidden;
                text-overflow: ellipsis;
            }
            /* Ruhige, neutrale Leisten-Knöpfe: unterscheidbar über den Text,
               nicht über die Farbe. */
            #sp-ebay-batch-bar #sp-ebay-batch-open,
            #sp-ebay-batch-bar #sp-ebay-batch-print-report,
            #sp-ebay-batch-bar #sp-ebay-batch-download,
            #sp-ebay-batch-bar #sp-ebay-batch-titles,
            #sp-ebay-batch-bar #sp-ebay-batch-ship {
                background: #fff;
                color: #334155;
                border: 1px solid #cbd5e1;
                border-radius: 4px;
                padding: 4px 8px;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
            }
            #sp-ebay-batch-bar #sp-ebay-batch-open:hover,
            #sp-ebay-batch-bar #sp-ebay-batch-print-report:hover,
            #sp-ebay-batch-bar #sp-ebay-batch-download:hover,
            #sp-ebay-batch-bar #sp-ebay-batch-titles:hover,
            #sp-ebay-batch-bar #sp-ebay-batch-ship:hover {
                background: #f1f5f9;
            }
            #sp-ebay-batch-bar #sp-ebay-batch-print-report:disabled,
            #sp-ebay-batch-bar #sp-ebay-batch-download:disabled,
            #sp-ebay-batch-bar #sp-ebay-batch-titles:disabled,
            #sp-ebay-batch-bar #sp-ebay-batch-ship:disabled {
                background: #e2e8f0;
                color: #94a3b8;
                cursor: not-allowed;
            }
            .sp-ebay-row-btn {
                margin-left: 6px;
                background: #f1f5f9;
                border: 1px solid #cbd5e1;
                color: #334155;
                border-radius: 4px;
                padding: 1px 6px;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                vertical-align: middle;
            }
            /* Sendungsnummer + Badge in einer Zeile: die Nummer wird gekürzt,
               das ✓ bleibt immer vollständig sichtbar. Bewusst kein Flex auf
               der Zelle – das bricht bei table-layout: fixed die Spaltenbreite. */
            td.tdoverflow:has(> .sp-ebay-reported-badge) > span[title],
            td.tdoverflow:has(> .sp-ebay-row-btn) > span[title],
            td.tdoverflow:has(> .sp-ebay-shipped-badge) > span[title] {
                display: inline-block;
                vertical-align: middle;
                max-inline-size: calc(100% - 58px);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .sp-ebay-reported-badge {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                margin-left: 6px;
                background: #e2e8f0;
                border: 1px solid #cbd5e1;
                color: #334155;
                border-radius: 4px;
                padding: 1px 6px;
                font-size: 11px;
                font-weight: 700;
                vertical-align: middle;
            }
            .sp-ebay-shipped-badge {
                display: inline-flex;
                align-items: center;
                gap: 3px;
                margin-left: 6px;
                background: #e2e8f0;
                border: 1px solid #94a3b8;
                color: #475569;
                border-radius: 4px;
                padding: 1px 6px;
                font-size: 11px;
                font-weight: 600;
                vertical-align: middle;
                cursor: pointer;
            }
            .sp-ebay-shipped-badge:hover { background: #f1f5f9; }
            .sp-ebay-article-cell {
                overflow: hidden;
                white-space: nowrap;
                color: #475569;
                font-size: 12px !important;
                text-align: start;
                padding-inline: 6px;
            }
            .sp-ebay-article-title {
                display: inline-block;
                vertical-align: middle;
                max-inline-size: calc(100% - 26px);
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            .sp-ebay-title-btn {
                display: inline-flex;
                align-items: center;
                justify-content: center;
                inline-size: 18px;
                block-size: 18px;
                margin-inline-start: 2px;
                padding: 0;
                vertical-align: middle;
                background: #eff6ff;
                border: 1px solid #bfdbfe;
                border-radius: 4px;
                color: #1d4ed8;
                font-size: 12px;
                line-height: 1;
                cursor: pointer;
            }
            .sp-ebay-title-btn:hover { background: #dbeafe; }
            /* Status-Spalte */
            .sp-ebay-status-cell {
                white-space: nowrap;
                overflow: hidden;
                text-align: start;
                padding-inline: 6px;
                vertical-align: middle;
            }
            .sp-ebay-status-cell .sp-ebay-row-btn { margin-left: 0; }
            .sp-ebay-status-open {
                display: inline-flex;
                align-items: center;
                color: #64748b;
                font-size: 11px;
                font-weight: 600;
                vertical-align: middle;
            }
            /* Absender-Spalte ausblenden (immer derselbe Absender) */
            .sp-ebay-sender-hidden { display: none !important; }
            .sp-ebay-article-cell[data-confidence="none"] { color: #94a3b8; }
            /* eBay-Kopfzelle exakt im Portal-Header-Look */
            table th.sp-ebay-article-header,
            table td.sp-ebay-article-header,
            table th.sp-ebay-status-header,
            table td.sp-ebay-status-header {
                color: #ffffff !important;
                font-size: 12px !important;
                font-weight: 700 !important;
                text-align: start !important;
                white-space: nowrap !important;
                overflow: hidden !important;
                text-overflow: ellipsis !important;
                vertical-align: middle !important;
            }
            table th.sp-ebay-article-header a,
            table td.sp-ebay-article-header a,
            table th.sp-ebay-status-header a,
            table td.sp-ebay-status-header a {
                color: #ffffff !important;
                text-decoration: none !important;
            }
            #sp-ebay-batch-modal {
                position: fixed;
                inset: 0;
                z-index: 999998;
                background: rgba(15, 23, 42, 0.55);
                display: none;
                align-items: center;
                justify-content: center;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-box {
                background: #fff;
                border-radius: 10px;
                box-shadow: 0 20px 50px rgba(0,0,0,0.35);
                width: min(920px, 94vw);
                max-height: 90vh;
                box-sizing: border-box;
                display: flex;
                flex-direction: column;
                overflow: hidden;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-header {
                display: flex;
                align-items: center;
                justify-content: space-between;
                padding: 12px 16px;
                border-bottom: 1px solid #e5e7eb;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-header strong { font-size: 14px; color: #1e3a8a; }
            #sp-ebay-batch-modal .sp-ebay-batch-close {
                background: transparent;
                border: 0;
                font-size: 16px;
                cursor: pointer;
                color: #6b7280;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-body {
                padding: 12px 16px;
                flex: 1 1 auto;
                min-height: 0;
                overflow-y: auto;
                overflow-x: hidden;
                display: flex;
                flex-direction: column;
                gap: 8px;
                font-size: 12px;
                color: #1f2937;
            }
            #sp-ebay-batch-modal .sp-ebay-modal-row {
                display: grid;
                grid-template-columns: 20px minmax(0, 1.1fr) 90px minmax(0, 1.6fr) auto;
                gap: 6px;
                align-items: center;
                min-width: 0;
                padding: 4px 8px;
                border: 1px solid #e2e8f0;
                border-radius: 4px;
                background: #fff;
            }
            #sp-ebay-batch-modal .sp-ebay-row-info {
                display: flex;
                align-items: center;
                gap: 6px;
                min-width: 0;
                overflow: hidden;
                white-space: nowrap;
            }
            #sp-ebay-batch-modal .sp-ebay-row-tracking {
                font-weight: 700;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            #sp-ebay-batch-modal .sp-ebay-row-recipient {
                color: #64748b;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            #sp-ebay-batch-modal select { font-size: 11px; padding: 3px; border: 1px solid #cbd5e1; border-radius: 4px; min-width: 0; max-width: 100%; }
            #sp-ebay-batch-modal .sp-ebay-row-status {
                font-size: 11px;
                font-weight: 600;
                color: #334155;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
            }
            #sp-ebay-batch-modal .sp-ebay-row-status[data-kind="error"] { color: #b91c1c; }
            #sp-ebay-batch-modal .sp-ebay-row-status[data-kind="pending"] { color: #64748b; }
            #sp-ebay-batch-modal .sp-ebay-batch-footer {
                display: flex;
                align-items: center;
                flex-wrap: wrap;
                gap: 6px 8px;
                padding: 10px 16px;
                border-top: 1px solid #e5e7eb;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-status {
                flex: 1 1 160px;
                min-width: 0;
                overflow: hidden;
                text-overflow: ellipsis;
                white-space: nowrap;
                font-size: 11px;
                color: #b45309;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-footer button { flex: 0 0 auto; white-space: nowrap; }
            #sp-ebay-batch-modal .sp-ebay-batch-cancel,
            #sp-ebay-batch-modal .sp-ebay-batch-confirm,
            #sp-ebay-batch-modal .sp-ebay-open-options {
                border-radius: 4px;
                padding: 6px 12px;
                font-size: 12px;
                font-weight: 600;
                cursor: pointer;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-cancel {
                background: #fff;
                border: 1px solid #cbd5e1;
                color: #475569;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-confirm {
                background: #2563eb;
                border: 1px solid #2563eb;
                color: #fff;
            }
            #sp-ebay-batch-modal .sp-ebay-batch-confirm:disabled {
                background: #cbd5e1;
                border-color: #cbd5e1;
                cursor: not-allowed;
            }
            #sp-ebay-batch-modal .sp-ebay-open-options {
                background: #2563eb;
                border: 1px solid #2563eb;
                color: #fff;
                align-self: flex-start;
            }
            #sp-ebay-result-overlay {
                position: fixed;
                inset: 0;
                z-index: 1000000;
                display: flex;
                align-items: center;
                justify-content: center;
                background: rgba(15, 23, 42, 0.35);
                pointer-events: none;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            }
            #sp-ebay-result-overlay .sp-ebay-result-card {
                background: #15803d;
                color: #ffffff;
                padding: 18px 28px;
                border-radius: 12px;
                box-shadow: 0 20px 50px rgba(0, 0, 0, 0.35);
                font-size: 16px;
                font-weight: 700;
                display: flex;
                align-items: center;
                gap: 10px;
                max-width: min(520px, 90vw);
                overflow-wrap: anywhere;
                text-align: center;
            }
            #sp-ebay-result-overlay .sp-ebay-result-card[data-kind="warn"] {
                background: #b45309;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureEbayModal() {
        let modal = document.getElementById('sp-ebay-batch-modal');
        if (modal) return modal;

        modal = knsCreate('div', { id: 'sp-ebay-batch-modal', className: 'sp-ebay-batch-modal' });
        modal.style.display = 'none';

        const box = knsCreate('div', { className: 'sp-ebay-batch-box' });
        const header = knsCreate('div', { className: 'sp-ebay-batch-header' });
        header.appendChild(knsCreate('strong', { text: '📦 Offene Paketscheine an eBay melden' }));
        const closeButton = knsCreate('button', {
            type: 'button',
            className: 'sp-ebay-batch-close',
            text: '✕',
            title: 'Schließen'
        });
        closeButton.addEventListener('click', closeEbayBatchModal);
        header.appendChild(closeButton);

        const body = knsCreate('div', { className: 'sp-ebay-batch-body' });

        const footer = knsCreate('div', { className: 'sp-ebay-batch-footer' });
        const status = knsCreate('span', { className: 'sp-ebay-batch-status' });
        const cancel = knsCreate('button', {
            type: 'button',
            className: 'sp-ebay-batch-cancel',
            text: 'Abbrechen'
        });
        cancel.addEventListener('click', closeEbayBatchModal);
        const confirm = knsCreate('button', {
            id: 'sp-ebay-batch-confirm',
            type: 'button',
            className: 'sp-ebay-batch-confirm',
            text: 'Ausgewählte (0) jetzt an eBay melden',
            disabled: true
        });
        confirm.addEventListener('click', () => {
            void confirmEbayReporting();
        });
        footer.appendChild(status);
        footer.appendChild(cancel);
        footer.appendChild(confirm);

        box.appendChild(header);
        box.appendChild(body);
        box.appendChild(footer);
        modal.appendChild(box);
        document.body.appendChild(modal);
        return modal;
    }

    function openEbayBatchModal(focusParcel, printedTrackings) {
        ensureEbayReportingStyle();
        const modal = ensureEbayModal();
        modal.style.display = 'flex';
        modal.dataset.reportingState = '';
        modal.dataset.focusTracking = focusParcel ? focusParcel.trackingNumber : '';
        modal.dataset.printedTrackings = Array.isArray(printedTrackings) && printedTrackings.length
            ? JSON.stringify(printedTrackings) : '';

        const header = modal.querySelector('.sp-ebay-batch-header');
        const heading = header ? header.querySelector('strong') : null;
        if (heading) {
            heading.textContent = modal.dataset.printedTrackings
                ? '📦 Gedruckte Paketscheine an eBay melden'
                : '📦 Offene Paketscheine an eBay melden';
        }

        const body = modal.querySelector('.sp-ebay-batch-body');
        const status = modal.querySelector('.sp-ebay-batch-status');
        const confirm = modal.querySelector('.sp-ebay-batch-confirm');
        if (status) status.textContent = '';
        if (confirm) {
            confirm.disabled = true;
            confirm.textContent = 'Ausgewählte (0) jetzt an eBay melden';
        }
        if (body) {
            body.textContent = '';
            body.appendChild(knsCreate('div', {
                className: 'sp-ebay-loading',
                text: '⏳ Lade offene eBay-Bestellungen…'
            }));
        }

        knsSendMessage({
            type: 'SENDPILOT_EBAY_GET_OPEN_ORDERS',
            options: { days: 30, limit: 50 }
        }).then((response) => {
            renderEbayBatchModal(
                modal,
                response,
                modal.dataset.focusTracking || '',
                modal.dataset.printedTrackings || ''
            );
        });
    }

    function renderEbayBatchModal(modal, response, focusTracking, printedTrackingsJson) {
        const body = modal.querySelector('.sp-ebay-batch-body');
        if (!body) return;
        body.textContent = '';

        if (!response || response.ok !== true) {
            const message = (response && response.error) || 'eBay-Bestellungen konnten nicht geladen werden.';
            body.appendChild(knsCreate('div', { className: 'sp-ebay-error', text: message }));
            if (response && (response.notConfigured || response.needsReauth)) {
                const settings = knsCreate('button', {
                    type: 'button',
                    className: 'sp-ebay-open-options',
                    text: 'SendPilot-Einstellungen öffnen'
                });
                settings.addEventListener('click', () => {
                    knsSendMessage({ type: 'SENDPILOT_OPEN_OPTIONS' });
                });
                body.appendChild(settings);
            }
            const confirm = modal.querySelector('.sp-ebay-batch-confirm');
            if (confirm) {
                confirm.disabled = true;
                confirm.textContent = 'Ausgewählte (0) jetzt an eBay melden';
            }
            return;
        }

        const orders = Array.isArray(response.orders) ? response.orders : [];
        const reported = Array.isArray(response.reported) ? response.reported : [];
        const needsReauth = Boolean(response.scopeInfo && response.scopeInfo.needsReauth);
        modal.dataset.needsReauth = needsReauth ? 'true' : 'false';
        // Order-ID -> Artikeltitel, damit der Titel beim Melden mit ins
        // Protokoll kommt (gemeldete Bestellungen verschwinden aus "offen").
        const itemMap = {};
        orders.forEach((order) => {
            if (order && order.orderId) itemMap[order.orderId] = order.item || '';
        });
        modal.dataset.spEbayItems = JSON.stringify(itemMap);
        if (Array.isArray(response.reported)) {
            // Zusammenführen statt ersetzen: eine Teilantwort darf bekannte
            // Meldungen nicht aus dem Badge-Zustand werfen.
            knsReportedIndex = knsMergeReportedIndex(knsReportedIndex, reported);
        } else if (!knsReportedIndex) {
            knsReportedIndex = new Map();
        }

        if (needsReauth) {
            const reauthBox = knsCreate('div', {
                className: 'sp-ebay-error',
                text: 'Die bestehende eBay-Verbindung hat nur Lese-Rechte. Bitte einmalig in den SendPilot-Einstellungen neu verbinden, um Sendungsnummern melden zu können.'
            });
            const settings = knsCreate('button', {
                type: 'button',
                className: 'sp-ebay-open-options',
                text: 'SendPilot-Einstellungen öffnen'
            });
            settings.addEventListener('click', () => {
                knsSendMessage({ type: 'SENDPILOT_OPEN_OPTIONS' });
            });
            body.appendChild(reauthBox);
            body.appendChild(settings);
        }

        let printedSet = null;
        if (printedTrackingsJson) {
            try {
                const list = JSON.parse(printedTrackingsJson);
                if (Array.isArray(list) && list.length) printedSet = new Set(list);
            } catch (e) {
                printedSet = null;
            }
        }

        const parcels = collectPageEbayParcels().filter((parcel) => {
            if (printedSet && !printedSet.has(parcel.trackingNumber)) return false;
            if (focusTracking) return parcel.trackingNumber === focusTracking;
            // Lokal als verschickt markiert: kein Melde-/Matching-Vorschlag mehr.
            if (knsShippedHas(parcel.trackingNumber)) return false;
            return !knsReportedHas(knsReportedIndex, parcel.trackingNumber);
        });

        if (!parcels.length) {
            body.appendChild(knsCreate('div', {
                className: 'sp-ebay-empty',
                text: focusTracking
                    ? 'Kein offener Paketschein für diese Zeile gefunden.'
                    : printedSet
                        ? 'Die gedruckten Paketscheine sind bereits an eBay gemeldet.'
                        : 'Alle Paketscheine dieser Seite sind bereits an eBay gemeldet.'
            }));
            const confirm = modal.querySelector('.sp-ebay-batch-confirm');
            if (confirm) {
                confirm.disabled = true;
                confirm.textContent = 'Ausgewählte (0) jetzt an eBay melden';
            }
            annotateEbayRows();
            return;
        }

        const usedOrderIds = new Set();

        parcels.forEach((parcel) => {
            const match = matchParcelToOrders(parcel, orders);
            const selectedOrderId = match.order && match.order.orderId ? match.order.orderId : '';
            const carrier = detectCarrierFromTracking(parcel.trackingNumber) || 'DPD';
            let checked = false;
            if (match.confidence === 'exact' && selectedOrderId && !usedOrderIds.has(selectedOrderId)) {
                checked = true;
                usedOrderIds.add(selectedOrderId);
            }
            const row = buildEbayModalRow(modal, parcel, orders, match, carrier, selectedOrderId, checked);
            body.appendChild(row.element);
        });

        updateEbayModalFooter(modal);
        annotateEbayRows();
    }

    function buildEbayModalRow(modal, parcel, orders, match, carrier, selectedOrderId, checked) {
        const element = knsCreate('div', {
            className: 'sp-ebay-modal-row',
            dataset: {
                tracking: parcel.trackingNumber,
                confidence: match.confidence,
                dataid: parcel.dataid || ''
            }
        });

        const check = knsCreate('input', {
            type: 'checkbox',
            className: 'sp-ebay-row-check',
            checked,
            title: 'Paket an eBay melden'
        });

        const info = knsCreate('div', { className: 'sp-ebay-row-info' });
        // Einzeilig: Sendungsnummer · Empfänger · Datum in einer Zeile.
        info.appendChild(knsCreate('span', {
            className: 'sp-ebay-row-tracking',
            text: parcel.trackingNumber
        }));
        const details = [parcel.recipient, parcel.date].filter(Boolean).join(' · ');
        info.appendChild(knsCreate('span', {
            className: 'sp-ebay-row-recipient',
            text: details || '–'
        }));

        const carrierSelect = knsCreate('select', {
            className: 'sp-ebay-carrier-select',
            title: 'Versanddienstleister'
        });
        KNS_EBAY_CARRIERS.forEach((entry) => {
            carrierSelect.appendChild(knsCreate('option', {
                value: entry.value,
                text: entry.label,
                selected: entry.value === carrier
            }));
        });
        carrierSelect.value = carrier;

        const orderSelect = knsCreate('select', {
            className: 'sp-ebay-order-select',
            title: 'eBay-Bestellung'
        });
        orderSelect.appendChild(knsCreate('option', {
            value: '',
            text: '– Bestellung wählen –',
            selected: !selectedOrderId
        }));
        orders.forEach((order) => {
            const orderId = order.orderId || '';
            const label = [order.orderId, order.buyer, order.item].filter(Boolean).join(' · ');
            orderSelect.appendChild(knsCreate('option', {
                value: orderId,
                text: label || orderId || '–',
                selected: orderId === selectedOrderId
            }));
        });
        orderSelect.value = selectedOrderId;

        const badge = confidenceBadge(match.confidence);
        const status = knsCreate('span', {
            className: 'sp-ebay-row-status',
            text: badge.text,
            title: badge.text
        });
        status.dataset.kind = badge.kind;

        orderSelect.addEventListener('change', () => {
            updateEbayModalFooter(modal);
        });
        check.addEventListener('change', () => {
            updateEbayModalFooter(modal);
        });

        element.appendChild(check);
        element.appendChild(info);
        element.appendChild(carrierSelect);
        element.appendChild(orderSelect);
        element.appendChild(status);

        return {
            element,
            parcel,
            check,
            carrierSelect,
            orderSelect,
            status,
            match
        };
    }

    function confidenceBadge(confidence) {
        if (confidence === 'exact') return { text: '✓ Eindeutig', kind: 'exact' };
        if (confidence === 'ambiguous' || confidence === 'fuzzy') return { text: '⚠ Prüfen', kind: 'warn' };
        return { text: '– Offen', kind: 'none' };
    }

    function updateEbayModalFooter(modal) {
        if (!modal) return;
        const rows = modal.querySelectorAll('.sp-ebay-modal-row');
        const seenOrderIds = new Set();
        const duplicateOrderIds = new Set();
        let selected = 0;
        let missingOrder = 0;

        rows.forEach((rowElement) => {
            const check = rowElement.querySelector('.sp-ebay-row-check');
            if (!check || !check.checked) return;
            selected += 1;
            const orderSelect = rowElement.querySelector('.sp-ebay-order-select');
            const orderId = orderSelect ? orderSelect.value : '';
            if (!orderId) {
                missingOrder += 1;
                return;
            }
            if (seenOrderIds.has(orderId)) duplicateOrderIds.add(orderId);
            else seenOrderIds.add(orderId);
        });

        const confirm = modal.querySelector('.sp-ebay-batch-confirm');
        const status = modal.querySelector('.sp-ebay-batch-status');
        const hasDuplicates = duplicateOrderIds.size > 0;

        if (confirm) {
            confirm.textContent = `Ausgewählte (${selected}) jetzt an eBay melden`;
            confirm.disabled = selected === 0
                || hasDuplicates
                || missingOrder > 0
                || modal.dataset.needsReauth === 'true'
                || modal.dataset.reportingState === 'running'
                || modal.dataset.reportingState === 'done';
        }

        if (status && modal.dataset.reportingState !== 'running' && modal.dataset.reportingState !== 'done') {
            if (hasDuplicates) {
                status.textContent = `⚠ ${duplicateOrderIds.size} Bestellung(en) mehrfach ausgewählt`;
                status.dataset.kind = 'warn';
            } else if (missingOrder > 0) {
                status.textContent = '⚠ Bitte für jede ausgewählte Zeile eine Bestellung wählen';
                status.dataset.kind = 'warn';
            } else {
                status.textContent = '';
                status.dataset.kind = '';
            }
        }
    }

    function collectEbaySelections(modal) {
        let itemMap = {};
        try {
            itemMap = JSON.parse(modal.dataset.spEbayItems || '{}') || {};
        } catch (error) {
            itemMap = {};
        }
        const selections = [];
        modal.querySelectorAll('.sp-ebay-modal-row').forEach((rowElement) => {
            const check = rowElement.querySelector('.sp-ebay-row-check');
            if (!check || !check.checked) return;
            const carrierSelect = rowElement.querySelector('.sp-ebay-carrier-select');
            const orderSelect = rowElement.querySelector('.sp-ebay-order-select');
            const orderId = orderSelect ? orderSelect.value : '';
            selections.push({
                element: rowElement,
                trackingNumber: rowElement.dataset.tracking || '',
                dataid: rowElement.dataset.dataid || '',
                carrier: carrierSelect ? carrierSelect.value : 'DPD',
                orderId,
                item: itemMap[orderId] || ''
            });
        });
        return selections;
    }

    function setEbayRowStatus(rowElement, text, kind) {
        const status = rowElement.querySelector('.sp-ebay-row-status');
        if (!status) return;
        status.textContent = text;
        status.title = text;
        status.dataset.kind = kind || '';
    }

    function markEbayReported(trackingNumber, info) {
        if (!trackingNumber) return;
        if (!knsReportedIndex) knsReportedIndex = new Map();
        const key = knsNormalizeTracking(trackingNumber);
        knsReportedIndex.set(key || trackingNumber, info);
        annotateEbayRows();
        refreshEbayImportTable();
    }

    function confirmEbayReporting() {
        const modal = document.getElementById('sp-ebay-batch-modal');
        if (!modal) return Promise.resolve();
        if (modal.dataset.reportingState === 'running') return Promise.resolve();

        const selections = collectEbaySelections(modal);
        if (!selections.length) return Promise.resolve();

        const orderIds = selections.map((selection) => selection.orderId).filter(Boolean);
        const hasDuplicates = new Set(orderIds).size !== orderIds.length;
        if (hasDuplicates || selections.some((selection) => !selection.orderId)) {
            updateEbayModalFooter(modal);
            return Promise.resolve();
        }

        modal.dataset.reportingState = 'running';
        updateEbayModalFooter(modal);

        const run = async () => {
            let success = 0;
            for (const selection of selections) {
                setEbayRowStatus(selection.element, '⏳ Wird gemeldet…', 'pending');
                const response = await knsSendMessage({
                    type: 'SENDPILOT_EBAY_CREATE_FULFILLMENT',
                    orderId: selection.orderId,
                    trackingNumber: selection.trackingNumber,
                    shippingCarrierCode: selection.carrier,
                    pdfDataId: selection.dataid,
                    item: selection.item
                });
                if (response && response.ok) {
                    success += 1;
                    setEbayRowStatus(selection.element, '✓ Gemeldet', 'success');
                    markEbayReported(selection.trackingNumber, {
                        orderId: response.orderId || selection.orderId,
                        trackingNumber: selection.trackingNumber,
                        carrier: response.carrier || selection.carrier,
                        fulfillmentId: response.fulfillmentId || '',
                        pdfDataId: selection.dataid,
                        item: response.item || selection.item,
                        reportedAt: response.reportedAt || new Date().toISOString()
                    });
                } else {
                    const reason = (response && response.error) ? response.error : 'Unbekannter Fehler';
                    setEbayRowStatus(selection.element, `✗ Fehler: ${reason}`, 'error');
                }
            }

            const summary = `${success} von ${selections.length} erfolgreich an eBay gemeldet`;
            const status = modal.querySelector('.sp-ebay-batch-status');
            if (status) {
                status.textContent = summary;
                status.dataset.kind = success === selections.length ? 'success' : 'warn';
            }
            modal.dataset.reportingState = 'done';
            updateEbayModalFooter(modal);
            if (success === selections.length) {
                closeEbayBatchModal();
            }
            showEbayResultOverlay(summary, success === selections.length ? 'success' : 'warn', 2000);
        };

        return run();
    }

    function showEbayResultOverlay(message, kind = 'success', duration = 2000) {
        if (knsResultOverlayTimer) {
            clearTimeout(knsResultOverlayTimer);
            knsResultOverlayTimer = null;
        }
        const existing = document.getElementById('sp-ebay-result-overlay');
        if (existing) existing.remove();

        ensureEbayReportingStyle();
        const overlay = knsCreate('div', { id: 'sp-ebay-result-overlay' });
        const prefix = kind === 'success' ? '✓' : '⚠';
        const card = knsCreate('div', {
            className: 'sp-ebay-result-card',
            text: `${prefix} ${message}`
        });
        card.dataset.kind = kind;
        overlay.appendChild(card);
        if (document.body) {
            document.body.appendChild(overlay);
        }

        knsResultOverlayTimer = setTimeout(() => {
            overlay.remove();
            knsResultOverlayTimer = null;
        }, duration);
    }

    function closeEbayBatchModal() {
        const modal = document.getElementById('sp-ebay-batch-modal');
        if (modal) modal.style.display = 'none';
    }

    function loadEbayReportedBadges() {
        if (knsReportedRequested) return;
        knsReportedRequested = true;
        knsSendMessage({ type: 'SENDPILOT_EBAY_GET_REPORTED' }).then((response) => {
            if (response && response.ok && Array.isArray(response.reported)) {
                knsReportedIndex = knsMergeReportedIndex(knsReportedIndex, response.reported);
                annotateEbayRows();
                refreshEbayImportTable();
                return;
            }
            // Fehlversuch: beim nächsten Start erneut versuchen, statt dauerhaft ohne Index zu laufen.
            knsReportedRequested = false;
        });
    }

    // --- 12.5.1 Lokal als "verschickt" markieren --------------------------

    function knsShippedHas(trackingNumber) {
        if (!knsShippedSet) return false;
        const key = knsNormalizeTracking(trackingNumber);
        return Boolean(key) && knsShippedSet.has(key);
    }

    function loadEbayShipped() {
        if (knsShippedRequested) return;
        knsShippedRequested = true;
        knsSendMessage({ type: 'SENDPILOT_EBAY_GET_SHIPPED' }).then((response) => {
            if (response && response.ok && Array.isArray(response.shipped)) {
                knsShippedSet = new Set(response.shipped.map(knsNormalizeTracking).filter(Boolean));
                annotateEbayRows();
                refreshEbayImportTable();
                return;
            }
            // Fehlversuch: beim nächsten Start erneut versuchen.
            knsShippedRequested = false;
        });
    }

    /** Persistiert den kompletten "verschickt"-Set im Hintergrund-Service. */
    function persistEbayShipped() {
        const trackings = knsShippedSet ? Array.from(knsShippedSet) : [];
        return knsSendMessage({ type: 'SENDPILOT_EBAY_SET_SHIPPED', trackings });
    }

    /**
     * Markiert alle noch offenen Paketscheine der Seite als verschickt.
     * Danach tauchen sie in keinem Abruf, Download oder Melde-/Matching-Vorschlag
     * mehr auf. Die Markierung ist lokal und lässt sich pro Zeile aufheben.
     */
    function markAllEbayShipped() {
        const parcels = collectPageEbayParcels().filter((parcel) =>
            !knsReportedHas(knsReportedIndex, parcel.trackingNumber)
            && !knsShippedHas(parcel.trackingNumber));
        if (!parcels.length) {
            showToast('Keine offenen Paketscheine zum Markieren – alle sind bereits gemeldet oder als verschickt markiert.', 'info', 4500);
            return Promise.resolve();
        }
        if (!knsShippedSet) knsShippedSet = new Set();
        parcels.forEach((parcel) => knsShippedSet.add(knsNormalizeTracking(parcel.trackingNumber)));
        annotateEbayRows();
        refreshEbayImportTable();
        const summary = `${parcels.length} Paketschein(e) als verschickt markiert`;
        return persistEbayShipped()
            .then(() => {
                showToast(`✓ ${summary} – werden nicht mehr abgerufen, heruntergeladen oder zum Melden vorgeschlagen.`, 'success', 5000);
            })
            .catch((error) => {
                const reason = error && error.message ? error.message : String(error);
                showToast(`${summary} – Persistieren fehlgeschlagen: ${reason}`, 'warn', 5000);
            });
    }

    /** Schaltet die "verschickt"-Markierung einer einzelnen Zeile um. */
    function toggleEbayShipped(trackingNumber) {
        const key = knsNormalizeTracking(trackingNumber);
        if (!key) return;
        if (!knsShippedSet) knsShippedSet = new Set();
        const nowShipped = !knsShippedSet.has(key);
        if (nowShipped) knsShippedSet.add(key);
        else knsShippedSet.delete(key);
        annotateEbayRows();
        refreshEbayImportTable();
        knsSendMessage({
            type: 'SENDPILOT_EBAY_SET_SHIPPED',
            trackings: [trackingNumber],
            shipped: nowShipped
        }).catch(() => {});
    }

    // --- 12.6 FEATURE: Alle neuen Paketscheine drucken (Batch-Druck) ---

    /**
     * Auflistung auf "Meine Paketscheine" auf die noch neuen Paketscheine
     * eingrenzen: "neu" = noch nicht an eBay gemeldet (gleiche Auswahl wie der
     * eBay-Sammel-Dialog). Ohne geladenen Melde-Index zählen alle Zeilen der
     * Seite als neu.
     */
    function selectNewEbayParcels(reportedIndex) {
        const index = reportedIndex || knsReportedIndex;
        return collectPageEbayParcels().filter((parcel) =>
            !knsReportedHas(index, parcel.trackingNumber)
            && !knsShippedHas(parcel.trackingNumber));
    }

    /**
     * Liefert den Melde-Index sobald er geladen ist. Lädt ihn bei Bedarf und
     * gibt nach 3 s den aktuellen Stand zurück (kann null sein, wenn die
     * Extension nicht erreichbar ist – dann druckt der Batch-Dialog alle Zeilen).
     */
    function getKnsReportedIndex() {
        return new Promise((resolve) => {
            if (knsReportedIndex) {
                resolve(knsReportedIndex);
                return;
            }
            if (!knsReportedRequested) loadEbayReportedBadges();
            const started = Date.now();
            const poll = () => {
                if (knsReportedIndex) {
                    resolve(knsReportedIndex);
                    return;
                }
                if (Date.now() - started > 3000) {
                    resolve(knsReportedIndex);
                    return;
                }
                setTimeout(poll, 50);
            };
            poll();
        });
    }

    /** PDF-URL eines Paketscheins aus dem openpdf-Link (mit Fallback auf showdata.aspx). */
    function parcelPdfUrl(parcel) {
        const link = parcel && parcel.link;
        let href = '';
        if (link && typeof link.getAttribute === 'function') {
            href = link.getAttribute('href') || '';
        }
        if (href && href !== '#' && !/^javascript:/i.test(href)) return href;
        return `../popups/showdata.aspx?type=pakete&dataid=${parcel && parcel.dataid ? parcel.dataid : ''}`;
    }

    /** Fügt mehrere (bereits zugeschnittene) Paketschein-PDFs zu einem Dokument zusammen. */
    async function mergeLabelPdfs(pdfLib, processedBuffers) {
        const outDoc = await pdfLib.PDFDocument.create();
        for (const bytes of processedBuffers) {
            const src = await pdfLib.PDFDocument.load(bytes);
            for (const srcPage of src.getPages()) {
                const embedded = await outDoc.embedPage(srcPage);
                const page = outDoc.addPage([embedded.width, embedded.height]);
                page.drawPage(embedded, { x: 0, y: 0 });
            }
        }
        return await outDoc.save();
    }

    const EBAY_LABEL_FETCH_CONCURRENCY = 4;
    let ebayBatchBusy = false;

    /** Sperrt Druck- und Download-Knopf, solange ein Batch-Druck/Download läuft. */
    function setEbayBatchBusy(busy, activeId, progressText) {
        ['sp-ebay-batch-print-report', 'sp-ebay-batch-download'].forEach((id) => {
            const button = document.getElementById(id);
            if (!button) return;
            if (!button.dataset.idleText) button.dataset.idleText = button.textContent;
            button.disabled = busy;
            if (!busy) {
                button.textContent = button.dataset.idleText;
            } else if (id === activeId && progressText) {
                button.textContent = progressText;
            }
        });
    }

    function showEbayBatchProgress(activeId, done, total) {
        setEbayBatchBusy(true, activeId, `⏳ ${done}/${total}`);
        showToast(`⏳ ${done}/${total} Paketscheine geladen …`, 'info', 4000, 'ebay-batch');
    }

    /**
     * Lädt und schneidet die Paketscheine parallel (max. 4 gleichzeitig),
     * behält aber die Reihenfolge der Tabelle bei.
     */
    async function processEbayLabelBatch(parcels, mode, onProgress) {
        await ensureEbayTitlesLoadedForBatch();
        const results = new Array(parcels.length);
        let next = 0;
        let done = 0;
        let failed = false;
        const worker = async () => {
            while (!failed) {
                const index = next;
                next += 1;
                if (index >= parcels.length) return;
                try {
                    const parcel = parcels[index];
                    const title = resolveEbayTitleSync(parcel.dataid, parcel);
                    const raw = await fetchPdfBuffer(parcelPdfUrl(parcel));
                    results[index] = await processLabelPdf(
                        raw,
                        mode,
                        title ? { title } : undefined
                    );
                } catch (err) {
                    failed = true;
                    throw err;
                }
                done += 1;
                if (onProgress) onProgress(done, parcels.length);
            }
        };
        const workers = [];
        const count = Math.min(EBAY_LABEL_FETCH_CONCURRENCY, parcels.length);
        for (let i = 0; i < count; i += 1) workers.push(worker());
        await Promise.all(workers);
        return results;
    }

    /**
     * Druckt alle neuen Paketscheine der Seite in einem einzigen Druckdialog:
     * PDFs laden, zuschneiden/zentrieren (A4) und zu einem Dokument zusammenführen.
     */
    async function printNewEbayLabels() {
        if (ebayBatchBusy) return [];
        ebayBatchBusy = true;
        const activeId = 'sp-ebay-batch-print-report';
        setEbayBatchBusy(true, activeId);
        try {
            const reportedIndex = await getKnsReportedIndex();
            const parcels = selectNewEbayParcels(reportedIndex);
            if (!parcels.length) {
                showToast('Keine druckbaren Paketscheine auf dieser Seite (alle bereits in früheren Sitzungen gemeldet).', 'info', 4000);
                return [];
            }

            showToast(`🖨️ ${parcels.length} neue Paketscheine werden vorbereitet …`, 'info', 4000, 'ebay-batch');
            const pdfLib = await loadPdfLib();
            const processed = await processEbayLabelBatch(parcels, 'a4_centered',
                (done, total) => showEbayBatchProgress(activeId, done, total));
            const mergedBytes = await mergeLabelPdfs(pdfLib, processed);
            printPdfBlob(new Blob([mergedBytes], { type: 'application/pdf' }));
            showToast('✓ Druckdialog für alle neuen Paketscheine gestartet!', 'success', 4000, 'ebay-batch');
            return parcels;
        } catch (err) {
            console.error('[KnS] Batch print error:', err);
            showToast('Druckfehler: ' + (err && err.message ? err.message : String(err)), 'warn', 5000, 'ebay-batch');
            return [];
        } finally {
            setEbayBatchBusy(false);
            ebayBatchBusy = false;
        }
    }

    /**
     * Druckt alle neuen Paketscheine und übergibt genau diese Sendungsnummern
     * direkt an den eBay-Melde-Dialog – ohne erneutes Auswählen und Klicken.
     */
    async function printAndReportNewEbayLabels() {
        const printed = await printNewEbayLabels();
        if (!printed || !printed.length) return;
        openEbayBatchModal(null, printed.map((parcel) => parcel.trackingNumber));
    }

    /**
     * Lädt alle neuen Paketscheine der Seite, schneidet sie im konfigurierten
     * Format zu und speichert alle in einem einzigen PDF. Pendant zum
     * Batch-Druck für Thermodrucker (A6) und zum Sammeln auf dem PC (A4).
     */
    async function downloadNewEbayLabels() {
        if (ebayBatchBusy) return;
        ebayBatchBusy = true;
        const activeId = 'sp-ebay-batch-download';
        setEbayBatchBusy(true, activeId);
        try {
            const reportedIndex = await getKnsReportedIndex();
            const parcels = selectNewEbayParcels(reportedIndex);
            if (!parcels.length) {
                showToast('Keine neuen Paketscheine auf dieser Seite (alle bereits gemeldet).', 'info', 4000);
                return;
            }

            const mode = config && config.printFormat === 'a6_label' ? 'a6_label' : 'a4_centered';
            const suffix = mode === 'a6_label' ? 'A6' : 'A4';
            showToast(`⬇ ${parcels.length} neue Paketscheine werden als PDF (${suffix}) vorbereitet …`, 'info', 4000, 'ebay-batch');
            const pdfLib = await loadPdfLib();
            const processed = await processEbayLabelBatch(parcels, mode,
                (done, total) => showEbayBatchProgress(activeId, done, total));
            const mergedBytes = await mergeLabelPdfs(pdfLib, processed);
            downloadPdfBlob(new Blob([mergedBytes], { type: 'application/pdf' }), `Paketscheine_alle_neu_${suffix}.pdf`);
            showToast(`✓ ${parcels.length} Paketscheine als PDF (${suffix}) gespeichert!`, 'success', 4000, 'ebay-batch');
        } catch (err) {
            console.error('[KnS] Batch download error:', err);
            showToast('Downloadfehler: ' + (err && err.message ? err.message : String(err)), 'warn', 5000, 'ebay-batch');
        } finally {
            setEbayBatchBusy(false);
            ebayBatchBusy = false;
        }
    }

    function setupEbayReporting() {
        if (isIframe) return;
        if (!currentPath || !currentPath.includes('meinepaketscheine')) return;

        const hasLinks = document.querySelector('a.openpdf[dataid]');
        const hasBar = document.getElementById('sp-ebay-batch-bar');
        if (!hasLinks && !hasBar) return;

        ensureEbayReportingStyle();
        ensureEbayBatchBar();
        hideSenderColumn();
        insertEbayStatusHeader();
        annotateEbayRows();
        loadEbayReportedBadges();
        loadEbayShipped();
        // Titel automatisch abrufen (Portal + eBay-API), einmal pro Seitenaufbau –
        // ohne Toast-Spam, damit die Artikelspalte direkt gefüllt ist.
        if (!knsTitlesAutoFetched) {
            knsTitlesAutoFetched = true;
            void refreshEbayArticleTitles({ quiet: true });
        }
    }


    // --- 12.7 eBay-Import-Tabelle: Paketschein-Spalten, Filter & Sortierung ---
    const KNS_EI_PARCEL_ENDPOINT = '/portal/ajax/overviewprovider.aspx';
    const KNS_EI_PARCEL_MAX_PAGES = 12;
    const KNS_EI_COLUMNS = [
        { key: 'buyer', label: 'Käufer', width: 10 },
        { key: 'article', label: 'Bezeichnung', width: 21 },
        { key: 'imported', label: 'Importiert', width: 8 },
        { key: 'paid', label: 'Bezahlt', width: 8 },
        { key: 'tracking', label: 'Sendungsnummer', width: 17 },
        { key: 'date', label: 'Datum', width: 9 },
        { key: 'weight', label: 'Gewicht', width: 6 },
        { key: 'pdf', label: 'PDF / Status', width: 15 },
        { key: 'actions', label: '', width: 6 }
    ];
    const KNS_EI_COLUMN_KEYS = KNS_EI_COLUMNS.map((column) => column.key);
    const KNS_EI_INSERTED_KEYS = ['tracking', 'date', 'weight', 'pdf'];
    const KNS_EI_HIDDEN_COLS_KEY = 'sp_ebay_import_hidden_cols';

    // Zuletzt vom Portal geladene Paketscheine (alle Seiten, neueste zuerst).
    let knsImportParcels = null;
    let knsImportParcelsPromise = null;
    let knsImportParcelsRequested = false;
    let knsImportParcelsError = '';
    let knsImportHiddenCols = null;
    const knsImportFilterState = { search: '', status: '', sort: 'newest' };

    function knsSetText(node, value) {
        const next = String(value == null ? '' : value);
        if (node && node.textContent !== next) node.textContent = next;
    }

    function knsSetClassFlag(node, className, enabled) {
        if (!node || !node.classList) return;
        const has = node.classList.contains(className);
        if (has !== Boolean(enabled)) node.classList.toggle(className, Boolean(enabled));
    }

    /** Parst deutsche Datumsangaben des Portals ("31.12.2026 20:11"). */
    function parseKnsDateTime(value) {
        const text = String(value == null ? '' : value).trim();
        const match = text.match(/^(\d{1,2})\.(\d{1,2})\.(\d{4})(?:\s+(\d{1,2}):(\d{2}))?/);
        if (!match) {
            const parsed = Date.parse(text);
            return Number.isFinite(parsed) ? parsed : 0;
        }
        const [, day, month, year, hour, minute] = match;
        return new Date(
            Number(year), Number(month) - 1, Number(day),
            Number(hour || 0), Number(minute || 0)
        ).getTime();
    }

    /**
     * Parst die Paketschein-Tabelle (Antwort von overviewprovider.aspx bzw.
     * /portal/meinklicknschick/meinepaketscheine): Sendungsnummer, Datum,
     * Absender, Empfänger, Gewicht und PDF-dataid (a.openpdf).
     */
    function parsePortalParcels(root) {
        const parcels = [];
        if (!root || typeof root.querySelectorAll !== 'function') return parcels;
        Array.from(root.querySelectorAll('tr')).forEach((row) => {
            const link = row.querySelector ? row.querySelector('a.openpdf[dataid]') : null;
            if (!link) return;
            const cells = Array.from(row.children || [])
                .filter((cell) => cell && String(cell.tagName || '').toUpperCase() === 'TD');
            if (cells.length < 5) return;
            const readCell = (index) => {
                const cell = cells[index];
                if (!cell) return '';
                const span = cell.querySelector ? cell.querySelector('span[title]') : null;
                const raw = span ? span.getAttribute('title') : cell.textContent;
                return String(raw == null ? '' : raw).trim();
            };
            const trackingNumber = readCell(0);
            if (!trackingNumber) return;
            parcels.push({
                trackingNumber,
                date: readCell(1),
                sender: readCell(2),
                recipient: readCell(3),
                weight: readCell(4),
                dataid: link.getAttribute('dataid') || ''
            });
        });
        return parcels;
    }

    /** Höchste Seitenzahl aus dem Pager der Paketschein-Antwort. */
    function parsePortalParcelLastPage(root) {
        if (!root || typeof root.querySelectorAll !== 'function') return 1;
        let last = 1;
        Array.from(root.querySelectorAll('a.pagerlink')).forEach((link) => {
            const value = Number.parseInt(link.getAttribute('pageid') || '', 10);
            if (Number.isFinite(value) && value > last) last = value;
        });
        return last;
    }

    /** POST an eine Portal-Ajax-Route (gleiche Origin, Login-Cookies inklusive). */
    function knsPortalPost(path, params) {
        const body = Object.keys(params || {}).map((key) =>
            `${encodeURIComponent(key)}=${encodeURIComponent(params[key] == null ? '' : params[key])}`
        ).join('&');
        return fetch(path, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8' },
            body
        }).then((response) => {
            if (!response.ok) throw new Error(`HTTP ${response.status} für ${path}`);
            return response.text();
        });
    }

    /** Lädt alle Paketscheine (neueste zuerst) über die Ajax-Liste des Portals. */
    function fetchPortalParcels(options) {
        if (knsImportParcelsPromise) return knsImportParcelsPromise;
        const opts = options || {};
        const maxPages = Number(opts.maxPages) > 0 ? Number(opts.maxPages) : KNS_EI_PARCEL_MAX_PAGES;
        const task = (async () => {
            const collected = [];
            const seen = new Set();
            for (let page = 1; page <= maxPages; page += 1) {
                const html = await knsPortalPost(KNS_EI_PARCEL_ENDPOINT, {
                    aktion: 'getpaketscheine',
                    search: '',
                    sort: 'datum_desc',
                    page: String(page)
                });
                const doc = new DOMParser().parseFromString(html, 'text/html');
                const parcels = parsePortalParcels(doc);
                parcels.forEach((parcel) => {
                    const key = `${parcel.trackingNumber}|${parcel.dataid}`;
                    if (seen.has(key)) return;
                    seen.add(key);
                    collected.push(parcel);
                });
                const lastPage = parsePortalParcelLastPage(doc);
                if (!parcels.length || page >= lastPage) break;
            }
            knsImportParcels = collected;
            return collected;
        })();
        knsImportParcelsPromise = task;
        const cleanup = () => {
            if (knsImportParcelsPromise === task) knsImportParcelsPromise = null;
        };
        task.then(cleanup, cleanup);
        return task;
    }

    /** Liest eine Verkaufszeile der eBay-Import-Tabelle (ohne eigene Zellen). */
    function readEbayImportRow(row) {
        if (!row || !row.children) return null;
        const cells = [];
        for (const child of row.children) {
            if (!child || String(child.tagName || '').toUpperCase() !== 'TD') continue;
            if (child.classList && child.classList.contains('sp-ei-cell')) continue;
            cells.push(child);
        }
        if (cells.length < 5) return null;
        const readCell = (index) => {
            const cell = cells[index];
            if (!cell) return '';
            const span = cell.querySelector ? cell.querySelector('span[title]') : null;
            const raw = span ? span.getAttribute('title') : cell.textContent;
            return String(raw == null ? '' : raw).trim();
        };
        let buyer = '';
        let username = '';
        const buyerCell = cells[0];
        if (buyerCell && buyerCell.querySelectorAll) {
            const spans = Array.from(buyerCell.querySelectorAll('span[title]'));
            for (const span of spans) {
                const title = String(span.getAttribute('title') || '');
                if (!title.includes('::')) continue;
                const parts = title.split('::').map((part) => part.trim());
                username = parts[0] || '';
                buyer = parts[1] || '';
                break;
            }
        }
        if (!buyer) buyer = readCell(0);
        return {
            buyer,
            username,
            account: readCell(0),
            article: readCell(1).replace(/\s+/g, ' '),
            imported: readCell(2),
            paid: readCell(3)
        };
    }

    /** Findet Kopf- und Daten-Tabelle der eBay-Import-Seite. */
    function ebayImportContext() {
        if (typeof document === 'undefined' || !document.querySelectorAll) return null;
        const tables = Array.from(document.querySelectorAll('table.tblebaydata'));
        if (!tables.length) return null;
        let headerTable = null;
        let bodyTable = null;
        tables.forEach((table) => {
            if (!headerTable && table.querySelector && table.querySelector('td.headerrow')) {
                headerTable = table;
                return;
            }
            if (!bodyTable && table.querySelector
                && (table.querySelector('a.pakadd') || table.querySelector('a.ebayedit'))) {
                bodyTable = table;
            }
        });
        if (!bodyTable) return null;
        const container = (bodyTable.closest && bodyTable.closest('.ajaxgrid')) || bodyTable.parentElement;
        const anchor = headerTable
            ? ((headerTable.closest && headerTable.closest('.ajaxgrid')) || headerTable)
            : container;
        const host = (anchor && anchor.parentElement) || (container && container.parentElement) || document.body;
        return { headerTable, bodyTable, container, anchor, host };
    }

    /** Alle Verkaufszeilen der eBay-Import-Tabelle (ohne Paket-Unterzeilen). */
    function collectEbayImportRows(bodyTable) {
        const rows = [];
        if (!bodyTable || typeof bodyTable.querySelectorAll !== 'function') return rows;
        Array.from(bodyTable.querySelectorAll('tr')).forEach((row) => {
            if (row.classList && (row.classList.contains('ebaypakdatarow')
                || row.classList.contains('ebaypakheader'))) return;
            const hasAction = row.querySelector
                && (row.querySelector('a.pakadd') || row.querySelector('a.ebayedit'));
            if (!hasAction) return;
            if (!readEbayImportRow(row)) return;
            rows.push(row);
        });
        return rows;
    }

    /** Paketscheine der eBay-Import-Tabelle (aus den zugeordneten Verkaufszeilen). */
    function knsImportSaleParcels() {
        const ctx = ebayImportContext();
        if (!ctx || !ctx.bodyTable) return [];
        const list = [];
        collectEbayImportRows(ctx.bodyTable).forEach((row) => {
            const meta = row.__spEbayImportMeta;
            if (!meta || !meta.parcel) return;
            const parcel = meta.parcel;
            list.push({
                trackingNumber: parcel.trackingNumber,
                date: parcel.date,
                sender: parcel.sender,
                recipient: parcel.recipient,
                weight: parcel.weight,
                dataid: parcel.dataid,
                row,
                link: null,
                info: meta.info || null
            });
        });
        return list;
    }

    /** Alle Paketscheine der aktuellen Seite – Paketscheinliste oder eBay-Import. */
    function collectPageEbayParcels() {
        const own = collectEbayParcels();
        if (own.length) return own;
        if (currentPath && currentPath.includes('ebayimport')) return knsImportSaleParcels();
        return own;
    }

    /** Blendet die doppelte Portal-Suche ("Suchbegriff") auf der Import-Seite aus. */
    function hidePortalEbayImportSearch() {
        if (typeof document === 'undefined' || !document.querySelectorAll) return;
        const bar = document.getElementById('sp-ebay-import-bar');
        const batchBar = document.getElementById('sp-ebay-batch-bar');
        const inside = (root, node) => {
            if (!root || !node) return false;
            if (typeof root.contains === 'function') return root.contains(node);
            let current = node;
            while (current) {
                if (current === root) return true;
                current = current.parentElement;
            }
            return false;
        };
        Array.from(document.querySelectorAll('input')).forEach((input) => {
            if (inside(bar, input)) return;
            if (inside(batchBar, input)) return;
            if (input.closest && (input.closest('#sp-ebay-batch-modal') || input.closest('.sp-ei-columns')))
                return;
            const type = String(input.getAttribute('type') || 'text').toLowerCase();
            if (type !== 'text' && type !== 'search') return;
            const haystack = [
                input.getAttribute('placeholder'), input.value, input.name, input.id,
                input.title, input.getAttribute('aria-label')
            ].join(' ').toLowerCase();
            const nearby = input.parentElement
                ? String(input.parentElement.textContent || '').trim() : '';
            if (!haystack.includes('suchbegriff')
                && !(/suchbegriff/i.test(nearby) && nearby.length <= 80)) return;
            let target = input;
            const parent = input.parentElement;
            const siblings = parent && parent !== document.body
                ? Array.from(parent.children || []) : [];
            const onlySearch = siblings.length > 0 && siblings.every((child) => child === input
                || String(child.tagName || '').toUpperCase() === 'IMG'
                || String(child.tagName || '').toUpperCase() === 'BUTTON'
                || String(child.tagName || '').toUpperCase() === 'A'
                || String(child.tagName || '').toUpperCase() === 'LABEL'
                || ((child.textContent || '').trim().length <= 20));
            if (onlySearch) {
                target = parent;
            } else {
                siblings.forEach((child) => {
                    if (child === input) return;
                    const tag = String(child.tagName || '').toUpperCase();
                    if ((tag === 'IMG' || tag === 'BUTTON' || tag === 'A')
                        && String(child.textContent || '').trim().length <= 2) {
                        if (child.classList) child.classList.add('sp-ei-portal-search-hidden');
                    }
                });
            }
            if (target && target.classList) target.classList.add('sp-ei-portal-search-hidden');
        });
    }

    /** Ordnet einer Verkaufszeile den passenden Paketschein zu (Empfängername). */
    function matchImportParcels(parcels, info) {
        const list = Array.isArray(parcels) ? parcels : [];
        const target = normalizeRecipientName(info && (info.buyer || info.account));
        if (!target) return { parcel: null, matches: [] };
        const exact = list.filter((parcel) =>
            parcel && normalizeRecipientName(parcel.recipient) === target);
        if (exact.length) return { parcel: exact[0], matches: exact };
        const fuzzy = list.filter((parcel) =>
            parcel && isFuzzyNameMatch(target, normalizeRecipientName(parcel.recipient)));
        if (fuzzy.length) return { parcel: fuzzy[0], matches: fuzzy };
        return { parcel: null, matches: [] };
    }

    function readEbayImportHiddenCols() {
        if (knsImportHiddenCols) return knsImportHiddenCols;
        const set = new Set();
        try {
            if (typeof localStorage !== 'undefined' && localStorage) {
                const raw = localStorage.getItem(KNS_EI_HIDDEN_COLS_KEY);
                if (raw) {
                    const parsed = JSON.parse(raw);
                    if (Array.isArray(parsed)) {
                        parsed.forEach((key) => {
                            if (KNS_EI_COLUMN_KEYS.includes(key)) set.add(key);
                        });
                    }
                }
            }
        } catch (err) {
            // Ungültige oder nicht verfügbare Speicherung ignorieren
        }
        knsImportHiddenCols = set;
        return set;
    }

    function isEbayImportColumnHidden(key) {
        return readEbayImportHiddenCols().has(key);
    }

    function setEbayImportColumnHidden(key, hidden) {
        if (!KNS_EI_COLUMN_KEYS.includes(key)) return;
        const set = readEbayImportHiddenCols();
        if (hidden) set.add(key);
        else set.delete(key);
        try {
            if (typeof localStorage !== 'undefined' && localStorage) {
                localStorage.setItem(KNS_EI_HIDDEN_COLS_KEY, JSON.stringify(Array.from(set)));
            }
        } catch (err) {
            // Speicherung optional
        }
        applyEbayImportHiddenColumns();
        applyEbayImportFilterAndSort();
    }

    function applyEbayImportHiddenColumns() {
        const set = readEbayImportHiddenCols();
        KNS_EI_COLUMN_KEYS.forEach((key) => {
            const hidden = set.has(key);
            Array.from(document.querySelectorAll(`.sp-ei-col-${key}`)).forEach((cell) => {
                knsSetClassFlag(cell, 'sp-ei-col-hidden', hidden);
            });
        });
        Array.from(document.querySelectorAll('.sp-ei-col-toggle')).forEach((checkbox) => {
            const key = checkbox.dataset ? checkbox.dataset.column : '';
            if (!key) return;
            const checked = !set.has(key);
            if (checkbox.checked !== checked) checkbox.checked = checked;
        });
    }

    function ebayImportParcelPdfUrl(dataid) {
        return `../popups/showdata.aspx?type=pakete&dataid=${dataid}`;
    }

    function renderEbayImportTrackingCell(cell, parcel) {
        cell.textContent = '';
        if (!parcel) {
            cell.appendChild(knsCreate('span', { className: 'sp-ei-empty', text: '–' }));
            cell.title = 'Kein Paketschein zu diesem Verkauf gefunden';
            return;
        }
        const number = knsCreate('span', {
            className: 'sp-ei-tracking-num',
            text: parcel.trackingNumber
        });
        number.title = parcel.trackingNumber;
        cell.appendChild(number);
        const carrier = detectCarrierFromTracking(parcel.trackingNumber);
        if (carrier) {
            const label = document.createElement('span');
            label.className = 'sp-ei-carrier';
            label.textContent = carrier;
            cell.appendChild(label);
        }
        const copy = knsCreate('button', {
            type: 'button',
            className: 'sp-ei-copy',
            text: '📋',
            title: `Sendungsnummer ${parcel.trackingNumber} kopieren`
        });
        copy.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            if (event && event.stopPropagation) event.stopPropagation();
            try {
                if (typeof navigator !== 'undefined' && navigator.clipboard) {
                    navigator.clipboard.writeText(parcel.trackingNumber)
                        .then(() => showToast(`Sendungsnummer ${parcel.trackingNumber} kopiert!`, 'success', 2000))
                        .catch(() => showToast('Kopieren fehlgeschlagen', 'warn', 2000));
                }
            } catch (err) {
                showToast('Kopieren fehlgeschlagen', 'warn', 2000);
            }
        });
        cell.appendChild(copy);
        cell.title = `Sendungsnummer ${parcel.trackingNumber}${carrier ? ` (${carrier})` : ''}`;
    }

    function renderEbayImportDateCell(cell, parcel) {
        cell.textContent = '';
        const raw = parcel && parcel.date ? String(parcel.date).trim() : '';
        if (!raw) {
            cell.appendChild(knsCreate('span', { className: 'sp-ei-empty', text: '–' }));
            cell.title = 'Kein Paketschein vorhanden';
            return;
        }
        const parts = raw.split(/\s+/);
        const wrap = knsCreate('span', { className: 'sp-ei-date-wrap' });
        // Das Leerzeichen am Datum hält den vollen Wert im textContent erhalten.
        wrap.appendChild(knsCreate('span', {
            className: 'sp-ei-date-value',
            text: parts.length > 1 ? `${parts[0]} ` : parts[0]
        }));
        if (parts.length > 1) {
            wrap.appendChild(knsCreate('span', {
                className: 'sp-ei-date-time',
                text: parts.slice(1).join(' ')
            }));
        }
        cell.appendChild(wrap);
        cell.title = `Paketschein vom ${raw}`;
    }

    function renderEbayImportWeightCell(cell, parcel) {
        cell.textContent = '';
        const raw = parcel && parcel.weight ? String(parcel.weight).trim() : '';
        const value = raw ? (/[a-zA-Z]/.test(raw) ? raw : `${raw} kg`) : '–';
        cell.appendChild(knsCreate('span', {
            className: raw ? 'sp-ei-weight-value' : 'sp-ei-empty',
            text: value
        }));
        cell.title = raw ? `Gewicht: ${value}` : 'Kein Paketschein vorhanden';
    }

    function renderEbayImportPdfCell(cell, parcel, reported, shipped) {
        cell.textContent = '';
        if (!parcel) {
            cell.appendChild(knsCreate('span', { className: 'sp-ei-empty', text: '–' }));
            cell.title = 'Kein Paketschein vorhanden';
            return;
        }
        const parcelArg = {
            trackingNumber: parcel.trackingNumber,
            date: parcel.date,
            sender: parcel.sender,
            recipient: parcel.recipient,
            weight: parcel.weight,
            dataid: parcel.dataid
        };
        let badgeClass = 'sp-ei-status sp-ei-status-open';
        let badgeText = 'offen';
        let badgeTitle = 'Paketschein vorhanden, noch nicht an eBay gemeldet';
        if (reported) {
            badgeClass = 'sp-ei-status sp-ei-status-reported sp-ebay-reported-badge';
            badgeText = '✓ Gemeldet';
            badgeTitle = [
                'An eBay gemeldet',
                reported.reportedAt ? `Datum: ${formatKnsDate(reported.reportedAt)}` : '',
                `Order-ID: ${reported.orderId || '–'}`
            ].filter(Boolean).join(' · ');
        } else if (shipped) {
            badgeClass = 'sp-ei-status sp-ei-status-shipped';
            badgeText = '✓ Verschickt';
            badgeTitle = 'Lokal als verschickt markiert';
        }
        const badge = knsCreate('span', { className: badgeClass, text: badgeText });
        badge.title = badgeTitle;
        if (shipped && !reported) {
            badge.setAttribute('role', 'button');
            badge.setAttribute('tabindex', '0');
            badge.title = 'Lokal als verschickt markiert – Klick: Markierung aufheben';
            badge.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                toggleEbayShipped(parcel.trackingNumber);
            });
        }
        const statusWrap = knsCreate('span', { className: 'sp-ei-status-wrap' });
        statusWrap.appendChild(badge);
        if (!reported && !shipped) {
            const reportButton = knsCreate('button', {
                type: 'button',
                className: 'sp-ei-report',
                text: 'melden',
                title: 'Diesen Paketschein an eBay melden'
            });
            reportButton.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                openEbayBatchModal(parcelArg);
            });
            statusWrap.appendChild(reportButton);
        }
        cell.appendChild(statusWrap);

        if (!parcel.dataid) return;
        const pdfUrl = ebayImportParcelPdfUrl(parcel.dataid);
        const actions = knsCreate('span', { className: 'sp-ei-pdf-actions' });
        const open = document.createElement('a');
        open.className = 'sp-ei-pdf-open';
        open.setAttribute('href', pdfUrl);
        open.setAttribute('target', '_blank');
        open.setAttribute('rel', 'noopener noreferrer');
        open.textContent = 'PDF';
        open.title = 'Paketschein-PDF öffnen';
        actions.appendChild(open);

        if (typeof printLabelDirect === 'function') {
            const printBtn = knsCreate('button', {
                type: 'button',
                className: 'sp-ei-pdf-print',
                text: '🖨️',
                title: 'Paketschein drucken (A4 zentriert)'
            });
            printBtn.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                printLabelDirect(pdfUrl, parcel.dataid, 'a4_centered', { parcel: parcelArg });
            });
            actions.appendChild(printBtn);
        }
        if (typeof downloadLabelProcessed === 'function') {
            const a4 = knsCreate('button', {
                type: 'button',
                className: 'sp-ei-pdf-a4',
                text: 'A4',
                title: 'Paketschein als A4-PDF herunterladen'
            });
            a4.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                downloadLabelProcessed(pdfUrl, parcel.dataid, 'a4_centered', { parcel: parcelArg });
            });
            const a6 = knsCreate('button', {
                type: 'button',
                className: 'sp-ei-pdf-a6',
                text: 'A6',
                title: 'Paketschein als A6-Etikett herunterladen'
            });
            a6.addEventListener('click', (event) => {
                if (event && event.preventDefault) event.preventDefault();
                if (event && event.stopPropagation) event.stopPropagation();
                downloadLabelProcessed(pdfUrl, parcel.dataid, 'a6_label', { parcel: parcelArg });
            });
            actions.appendChild(a4);
            actions.appendChild(a6);
        }
        cell.appendChild(actions);
        cell.title = `Paketschein ${parcel.trackingNumber}`;
    }

    /** Spaltenbreiten der eBay-Import-Tabelle an die Spaltenklassen anpassen. */
    function applyEbayImportWidths(table) {
        if (!table || typeof table.querySelectorAll !== 'function') return;
        Array.from(table.querySelectorAll('tr')).forEach((row) => {
            const cells = Array.from(row.children || [])
                .filter((cell) => cell && (String(cell.tagName).toUpperCase() === 'TD'
                    || String(cell.tagName).toUpperCase() === 'TH'));
            cells.forEach((cell) => {
                if (!cell.classList) return;
                let key = '';
                for (const column of KNS_EI_COLUMNS) {
                    if (cell.classList.contains(`sp-ei-col-${column.key}`)) {
                        key = column.key;
                        break;
                    }
                }
                if (!key) return;
                const def = KNS_EI_COLUMNS.find((column) => column.key === key);
                const width = `${def.width}%`;
                if (cell.style && cell.style.width !== width) cell.style.width = width;
                if (typeof cell.removeAttribute === 'function' && cell.getAttribute
                    && cell.getAttribute('width')) {
                    cell.removeAttribute('width');
                }
            });
        });
    }

    /** Ergänzt eine Verkaufszeile um Paketschein-Spalten (idempotent). */
    function decorateEbayImportRow(row, parcels, index) {
        if (!row || !row.children) return;
        const previous = row.__spEbayImportMeta || null;
        const info = readEbayImportRow(row);
        if (!info) return;
        const match = matchImportParcels(parcels, info);
        const parcel = match.parcel;

        const portalCells = Array.from(row.children).filter((cell) => cell
            && String(cell.tagName).toUpperCase() === 'TD'
            && !(cell.classList && cell.classList.contains('sp-ei-cell')));
        if (portalCells.length < 5) return;
        const actionCell = portalCells[portalCells.length - 1];
        portalCells.forEach((cell, cellIndex) => {
            let key = '';
            if (cellIndex < 4) key = KNS_EI_COLUMNS[cellIndex].key;
            else if (cellIndex === portalCells.length - 1) key = 'actions';
            if (key) knsSetClassFlag(cell, `sp-ei-col-${key}`, true);
        });

        const inserted = {};
        KNS_EI_INSERTED_KEYS.forEach((key) => {
            let cell = row.querySelector(`.sp-ei-cell.sp-ei-col-${key}`);
            if (!cell) {
                cell = document.createElement('td');
                cell.className = `sp-ei-cell sp-ei-col-${key}`;
                row.insertBefore(cell, actionCell);
            }
            inserted[key] = cell;
        });

        const reported = parcel ? knsReportedEntry(parcel.trackingNumber) : null;
        const shipped = parcel ? knsShippedHas(parcel.trackingNumber) : false;
        const signature = [
            parcel ? [parcel.trackingNumber, parcel.date, parcel.weight, parcel.dataid].join('~') : 'none',
            reported ? `r:${reported.reportedAt || ''}:${reported.orderId || ''}` : '',
            shipped ? 's' : ''
        ].join('|');

        const originalIndex = previous && Number.isFinite(previous.originalIndex)
            ? previous.originalIndex : index;
        const sortTime = (parcel ? parseKnsDateTime(parcel.date) : 0)
            || parseKnsDateTime(info.paid)
            || parseKnsDateTime(info.imported);
        row.__spEbayImportMeta = {
            originalIndex,
            info,
            parcel,
            hasParcel: Boolean(parcel),
            sortTime,
            searchText: [
                info.buyer,
                info.account,
                info.article,
                parcel ? parcel.trackingNumber : '',
                parcel ? parcel.recipient : ''
            ].join(' ').toLowerCase()
        };

        if (row.dataset && row.dataset.spEiSignature === signature) return;
        if (row.dataset) row.dataset.spEiSignature = signature;
        renderEbayImportTrackingCell(inserted.tracking, parcel);
        renderEbayImportDateCell(inserted.date, parcel);
        renderEbayImportWeightCell(inserted.weight, parcel);
        renderEbayImportPdfCell(inserted.pdf, parcel, reported, shipped);
    }

    /** Kopfzeile der eBay-Import-Tabelle um die Paketschein-Spalten erweitern. */
    function decorateEbayImportHeader(headerTable) {
        if (!headerTable) return;
        const headerRow = headerTable.querySelector('tr');
        if (!headerRow) return;
        const portalCells = Array.from(headerRow.children || []).filter((cell) => cell
            && (String(cell.tagName).toUpperCase() === 'TD' || String(cell.tagName).toUpperCase() === 'TH')
            && !(cell.classList && cell.classList.contains('sp-ei-cell')));
        if (!portalCells.length) return;
        const template = portalCells[0] || null;
        const templateClassName = template ? String(template.className || '') : '';
        portalCells.forEach((cell, cellIndex) => {
            let key = '';
            if (cellIndex < 4) key = KNS_EI_COLUMNS[cellIndex].key;
            else if (cellIndex === portalCells.length - 1) key = 'actions';
            if (key) knsSetClassFlag(cell, `sp-ei-col-${key}`, true);
        });
        const lastPortal = portalCells[portalCells.length - 1];
        KNS_EI_INSERTED_KEYS.forEach((key) => {
            let headerCell = headerRow.querySelector(`.sp-ei-cell.sp-ei-col-${key}`);
            const def = KNS_EI_COLUMNS.find((column) => column.key === key);
            if (!headerCell) {
                headerCell = document.createElement('td');
                if (templateClassName) headerCell.className = templateClassName;
                headerCell.classList.add('sp-ei-cell');
                headerCell.classList.add('sp-ei-header');
                headerCell.classList.add(`sp-ei-col-${key}`);
                headerCell.textContent = def ? def.label : key;
                if (lastPortal && lastPortal.parentElement === headerRow) {
                    headerRow.insertBefore(headerCell, lastPortal);
                } else {
                    headerRow.appendChild(headerCell);
                }
            }
            headerCell.title = def ? def.label : key;
        });
    }

    function decorateEbayImportTable(ctx) {
        if (!ctx || !ctx.bodyTable) return;
        const parcels = knsImportParcels || [];
        const rows = collectEbayImportRows(ctx.bodyTable);
        rows.forEach((row, index) => decorateEbayImportRow(row, parcels, index));
        if (ctx.headerTable) decorateEbayImportHeader(ctx.headerTable);
        applyEbayImportWidths(ctx.bodyTable);
        if (ctx.headerTable) applyEbayImportWidths(ctx.headerTable);
        applyEbayImportHiddenColumns();
    }

    function updateEbayImportInfo() {
        const info = document.querySelector('.sp-ei-info');
        if (!info) return;
        const ctx = ebayImportContext();
        const rows = ctx && ctx.bodyTable ? collectEbayImportRows(ctx.bodyTable) : [];
        let withParcel = 0;
        let visible = 0;
        rows.forEach((row) => {
            const meta = row.__spEbayImportMeta || {};
            if (meta.hasParcel) withParcel += 1;
            if (!(row.classList && row.classList.contains('sp-ei-row-hidden'))) visible += 1;
        });
        let text;
        if (knsImportParcelsError) text = `⚠ Paketscheine: ${knsImportParcelsError}`;
        else if (!knsImportParcels) text = '📦 Paketscheine werden geladen …';
        else text = `📦 ${withParcel} von ${rows.length} Verkäufen mit Paketschein · ${visible} sichtbar`;
        knsSetText(info, text);
    }

    /** Filter (Suche, Paketschein-Status) und Sortierung auf die Tabelle anwenden. */
    function applyEbayImportFilterAndSort() {
        const ctx = ebayImportContext();
        if (!ctx || !ctx.bodyTable) return;
        const rows = collectEbayImportRows(ctx.bodyTable);
        const state = knsImportFilterState;
        const search = String(state.search || '').trim().toLowerCase();
        const status = String(state.status || '');
        const sort = String(state.sort || 'standard');

        rows.forEach((row) => {
            const meta = row.__spEbayImportMeta || {};
            let visible = true;
            if (search && !(meta.searchText || '').includes(search)) visible = false;
            if (visible && status === 'parcel' && !meta.hasParcel) visible = false;
            if (visible && status === 'noparcel' && meta.hasParcel) visible = false;
            knsSetClassFlag(row, 'sp-ei-row-hidden', !visible);
        });

        const parent = rows.length ? rows[0].parentElement : null;
        if (parent && typeof parent.appendChild === 'function') {
            const ordered = rows.slice().sort((a, b) => {
                const metaA = a.__spEbayImportMeta || {};
                const metaB = b.__spEbayImportMeta || {};
                if (sort === 'newest') {
                    const diff = (metaB.sortTime || 0) - (metaA.sortTime || 0);
                    if (diff !== 0) return diff;
                }
                return (metaA.originalIndex || 0) - (metaB.originalIndex || 0);
            });
            const unchanged = rows.every((row, index) => ordered[index] === row);
            if (!unchanged) {
                // Zeilen samt direkt folgender Paket-Unterzeilen bewegen
                const groups = new Map();
                const children = Array.from(parent.children || []);
                let currentSale = null;
                children.forEach((child) => {
                    if (rows.includes(child)) {
                        currentSale = child;
                        groups.set(child, [child]);
                    } else if (currentSale && String(child.tagName || '').toUpperCase() === 'TR') {
                        groups.get(currentSale).push(child);
                    } else {
                        currentSale = null;
                    }
                });
                ordered.forEach((row) => {
                    (groups.get(row) || [row]).forEach((node) => parent.appendChild(node));
                });
            }
        }
        updateEbayImportInfo();
    }

    function ensureEbayImportStyle() {
        if (document.getElementById('sp-ebay-import-style')) return;
        if (!document.head) return;
        const style = document.createElement('style');
        style.id = 'sp-ebay-import-style';
        style.textContent = `
            #sp-ebay-import-bar {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 6px;
                margin: 0 0 8px 0;
                padding: 6px 8px;
                background: #f8fafc;
                border: 1px solid #e2e8f0;
                border-radius: 6px;
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-size: 12px;
            }
            #sp-ebay-import-bar .sp-ei-info {
                margin-right: auto;
                font-weight: 700;
                color: #334155;
                white-space: nowrap;
            }
            #sp-ebay-import-bar input.sp-ei-search {
                flex: 0 1 200px;
                min-width: 120px;
                padding: 4px 8px;
                border: 1px solid #cbd5e1;
                border-radius: 4px;
                font-size: 12px;
            }
            #sp-ebay-import-bar select.sp-ei-select {
                padding: 4px 6px;
                border: 1px solid #cbd5e1;
                border-radius: 4px;
                font-size: 12px;
                background: #fff;
                color: #334155;
            }
            #sp-ebay-import-bar button.sp-ei-btn {
                background: #fff;
                color: #334155;
                border: 1px solid #cbd5e1;
                border-radius: 4px;
                padding: 4px 8px;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                white-space: nowrap;
            }
            #sp-ebay-import-bar button.sp-ei-btn:hover { background: #f1f5f9; }
            .sp-ei-columns { position: relative; display: inline-block; }
            .sp-ei-columns-panel {
                display: none;
                position: absolute;
                right: 0;
                top: calc(100% + 4px);
                z-index: 50;
                min-width: 170px;
                padding: 8px;
                background: #fff;
                border: 1px solid #cbd5e1;
                border-radius: 6px;
                box-shadow: 0 8px 24px rgba(15, 23, 42, 0.18);
            }
            .sp-ei-columns-panel.sp-ei-open { display: block; }
            .sp-ei-columns-panel label {
                display: flex;
                align-items: center;
                gap: 6px;
                padding: 3px 2px;
                font-size: 12px;
                color: #334155;
                cursor: pointer;
                white-space: nowrap;
            }
            .sp-ei-col-hidden { display: none !important; }
            .sp-ei-row-hidden { display: none !important; }
            .sp-ebay-scroll {
                max-height: 60vh;
                overflow-y: auto;
                overflow-x: auto;
                border: 1px solid #e2e8f0;
                border-radius: 6px;
                background: #fff;
            }
            .sp-ei-portal-search-hidden { display: none !important; }
            .sp-ebay-scroll table.tblebaydata { font-size: 12px; }
            .sp-ebay-scroll table.tblebaydata td {
                padding-top: 5px;
                padding-bottom: 5px;
                vertical-align: middle;
            }
            table.tblebaydata.sp-ei-table { table-layout: fixed; width: 100%; }
            table.tblebaydata.sp-ei-table td {
                height: auto !important;
                vertical-align: middle !important;
            }
            table.tblebaydata.sp-ei-table td.sp-ei-col-buyer,
            table.tblebaydata.sp-ei-table td.sp-ei-col-article,
            table.tblebaydata.sp-ei-table td.sp-ei-col-imported,
            table.tblebaydata.sp-ei-table td.sp-ei-col-paid {
                white-space: normal !important;
                overflow: visible !important;
                text-overflow: clip !important;
                overflow-wrap: anywhere;
                word-break: break-word;
                line-height: 1.3 !important;
                font-size: 11.5px !important;
                padding-left: 4px !important;
                padding-right: 4px !important;
            }
            table.tblebaydata.sp-ei-table td.sp-ei-col-buyer span,
            table.tblebaydata.sp-ei-table td.sp-ei-col-article span,
            table.tblebaydata.sp-ei-table td.sp-ei-col-imported span,
            table.tblebaydata.sp-ei-table td.sp-ei-col-paid span {
                white-space: normal !important;
                overflow: visible !important;
                text-overflow: clip !important;
            }
            table.tblebaydata.sp-ei-table td.sp-ei-col-imported,
            table.tblebaydata.sp-ei-table td.sp-ei-col-paid {
                font-size: 11px !important;
                color: #475569 !important;
            }
            table.tblebaydata.sp-ei-table td.sp-ei-col-actions {
                white-space: nowrap !important;
                overflow: visible !important;
                text-overflow: clip !important;
                padding-left: 4px !important;
                padding-right: 4px !important;
            }
            table.tblebaydata td.sp-ei-cell {
                white-space: normal;
                vertical-align: middle;
                font-size: 12px;
                color: #334155;
                overflow: hidden;
                text-overflow: clip;
                line-height: 1.3;
                padding-left: 4px;
                padding-right: 4px;
            }
            table.tblebaydata td.sp-ei-col-tracking,
            table.tblebaydata td.sp-ei-col-pdf {
                white-space: normal !important;
                overflow: visible !important;
                text-overflow: clip !important;
            }
            table.tblebaydata td.sp-ei-col-tracking {
                font-size: 11.5px !important;
            }
            table.tblebaydata tr td.sp-ei-col-tracking,
            table.tblebaydata tr td.sp-ei-col-date,
            table.tblebaydata tr td.sp-ei-col-weight,
            table.tblebaydata tr td.sp-ei-col-pdf {
                border-top: 1px solid #eef2f7;
            }
            table.tblebaydata .sp-ei-date-wrap {
                display: inline-flex;
                flex-direction: column;
                line-height: 1.2;
                vertical-align: middle;
            }
            table.tblebaydata .sp-ei-date-value {
                font-size: 11px;
                color: #334155;
                white-space: nowrap;
            }
            table.tblebaydata .sp-ei-date-time {
                font-size: 10px;
                color: #64748b;
                white-space: nowrap;
            }
            table.tblebaydata .sp-ei-status-wrap {
                display: flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 4px;
                margin-bottom: 2px;
            }
            table.tblebaydata .sp-ei-report {
                padding: 1px 6px;
                font-size: 10.5px;
                line-height: 1.35;
                font-weight: 700;
                color: #ffffff;
                background: #1e40af;
                border: 1px solid #1e40af;
                border-radius: 4px;
                cursor: pointer;
                white-space: nowrap;
            }
            table.tblebaydata .sp-ei-report:hover { filter: brightness(1.1); }
            table.tblebaydata .sp-ei-status.sp-ei-status-shipped,
            table.tblebaydata .sp-ei-status.sp-ei-status-reported[role="button"] {
                cursor: pointer;
            }
            table.tblebaydata .sp-ei-tracking-num {
                font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
                font-size: 11px;
            }
            table.tblebaydata .sp-ei-carrier {
                margin-left: 4px;
                font-size: 10px;
                font-weight: 700;
                color: #475569;
            }
            table.tblebaydata button.sp-ei-copy {
                margin-left: 4px;
                padding: 1px 4px;
                font-size: 11px;
                background: #f1f5f9;
                border: 1px solid #cbd5e1;
                border-radius: 4px;
                cursor: pointer;
                vertical-align: middle;
            }
            table.tblebaydata .sp-ei-status {
                display: inline-block;
                padding: 1px 6px;
                border-radius: 999px;
                font-size: 10.5px;
                font-weight: 700;
                background: #e2e8f0;
                color: #334155;
                white-space: nowrap;
                vertical-align: middle;
            }
            table.tblebaydata .sp-ei-status.sp-ei-status-reported { background: #dcfce7; color: #166534; }
            table.tblebaydata .sp-ei-status.sp-ei-status-shipped { background: #e0e7ff; color: #3730a3; }
            table.tblebaydata .sp-ei-status.sp-ei-status-open { background: #fef3c7; color: #92400e; }
            table.tblebaydata .sp-ei-pdf-actions {
                display: inline-flex;
                flex-wrap: wrap;
                align-items: center;
                gap: 3px;
                margin-left: 0;
                margin-top: 3px;
                vertical-align: middle;
            }
            table.tblebaydata .sp-ei-pdf-actions > a,
            table.tblebaydata .sp-ei-pdf-actions > button {
                padding: 1px 5px;
                font-size: 10.5px;
                line-height: 1.35;
                border-radius: 4px;
                border: 1px solid #cbd5e1;
                background: #fff;
                color: #334155;
                text-decoration: none;
                cursor: pointer;
                white-space: nowrap;
            }
            table.tblebaydata .sp-ei-pdf-actions > .sp-ei-pdf-open {
                background: #e8eeff;
                border-color: #bfdbfe;
                color: #1e40af;
                font-weight: 700;
            }
            table.tblebaydata .sp-ei-pdf-actions > .sp-ei-pdf-print {
                background: #059669;
                border-color: #059669;
                color: #ffffff;
            }
        `;
        document.head.appendChild(style);
    }

    function ensureEbayImportScrollBox(ctx) {
        if (!ctx || !ctx.bodyTable) return null;
        let box = ctx.container;
        if (!box) {
            box = document.createElement('div');
            box.className = 'sp-ebay-scroll';
            if (ctx.bodyTable.parentElement) {
                ctx.bodyTable.parentElement.insertBefore(box, ctx.bodyTable);
                box.appendChild(ctx.bodyTable);
            }
            ctx.container = box;
            ctx.anchor = box;
            ctx.host = box.parentElement || document.body;
        }
        knsSetClassFlag(box, 'sp-ebay-scroll', true);
        return box;
    }

    function ensureEbayImportBar(ctx) {
        const existing = document.getElementById('sp-ebay-import-bar');
        if (existing) return existing;
        if (!ctx || !ctx.anchor || !ctx.anchor.parentElement) return null;

        const bar = knsCreate('div', { id: 'sp-ebay-import-bar', className: 'sp-ebay-import-bar' });
        const info = knsCreate('span', { className: 'sp-ei-info', text: '📦 Paketscheine werden geladen …' });
        bar.appendChild(info);

        const search = knsCreate('input', {
            id: 'sp-ei-search',
            type: 'search',
            className: 'sp-ei-search',
            title: 'Tabelle filtern (Käufer, Artikel, Sendungsnummer)'
        });
        search.setAttribute('placeholder', 'Filtern …');
        search.addEventListener('input', () => {
            knsImportFilterState.search = String(search.value || '');
            applyEbayImportFilterAndSort();
        });
        search.addEventListener('change', () => {
            knsImportFilterState.search = String(search.value || '');
            applyEbayImportFilterAndSort();
        });
        bar.appendChild(search);

        const status = knsCreate('select', {
            id: 'sp-ei-status',
            className: 'sp-ei-select',
            title: 'Nach Paketschein-Status filtern'
        });
        [
            { value: '', label: 'Alle Verkäufe' },
            { value: 'parcel', label: 'Mit Paketschein' },
            { value: 'noparcel', label: 'Ohne Paketschein' }
        ].forEach((entry) => {
            const option = knsCreate('option', {
                value: entry.value,
                text: entry.label,
                selected: knsImportFilterState.status === entry.value
            });
            status.appendChild(option);
        });
        status.value = knsImportFilterState.status;
        status.addEventListener('change', () => {
            knsImportFilterState.status = String(status.value || '');
            applyEbayImportFilterAndSort();
        });
        bar.appendChild(status);

        const sort = knsCreate('select', {
            id: 'sp-ei-sort',
            className: 'sp-ei-select',
            title: 'Sortierung der Tabelle'
        });
        [
            { value: 'newest', label: 'Neueste zuerst' },
            { value: 'standard', label: 'Standard' }
        ].forEach((entry) => {
            const option = knsCreate('option', {
                value: entry.value,
                text: entry.label,
                selected: knsImportFilterState.sort === entry.value
            });
            sort.appendChild(option);
        });
        sort.value = knsImportFilterState.sort;
        sort.addEventListener('change', () => {
            knsImportFilterState.sort = String(sort.value || 'newest');
            applyEbayImportFilterAndSort();
        });
        bar.appendChild(sort);

        const columnsWrap = knsCreate('span', { className: 'sp-ei-columns' });
        const columnsBtn = knsCreate('button', {
            id: 'sp-ei-columns-btn',
            type: 'button',
            className: 'sp-ei-btn',
            text: 'Spalten',
            title: 'Spalten ein- und ausblenden'
        });
        const panel = knsCreate('div', { id: 'sp-ei-columns-panel', className: 'sp-ei-columns-panel' });
        columnsBtn.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            panel.classList.toggle('sp-ei-open');
        });
        KNS_EI_COLUMNS.filter((column) => column.key !== 'actions').forEach((column) => {
            const label = document.createElement('label');
            const checkbox = knsCreate('input', {
                type: 'checkbox',
                className: `sp-ei-col-toggle sp-ei-col-toggle-${column.key}`,
                checked: !isEbayImportColumnHidden(column.key)
            });
            checkbox.dataset.column = column.key;
            checkbox.addEventListener('change', () => {
                setEbayImportColumnHidden(column.key, !checkbox.checked);
            });
            label.appendChild(checkbox);
            const text = document.createElement('span');
            text.textContent = column.label || column.key;
            label.appendChild(text);
            panel.appendChild(label);
        });
        columnsWrap.appendChild(columnsBtn);
        columnsWrap.appendChild(panel);
        bar.appendChild(columnsWrap);

        const refresh = knsCreate('button', {
            id: 'sp-ei-refresh',
            type: 'button',
            className: 'sp-ei-btn',
            text: '⟳ Paketscheine',
            title: 'Paketscheine aus dem Portal neu laden'
        });
        refresh.addEventListener('click', (event) => {
            if (event && event.preventDefault) event.preventDefault();
            reloadEbayImportParcels();
        });
        bar.appendChild(refresh);

        ctx.anchor.parentElement.insertBefore(bar, ctx.anchor);
        return bar;
    }

    function refreshEbayImportTable() {
        if (!currentPath || !currentPath.includes('ebayimport')) return;
        const ctx = ebayImportContext();
        if (!ctx) return;
        ensureEbayImportStyle();
        ensureEbayImportScrollBox(ctx);
        knsSetClassFlag(ctx.bodyTable, 'sp-ei-table', true);
        if (ctx.headerTable) knsSetClassFlag(ctx.headerTable, 'sp-ei-table', true);
        ensureEbayImportBar(ctx);
        hidePortalEbayImportSearch();
        decorateEbayImportTable(ctx);
        applyEbayImportFilterAndSort();
    }

    function startEbayImportParcelFetch() {
        if (knsImportParcelsRequested) return;
        knsImportParcelsRequested = true;
        knsImportParcelsError = '';
        updateEbayImportInfo();
        fetchPortalParcels().then((parcels) => {
            knsImportParcels = parcels;
            refreshEbayImportTable();
        }).catch((error) => {
            knsImportParcelsRequested = false;
            knsImportParcelsError = error && error.message ? error.message : String(error);
            refreshEbayImportTable();
        });
    }

    function reloadEbayImportParcels() {
        knsImportParcels = null;
        knsImportParcelsRequested = false;
        knsImportParcelsError = '';
        const ctx = ebayImportContext();
        if (ctx && ctx.bodyTable) {
            collectEbayImportRows(ctx.bodyTable).forEach((row) => {
                if (row.dataset) delete row.dataset.spEiSignature;
            });
        }
        updateEbayImportInfo();
        startEbayImportParcelFetch();
    }

    function setupEbayImportTable() {
        if (isIframe) return;
        if (!currentPath || !currentPath.includes('ebayimport')) return;
        const ctx = ebayImportContext();
        if (!ctx || !ctx.bodyTable) return;

        ensureEbayImportStyle();
        ensureEbayImportScrollBox(ctx);
        knsSetClassFlag(ctx.bodyTable, 'sp-ei-table', true);
        if (ctx.headerTable) knsSetClassFlag(ctx.headerTable, 'sp-ei-table', true);
        ensureEbayImportBar(ctx);
        hidePortalEbayImportSearch();
        ensureEbayReportingStyle();
        const batchBar = ensureEbayBatchBar(ctx.bodyTable, ctx.anchor);
        if (batchBar) {
            const titlesButton = batchBar.querySelector('#sp-ebay-batch-titles');
            if (titlesButton) titlesButton.style.display = 'none';
        }
        decorateEbayImportTable(ctx);
        applyEbayImportFilterAndSort();
        loadEbayReportedBadges();
        loadEbayShipped();

        if (knsImportParcels === null && !knsImportParcelsRequested) {
            startEbayImportParcelFetch();
        }
    }

    // --- 13. FEATURE: Vom Warenkorb automatisch zur Kasse weiterleiten ---
    function setupAutoCheckout() {
        if (!config.autoCheckout || isIframe) return;
        const isCartPage = currentPath.includes('warenkorb') || currentPath.includes('payment.aspx');
        if (!isCartPage) return;

        const tblPayment = document.querySelector('#ContentPlaceHolder1_tblPayment');
        if (!tblPayment) return;

        const text = tblPayment.innerText || '';
        if (text.includes('Keine Packstücke im Warenkorb')) return;

        const boxStep1 = document.querySelector('#ContentPlaceHolder1_boxStep1');
        if (!boxStep1 || boxStep1.style.display === 'none') return;

        const checkoutBtn = document.querySelector(`
            #ContentPlaceHolder1_buttons1 input[type="submit"]:not(#ContentPlaceHolder1_btnAdd):not(#btnAcceptCookies),
            input[type="submit"][value*="Kasse" i],
            input[type="submit"][value*="Weiter" i],
            input[type="submit"][value*="Bezahlen" i],
            input[type="submit"][name*="btnNext" i],
            input[type="submit"][name*="btnPayment" i],
            a.btncheckblue[href*="kasse" i],
            a.btncheckblue[href*="payment" i]
        `);

        if (!checkoutBtn) return;

        const now = Date.now();
        const lastCheckout = Number.parseInt(sessionStorage.getItem('kns_last_checkout_redirect') || '0', 10);
        if (now - lastCheckout < 15000) return;

        sessionStorage.setItem('kns_last_checkout_redirect', String(now));

        let cancelled = false;
        const banner = document.createElement('div');
        banner.style.cssText = `
            background: linear-gradient(135deg, #1e40af, #3b82f6);
            color: #ffffff;
            padding: 12px 18px;
            border-radius: 6px;
            margin: 15px 0;
            box-shadow: 0 4px 10px rgba(0,0,0,0.15);
            display: flex;
            align-items: center;
            justify-content: space-between;
            font-size: 14px;
            font-weight: 500;
        `;
        banner.innerHTML = `
            <span>⚡ <strong>Warenkorb:</strong> Weiterleitung zur Kasse in <b id="kns-countdown">2</b>s...</span>
            <button id="kns-cancel-checkout" style="
                background: rgba(255,255,255,0.2);
                border: 1px solid rgba(255,255,255,0.6);
                color: #fff;
                padding: 4px 12px;
                border-radius: 4px;
                cursor: pointer;
                font-size: 12px;
                font-weight: bold;
            ">Abbrechen</button>
        `;

        boxStep1.prepend(banner);

        const cancelBtn = banner.querySelector('#kns-cancel-checkout');
        cancelBtn.addEventListener('click', (e) => {
            e.preventDefault();
            cancelled = true;
            banner.innerHTML = '<span>⚡ Weiterleitung abgebrochen.</span>';
            setTimeout(() => banner.remove(), 2500);
        });

        let remaining = 2;
        const interval = setInterval(() => {
            remaining -= 1;
            const cd = document.getElementById('kns-countdown');
            if (cd) cd.textContent = String(remaining);

            if (remaining <= 0) {
                clearInterval(interval);
                if (!cancelled && checkoutBtn) {
                    checkoutBtn.click();
                }
            }
        }, 1000);
    }

    // --- 14. Komfort-Funktionen: AGB & Cookies ---
    function setupQualityOfLife() {
        if (config.autoCheckAGB) {
            const cbAGB = document.querySelector('#ContentPlaceHolder1_cbAGB');
            if (cbAGB && !cbAGB.checked) {
                cbAGB.checked = true;
                cbAGB.dispatchEvent(new Event('change', { bubbles: true }));
            }
        }

        if (config.autoAcceptCookies) {
            const btnCookiesAll = document.querySelector('#btnCookiesAcceptAll, #btnAcceptCookies');
            if (btnCookiesAll && btnCookiesAll.offsetParent !== null) {
                btnCookiesAll.click();
            }
            const cookieContainer = document.querySelector('#bpscookies, #checkbrowser');
            if (cookieContainer) {
                cookieContainer.style.display = 'none';
            }
        }
    }

    // --- 14b. Obermenü: Drei Unterpunkte von "Mein Klick-n-Schick" direkt nach oben holen ---
    function setupPortalTopMenu() {
        if (isIframe) return;
        const menuList = document.querySelector('.mainmenu ul');
        const origLink = document.getElementById('mmi_meinedaten');
        const origLi = origLink?.closest('li');
        if (!menuList || !origLink || !origLi) return;

        if (!document.getElementById('sp-kns-topmenu-style')) {
            const style = document.createElement('style');
            style.id = 'sp-kns-topmenu-style';
            style.textContent = `
                .mainmenu {
                    height: auto !important;
                    min-height: 34px !important;
                }
                .mainmenu ul {
                    display: flex !important;
                    flex-wrap: nowrap !important;
                    align-items: safe center !important;
                    justify-content: space-between !important;
                    gap: 0 !important;
                    margin: 0 !important;
                    padding: 0 !important;
                    inline-size: 100% !important;
                    box-sizing: border-box !important;
                }
                .mainmenu li {
                    float: none !important;
                    flex: 0 1 auto !important;
                    min-inline-size: 0 !important;
                    display: block !important;
                }
                .mainmenu li a {
                    padding: 8px 4px !important;
                    font-size: 11px !important;
                    white-space: nowrap !important;
                }
                .sp-kns-hidden,
                .mainmenu li.sp-kns-hidden {
                    display: none !important;
                }
            `;
            document.head.appendChild(style);
        }

        const headerNavi = document.querySelector('.headernavi');
        const headerLinks = headerNavi ? Array.from(headerNavi.querySelectorAll('a')) : [];
        let items;

        if (headerLinks.length > 0) {
            if (!headerNavi.classList.contains('sp-kns-hidden')) {
                headerNavi.classList.add('sp-kns-hidden');
            }
            items = headerLinks.map((a, idx) => {
                let href = a.getAttribute('href') || '#';
                try {
                    href = new URL(href, window.location.href).pathname;
                } catch (e) {}
                return {
                    id: `sp_mmi_sub_${idx}`,
                    label: (a.textContent || '').trim(),
                    href,
                    active: a.classList.contains('selected')
                };
            });
        } else {
            items = [
                {
                    id: 'sp_mmi_sub_0',
                    label: 'Meine Daten',
                    href: '/portal/meinklicknschick/meinedaten',
                    active: currentPath.includes('meinedaten') || /\/meinklicknschick\/?$/.test(currentPath)
                },
                {
                    id: 'sp_mmi_sub_1',
                    label: 'Meine Bestellungen',
                    href: '/portal/meinklicknschick/meinerechnungen',
                    active: currentPath.includes('meinerechnungen') || currentPath.includes('bestellungen')
                },
                {
                    id: 'sp_mmi_sub_2',
                    label: 'Meine Paketscheine',
                    href: '/portal/meinklicknschick/meinepaketscheine',
                    active: currentPath.includes('meinepaketscheine')
                }
            ];
        }

        if (!origLi.classList.contains('sp-kns-hidden')) {
            origLi.classList.add('sp-kns-hidden');
        }

        const needsLoginPopup = origLink.classList.contains('showloginpopup');
        const existingItems = Array.from(menuList.querySelectorAll('li[data-sp-topmenu-item="true"]'));

        if (existingItems.length === items.length) {
            items.forEach((item, idx) => {
                const a = existingItems[idx].querySelector('a');
                if (!a) return;
                if (a.textContent !== item.label) a.textContent = item.label;
                if (a.getAttribute('href') !== item.href) a.setAttribute('href', item.href);
                if (a.classList.contains('aktiv') !== item.active) a.classList.toggle('aktiv', item.active);
                if (a.classList.contains('showloginpopup') !== needsLoginPopup) {
                    a.classList.toggle('showloginpopup', needsLoginPopup);
                }
            });
            return;
        }

        existingItems.forEach((li) => li.remove());
        let anchor = origLi;
        items.forEach((item) => {
            const li = document.createElement('li');
            li.dataset.spTopmenuItem = 'true';
            const a = document.createElement('a');
            a.id = item.id;
            a.href = item.href;
            a.textContent = item.label;
            if (needsLoginPopup) a.classList.add('showloginpopup');
            if (item.active) a.classList.add('aktiv');
            li.appendChild(a);
            anchor.after(li);
            anchor = li;
        });
    }

    // --- 14c. Linke Info-Sidebar mit Telefonnummer entfernen (mehr Platz für Tabellen) ---
    function setupRemovePhoneSidebar() {
        if (isIframe || !currentPath.startsWith('/portal')) return;
        const leftCells = document.querySelectorAll('table.tablecontent td.left');
        if (!leftCells.length) return;

        let removedAny = false;
        leftCells.forEach((td) => {
            if (td.querySelector('.loginpanel, .uc_login')) return;
            const isPhoneSidebar = Boolean(td.querySelector('.info_gold, .info_question, .info_image'))
                || (td.textContent || '').includes('86 38 98 10 89');
            if (!isPhoneSidebar) return;

            removedAny = true;
            if (!td.classList.contains('sp-kns-sidebar-hidden')) {
                td.classList.add('sp-kns-sidebar-hidden');
            }

            const sep = td.nextElementSibling;
            if (sep && sep.matches('td.vseperator') && !sep.classList.contains('sp-kns-sidebar-hidden')) {
                sep.classList.add('sp-kns-sidebar-hidden');
            }

            const table = td.closest('table.tablecontent');
            if (table && !table.classList.contains('sp-kns-fullwidth-table')) {
                table.classList.add('sp-kns-fullwidth-table');
            }

            const rightCell = td.closest('tr')?.querySelector('td.right');
            if (rightCell && !rightCell.classList.contains('sp-kns-fullwidth-right')) {
                rightCell.classList.add('sp-kns-fullwidth-right');
            }
        });

        if (removedAny && !document.getElementById('sp-kns-sidebar-style')) {
            const style = document.createElement('style');
            style.id = 'sp-kns-sidebar-style';
            style.textContent = `
                td.sp-kns-sidebar-hidden {
                    display: none !important;
                }
                table.tablecontent.sp-kns-fullwidth-table {
                    width: 100% !important;
                }
                td.sp-kns-fullwidth-right,
                table.sp-kns-fullwidth-table .fullrow {
                    width: 100% !important;
                    max-width: 100% !important;
                    box-sizing: border-box !important;
                }
            `;
            document.head.appendChild(style);
        }
    }

    // --- 15. Floating Control Panel (Status & Settings) ---
    function setupControlPanel() {
        if (!config.showPanel) {
            document.getElementById('kns-powertools-panel')?.remove();
            document.getElementById('kns-powertools-modal')?.remove();
            return;
        }
        if (isIframe || document.getElementById('kns-powertools-panel')) return;

        const button = document.createElement('div');
        button.id = 'kns-powertools-panel';
        button.style.cssText = `
            position: fixed;
            bottom: 16px;
            left: 16px;
            z-index: 999990;
            background: #1e3a8a;
            color: #ffffff;
            padding: 7px 12px;
            border-radius: 20px;
            box-shadow: 0 4px 10px rgba(0,0,0,0.3);
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
            display: flex;
            align-items: center;
            gap: 6px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            transition: all 0.2s ease-in-out;
            user-select: none;
        `;
        button.innerHTML = '⚡ KNS PowerTools';

        button.addEventListener('mouseenter', () => {
            button.style.transform = 'translateY(-2px)';
            button.style.boxShadow = '0 6px 14px rgba(0,0,0,0.4)';
        });
        button.addEventListener('mouseleave', () => {
            button.style.transform = 'translateY(0)';
            button.style.boxShadow = '0 4px 10px rgba(0,0,0,0.3)';
        });

        const modal = document.createElement('div');
        modal.id = 'kns-powertools-modal';
        modal.style.cssText = `
            display: none;
            position: fixed;
            bottom: 55px;
            left: 16px;
            z-index: 999995;
            background: #ffffff;
            color: #1f2937;
            padding: 16px;
            border-radius: 8px;
            box-shadow: 0 10px 25px rgba(0,0,0,0.3);
            width: 340px;
            font-size: 13px;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
            border: 1px solid #e5e7eb;
        `;

        function renderModal() {
            modal.innerHTML = `
                <div style="display:flex;justify-content:space-between;align-items:center;border-bottom:1px solid #e5e7eb;padding-bottom:8px;margin-bottom:12px;">
                    <strong style="font-size:14px;color:#1e3a8a;">⚡ KNS PowerTools Einstellungen</strong>
                    <span id="kns-modal-close" style="cursor:pointer;font-weight:bold;color:#6b7280;padding:0 4px;">✕</span>
                </div>
                <div style="display:flex;flex-direction:column;gap:9px;">
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_defaultSperrgutNo" ${config.defaultSperrgutNo ? 'checked' : ''}>
                        <span><strong>Sperrgut auf 'Nein'</strong> erzwingen</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_alwaysDpd" ${config.alwaysDpd ? 'checked' : ''}>
                        <span><strong>Immer DPD</strong> als Versandart vorauswählen</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_autoDownloadPdf" ${config.autoDownloadPdf ? 'checked' : ''}>
                        <span><strong>Paketschein-PDF</strong> automatisch herunterladen</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_autoCropPdf" ${config.autoCropPdf ? 'checked' : ''}>
                        <span><strong>PDF zuschneiden & zentrieren</strong> (Keynote-Workflow)</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_autoPrintPdf" ${config.autoPrintPdf ? 'checked' : ''}>
                        <span><strong>Sofort-Druckdialog</strong> beim Öffnen starten</span>
                    </label>
                    <div style="display:flex;align-items:center;justify-content:space-between;padding-left:22px;font-size:12px;color:#4b5563;">
                        <span>Standard-Format:</span>
                        <select id="cfg_printFormat" style="padding:2px 6px;border-radius:4px;border:1px solid #cbd5e1;font-size:11px;">
                            <option value="a4_centered" ${config.printFormat === 'a4_centered' ? 'selected' : ''}>A4 zentriert (Standard)</option>
                            <option value="a6_label" ${config.printFormat === 'a6_label' ? 'selected' : ''}>A6 (Thermolabel)</option>
                        </select>
                    </div>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_enablePresets" ${config.enablePresets ? 'checked' : ''}>
                        <span><strong>LEGO-Presets</strong> im Popup anzeigen</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_enableCopyTools" ${config.enableCopyTools ? 'checked' : ''}>
                        <span><strong>1-Klick Adress- & Tracking-Kopierer</strong></span>
                    </label>
                    <hr style="border:0;border-top:1px solid #f3f4f6;margin:4px 0;">
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_saveLogin" ${config.saveLogin ? 'checked' : ''}>
                        <span><strong>Zugangsdaten merken</strong> & Auto-Fill</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_autoLogin" ${config.autoLogin ? 'checked' : ''}>
                        <span><strong>Auto-Login</strong> (sofort anmelden, wenn ausgeloggt)</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_sessionKeepAlive" ${config.sessionKeepAlive ? 'checked' : ''}>
                        <span><strong>Session aktiv halten</strong> (Keep-Alive Ping alle 8 min)</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_urlDimensions" ${config.urlDimensions ? 'checked' : ''}>
                        <span>Maße aus URL-Parametern nutzen</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_autoImportEbay" ${config.autoImportEbay ? 'checked' : ''}>
                        <span>eBay automatisch importieren</span>
                    </label>
                    <label style="display:flex;align-items:center;gap:8px;cursor:pointer;">
                        <input type="checkbox" id="cfg_autoCheckout" ${config.autoCheckout ? 'checked' : ''}>
                        <span>Warenkorb direkt zur Kasse leiten</span>
                    </label>
                </div>
                <div style="margin-top:14px;padding-top:10px;border-top:1px solid #e5e7eb;display:flex;justify-content:space-between;align-items:center;">
                    <button id="kns-clear-creds" style="background:#fee2e2;border:1px solid #f87171;color:#b91c1c;padding:4px 8px;border-radius:4px;cursor:pointer;font-size:11px;">
                        Gespeicherte Logins löschen
                    </button>
                    <span style="font-size:11px;color:#9ca3af;">v1.4.2</span>
                </div>
            `;

            modal.querySelector('#kns-modal-close').addEventListener('click', () => {
                modal.style.display = 'none';
            });

            [
                'cfg_defaultSperrgutNo',
                'cfg_alwaysDpd',
                'cfg_autoDownloadPdf',
                'cfg_autoCropPdf',
                'cfg_autoPrintPdf',
                'cfg_enablePresets',
                'cfg_enableCopyTools',
                'cfg_saveLogin',
                'cfg_autoLogin',
                'cfg_sessionKeepAlive',
                'cfg_urlDimensions',
                'cfg_autoImportEbay',
                'cfg_autoCheckout'
            ].forEach((key) => {
                const cb = modal.querySelector(`#${key}`);
                if (cb) {
                    cb.addEventListener('change', () => {
                        config[key.replace('cfg_', '')] = cb.checked;
                        saveConfig();
                        showToast('Einstellung gespeichert', 'info', 1500);
                    });
                }
            });

            const selectFormat = modal.querySelector('#cfg_printFormat');
            if (selectFormat) {
                selectFormat.addEventListener('change', () => {
                    config.printFormat = selectFormat.value;
                    saveConfig();
                    showToast('Druckformat gespeichert', 'info', 1500);
                });
            }

            modal.querySelector('#kns-clear-creds').addEventListener('click', () => {
                if (confirm('Gespeicherte Login-Daten wirklich löschen?')) {
                    removeCredentials();
                    showToast('Login-Daten gelöscht', 'warn');
                }
            });
        }

        button.addEventListener('click', () => {
            if (modal.style.display === 'none' || !modal.style.display) {
                renderModal();
                modal.style.display = 'block';
            } else {
                modal.style.display = 'none';
            }
        });

        document.body.appendChild(button);
        document.body.appendChild(modal);
    }
    function runAll() {
        setupLoginEnhancements();
        setupSessionKeepAlive();
        setupDefaultSperrgutNo();
        setupPresetsInPopup();
        applyDimensions();
        patchPopupOpenerLinks();
        ensureParentPopupHeight();
        setupAutoEbayImport();
        setupAlwaysDpd();
        setupAutoPdfDownload();
        setupPortalTopMenu();
        setupRemovePhoneSidebar();
        setupCopyTools();
        setupEbayReporting();
        setupEbayImportTable();
        setupAutoCheckout();
        setupQualityOfLife();
        setupControlPanel();
    }

    // --- 16. Initialisierung & DOM-Überwachung ---
    api.features.apply = runAll;
    api.features.ready = true;
    runAll();

    let mutationTimer;
    const observer = new MutationObserver(() => {
        clearTimeout(mutationTimer);
        mutationTimer = setTimeout(runAll, 120);
    });

    observer.observe(document.body || document.documentElement, {
        childList: true,
        subtree: true
    });
})();
