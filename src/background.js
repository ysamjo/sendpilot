/* SendPilot – Service Worker
 *
 * Aufgaben:
 *  - Öffnet Paketda mit vorausgefüllten Maß-Parametern (Standard-Klick aufs Icon,
 *    wenn Option "Direkt zu Paketda" aktiv ist)
 *  - Hält Paket- und eBay-Verkaufsverlauf (Verkäufe werden nur im Toolbar-Popup erfasst)
 *  - Rechnet Volumengewicht / Gurtmaß (gleiche Regeln wie popup/lib.js)
 */

// Muss identisch zu popup/lib.js bleiben (Service Worker kann keine ES-Module aus /popup laden
// ohne "type": "module"; deshalb bewusst dupliziert und klein gehalten).
const COURIERS = [
    { id: 'paketda', name: 'Paketda Preisvergleich', color: '#1e64c8', group: 'compare' },
    { id: 'kns', name: 'Klick-n-Schick', color: '#10b981', group: 'label' },
    { id: 'packlink', name: 'Packlink', color: '#0052cc', group: 'label' },
    { id: 'dhl', name: 'DHL Online-Porto', color: '#c8102e', group: 'label' },
    { id: 'hermes', name: 'Hermes', color: '#0a8fc4', group: 'label' },
    { id: 'dpd', name: 'DPD', color: '#dc0032', group: 'label' },
    { id: 'gls', name: 'GLS', color: '#ffcc00', group: 'label' },
    { id: 'ups', name: 'UPS', color: '#351c15', group: 'label' },
    { id: 'post', name: 'Deutsche Post (Brief)', color: '#ffcc00', group: 'letter' }
];

const HISTORY_KEY = 'sendpilot.history';
const EBAY_KEY = 'sendpilot.ebay';

// --- Paket-Mathematik (Spiegel von popup/lib.js) ---

function sortedDims(pkg) {
    return [pkg.laenge, pkg.breite, pkg.hoehe]
        .map(Number)
        .filter((n) => Number.isFinite(n) && n > 0)
        .sort((a, b) => b - a);
}

function girthCm(pkg) {
    const [l, b, h] = sortedDims(pkg);
    if (!l || !b || !h) return null;
    return l + 2 * b + 2 * h;
}

function volumetricWeightKg(pkg, divisor = 5000) {
    const [l, b, h] = sortedDims(pkg);
    if (!l || !b || !h) return null;
    return (l * b * h) / divisor;
}

function chargeableWeightKg(pkg, providerId) {
    const weight = Number(pkg.gewicht) || 0;
    const vol = volumetricWeightKg(pkg, providerId === 'dhl' ? 5000 : 5000) || 0;
    return Math.max(weight, vol);
}

function missingFields(pkg) {
    const missing = [];
    if (!Number.isFinite(Number(pkg.laenge)) || Number(pkg.laenge) <= 0) missing.push('laenge');
    if (!Number.isFinite(Number(pkg.breite)) || Number(pkg.breite) <= 0) missing.push('breite');
    if (!Number.isFinite(Number(pkg.hoehe)) || Number(pkg.hoehe) <= 0) missing.push('hoehe');
    if (!Number.isFinite(Number(pkg.gewicht)) || Number(pkg.gewicht) <= 0) missing.push('gewicht');
    return missing;
}

function urlParams(pkg) {
    const params = new URLSearchParams();
    const [l, b, h] = sortedDims(pkg);
    if (l) params.set('laenge', String(l));
    if (b) params.set('breite', String(b));
    if (h) params.set('hoehe', String(h));
    if (Number(pkg.gewicht) > 0) params.set('gewicht', String(pkg.gewicht));
    return params;
}

const PAKETDA_COUNTRIES = {
    AT: 'oesterreich',
    BE: 'belgien',
    CH: 'schweiz',
    DK: 'daenemark',
    ES: 'spanien',
    FR: 'frankreich',
    GB: 'england',
    IT: 'italien',
    LU: 'luxemburg',
    NL: 'niederlande',
    PL: 'polen',
    SE: 'schweden',
    UK: 'england',
    US: 'usa'
};

