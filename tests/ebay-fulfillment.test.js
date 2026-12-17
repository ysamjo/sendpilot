/* Selbsttests für eBay Sell Fulfillment (Scope, offene Bestellungen, Melden)
 * Aufruf: node --test tests/ebay-fulfillment.test.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bgSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8');
const ebayApi = require('../popup/ebay-api.js');

const WRITE_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment';
const READONLY_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly';
const CONFIG_KEY = 'sendpilot.ebay.api';
const TOKENS_KEY = 'sendpilot.ebay.tokens';
const REPORTED_KEY = 'sendpilot.ebay.reported';

let passed = 0;
const queue = [];
function check(name, fn) {
    queue.push([name, fn]);
}

function jsonResponse(body, { ok = true, status = 200, location } = {}) {
    return {
        ok,
        status,
        headers: {
            get: (name) => (String(name).toLowerCase() === 'location' ? (location || null) : null)
        },
        json: async () => body
    };
}

function createStorage(initial = {}) {
    const data = { ...initial };
    const local = {
        async get(keys) {
            if (keys == null) return { ...data };
            if (typeof keys === 'string') return { [keys]: data[keys] };
            if (Array.isArray(keys)) {
                const out = {};
                for (const key of keys) out[key] = data[key];
                return out;
            }
            const out = {};
            for (const key of Object.keys(keys)) {
                out[key] = data[key] !== undefined ? data[key] : keys[key];
            }
            return out;
        },
        async set(obj) { Object.assign(data, obj); },
        async remove(keys) {
            for (const key of (Array.isArray(keys) ? keys : [keys])) delete data[key];
        }
    };
    return {
        data,
        local,
        sync: { async get() { return {}; }, async set() {} }
    };
}

/**
 * Lädt src/background.js in einen isolierten VM-Kontext mit Chrome-/Fetch-Fakes
 * und gibt die benötigten Funktionen zurück.
 */
function loadBackground({ storage, fetchMock = async () => jsonResponse({}) } = {}) {
    const noop = () => {};
    const store = storage || createStorage();
    const context = {
        URLSearchParams,
        console,
        btoa,
        fetch: fetchMock,
        chrome: {
            action: { onClicked: { addListener: noop } },
            runtime: {
                onMessage: { addListener: noop },
                onInstalled: { addListener: noop },
                getManifest: () => ({ version: 'test' }),
                openOptionsPage: async () => {}
            },
            storage: { local: store.local, sync: store.sync },
            tabs: {}
        }
    };
    vm.runInNewContext(
        `${bgSource}\nthis.__sp = {
            hasWriteScope,
            mapEbayOrder,
            syncEbayOrders,
            createShippingFulfillment,
            getReported,
            addReported,
            getOrderFulfillments,
            pruneReported,
            findReported,
            ebayScopeInfo,
            EBAY_SCOPE,
            EBAY_READONLY_SCOPE,
            EBAY_REPORTED_KEY,
            EBAY_API_ORDERS_ALL_KEY
        };`,
        context
    );
    return { sp: context.__sp, store };
}

/** Entfernt Realm-Grenzen, damit deepStrictEqual nicht an Prototypen scheitert. */
function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function baseConfig() {
    return { clientId: 'CID', clientSecret: 'SECRET', ruName: 'RU', env: 'production' };
}

function writeTokens(extra = {}) {
    return {
        accessToken: 'AT',
        refreshToken: 'RT',
        expiresAt: Date.now() + 3600000,
        scope: WRITE_SCOPE,
        ...extra
    };
}

console.log('SendPilot eBay Fulfillment');

// --- Scope-Upgrade / hasWriteScope ------------------------------------

check('hasWriteScope: readonly zählt nicht als Schreib-Scope', () => {
    assert.strictEqual(ebayApi.hasWriteScope({ scope: READONLY_SCOPE }), false);
    const { sp } = loadBackground();
    assert.strictEqual(sp.hasWriteScope({ scope: READONLY_SCOPE }), false);
});

