/* SendPilot Android – Brücke zwischen Extension-Content-Script und App.
 *
 * Diese Datei wird vor src/klick-n-schick.js in jede Klick-n-Schick-Seite
 * injiziert und stellt ein minimales chrome.* bereit:
 *   chrome.storage.local/sync → SharedPreferences (window.SendPilotNative)
 *   chrome.runtime.sendMessage → lokale SendPilot-Nachrichten (Verlauf,
 *     Melde-Protokoll, "verschickt"-Markierungen, Cached Orders)
 *   Blob-Downloads/Druck → MediaStore über die App
 */

(function () {
    'use strict';

    if (window.__spBridgeLoaded) return;
    window.__spBridgeLoaded = true;

    const N = window.SendPilotNative || null;
    if (!N) return;

    // --- Speicher (SharedPreferences als JSON) ---------------------------

    function rawGet(key) {
        try {
            const raw = N.storageGet(String(key));
            if (raw === null || raw === undefined || raw === '') return undefined;
            return JSON.parse(raw);
        } catch (error) {
            return undefined;
        }
    }

    function rawSet(key, value) {
        try {
            N.storageSet(String(key), JSON.stringify(value === undefined ? null : value));
        } catch (error) {
            /* Speicherfehler dürfen die Seite nicht stoppen */
        }
    }

    function rawRemove(key) {
        try {
            N.storageRemove(String(key));
        } catch (error) {
        }
    }

    function getKeys(keys) {
        const result = {};
        if (keys === null || keys === undefined) return result;
        const list = Array.isArray(keys) ? keys : [keys];
        list.forEach((key) => {
            const value = rawGet(key);
            if (value !== undefined) result[key] = value;
        });
        return result;
    }

    function makeStorageArea() {
        return {
            get(keys, callback) {
                const result = getKeys(keys);
                const promise = Promise.resolve(result);
                if (typeof callback === 'function') {
                    promise.then((value) => callback(value));
                    return undefined;
                }
                return promise;
            },
            set(items, callback) {
                const source = items && typeof items === 'object' ? items : {};
                Object.keys(source).forEach((key) => rawSet(key, source[key]));
                const promise = Promise.resolve();
                if (typeof callback === 'function') promise.then(() => callback());
                return promise;
            },
            remove(keys, callback) {
                const list = Array.isArray(keys) ? keys : [keys];
                list.forEach((key) => rawRemove(key));
                const promise = Promise.resolve();
                if (typeof callback === 'function') promise.then(() => callback());
                return promise;
            }
        };
    }

    async function getLocal(keys) {
        return getKeys(keys);
    }

    async function setLocal(items) {
        Object.keys(items || {}).forEach((key) => rawSet(key, items[key]));
    }

    // --- Lokale Zustände (Verlauf, Melde-Protokoll, Verschickt) ----------

    const HISTORY_KEY = 'sendpilot.history';
    const HISTORY_LIMIT = 12;
    const EBAY_LIMIT = 20;
    const EBAY_KEY = 'sendpilot.ebay';
    const EBAY_ORDERS_CACHE_KEY = 'sendpilot.ebay.orders';
    const EBAY_ORDERS_ALL_CACHE_KEY = 'sendpilot.ebay.ordersAll';
    const EBAY_REPORTED_KEY = 'sendpilot.ebay.reported';
    const EBAY_REPORTED_TTL = 30 * 86400000;
    const EBAY_REPORTED_LIMIT = 500;
    const EBAY_SHIPPED_KEY = 'sendpilot.ebay.shipped';
    const EBAY_SHIPPED_LIMIT = 1000;

    async function pushHistory(entry) {
        if (!entry || !entry.pkg) return;
        const store = await getLocal(HISTORY_KEY);
        const history = Array.isArray(store[HISTORY_KEY]) ? store[HISTORY_KEY] : [];
        const key = [entry.pkg.laenge, entry.pkg.breite, entry.pkg.hoehe, entry.pkg.gewicht].join('|');
        const filtered = history.filter((item) => [item.pkg.laenge, item.pkg.breite, item.pkg.hoehe, item.pkg.gewicht].join('|') !== key);
        filtered.unshift({
            pkg: entry.pkg,
            provider: entry.provider || null,
            country: entry.country || 'DE',
            ts: Date.now()
        });
        await setLocal({ [HISTORY_KEY]: filtered.slice(0, HISTORY_LIMIT) });
    }

    // --- Persistentes Protokoll gemeldeter Sendungen ----------------------

    function reportedTimestamp(value) {
        if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
            return value < 1e12 ? value * 1000 : value;
        }
        if (typeof value === 'string' && value.trim()) {
            const numeric = Number(value);
            if (Number.isFinite(numeric) && numeric > 0) {
                return numeric < 1e12 ? numeric * 1000 : numeric;
            }
            const parsed = Date.parse(value);
            if (Number.isFinite(parsed)) return parsed;
        }
        return null;
    }

    function pruneReported(list, now = Date.now()) {
        if (!Array.isArray(list)) return [];
        return list.filter((entry) => {
            if (!entry) return false;
            const timestamp = reportedTimestamp(entry.reportedAt);
            if (timestamp === null) return true;
            return now - timestamp < EBAY_REPORTED_TTL;
        });
    }

    async function getReported() {
        const store = await getLocal(EBAY_REPORTED_KEY);
        const list = Array.isArray(store[EBAY_REPORTED_KEY]) ? store[EBAY_REPORTED_KEY] : [];
        const pruned = pruneReported(list);
        if (pruned.length !== list.length) {
            await setLocal({ [EBAY_REPORTED_KEY]: pruned });
        }
        return pruned;
    }

    async function addReported(entry) {
        const list = await getReported();
        const timestamp = reportedTimestamp(entry && entry.reportedAt);
        const normalized = {
            ...entry,
            reportedAt: timestamp === null ? Date.now() : timestamp
        };
        list.unshift(normalized);
        const trimmed = list.slice(0, EBAY_REPORTED_LIMIT);
        await setLocal({ [EBAY_REPORTED_KEY]: trimmed });
        return normalized;
    }

    function reportedTrackingKey(value) {
        return String(value == null ? '' : value).toUpperCase().replace(/[^0-9A-Z]/g, '');
    }

    async function getShipped() {
        const store = await getLocal(EBAY_SHIPPED_KEY);
        const list = Array.isArray(store[EBAY_SHIPPED_KEY]) ? store[EBAY_SHIPPED_KEY] : [];
        return [...new Set(list.map((nr) => reportedTrackingKey(nr)).filter(Boolean))];
    }

    async function setShipped(trackings, shipped) {
        const keys = (Array.isArray(trackings) ? trackings : [])
            .map((nr) => reportedTrackingKey(nr)).filter(Boolean);
        if (!keys.length) return getShipped();
        const current = await getShipped();
        const set = new Set(current);
        keys.forEach((key) => {
            if (shipped === false) set.delete(key);
            else set.add(key);
        });
        const list = [...set].slice(0, EBAY_SHIPPED_LIMIT);
        await setLocal({ [EBAY_SHIPPED_KEY]: list });
        return list;
    }

    async function pushEbayOrder(order) {
        if (!order || (!order.buyer && !order.orderId)) return;
        const store = await getLocal(EBAY_KEY);
        const list = Array.isArray(store[EBAY_KEY]) ? store[EBAY_KEY] : [];
        const key = order.orderId || [order.buyer, order.zip].join('|');
        const filtered = list.filter((item) => (item.orderId || [item.buyer, item.zip].join('|')) !== key);
        filtered.unshift({ ...order, ts: Date.now() });
        await setLocal({ [EBAY_KEY]: filtered.slice(0, EBAY_LIMIT) });
    }

    // --- Nachrichten (Ersatz für chrome.runtime.sendMessage) -------------

    async function handleMessage(message) {
        const type = message && message.type;

        if (type === 'SENDPILOT_PACKAGE') {
            await pushHistory({ pkg: message.package, provider: message.provider, country: message.country });
            return { ok: true };
        }

        if (type === 'SENDPILOT_EBAY_ORDER') {
            await pushEbayOrder(message.order);
            return { ok: true };
        }

        if (type === 'SENDPILOT_EBAY_GET_REPORTED') {
            const reported = await getReported();
            return { ok: true, reported };
        }

        if (type === 'SENDPILOT_EBAY_SYNC') {
            return { ok: true, count: 0, orders: [] };
        }

        if (type === 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS') {
            return { ok: true, fulfillments: [] };
        }

        if (type === 'SENDPILOT_EBAY_GET_OPEN_ORDERS' || type === 'SENDPILOT_EBAY_CREATE_FULFILLMENT') {
            return { ok: false, error: 'Ohne eBay-API-Token nicht verfügbar. Bitte den eBay-Import von Klick-n-Schick nutzen.' };
        }

        if (type === 'SENDPILOT_EBAY_GET_CACHED_ORDERS') {
            const store = await getLocal([EBAY_ORDERS_CACHE_KEY, EBAY_ORDERS_ALL_CACHE_KEY, EBAY_KEY]);
            const apiOrders = Array.isArray(store[EBAY_ORDERS_CACHE_KEY]) ? store[EBAY_ORDERS_CACHE_KEY] : [];
            const allOrders = Array.isArray(store[EBAY_ORDERS_ALL_CACHE_KEY]) ? store[EBAY_ORDERS_ALL_CACHE_KEY] : [];
            const imported = Array.isArray(store[EBAY_KEY]) ? store[EBAY_KEY] : [];
            const seen = new Set();
            const orders = [...apiOrders, ...allOrders, ...imported].filter((order) => {
                if (!order || (!order.item && !order.buyer)) return false;
                const key = order.orderId || [order.buyer, order.zip].join('|');
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            return { ok: true, orders };
        }

        if (type === 'SENDPILOT_EBAY_ADD_REPORTED') {
            const entry = message.entry || {};
            const key = reportedTrackingKey(entry.trackingNumber);
            if (!key) return { ok: false, error: 'trackingNumber fehlt.' };
            const existing = await getReported();
            const duplicate = existing.some((item) => reportedTrackingKey(item.trackingNumber) === key);
            if (!duplicate) await addReported(entry);
            return { ok: true, added: !duplicate };
        }

        if (type === 'SENDPILOT_EBAY_GET_SHIPPED') {
            const shipped = await getShipped();
            return { ok: true, shipped };
        }

        if (type === 'SENDPILOT_EBAY_SET_SHIPPED') {
            const shipped = await setShipped(message.trackings, message.shipped);
            return { ok: true, shipped };
        }

        if (type === 'SENDPILOT_OPEN') {
            N.openUrl(message.url);
            return { ok: true };
        }

        if (type === 'SENDPILOT_PERSIST_COOKIES') {
            return { ok: true, extended: 0 };
        }

        if (type === 'SENDPILOT_INFO') {
            return { ok: true, couriers: [], version: '1.1.9-android' };
        }

        return { ok: false, error: 'Unbekannte Nachricht: ' + type };
    }

    function sendMessage(message, callback) {
        const promise = handleMessage(message).catch((error) => ({ ok: false, error: String(error && error.message || error) }));
        if (typeof callback === 'function') {
            promise.then((response) => {
                try {
                    callback(response);
                } catch (error) {
                }
            });
            return undefined;
        }
        return promise;
    }

    // --- chrome.*-Shim ----------------------------------------------------

    const runtime = {
        id: 'sendpilot-android',
        lastError: undefined,
        sendMessage,
        getManifest: () => ({ version: '1.1.9-android' })
    };

    window.chrome = Object.assign(window.chrome || {}, {
        storage: {
            local: makeStorageArea(),
            sync: makeStorageArea(),
            onChanged: { addListener() {}, removeListener() {} }
        },
        runtime
    });

    // --- Downloads & Druck über die App ----------------------------------

    function blobToBase64(blob) {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onload = () => {
                const value = String(reader.result || '');
                const comma = value.indexOf(',');
                resolve(comma >= 0 ? value.slice(comma + 1) : value);
            };
            reader.onerror = () => reject(reader.error);
            reader.readAsDataURL(blob);
        });
    }

    function sendBlobToNative(blob, filename, openAfter) {
        return blobToBase64(blob)
            .then((base64) => N.savePdf(filename || 'Paketschein.pdf', base64, Boolean(openAfter)))
            .catch(() => null);
    }

    if (typeof document !== 'undefined' && typeof HTMLAnchorElement !== 'undefined') {
        const originalClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () {
            try {
                const href = this.getAttribute('href') || this.href || '';
                const filename = this.getAttribute('download');
                if (filename && (href.startsWith('blob:') || href.startsWith('data:'))) {
                    fetch(href).then((response) => response.blob())
                        .then((blob) => sendBlobToNative(blob, filename, false));
                    return undefined;
                }
            } catch (error) {
            }
            return originalClick.apply(this, arguments);
        };
    }

    if (typeof window.open === 'function') {
        const originalOpen = window.open.bind(window);
        window.open = function (url) {
            if (typeof url === 'string' && (url.startsWith('blob:') || url.startsWith('data:'))) {
                fetch(url).then((response) => response.blob())
                    .then((blob) => sendBlobToNative(blob, 'Paketschein.pdf', true));
                return null;
            }
            return originalOpen.apply(window, arguments);
        };
    }

    // printPdfBlob() erzeugt ein unsichtbares iframe mit blob:-PDF und ruft
    // nach 300 ms contentWindow.print(). In der WebView gibt es keinen
    // Druckdialog – wir öffnen stattdessen das PDF in der System-App.
    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
        const hookIframe = (frame) => {
            const patch = () => {
                try {
                    if (!frame.contentWindow || frame.__spPrintPatched) return;
                    frame.__spPrintPatched = true;
                    frame.contentWindow.print = () => {
                        fetch(frame.src).then((response) => response.blob())
                            .then((blob) => sendBlobToNative(blob, 'Paketschein.pdf', true));
                        try {
                            frame.remove();
                        } catch (error) {
                        }
                    };
                } catch (error) {
                }
            };
            patch();
            frame.addEventListener('load', patch);
        };
        const observer = new MutationObserver((mutations) => {
            mutations.forEach((mutation) => {
                mutation.addedNodes.forEach((node) => {
                    if (!node || node.tagName !== 'IFRAME') return;
                    const src = String(node.getAttribute('src') || '');
                    if (src.startsWith('blob:')) hookIframe(node);
                });
            });
        });
        observer.observe(document.documentElement || document, { childList: true, subtree: true });
    }
})();