function resolvePaketdaCountry(country) {
    if (!country) return { domestic: true, slug: null };
    const trimmed = String(country).trim();
    if (!trimmed || /^(de|deutschland|germany)$/i.test(trimmed)) {
        return { domestic: true, slug: null };
    }
    const upper = trimmed.toUpperCase();
    if (PAKETDA_COUNTRIES[upper]) {
        return { domestic: false, slug: PAKETDA_COUNTRIES[upper] };
    }
    if (/^[a-z]{3,}$/.test(trimmed)) {
        return { domestic: false, slug: trimmed };
    }
    return { domestic: false, slug: null };
}

const QUICK_URLS = {
    paketda: (pkg, country) => {
        const params = urlParams(pkg);
        const targetCountry = resolvePaketdaCountry(country);
        const canSubmit = missingFields(pkg).length === 0
            && (targetCountry.domestic || Boolean(targetCountry.slug));
        if (canSubmit) params.set('action', 'submit');
        if (!targetCountry.domestic) {
            params.set('land', targetCountry.slug || String(country).trim());
        }
        const qs = params.toString();
        const base = 'https://www.paketda.de/paket-preis-rechner.php';
        return qs ? `${base}?${qs}${canSubmit ? '#ergebnis' : ''}` : base;
    },
    kns: (pkg) => `https://www.klick-n-schick.com/portal/paketschein/paketversand?${urlParams(pkg).toString()}`,
    packlink: (pkg) => `https://www.packlink.com/de-DE/?laenge=${Number(pkg.laenge) || ''}&breite=${Number(pkg.breite) || ''}&hoehe=${Number(pkg.hoehe) || ''}&gewicht=${Number(pkg.gewicht) || ''}`,
    dhl: () => 'https://www.dhl.de/de/privatkunden/pakete-versenden/online-frankieren.html',
    hermes: () => 'https://www.myhermes.de/versenden/pakete-verschicken/',
    dpd: () => 'https://www.dpd.com/de/de/paketversand/',
    gls: () => 'https://gls-group.com/DE/de/paket-versenden',
    ups: () => 'https://www.ups.com/de/de/support/shipping-support/shipping-costs-rates.page',
    post: () => 'https://www.deutschepost.de/de/b/briefe-ins-ausland.html'
};

function buildUrl(providerId, pkg, country = 'DE') {
    const builder = QUICK_URLS[providerId];
    if (!builder) return null;
    return builder(pkg || {}, country);
}

async function getSettings() {
    const { 'sendpilot.settings': settings } = await chrome.storage.sync.get('sendpilot.settings');
    return settings || { quickProvider: 'paketda', clickOpensPaketda: false, country: 'DE', divisor: 5000 };
}

async function getHistory() {
    const result = await chrome.storage.local.get(HISTORY_KEY);
    return Array.isArray(result[HISTORY_KEY]) ? result[HISTORY_KEY] : [];
}

const HISTORY_LIMIT = 12;

async function pushHistory(entry) {
    if (!entry || !entry.pkg) return;
    const history = await getHistory();
    const key = [entry.pkg.laenge, entry.pkg.breite, entry.pkg.hoehe, entry.pkg.gewicht].join('|');
    const filtered = history.filter((item) => [item.pkg.laenge, item.pkg.breite, item.pkg.hoehe, item.pkg.gewicht].join('|') !== key);
    filtered.unshift({
        pkg: entry.pkg,
        provider: entry.provider || null,
        country: entry.country || 'DE',
        ts: Date.now()
    });
    await chrome.storage.local.set({ [HISTORY_KEY]: filtered.slice(0, HISTORY_LIMIT) });
}

const EBAY_LIMIT = 20;
// Separater Cache mit ALLEN Bestellungen der letzten Tage (auch gemeldete) –
// Quelle für die eBay-Titel in der Paketscheinliste. Die offenen Bestellungen
// fürs Popup bleiben in EBAY_API.orders unangetastet.
const EBAY_API_ORDERS_ALL_KEY = 'sendpilot.ebay.ordersAll';
const EBAY_API_ORDERS_ALL_LIMIT = 200;

const EBAY_API = {
    config: 'sendpilot.ebay.api',
    tokens: 'sendpilot.ebay.tokens',
    orders: 'sendpilot.ebay.orders'
};
const EBAY_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment';
const EBAY_READONLY_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly';
const EBAY_REPORTED_KEY = 'sendpilot.ebay.reported';
const EBAY_REPORTED_TTL = 30 * 86400000;
const EBAY_REPORTED_LIMIT = 500;
// Lokal als "verschickt" markierte Sendungsnummern (kein eBay-Report). Sie
// werden nicht mehr abgerufen, heruntergeladen oder zum Tracking-Matching
// vorgeschlagen. Bewusst ohne TTL: die Markierung gilt, bis sie aufgehoben wird.
const EBAY_SHIPPED_KEY = 'sendpilot.ebay.shipped';
const EBAY_SHIPPED_LIMIT = 1000;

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