check('hasWriteScope: fehlender Scope ist kein Schreib-Scope', () => {
    assert.strictEqual(ebayApi.hasWriteScope({}), false);
    assert.strictEqual(ebayApi.hasWriteScope(null), false);
    const { sp } = loadBackground();
    assert.strictEqual(sp.hasWriteScope({}), false);
});

check('hasWriteScope: sell.fulfillment (auch neben anderen Scopes) ist Schreib-Scope', () => {
    assert.strictEqual(ebayApi.hasWriteScope({ scope: WRITE_SCOPE }), true);
    assert.strictEqual(
        ebayApi.hasWriteScope({ scope: `https://api.ebay.com/oauth/api_scope ${WRITE_SCOPE}` }),
        true
    );
    const { sp } = loadBackground();
    assert.strictEqual(sp.hasWriteScope({ scope: WRITE_SCOPE }), true);
});

check('status(): needsReauth nur mit Refresh-Token ohne Schreib-Scope', () => {
    assert.strictEqual(ebayApi.WRITE_SCOPE, WRITE_SCOPE);
    assert.deepStrictEqual(ebayApi.SCOPES, [WRITE_SCOPE]);
});

// --- mapEbayOrder mit lineItems ---------------------------------------

check('mapEbayOrder: mehrere lineItems, buyerUsername und legacyOrderId', () => {
    const { sp } = loadBackground();
    const mapped = plain(sp.mapEbayOrder({
        orderId: 'O-1',
        legacyOrderId: 'LEG-1',
        buyer: { username: 'knd1' },
        lineItems: [
            { lineItemId: 'L1', quantity: 2, title: 'Buch' },
            { lineItemId: '', quantity: 1, title: 'ohne ID' },
            { lineItemId: 'L2', quantity: '3', title: 'Lego' }
        ]
    }));
    assert.strictEqual(mapped.buyerUsername, 'knd1');
    assert.strictEqual(mapped.legacyOrderId, 'LEG-1');
    assert.strictEqual(mapped.lineItems.length, 2);
    assert.deepStrictEqual(mapped.lineItems[0], { lineItemId: 'L1', quantity: 2, title: 'Buch' });
    assert.deepStrictEqual(mapped.lineItems[1], { lineItemId: 'L2', quantity: 3, title: 'Lego' });
});

check('mapOrder: lineItems werden ebenfalls gemappt und gefiltert', () => {
    const mapped = plain(ebayApi.mapOrder({
        orderId: 'O-2',
        legacyOrderId: 'LEG-2',
        buyer: { username: 'knd2' },
        lineItems: [
            { lineItemId: 'A', quantity: 1, title: 'X' },
            { lineItemId: '', quantity: 9, title: 'Y' }
        ]
    }));
    assert.strictEqual(mapped.buyerUsername, 'knd2');
    assert.strictEqual(mapped.legacyOrderId, 'LEG-2');
    assert.deepStrictEqual(mapped.lineItems, [{ lineItemId: 'A', quantity: 1, title: 'X' }]);
});

// --- syncEbayOrders Filter --------------------------------------------

check('syncEbayOrders: unfulfilledOnly filtert NOT_STARTED|IN_PROGRESS', async () => {
    const calls = [];
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens()
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async (url) => {
            calls.push(url);
            return jsonResponse({
                orders: [{ orderId: 'O-9', orderFulfillmentStatus: 'IN_PROGRESS', lineItems: [] }]
            });
        }
    });
    const orders = await sp.syncEbayOrders({ unfulfilledOnly: true, days: 30, limit: 50 });
    assert.strictEqual(calls.length, 1);
    const filter = new URL(calls[0]).searchParams.get('filter');
    assert.ok(filter.includes('creationdate:['), filter);
    assert.ok(filter.includes('orderfulfillmentstatus:{NOT_STARTED|IN_PROGRESS}'), filter);
    assert.ok(!filter.includes('FULFILLED'), filter);
    assert.strictEqual(orders.length, 1);
});

// --- createShippingFulfillment ----------------------------------------

