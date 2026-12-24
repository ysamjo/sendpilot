/* Selbsttests für android/app/src/main/assets/bridge.js
 * Aufruf: node tests/android-bridge.test.js
 *
 * Lädt die Bridge in einen VM-Kontext mit Fake-NativeBridge (Speicher + HTTP)
 * und prüft chrome.storage, Nachrichten, eBay-Reporting und OAuth-Tausch.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bridgeSource = fs.readFileSync(
    path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'bridge.js'),
    'utf8'
);

const WRITE_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment';
const READONLY_SCOPE = 'https://api.ebay.com/oauth/api_scope/sell.fulfillment.readonly';
const CONFIG_KEY = 'sendpilot.ebay.api';
const TOKENS_KEY = 'sendpilot.ebay.tokens';
const REPORTED_KEY = 'sendpilot.ebay.reported';

const tests = [];
function check(name, fn) {
    tests.push([name, fn]);
}

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function jsonRes(body, { ok = true, status = 200, location = '' } = {}) {
    return {
        ok,
        status,
        headers: location ? { Location: location } : {},
        body: JSON.stringify(body)
    };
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

function loadBridge({ storage = {}, http = () => jsonRes({}) } = {}) {
    const statusCalls = [];
    const authCalls = [];
    const savedPdfs = [];
    const native = {
        storageGet: (key) => (Object.prototype.hasOwnProperty.call(storage, key) ? JSON.stringify(storage[key]) : ''),
        storageSet: (key, json) => { storage[key] = JSON.parse(json); },
        storageRemove: (key) => { delete storage[key]; },
        http: (method, url, headersJson, body) => JSON.stringify(http({
            method,
            url,
            headers: JSON.parse(headersJson || '{}'),
            body
        })),
        savePdf: (name, base64, openAfter) => {
            savedPdfs.push({ name, base64, openAfter });
            return '{"ok":true}';
        },
        openUrl: () => {},
        beginAuth: (url) => { authCalls.push(url); },
        openEbaySettings: () => {},
        onEbayStatus: (json) => { statusCalls.push(JSON.parse(json)); },
        toast: () => {}
    };
    const context = {
        console,
        URLSearchParams,
        btoa,
        setTimeout,
        clearTimeout,
        window: { SendPilotNative: native }
    };
    context.globalThis = context;
    vm.runInNewContext(bridgeSource, context);
    context.fetch = context.window.fetch;
    return {
        window: context.window,
        chrome: context.window.chrome,
        storage,
        statusCalls,
        authCalls,
        savedPdfs
    };
}

function sendMessage(chrome, message) {
    return new Promise((resolve) => {
        chrome.runtime.sendMessage(message, (response) => resolve(plain(response)));
    });
}

// --- Speicher ----------------------------------------------------------

check('chrome.storage.local speichert und liest JSON', async () => {
    const { chrome, storage } = loadBridge();
    await chrome.storage.local.set({ 'sendpilot.test': { a: 1, b: ['x'] } });
    assert.deepStrictEqual(plain(storage['sendpilot.test']), { a: 1, b: ['x'] });
    const result = await chrome.storage.local.get('sendpilot.test');
    assert.deepStrictEqual(plain(result), { 'sendpilot.test': { a: 1, b: ['x'] } });
    await chrome.storage.local.remove('sendpilot.test');
    assert.strictEqual(Object.prototype.hasOwnProperty.call(storage, 'sendpilot.test'), false);
});

check('chrome.storage.local.get unterstützt Callback und Arrays', async () => {
    const { chrome } = loadBridge({ storage: { a: 1, b: 2 } });
    const result = await new Promise((resolve) => {
        chrome.storage.local.get(['a', 'b', 'c'], resolve);
    });
    assert.deepStrictEqual(plain(result), { a: 1, b: 2 });
});

// --- Nachrichten -------------------------------------------------------

check('SENDPILOT_PACKAGE legt den Verlauf an', async () => {
    const { chrome, storage } = loadBridge();
    const response = await sendMessage(chrome, {
        type: 'SENDPILOT_PACKAGE',
        package: { laenge: 40, breite: 30, hoehe: 10, gewicht: 2 }
    });
    assert.deepStrictEqual(response, { ok: true });
    assert.strictEqual(storage['sendpilot.history'][0].pkg.laenge, 40);
});

check('ADD_REPORTED und GET_REPORTED sind idempotent', async () => {
    const { chrome, storage } = loadBridge();
    const first = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_ADD_REPORTED',
        entry: { orderId: 'O-1', trackingNumber: '123 456', reportedAt: Date.now() }
    });
    assert.deepStrictEqual(first, { ok: true, added: true });
    const second = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_ADD_REPORTED',
        entry: { orderId: 'O-1', trackingNumber: '123456', reportedAt: Date.now() }
    });
    assert.deepStrictEqual(second, { ok: true, added: false });
    const reported = await sendMessage(chrome, { type: 'SENDPILOT_EBAY_GET_REPORTED' });
    assert.strictEqual(reported.ok, true);
    assert.strictEqual(reported.reported.length, 1);
    assert.strictEqual(storage[REPORTED_KEY].length, 1);
});

check('SET_SHIPPED normalisiert Sendungsnummern, GET_SHIPPED liefert sie', async () => {
    const { chrome } = loadBridge();
    const set = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_SET_SHIPPED',
        trackings: ['0034-0434 1610', '1z999']
    });
    assert.deepStrictEqual(set, { ok: true, shipped: ['003404341610', '1Z999'] });
    const got = await sendMessage(chrome, { type: 'SENDPILOT_EBAY_GET_SHIPPED' });
    assert.deepStrictEqual(got.shipped, ['003404341610', '1Z999']);
    const removed = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_SET_SHIPPED',
        trackings: ['003404341610'],
        shipped: false
    });
    assert.deepStrictEqual(removed.shipped, ['1Z999']);
});

check('GET_OPEN_ORDERS ohne Konfiguration meldet notConfigured', async () => {
    const { chrome } = loadBridge();
    const response = await sendMessage(chrome, { type: 'SENDPILOT_EBAY_GET_OPEN_ORDERS' });
    assert.strictEqual(response.ok, false);
    assert.strictEqual(response.notConfigured, true);
});

check('CREATE_FULFILLMENT ohne Konfiguration meldet notConfigured', async () => {
    const { chrome } = loadBridge();
    const response = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_CREATE_FULFILLMENT',
        orderId: 'O-1',
        trackingNumber: '123',
        shippingCarrierCode: 'DPD'
    });
    assert.strictEqual(response.ok, false);
    assert.strictEqual(response.notConfigured, true);
});

check('GET_OPEN_ORDERS nutzt die native HTTP-Brücke und mappt die Adresse', async () => {
    const calls = [];
    const { chrome } = loadBridge({
        storage: { [CONFIG_KEY]: baseConfig(), [TOKENS_KEY]: writeTokens() },
        http: (req) => {
            calls.push(req);
            return jsonRes({
                orders: [{
                    orderId: 'O-9',
                    orderFulfillmentStatus: 'IN_PROGRESS',
                    buyer: { username: 'knd1' },
                    creationDate: '2026-12-20T10:00:00.000Z',
                    lineItems: [{ lineItemId: 'L1', quantity: 1, title: 'LEGO 75375' }],
                    fulfillmentStartInstructions: [{
                        shippingStep: {
                            shipTo: {
                                fullName: 'Lisa Beispiel',
                                contactAddress: {
                                    addressLine1: 'Musterstr. 1',
                                    postalCode: '12345',
                                    city: 'Musterstadt',
                                    countryCode: 'DE'
                                }
                            }
                        }
                    }]
                }]
            });
        }
    });

    const response = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_GET_OPEN_ORDERS',
        options: { days: 30, limit: 50 }
    });
    assert.strictEqual(response.ok, true);
    assert.strictEqual(response.orders.length, 1);
    assert.strictEqual(response.orders[0].buyer, 'Lisa Beispiel');
    assert.strictEqual(response.orders[0].street, 'Musterstr. 1');
    assert.strictEqual(response.orders[0].zip, '12345');
    assert.strictEqual(response.orders[0].item, 'LEGO 75375');
    assert.strictEqual(calls.length, 1);
    assert.ok(calls[0].url.startsWith('https://api.ebay.com/sell/fulfillment/v1/order?'));
    assert.ok(calls[0].url.includes('orderfulfillmentstatus'));
    assert.strictEqual(calls[0].headers.Authorization, 'Bearer AT');
});

check('Abgelaufenes Token wird über refresh_token erneuert und gespeichert', async () => {
    const calls = [];
    const { chrome, storage } = loadBridge({
        storage: {
            [CONFIG_KEY]: baseConfig(),
            [TOKENS_KEY]: writeTokens({ accessToken: 'OLD', expiresAt: Date.now() - 1000 })
        },
        http: (req) => {
            calls.push(req);
            if (req.url.includes('/identity/v1/oauth2/token')) {
                return jsonRes({ access_token: 'NEW', expires_in: 7200, refresh_token: 'RT2' });
            }
            return jsonRes({ orders: [] });
        }
    });
    const response = await sendMessage(chrome, { type: 'SENDPILOT_EBAY_SYNC', options: { days: 30 } });
    assert.strictEqual(response.ok, true);
    assert.strictEqual(storage[TOKENS_KEY].accessToken, 'NEW');
    assert.strictEqual(storage[TOKENS_KEY].refreshToken, 'RT2');
    assert.strictEqual(storage[TOKENS_KEY].scope, WRITE_SCOPE);
    assert.ok(calls[0].url.includes('/identity/v1/oauth2/token'));
    assert.strictEqual(calls[1].headers.Authorization, 'Bearer NEW');
});

check('CREATE_FULFILLMENT meldet Sendung und schreibt das Protokoll', async () => {
    const location = 'https://api.ebay.com/sell/fulfillment/v1/order/O-1/shipping_fulfillment/FUL-9';
    const calls = [];
    const { chrome, storage } = loadBridge({
        storage: { [CONFIG_KEY]: baseConfig(), [TOKENS_KEY]: writeTokens() },
        http: (req) => {
            calls.push(req);
            if (req.method === 'POST') {
                return jsonRes({}, { status: 201, location });
            }
            return jsonRes({
                orderFulfillmentStatus: 'IN_PROGRESS',
                lineItems: [{ lineItemId: 'L1', quantity: 1 }]
            });
        }
    });
    const response = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_CREATE_FULFILLMENT',
        orderId: 'O-1',
        trackingNumber: '00340434161094000001',
        shippingCarrierCode: 'DPD',
        pdfDataId: 'PDF-1',
        item: 'LEGO 75375'
    });
    assert.strictEqual(response.ok, true);
    assert.strictEqual(response.fulfillmentId, 'FUL-9');
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(calls[1].method, 'POST');
    const body = JSON.parse(calls[1].body);
    assert.strictEqual(body.trackingNumber, '00340434161094000001');
    assert.strictEqual(body.shippingCarrierCode, 'DPD');
    assert.deepStrictEqual(body.lineItems, [{ lineItemId: 'L1', quantity: 1 }]);
    assert.strictEqual(storage[REPORTED_KEY].length, 1);
    assert.strictEqual(storage[REPORTED_KEY][0].fulfillmentId, 'FUL-9');

    const again = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_CREATE_FULFILLMENT',
        orderId: 'O-1',
        trackingNumber: '00340434161094000001',
        shippingCarrierCode: 'DPD'
    });
    assert.strictEqual(again.ok, false);
    assert.strictEqual(again.alreadyReported, true);
});

check('GET_ORDER_FULFILLMENTS liest Sendungsnummern der Bestellung', async () => {
    const { chrome } = loadBridge({
        storage: { [CONFIG_KEY]: baseConfig(), [TOKENS_KEY]: writeTokens() },
        http: () => jsonRes({
            fulfillments: [{
                fulfillmentId: 'F-1',
                trackingNumber: 'TRK-1',
                shippingCarrierCode: 'DHL',
                shippedDate: '2026-12-20T10:00:00.000Z'
            }]
        })
    });
    const response = await sendMessage(chrome, {
        type: 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS',
        orderIds: ['O-1', 'O-1', ' ']
    });
    assert.strictEqual(response.ok, true);
    assert.strictEqual(response.fulfillments.length, 1);
    assert.strictEqual(response.fulfillments[0].carrier, 'DHL');
});

check('GET_CACHED_ORDERS führt Caches zusammen und dedupliziert', async () => {
    const order = { orderId: 'O-1', buyer: 'Lisa', item: 'LEGO' };
    const { chrome } = loadBridge({
        storage: {
            'sendpilot.ebay.orders': [order],
            'sendpilot.ebay.ordersAll': [{ ...order }, { orderId: 'O-2', buyer: 'Max', item: 'Set' }],
            'sendpilot.ebay': [{ orderId: 'O-3', buyer: 'Eva', item: 'X' }]
        }
    });
    const response = await sendMessage(chrome, { type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
    assert.strictEqual(response.ok, true);
    assert.deepStrictEqual(response.orders.map((o) => o.orderId).sort(), ['O-1', 'O-2', 'O-3']);
});

// --- OAuth -------------------------------------------------------------

check('connectEbay startet die Zustimmung mit RuName als redirect_uri', async () => {
    const { window, authCalls } = loadBridge({ storage: { [CONFIG_KEY]: baseConfig() } });
    await window.__spConnectEbay();
    assert.strictEqual(authCalls.length, 1);
    const url = new URL(authCalls[0]);
    assert.strictEqual(url.origin, 'https://auth.ebay.com');
    assert.strictEqual(url.searchParams.get('redirect_uri'), 'RU');
    assert.strictEqual(url.searchParams.get('client_id'), 'CID');
    assert.strictEqual(url.searchParams.get('scope'), WRITE_SCOPE);
});

check('__spHandleAuthCode tauscht den Code und meldet den Status', async () => {
    const { window, storage, statusCalls } = loadBridge({
        storage: { [CONFIG_KEY]: baseConfig() },
        http: (req) => {
            assert.ok(req.url.includes('/identity/v1/oauth2/token'));
            return jsonRes({ access_token: 'AT-NEW', refresh_token: 'RT-NEW', expires_in: 7200 });
        }
    });
    const result = await window.__spHandleAuthCode('CODE-123', '');
    assert.strictEqual(result.configured, true);
    assert.strictEqual(result.connected, true);
    assert.strictEqual(result.hasWriteScope, true);
    assert.strictEqual(storage[TOKENS_KEY].refreshToken, 'RT-NEW');
    assert.strictEqual(statusCalls.length, 1);
    assert.strictEqual(statusCalls[0].connected, true);
});

check('__spHandleAuthCode meldet Fehler aus dem Rücksprung', async () => {
    const { window, statusCalls } = loadBridge();
    const result = await window.__spHandleAuthCode('', 'Zugriff verweigert');
    assert.strictEqual(result.connected, false);
    assert.match(result.error, /Zugriff verweigert/);
    assert.strictEqual(statusCalls.length, 1);
});

check('__spDisconnectEbay löscht Tokens, behält aber die Konfiguration', async () => {
    const { window, storage } = loadBridge({
        storage: { [CONFIG_KEY]: baseConfig(), [TOKENS_KEY]: writeTokens() }
    });
    const status = await window.__spDisconnectEbay();
    assert.strictEqual(status.connected, false);
    assert.strictEqual(status.configured, true);
    assert.strictEqual(Object.prototype.hasOwnProperty.call(storage, TOKENS_KEY), false);
    assert.ok(storage[CONFIG_KEY]);
});

check('Readonly-Token erneuert weiter mit readonly-Scope', async () => {
    const calls = [];
    const { chrome, storage } = loadBridge({
        storage: {
            [CONFIG_KEY]: baseConfig(),
            [TOKENS_KEY]: writeTokens({ expiresAt: Date.now() - 1000, scope: READONLY_SCOPE })
        },
        http: (req) => {
            calls.push(req);
            if (req.url.includes('/identity/v1/oauth2/token')) {
                return jsonRes({ access_token: 'RO', expires_in: 7200 });
            }
            return jsonRes({ orders: [] });
        }
    });
    await sendMessage(chrome, { type: 'SENDPILOT_EBAY_SYNC', options: {} });
    assert.ok(calls[0].body.includes(encodeURIComponent(READONLY_SCOPE)));
    assert.strictEqual(storage[TOKENS_KEY].scope, READONLY_SCOPE);
});

// --- Läufe -------------------------------------------------------------

(async () => {
    console.log('SendPilot Android bridge.js');
    let passed = 0;
    for (const [name, fn] of tests) {
        await fn();
        passed += 1;
        console.log(`  ok  ${name}`);
    }
    console.log(`${passed} Tests bestanden.`);
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