/** Normalisiert eine eBay-Bestellung auf das SendPilot-Format. */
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

/** Gültiges Access-Token holen, bei Ablauf mit dem Refresh-Token erneuern. */
async function ebayAccessToken() {
    const store = await chrome.storage.local.get([EBAY_API.config, EBAY_API.tokens]);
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
    // Bestehende Verbindungen ohne Schreib-Scope dürfen nicht in invalid_scope laufen:
    // für sie weiterhin mit readonly erneuern und den bisherigen Scope behalten.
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
    await chrome.storage.local.set({ [EBAY_API.tokens]: fresh });
    return { config, accessToken: fresh.accessToken };
}

/** Liest die aktuellen eBay-Tokens (ohne sie zu erneuern). */
async function getEbayTokens() {
    const result = await chrome.storage.local.get(EBAY_API.tokens);
    return result[EBAY_API.tokens] || {};
}

/** Statusinfo für Scope/Re-Auth, ohne Secrets. */
function ebayScopeInfo(tokens) {
    const write = hasWriteScope(tokens);
    return {
        hasWriteScope: write,
        scope: (tokens && tokens.scope) || '',
        needsReauth: Boolean(tokens && tokens.refreshToken && !write)
    };
}

/** Holt Bestellungen der letzten N Tage (eBay-Limit: 90) und legt sie ab. */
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

    // Bei "alle Bestellungen" NUR den Titel-Cache pflegen – der Offen-Cache
    // (EBAY_API.orders) gehört dem Popup und würde sonst mit erfüllten
    // Bestellungen überschrieben. (gemeldete Bestellungen sind nicht mehr
    // offen, ihre Titel aber weiterhin interessant)
    if (options.unfulfilledOnly === false) {
        const store = await chrome.storage.local.get([
            EBAY_API_ORDERS_ALL_KEY, EBAY_API.orders
        ]);
        const previousAll = Array.isArray(store[EBAY_API_ORDERS_ALL_KEY])
            ? store[EBAY_API_ORDERS_ALL_KEY] : [];
        const openOrders = Array.isArray(store[EBAY_API.orders]) ? store[EBAY_API.orders] : [];
        const merged = [...mapped];
        [...previousAll, ...openOrders].forEach((order) => {
            if (order && order.orderId && !merged.some((item) => item.orderId === order.orderId)) {
                merged.push(order);
            }
        });
        await chrome.storage.local.set({
            [EBAY_API_ORDERS_ALL_KEY]: merged.slice(0, EBAY_API_ORDERS_ALL_LIMIT)
        });
        return merged;
    }

    await chrome.storage.local.set({ [EBAY_API.orders]: mapped.slice(0, EBAY_LIMIT) });
    return mapped;
}

// --- Persistentes Protokoll gemeldeter Sendungen -----------------------

/**
 * Liest einen Meldezeitpunkt als Millisekunden. Ältere Builds und Tests haben
 * ISO-Strings oder Sekunden abgelegt – solche Einträge dürfen nicht als
 * "abgelaufen" gelten und stillschweigend gelöscht werden.
 */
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

/** Entfernt Einträge, die nachweislich älter als die TTL sind. */
function pruneReported(list, now = Date.now()) {
    if (!Array.isArray(list)) return [];
    return list.filter((entry) => {
        if (!entry) return false;
        const timestamp = reportedTimestamp(entry.reportedAt);
        // Unklarer Zeitstempel: behalten, ein gemeldeter Paketschein soll sein ✓ nicht verlieren.
        if (timestamp === null) return true;
        return now - timestamp < EBAY_REPORTED_TTL;
    });
}

/** Liest das Protokoll und entfernt dabei abgelaufene Einträge. */
async function getReported() {
    const result = await chrome.storage.local.get(EBAY_REPORTED_KEY);
    const list = Array.isArray(result[EBAY_REPORTED_KEY]) ? result[EBAY_REPORTED_KEY] : [];
    const pruned = pruneReported(list);
    if (pruned.length !== list.length) {
        await chrome.storage.local.set({ [EBAY_REPORTED_KEY]: pruned });
    }
    return pruned;
}