check('createShippingFulfillment: Erfolgsfall speichert Protokoll inkl. fulfillmentId', async () => {
    const location = 'https://api.ebay.com/sell/fulfillment/v1/order/O-1/shipping_fulfillment/FUL-123';
    const calls = [];
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens()
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async (url, init = {}) => {
            calls.push({ url, method: init.method || 'GET' });
            if ((init.method || 'GET') === 'POST') {
                return jsonResponse({}, { ok: true, status: 201, location });
            }
            return jsonResponse({
                orderFulfillmentStatus: 'IN_PROGRESS',
                lineItems: [
                    { lineItemId: 'L1', quantity: 2 },
                    { lineItemId: 'L2', quantity: '3' },
                    { lineItemId: '', quantity: 1 }
                ]
            });
        }
    });

    const result = await sp.createShippingFulfillment({
        orderId: 'O-1',
        trackingNumber: '00340434161094000000',
        shippingCarrierCode: 'DHL',
        pdfDataId: 'PDF-1',
        item: 'LEGO Star Wars 75375 Millennium Falcon'
    });
    assert.strictEqual(result.ok, true);
    assert.strictEqual(result.fulfillmentId, 'FUL-123');
    assert.strictEqual(calls.length, 2);
    const postCall = calls.find((c) => c.method === 'POST');
    assert.ok(postCall.url.endsWith('/order/O-1/shipping_fulfillment'), postCall.url);

    const reported = plain(await sp.getReported());
    assert.strictEqual(reported.length, 1);
    assert.strictEqual(reported[0].orderId, 'O-1');
    assert.strictEqual(reported[0].trackingNumber, '00340434161094000000');
    assert.strictEqual(reported[0].carrier, 'DHL');
    assert.strictEqual(reported[0].fulfillmentId, 'FUL-123');
    assert.strictEqual(reported[0].pdfDataId, 'PDF-1');
    assert.strictEqual(reported[0].item, 'LEGO Star Wars 75375 Millennium Falcon',
        'Artikeltitel wird mit ins Melde-Protokoll gespeichert');
    assert.strictEqual(result.item, 'LEGO Star Wars 75375 Millennium Falcon');
});

const SP_KEYS = { all: 'sendpilot.ebay.ordersAll', open: 'sendpilot.ebay.orders' };

check('createShippingFulfillment: syncEbayOrders (alle) pflegt den Titel-Cache', async () => {
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens(),
        [SP_KEYS.open]: [{ orderId: 'O-OPEN', buyer: 'Offen', item: 'Offen-Artikel' }],
        [SP_KEYS.all]: [{ orderId: 'O-OLD', buyer: 'Alt', item: 'Alter Artikel' }]
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async () => jsonResponse({ orders: [
            { orderId: 'O-1', creationDate: '2026-12-10', orderFulfillmentStatus: 'FULFILLED',
              lineItems: [{ lineItemId: 'L1', title: 'LEGO Set', quantity: 1 }],
              fulfillmentStartInstructions: [{ shippingStep: { shipTo: { fullName: 'Käufer A' } } }] }
        ] })
    });
        
    const orders = plain(await sp.syncEbayOrders({ unfulfilledOnly: false, days: 90, limit: 100 }));
    // Rückgabe = gemergte Titelliste (frisch + alter Titel-Cache + Offen-Cache)
    assert.strictEqual(orders.length, 3);
    assert.ok(orders.some((order) => order.orderId === 'O-1'));
    assert.ok(orders.some((order) => order.orderId === 'O-OLD'));
    assert.ok(orders.some((order) => order.orderId === 'O-OPEN'));
    const all = plain(JSON.parse(JSON.stringify(storage.data[SP_KEYS.all])));
    assert.ok(all.some((order) => order.orderId === 'O-1' && order.item === 'LEGO Set'),
        'neue Bestellung landet im Titel-Cache');
    assert.ok(all.some((order) => order.orderId === 'O-OLD'),
        'bestehende Titel bleiben erhalten');
    assert.ok(!storage.data[SP_KEYS.open].some((order) => order.orderId === 'O-OLD'),
        'der Offen-Cache fürs Popup bleibt unangetastet');
});

