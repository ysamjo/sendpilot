/* SendPilot Android – Brücke zwischen Extension-Content-Script und App.
 *
 * Diese Datei wird vor src/klick-n-schick.js in jede Klick-n-Schick-Seite
 * injiziert und stellt ein minimales chrome.* bereit:
 *   chrome.storage.local/sync → SharedPreferences (window.SendPilotNative)
 *   chrome.runtime.sendMessage → dieselben Antworten wie src/background.js
 *   fetch(api.ebay.com) → nativer HTTP-Aufruf (kein CORS in der WebView)
 *   Blob-Downloads/Druck → MediaStore über die App
 *
 * Die eBay-Logik ist aus src/background.js übernommen (Sell Fulfillment,
 * Melde-Protokoll, "verschickt"-Markierungen). Abweichung: OAuth läuft über
 * SendPilotNative.beginAuth und den Rücksprung auf *.chromiumapp.org.
 */

(function () {
    'use strict';

    if (window.__spBridgeLoaded) return;
    window.__spBridgeLoaded = true;

    const N = window.SendPilotNative || null;
    if (!N) return;

    // Muss zur Extension-ID aus manifest.json ("key") passen, damit die
    // bestehende RuName-Rücksprung-URL weiterverwendet werden kann.
    const REDIRECT_URL = 'https://ddopcgannoebebnoeedclaoocklgddoi.chromiumapp.org/';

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

    async function removeLocal(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        list.forEach((key) => rawRemove(key));
    }

    // --- eBay-API über die native HTTP-Brücke ----------------------------

    const nativeFetch = typeof window.fetch === 'function' ? window.fetch.bind(window) : null;

    function makeResponse(payload) {
        const headers = {};
        Object.keys(payload.headers || {}).forEach((name) => {
            headers[String(name).toLowerCase()] = payload.headers[name];
        });
        const body = payload.body === null || payload.body === undefined ? '' : String(payload.body);
        return {
            ok: Boolean(payload.ok),
            status: Number(payload.status) || 0,
            headers: {
                get: (name) => headers[String(name).toLowerCase()] ?? null
            },
            text: async () => body,
            json: async () => {
                try {
                    return JSON.parse(body || '{}');
                } catch (error) {
                    return {};
                }
            }
        };
    }

    window.fetch = function (input, init) {
        const options = init || {};
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        if (/^https:\/\/api(\.sandbox)?\.ebay\.com\//i.test(url)) {
            const headers = {};
            const rawHeaders = options.headers;
            if (rawHeaders) {
                if (typeof rawHeaders.forEach === 'function') {
                    rawHeaders.forEach((value, name) => { headers[name] = value; });
                } else if (Array.isArray(rawHeaders)) {
                    rawHeaders.forEach((pair) => { if (pair && pair.length === 2) headers[pair[0]] = pair[1]; });
                } else {
                    Object.keys(rawHeaders).forEach((name) => { headers[name] = rawHeaders[name]; });
                }
            }
            let payload;
            try {
                const raw = N.http(
                    String(options.method || 'GET'),
                    url,
                    JSON.stringify(headers),
                    options.body === null || options.body === undefined ? '' : String(options.body)
                );
                payload = typeof raw === 'string' ? JSON.parse(raw) : raw;
            } catch (error) {
                payload = { ok: false, status: 0, headers: {}, body: '' };
            }
            return Promise.resolve(makeResponse(payload));
        }
        return nativeFetch ? nativeFetch(input, init) : Promise.reject(new Error('fetch nicht verfügbar'));
    };

    // --- eBay-Logik (Port aus src/background.js) -------------------------

    const HISTORY_KEY = 'sendpilot.history';
    const HISTORY_LIMIT = 12;
    const EBAY_LIMIT = 20;
    const EBAY_KEY = 'sendpilot.ebay';

    const EBAY_API = {
        config: 'sendpilot.ebay.api',
        tokens: 'sendpilot.ebay.tokens',
        orders: 'sendpilot.ebay.orders'
    };
    const EBAY_API_ORDERS_ALL_KEY = 'sendpilot.ebay.ordersAll';
    const EBAY_API_ORDERS_ALL_LIMIT = 200;
    const EBAY_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment';
    const EBAY_READONLY_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly';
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

    /** Prüft, ob der Token den Schreib-Scope als eigenständiges Token enthält. */
    function hasWriteScope(tokens) {
        if (!tokens || typeof tokens.scope !== 'string') return false;
        return tokens.scope.split(/\s+/).includes(EBAY_SCOPE);
    }

    function ebayEnv(name) {
        if (name === 'sandbox') {
            return { auth: 'https://auth.sandbox.ebay.com', api: 'https://api.sandbox.ebay.com' };
        }
        return { auth: 'https://auth.ebay.com', api: 'https://api.ebay.com' };
    }

    function mapEbayOrder(order) {
        const instruction = (order.fulfillmentStartInstructions || [])[0] || {};
        const shipTo = (instruction.shippingStep && instruction.shippingStep.shipTo) || {};
        const address = shipTo.contactAddress || {};
        const item = (order.lineItems || [])[0] || {};
        const street = [address.addressLine1, address.addressLine2].filter(Boolean).join(' ');
        const lineItems = (order.lineItems || [])
            .map((li) => ({
                lineItemId: li.lineItemId || '',
                quantity: Number(li.quantity) || 1,
                title: li.title || ''
            }))
            .filter((li) => li.lineItemId);
        return {
            orderId: order.orderId || '',
            buyer: shipTo.fullName || (order.buyer && order.buyer.username) || '',
            buyerUsername: (order.buyer && order.buyer.username) || '',
            legacyOrderId: order.legacyOrderId || '',
            street,
            zip: address.postalCode || '',
            city: address.city || '',
            country: address.countryCode || 'DE',
            item: item.title || '',
            quantity: item.quantity || 1,
            lineItems,
            total: order.pricingSummary && order.pricingSummary.total
                ? `${order.pricingSummary.total.value} ${order.pricingSummary.total.currency || 'EUR'}`
                : '',
            createdDate: order.creationDate || '',
            status: order.orderFulfillmentStatus || '',
            source: 'api'
        };
    }

    async function ebayAccessToken() {
        const store = await getLocal([EBAY_API.config, EBAY_API.tokens]);
        const config = store[EBAY_API.config];
        const tokens = store[EBAY_API.tokens] || {};
        if (!config || !config.clientId || !config.clientSecret || !config.ruName) {
            throw new Error('eBay-API ist nicht eingerichtet (Einstellungen → eBay-API).');
        }
        if (tokens.accessToken && tokens.expiresAt && Date.now() < tokens.expiresAt) {
            return { config, accessToken: tokens.accessToken };
        }
        if (!tokens.refreshToken) {
            throw new Error('Keine eBay-Autorisierung – bitte in den Einstellungen verbinden.');
        }
        const env = ebayEnv(config.env);
        const reuseReadonlyScope = !hasWriteScope(tokens);
        const refreshScope = reuseReadonlyScope ? EBAY_READONLY_SCOPE : EBAY_SCOPE;
        const response = await fetch(`${env.api}/identity/v1/oauth2/token`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Authorization: `Basic ${btoa(`${config.clientId}:${config.clientSecret}`)}`
            },
            body: new URLSearchParams({
                grant_type: 'refresh_token',
                refresh_token: tokens.refreshToken,
                scope: refreshScope
            }).toString()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error((data.error_description) || `Token-Erneuerung fehlgeschlagen (HTTP ${response.status})`);
        }
        const fresh = {
            accessToken: data.access_token,
            refreshToken: data.refresh_token || tokens.refreshToken,
            expiresAt: Date.now() + (Number(data.expires_in) || 7200) * 1000 - 60000,
            scope: reuseReadonlyScope
                ? (tokens.scope || EBAY_READONLY_SCOPE)
                : (tokens.scope || EBAY_SCOPE)
        };
        await setLocal({ [EBAY_API.tokens]: fresh });
        return { config, accessToken: fresh.accessToken };
    }

    async function getEbayTokens() {
        const store = await getLocal(EBAY_API.tokens);
        return store[EBAY_API.tokens] || {};
    }

    function ebayScopeInfo(tokens) {
        const write = hasWriteScope(tokens);
        return {
            hasWriteScope: write,
            scope: (tokens && tokens.scope) || '',
            needsReauth: Boolean(tokens && tokens.refreshToken && !write)
        };
    }

    async function syncEbayOrders(options = {}) {
        const { config, accessToken } = await ebayAccessToken();
        const env = ebayEnv(config.env);
        const days = Math.min(Math.max(Number(options.days) || 30, 1), 90);
        const limit = Math.min(Math.max(Number(options.limit) || 20, 1), 100);
        const from = new Date(Date.now() - days * 86400000).toISOString();
        const params = new URLSearchParams({ limit: String(limit) });
        if (options.unfulfilledOnly === false) {
            params.set('filter', `creationdate:[${from}..]`);
        } else {
            params.set('filter', `creationdate:[${from}..],orderfulfillmentstatus:{NOT_STARTED|IN_PROGRESS}`);
        }

        const response = await fetch(`${env.api}/sell/fulfillment/v1/order?${params.toString()}`, {
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = (data.errors && data.errors[0]) || {};
            throw new Error(err.longMessage || err.message || `getOrders fehlgeschlagen (HTTP ${response.status})`);
        }
        const mapped = (Array.isArray(data.orders) ? data.orders : [])
            .map(mapEbayOrder)
            .filter((order) => order.orderId);

        if (options.unfulfilledOnly === false) {
            const store = await getLocal([EBAY_API_ORDERS_ALL_KEY, EBAY_API.orders]);
            const previousAll = Array.isArray(store[EBAY_API_ORDERS_ALL_KEY])
                ? store[EBAY_API_ORDERS_ALL_KEY] : [];
            const openOrders = Array.isArray(store[EBAY_API.orders]) ? store[EBAY_API.orders] : [];
            const merged = [...mapped];
            [...previousAll, ...openOrders].forEach((order) => {
                if (order && order.orderId && !merged.some((item) => item.orderId === order.orderId)) {
                    merged.push(order);
                }
            });
            await setLocal({
                [EBAY_API_ORDERS_ALL_KEY]: merged.slice(0, EBAY_API_ORDERS_ALL_LIMIT)
            });
            return merged;
        }

        await setLocal({ [EBAY_API.orders]: mapped.slice(0, EBAY_LIMIT) });
        return mapped;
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

    function findReported(list, orderId, trackingNumber) {
        return (Array.isArray(list) ? list : []).find((entry) => entry
            && ((orderId && entry.orderId === orderId)
                || (trackingNumber && entry.trackingNumber === trackingNumber)));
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

    async function getOrderFulfillments(orderIds) {
        const ids = [...new Set((Array.isArray(orderIds) ? orderIds : [])
            .map((id) => String(id || '').trim()).filter(Boolean))].slice(0, 50);
        if (!ids.length) return [];

        const { config, accessToken } = await ebayAccessToken();
        const env = ebayEnv(config.env);
        const results = [];
        for (const orderId of ids) {
            let data = {};
            try {
                const response = await fetch(
                    `${env.api}/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}/shipping_fulfillment`,
                    { headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' } }
                );
                if (!response.ok) continue;
                data = await response.json().catch(() => ({}));
            } catch (error) {
                continue;
            }
            const list = Array.isArray(data.fulfillments) ? data.fulfillments
                : (Array.isArray(data.fulfillment) ? data.fulfillment
                    : (data.trackingNumber ? [data] : []));
            list.forEach((item) => {
                if (!item || !item.trackingNumber) return;
                results.push({
                    orderId,
                    trackingNumber: String(item.trackingNumber),
                    carrier: item.shippingCarrierCode || '',
                    fulfillmentId: item.fulfillmentId || '',
                    shippedDate: item.shippedDate || ''
                });
            });
        }
        return results;
    }

    async function createShippingFulfillment(params = {}) {
        const orderId = String(params.orderId || '').trim();
        const trackingNumber = String(params.trackingNumber || '').trim();
        const shippingCarrierCode = String(params.shippingCarrierCode || '').trim();
        const pdfDataId = String(params.pdfDataId || '').trim();
        const item = String(params.item || '').trim();

        if (!orderId || !trackingNumber || !shippingCarrierCode) {
            return {
                ok: false,
                error: 'orderId, trackingNumber und shippingCarrierCode sind Pflicht.'
            };
        }

        const store = await getLocal([EBAY_API.config, EBAY_API.tokens]);
        const config = store[EBAY_API.config];
        const tokens = store[EBAY_API.tokens] || {};
        if (!config || !config.clientId || !config.clientSecret || !config.ruName) {
            return {
                ok: false,
                notConfigured: true,
                error: 'eBay-API ist nicht eingerichtet (Einstellungen → eBay-API).'
            };
        }
        if (!hasWriteScope(tokens)) {
            return {
                ok: false,
                needsReauth: true,
                error: 'eBay-Verbindung benötigt Schreibrechte (sell.fulfillment). Bitte in den SendPilot-Einstellungen neu verbinden.'
            };
        }

        let accessToken;
        try {
            accessToken = (await ebayAccessToken()).accessToken;
        } catch (error) {
            return {
                ok: false,
                notConfigured: !tokens.refreshToken,
                needsReauth: Boolean(tokens.refreshToken && !hasWriteScope(tokens)),
                error: String(error.message || error)
            };
        }

        const reported = await getReported();
        if (findReported(reported, orderId, trackingNumber)) {
            return {
                ok: false,
                alreadyReported: true,
                error: 'Bestellung oder Sendungsnummer wurde bereits an eBay gemeldet.'
            };
        }

        const env = ebayEnv(config.env);
        const orderUrl = `${env.api}/sell/fulfillment/v1/order/${encodeURIComponent(orderId)}`;

        const preflight = await fetch(orderUrl, {
            headers: { Authorization: `Bearer ${accessToken}`, Accept: 'application/json' }
        });
        const preData = await preflight.json().catch(() => ({}));
        if (!preflight.ok) {
            const err = (preData.errors && preData.errors[0]) || {};
            return {
                ok: false,
                error: err.longMessage || err.message || `Bestellung konnte nicht geladen werden (HTTP ${preflight.status})`
            };
        }
        if (preData.orderFulfillmentStatus === 'FULFILLED') {
            return { ok: false, error: 'Bestellung ist bei eBay bereits als versendet markiert.' };
        }
        if (preData.cancelStatus && preData.cancelStatus.cancelState === 'CANCELED') {
            return { ok: false, error: 'Bestellung wurde storniert und kann nicht gemeldet werden.' };
        }

        const lineItems = (Array.isArray(preData.lineItems) ? preData.lineItems : [])
            .map((li) => ({ lineItemId: li.lineItemId || '', quantity: Number(li.quantity) || 1 }))
            .filter((li) => li.lineItemId);
        if (!lineItems.length) {
            return { ok: false, error: 'Bestellung enthält keine meldbaren Positionen (lineItems).' };
        }

        const response = await fetch(`${orderUrl}/shipping_fulfillment`, {
            method: 'POST',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                'Content-Type': 'application/json',
                Accept: 'application/json'
            },
            body: JSON.stringify({ lineItems, shippingCarrierCode, trackingNumber })
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            const err = (data.errors && data.errors[0]) || {};
            return {
                ok: false,
                error: err.longMessage || err.message || `Melden fehlgeschlagen (HTTP ${response.status})`
            };
        }

        let fulfillmentId = '';
        const location = response.headers && typeof response.headers.get === 'function'
            ? response.headers.get('Location')
            : '';
        if (location) {
            const segments = String(location).split('/').filter(Boolean);
            fulfillmentId = segments[segments.length - 1] || '';
        }
        if (!fulfillmentId) fulfillmentId = data.fulfillmentId || '';

        const reportedAt = reportedTimestamp(Date.now()) || Date.now();
        await addReported({
            orderId,
            trackingNumber,
            carrier: shippingCarrierCode,
            fulfillmentId,
            pdfDataId,
            item,
            reportedAt
        });

        return {
            ok: true,
            orderId,
            trackingNumber,
            carrier: shippingCarrierCode,
            item,
            fulfillmentId,
            reportedAt
        };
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

    // --- OAuth (App-Rückweg über *.chromiumapp.org) ----------------------

    function buildAuthorizeUrl(config, state) {
        const env = ebayEnv(config.env);
        const params = new URLSearchParams({
            client_id: config.clientId,
            response_type: 'code',
            redirect_uri: config.ruName,
            scope: EBAY_SCOPE,
            state: state || 'sendpilot'
        });
        return `${env.auth}/oauth2/authorize?${params.toString()}`;
    }

    async function exchangeCode(config, code) {
        const env = ebayEnv(config.env);
        const basic = btoa(`${config.clientId}:${config.clientSecret}`);
        const body = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: config.ruName
        });
        const response = await fetch(`${env.api}/identity/v1/oauth2/token`, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
                Authorization: `Basic ${basic}`
            },
            body: body.toString()
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok) {
            throw new Error(data.error_description || data.error || `Token-Tausch fehlgeschlagen (HTTP ${response.status})`);
        }
        return {
            accessToken: data.access_token,
            refreshToken: data.refresh_token,
            expiresAt: Date.now() + (Number(data.expires_in) || 7200) * 1000 - 60000,
            scope: EBAY_SCOPE
        };
    }

    async function pushEbayStatus(extra = {}) {
        const store = await getLocal([EBAY_API.config, EBAY_API.tokens]);
        const config = store[EBAY_API.config];
        const tokens = store[EBAY_API.tokens] || {};
        const status = {
            configured: Boolean(config && config.clientId && config.clientSecret && config.ruName),
            connected: Boolean(tokens.refreshToken),
            hasWriteScope: hasWriteScope(tokens),
            needsReauth: Boolean(tokens.refreshToken && !hasWriteScope(tokens)),
            scope: tokens.scope || '',
            env: (config && config.env) || 'production',
            ...extra
        };
        try {
            N.onEbayStatus(JSON.stringify(status));
        } catch (error) {
        }
        return status;
    }

    async function connectEbay() {
        const store = await getLocal(EBAY_API.config);
        const config = store[EBAY_API.config];
        if (!config || !config.clientId || !config.clientSecret || !config.ruName) {
            return pushEbayStatus({ error: 'eBay-API ist nicht eingerichtet. App-ID, Cert-ID und RuName speichern.' });
        }
        const url = buildAuthorizeUrl(config, `sp-${Date.now()}`);
        N.beginAuth(url);
        return { ok: true };
    }

    async function handleAuthCode(code, error) {
        if (error || !code) {
            return pushEbayStatus({ error: error || 'Kein Autorisierungscode von eBay erhalten.' });
        }
        try {
            const store = await getLocal(EBAY_API.config);
            const config = store[EBAY_API.config];
            if (!config) throw new Error('eBay-API ist nicht eingerichtet.');
            const tokens = await exchangeCode(config, code);
            await setLocal({ [EBAY_API.tokens]: tokens });
            return pushEbayStatus({});
        } catch (e) {
            return pushEbayStatus({ error: String(e.message || e) });
        }
    }

    async function disconnectEbay() {
        await removeLocal(EBAY_API.tokens);
        return pushEbayStatus({});
    }

    window.__spConnectEbay = connectEbay;
    window.__spHandleAuthCode = handleAuthCode;
    window.__spPushEbayStatus = () => pushEbayStatus({});
    window.__spDisconnectEbay = disconnectEbay;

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

        if (type === 'SENDPILOT_EBAY_SYNC') {
            try {
                const orders = await syncEbayOrders(message.options);
                return { ok: true, count: orders.length };
            } catch (error) {
                return { ok: false, error: String(error.message || error) };
            }
        }

        if (type === 'SENDPILOT_EBAY_GET_OPEN_ORDERS') {
            const options = message.options || {};
            try {
                const orders = await syncEbayOrders({
                    unfulfilledOnly: true,
                    days: options.days || 30,
                    limit: options.limit || 50
                });
                const reported = await getReported();
                const scopeInfo = ebayScopeInfo(await getEbayTokens());
                return { ok: true, orders, reported, scopeInfo };
            } catch (error) {
                const store = await getLocal([EBAY_API.config, EBAY_API.tokens]);
                const config = store[EBAY_API.config];
                const tokens = store[EBAY_API.tokens] || {};
                const missingConfig = !config || !config.clientId || !config.clientSecret || !config.ruName;
                return {
                    ok: false,
                    error: String(error.message || error),
                    notConfigured: missingConfig || !tokens.refreshToken,
                    needsReauth: Boolean(tokens.refreshToken && !hasWriteScope(tokens))
                };
            }
        }

        if (type === 'SENDPILOT_EBAY_GET_REPORTED') {
            const reported = await getReported();
            return { ok: true, reported, scopeInfo: ebayScopeInfo(await getEbayTokens()) };
        }

        if (type === 'SENDPILOT_EBAY_GET_CACHED_ORDERS') {
            const store = await getLocal([EBAY_API.orders, EBAY_API_ORDERS_ALL_KEY, EBAY_KEY]);
            const apiOrders = Array.isArray(store[EBAY_API.orders]) ? store[EBAY_API.orders] : [];
            const allOrders = Array.isArray(store[EBAY_API_ORDERS_ALL_KEY]) ? store[EBAY_API_ORDERS_ALL_KEY] : [];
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

        if (type === 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS') {
            try {
                const fulfillments = await getOrderFulfillments(message.orderIds);
                return { ok: true, fulfillments };
            } catch (error) {
                return { ok: false, error: String(error.message || error) };
            }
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

        if (type === 'SENDPILOT_EBAY_CREATE_FULFILLMENT') {
            try {
                return await createShippingFulfillment(message.params || message);
            } catch (error) {
                return { ok: false, error: String(error.message || error) };
            }
        }

        if (type === 'SENDPILOT_OPEN_OPTIONS') {
            N.openEbaySettings();
            return { ok: true };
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
        getManifest: () => ({ version: '1.1.9-android' }),
        openOptionsPage: () => { N.openEbaySettings(); }
    };

    const identity = {
        getRedirectURL: () => REDIRECT_URL,
        launchWebAuthFlow: (_options, callback) => {
            // In der App läuft der Flow über __spConnectEbay; hier nur sauber ablehnen.
            if (typeof callback === 'function') callback(undefined);
        }
    };

    window.chrome = Object.assign(window.chrome || {}, {
        storage: {
            local: makeStorageArea(),
            sync: makeStorageArea(),
            onChanged: { addListener() {}, removeListener() {} }
        },
        runtime,
        identity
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