/** Hängt einen gemeldeten Versand an (prunt, begrenzt auf 500). */
async function addReported(entry) {
    const list = await getReported();
    const timestamp = reportedTimestamp(entry && entry.reportedAt);
    const normalized = {
        ...entry,
        reportedAt: timestamp === null ? Date.now() : timestamp
    };
    list.unshift(normalized);
    const trimmed = list.slice(0, EBAY_REPORTED_LIMIT);
    await chrome.storage.local.set({ [EBAY_REPORTED_KEY]: trimmed });
    return normalized;
}

/** Sucht einen bereits gemeldeten Eintrag anhand orderId oder trackingNumber. */
function findReported(list, orderId, trackingNumber) {
    return (Array.isArray(list) ? list : []).find((entry) => entry
        && ((orderId && entry.orderId === orderId)
            || (trackingNumber && entry.trackingNumber === trackingNumber)));
}

/** Vergleicht Sendungsnummern unabhängig von Leerzeichen/Schreibweise. */
function reportedTrackingKey(value) {
    return String(value == null ? '' : value).toUpperCase().replace(/[^0-9A-Z]/g, '');
}

/** Liest die lokal als "verschickt" markierten Sendungsnummern (normalisiert). */
async function getShipped() {
    const result = await chrome.storage.local.get(EBAY_SHIPPED_KEY);
    const list = Array.isArray(result[EBAY_SHIPPED_KEY]) ? result[EBAY_SHIPPED_KEY] : [];
    return [...new Set(list.map((nr) => reportedTrackingKey(nr)).filter(Boolean))];
}

/**
 * Aktualisiert die "verschickt"-Markierungen: `shipped === false` entfernt die
 * Nummern, sonst werden sie ergänzt. Persistiert die normalisierten Nummern.
 */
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
    await chrome.storage.local.set({ [EBAY_SHIPPED_KEY]: list });
    return list;
}

/**
 * Holt die bereits an eBay übermittelten Sendungsnummern zu Bestellungen
 * (GET shipping_fulfillment). Dient dem Abgleich in der Paketscheinliste:
 * Wurde eine Sendung außerhalb von SendPilot gemeldet (z. B. direkt auf
 * ebay.de), kennt das lokale Melde-Protokoll sie nicht – die Fulfillments
 * der Bestellung belegen sie aber. Fehler je Bestellung werden übersprungen.
 */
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

// --- Sendungsnummer an eBay melden -------------------------------------

/**
 * Meldet eine Sendungsnummer über die Sell Fulfillment API.
 * Validiert lokal, prüft auf Duplikate, lädt die Bestellung als Pre-flight
 * (Status/Storno + frische lineItems) und legt danach das shipping_fulfillment an.
 */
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

    const store = await chrome.storage.local.get([EBAY_API.config, EBAY_API.tokens]);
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

/**
 * Legt einen von der eBay-Seite erfassten Verkauf ab (dedupliziert über orderId).
 */
async function pushEbayOrder(order) {
    if (!order || (!order.buyer && !order.orderId)) return;
    const result = await chrome.storage.local.get(EBAY_KEY);
    const list = Array.isArray(result[EBAY_KEY]) ? result[EBAY_KEY] : [];
    const key = order.orderId || [order.buyer, order.zip].join('|');
    const filtered = list.filter((item) => (item.orderId || [item.buyer, item.zip].join('|')) !== key);
    filtered.unshift({ ...order, ts: Date.now() });
    await chrome.storage.local.set({ [EBAY_KEY]: filtered.slice(0, EBAY_LIMIT) });
}

/**
 * Verlängert Session- und Consent-Cookies für klick-n-schick.com auf 1 Jahr
 * (Extension-Äquivalent zu GM_cookie im Userscript).
 */