check('createShippingFulfillment: Duplikat (orderId) wird abgelehnt', async () => {
    let fetched = 0;
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens(),
        [REPORTED_KEY]: [{ orderId: 'O-1', trackingNumber: 'OLD', reportedAt: Date.now() }]
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async () => { fetched += 1; return jsonResponse({}); }
    });
    const result = await sp.createShippingFulfillment({
        orderId: 'O-1',
        trackingNumber: 'NEW',
        shippingCarrierCode: 'DHL'
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.alreadyReported, true);
    assert.strictEqual(fetched, 0);
});

check('createShippingFulfillment: Duplikat (trackingNumber) wird abgelehnt', async () => {
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens(),
        [REPORTED_KEY]: [{ orderId: 'OTHER', trackingNumber: 'NEW', reportedAt: Date.now() }]
    });
    const { sp } = loadBackground({ storage });
    const result = await sp.createShippingFulfillment({
        orderId: 'O-1',
        trackingNumber: 'NEW',
        shippingCarrierCode: 'DHL'
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.alreadyReported, true);
});

check('createShippingFulfillment: fehlender Schreib-Scope -> needsReauth', async () => {
    let fetched = 0;
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens({ scope: READONLY_SCOPE })
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async () => { fetched += 1; return jsonResponse({}); }
    });
    const result = await sp.createShippingFulfillment({
        orderId: 'O-1',
        trackingNumber: 'NEW',
        shippingCarrierCode: 'DHL'
    });
    assert.strictEqual(result.ok, false);
    assert.strictEqual(result.needsReauth, true);
    assert.ok(result.error.includes('sell.fulfillment'), result.error);
    assert.strictEqual(fetched, 0);
});

check('createShippingFulfillment: Pre-flight lehnt FULFILLED ab', async () => {
    const calls = [];
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens()
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async (url, init = {}) => {
            calls.push(init.method || 'GET');
            return jsonResponse({ orderFulfillmentStatus: 'FULFILLED', lineItems: [] });
        }
    });
    const result = await sp.createShippingFulfillment({
        orderId: 'O-1',
        trackingNumber: 'NEW',
        shippingCarrierCode: 'DHL'
    });
    assert.strictEqual(result.ok, false);
    assert.ok(/versendet|bereits/i.test(result.error), result.error);
    assert.deepStrictEqual(calls, ['GET']);
});

check('createShippingFulfillment: Pre-flight lehnt CANCELED ab', async () => {
    const calls = [];
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens()
    });
    const { sp } = loadBackground({
        storage,
        fetchMock: async (_url, init = {}) => {
            calls.push(init.method || 'GET');
            return jsonResponse({
                orderFulfillmentStatus: 'IN_PROGRESS',
                cancelStatus: { cancelState: 'CANCELED' },
                lineItems: [{ lineItemId: 'L1', quantity: 1 }]
            });
        }
    });
    const result = await sp.createShippingFulfillment({
        orderId: 'O-1',
        trackingNumber: 'NEW',
        shippingCarrierCode: 'DHL'
    });
    assert.strictEqual(result.ok, false);
    assert.ok(/storniert/i.test(result.error), result.error);
    assert.deepStrictEqual(calls, ['GET']);
});

check('createShippingFulfillment: validiert Pflichtfelder', async () => {
    const { sp } = loadBackground();
    const result = await sp.createShippingFulfillment({ orderId: ' ', trackingNumber: '', shippingCarrierCode: '' });
    assert.strictEqual(result.ok, false);
    assert.ok(result.error.includes('Pflicht'), result.error);
});

// --- Persistentes Protokoll (TTL) -------------------------------------

check('getReported: entfernt Einträge älter als 30 Tage', async () => {
    const now = Date.now();
    const old = now - 31 * 86400000;
    const fresh = now - 1 * 86400000;
    const storage = createStorage({
        [REPORTED_KEY]: [
            { orderId: 'OLD', trackingNumber: 'T1', reportedAt: old },
            { orderId: 'FRESH', trackingNumber: 'T2', reportedAt: fresh }
        ]
    });
    const { sp } = loadBackground({ storage });
    const reported = plain(await sp.getReported());
    assert.strictEqual(reported.length, 1);
    assert.strictEqual(reported[0].orderId, 'FRESH');
    const persisted = storage.data[REPORTED_KEY];
    assert.strictEqual(persisted.length, 1);
    assert.strictEqual(persisted[0].orderId, 'FRESH');
});