async function persistKnsCookies() {
    if (!chrome.cookies) return { extended: 0 };
    const cookies = await chrome.cookies.getAll({ domain: 'klick-n-schick.com' });
    const oneYearLater = Math.floor(Date.now() / 1000) + 365 * 24 * 3600;
    let extended = 0;

    for (const cookie of cookies) {
        const lowerName = (cookie.name || '').toLowerCase();
        const isKnsSession = lowerName === 'asp.net_sessionid'
            || lowerName === '.aspxauth'
            || lowerName.startsWith('kns')
            || lowerName.startsWith('bps');
        const isConsent = lowerName.startsWith('bpscookies');
        const isSession = cookie.session || !cookie.expirationDate || cookie.expirationDate <= 0;
        if (!isConsent && !(isSession && isKnsSession)) continue;

        const cleanDomain = (cookie.domain || 'www.klick-n-schick.com').replace(/^\./, '');
        const url = `${cookie.secure ? 'https' : 'http'}://${cleanDomain}${cookie.path || '/'}`;
        const details = {
            url,
            name: cookie.name,
            value: cookie.value,
            path: cookie.path || '/',
            secure: Boolean(cookie.secure),
            httpOnly: Boolean(cookie.httpOnly),
            expirationDate: oneYearLater
        };
        if (!cookie.hostOnly && cookie.domain) {
            details.domain = cookie.domain;
        }
        if (cookie.sameSite && cookie.sameSite !== 'unspecified') {
            if (cookie.sameSite !== 'no_restriction' || details.secure) {
                details.sameSite = cookie.sameSite;
            }
        }
        if (cookie.storeId) {
            details.storeId = cookie.storeId;
        }
        try {
            await chrome.cookies.set(details);
            extended += 1;
        } catch (err) {
            console.warn(`[SendPilot] Cookie ${cookie.name} konnte nicht verlängert werden:`, err);
        }
    }
    return { extended };
}

// --- Aktionen ---