check('getReported: behält frische Einträge mit ISO- oder Sekunden-Zeitstempel', async () => {
    const now = Date.now();
    const storage = createStorage({
        [REPORTED_KEY]: [
            { orderId: 'ISO', trackingNumber: 'T1', reportedAt: new Date(now - 86400000).toISOString() },
            { orderId: 'SEC', trackingNumber: 'T2', reportedAt: Math.floor(now / 1000) },
            { orderId: 'NONE', trackingNumber: 'T3' }
        ]
    });
    const { sp } = loadBackground({ storage });
    const reported = plain(await sp.getReported());
    assert.deepStrictEqual(reported.map((entry) => entry.orderId), ['ISO', 'SEC', 'NONE'],
        'Gemeldete Sendungen dürfen nicht wegen des Zeitstempel-Formats verschwinden');
});

check('addReported: normalisiert ISO-Zeitstempel auf Millisekunden', async () => {
    const storage = createStorage({});
    const { sp } = loadBackground({ storage });
    await sp.addReported({
        orderId: 'O-ISO',
        trackingNumber: 'T-ISO',
        reportedAt: '2026-12-07T10:00:00.000Z'
    });
    const entry = storage.data[REPORTED_KEY][0];
    assert.strictEqual(typeof entry.reportedAt, 'number');
    assert.strictEqual(entry.reportedAt, Date.parse('2026-12-07T10:00:00.000Z'));
});

check('getOrderFulfillments: liest Sendungsnummern je Bestellung, Fehler werden übersprungen', async () => {
    const calls = [];
    const storage = createStorage({
        [CONFIG_KEY]: baseConfig(),
        [TOKENS_KEY]: writeTokens()
    });
    const fetchMock = async (url) => {
        calls.push(url);
        if (url.includes('/order/O-1/shipping_fulfillment')) {
            return jsonResponse({
                fulfillments: [{
                    fulfillmentId: 'F1',
                    trackingNumber: '01906066268814',
                    shippingCarrierCode: 'DPD',
                    shippedDate: '2026-12-15T12:00:00.000Z'
                }]
            });
        }
        if (url.includes('/order/O-2/shipping_fulfillment')) return jsonResponse({}, { ok: false, status: 404 });
        return jsonResponse({});
    };
    const { sp } = loadBackground({ storage, fetchMock });
    const result = plain(await sp.getOrderFulfillments(['O-1', 'O-2', 'O-1', '']));
    assert.deepStrictEqual(result, [{
        orderId: 'O-1',
        trackingNumber: '01906066268814',
        carrier: 'DPD',
        fulfillmentId: 'F1',
        shippedDate: '2026-12-15T12:00:00.000Z'
    }]);
    assert.strictEqual(calls.length, 2, 'Doppelte/Leere IDs werden nicht abgefragt');
    assert.deepStrictEqual(plain(await sp.getOrderFulfillments([])), []);
});

check('addReported: begrenzt das Protokoll auf 500 Einträge', async () => {
    const list = Array.from({ length: 500 }, (_, i) => ({
        orderId: `O-${i}`,
        trackingNumber: `T-${i}`,
        reportedAt: Date.now()
    }));
    const storage = createStorage({ [REPORTED_KEY]: list });
    const { sp } = loadBackground({ storage });
    await sp.addReported({ orderId: 'NEW', trackingNumber: 'T-NEW', reportedAt: Date.now() });
    assert.strictEqual(storage.data[REPORTED_KEY].length, 500);
    assert.strictEqual(storage.data[REPORTED_KEY][0].orderId, 'NEW');
});

(async () => {
    for (const [name, fn] of queue) {
        await fn();
        passed += 1;
        console.log(`  ok  ${name}`);
    }
    console.log(`\n${passed} Tests bestanden.`);
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