chrome.action.onClicked.addListener(async () => {
    const settings = await getSettings();
    if (!settings.clickOpensPaketda) return; // Popup übernimmt
    const history = await getHistory();
    const pkg = history[0]?.pkg || null;
    const url = pkg ? buildUrl('paketda', pkg, settings.country) : buildUrl('paketda', {}, settings.country);
    await chrome.tabs.create({ url });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message.type !== 'string') return;

    if (message.type === 'SENDPILOT_PACKAGE') {
        pushHistory({ pkg: message.package, provider: message.provider, country: message.country })
            .then(() => sendResponse({ ok: true }))
            .catch((error) => sendResponse({ ok: false, error: String(error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_EBAY_ORDER') {
        pushEbayOrder(message.order)
            .then(() => sendResponse({ ok: true }))
            .catch((error) => sendResponse({ ok: false, error: String(error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_EBAY_SYNC') {
        syncEbayOrders(message.options)
            .then((orders) => sendResponse({ ok: true, count: orders.length }))
            .catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_EBAY_GET_OPEN_ORDERS') {
        (async () => {
            const options = message.options || {};
            try {
                const orders = await syncEbayOrders({
                    unfulfilledOnly: true,
                    days: options.days || 30,
                    limit: options.limit || 50
                });
                const reported = await getReported();
                const scopeInfo = ebayScopeInfo(await getEbayTokens());
                sendResponse({ ok: true, orders, reported, scopeInfo });
            } catch (error) {
                const store = await chrome.storage.local.get([EBAY_API.config, EBAY_API.tokens]);
                const config = store[EBAY_API.config];
                const tokens = store[EBAY_API.tokens] || {};
                const missingConfig = !config || !config.clientId || !config.clientSecret || !config.ruName;
                sendResponse({
                    ok: false,
                    error: String(error.message || error),
                    notConfigured: missingConfig || !tokens.refreshToken,
                    needsReauth: Boolean(tokens.refreshToken && !hasWriteScope(tokens))
                });
            }
        })();
        return true;
    }

    if (message.type === 'SENDPILOT_EBAY_GET_REPORTED') {
        (async () => {
            const reported = await getReported();
            sendResponse({ ok: true, reported, scopeInfo: ebayScopeInfo(await getEbayTokens()) });
        })().catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    // Gecachte eBay-Verkäufe (API-Sync + von der eBay-Seite erfasst) für die Paketscheinliste.
    // Kein API-Call – die Artikel sollen auch ohne Verbindung sichtbar bleiben.
    if (message.type === 'SENDPILOT_EBAY_GET_CACHED_ORDERS') {
        (async () => {
            const store = await chrome.storage.local.get([
                EBAY_API.orders, EBAY_API_ORDERS_ALL_KEY, EBAY_KEY
            ]);
            const apiOrders = Array.isArray(store[EBAY_API.orders]) ? store[EBAY_API.orders] : [];
            const allOrders = Array.isArray(store[EBAY_API_ORDERS_ALL_KEY])
                ? store[EBAY_API_ORDERS_ALL_KEY] : [];
            const imported = Array.isArray(store[EBAY_KEY]) ? store[EBAY_KEY] : [];
            const seen = new Set();
            const orders = [...apiOrders, ...allOrders, ...imported].filter((order) => {
                if (!order || (!order.item && !order.buyer)) return false;
                const key = order.orderId || [order.buyer, order.zip].join('|');
                if (seen.has(key)) return false;
                seen.add(key);
                return true;
            });
            sendResponse({ ok: true, orders });
        })().catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    // Bereits gemeldete Sendungsnummern zu Bestellungen (Abgleich "offen"-Zeilen).
    if (message.type === 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS') {
        getOrderFulfillments(message.orderIds)
            .then((fulfillments) => sendResponse({ ok: true, fulfillments }))
            .catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    // Extern erkannte Meldung (z. B. per eBay-API-Abgleich) ins Protokoll übernehmen.
    if (message.type === 'SENDPILOT_EBAY_ADD_REPORTED') {
        (async () => {
            const entry = message.entry || {};
            const key = reportedTrackingKey(entry.trackingNumber);
            if (!key) {
                sendResponse({ ok: false, error: 'trackingNumber fehlt.' });
                return;
            }
            const existing = await getReported();
            const duplicate = existing.some((item) => reportedTrackingKey(item.trackingNumber) === key);
            if (!duplicate) await addReported(entry);
            sendResponse({ ok: true, added: !duplicate });
        })().catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    // Lokal als "verschickt" markierte Sendungsnummern lesen/schreiben.
    if (message.type === 'SENDPILOT_EBAY_GET_SHIPPED') {
        getShipped()
            .then((shipped) => sendResponse({ ok: true, shipped }))
            .catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_EBAY_SET_SHIPPED') {
        setShipped(message.trackings, message.shipped)
            .then((shipped) => sendResponse({ ok: true, shipped }))
            .catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_EBAY_CREATE_FULFILLMENT') {
        createShippingFulfillment(message.params || message)
            .then((res) => sendResponse(res))
            .catch((error) => sendResponse({ ok: false, error: String(error.message || error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_OPEN_OPTIONS') {
        chrome.runtime.openOptionsPage()
            .then(() => sendResponse({ ok: true }))
            .catch((error) => sendResponse({ ok: false, error: String(error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_OPEN') {
        chrome.tabs.create({ url: message.url }).then((tab) => sendResponse({ ok: true, tabId: tab.id }));
        return true;
    }

    if (message.type === 'SENDPILOT_PERSIST_COOKIES') {
        persistKnsCookies()
            .then((res) => sendResponse({ ok: true, ...res }))
            .catch((error) => sendResponse({ ok: false, error: String(error) }));
        return true;
    }

    if (message.type === 'SENDPILOT_INFO') {
        sendResponse({
            ok: true,
            couriers: COURIERS,
            version: chrome.runtime.getManifest().version
        });
        return true;
    }

    return undefined;
});

chrome.runtime.onInstalled.addListener(async (details) => {
    if (details.reason !== 'install') return;
    const settings = await chrome.storage.sync.get('sendpilot.settings');
    if (!settings['sendpilot.settings']) {
        await chrome.storage.sync.set({
            'sendpilot.settings': { quickProvider: 'paketda', clickOpensPaketda: false, country: 'DE', divisor: 5000 }
        });
    }
});

// Merkt sich Klick-n-Schick-Unterseiten (z. B. /portal/ebayimport), falls der Server
// ohne gültige Session per HTTP 302 auf /portal umleitet.
function rememberPendingKnsDestination(url) {
    if (!url || typeof url !== 'string') return;
    if (!/^https:\/\/(www\.)?klick-n-schick\.com\/portal\/.+/i.test(url)) return;
    if (/\/portal\/(default\.aspx|login(\.aspx)?)?([?#].*)?$/i.test(url)) return;
    chrome.storage.local.set({
        kns_pending_destination: { url, ts: Date.now() }
    }).catch(() => {});
}

chrome.tabs?.onCreated?.addListener((tab) => {
    rememberPendingKnsDestination(tab?.pendingUrl || tab?.url);
});

chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
    rememberPendingKnsDestination(changeInfo?.url || tab?.pendingUrl);
});
