/* Selbsttests für android/app/src/main/assets/bridge.js
 * Aufruf: node tests/android-bridge.test.js
 *
 * Lädt die Bridge in einen VM-Kontext mit Fake-NativeBridge (Speicher + PDF/URL)
 * und prüft chrome.storage, lokale Nachrichten sowie das Fehlen toter
 * eBay-API-/OAuth-Aufrufe.
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const bridgeSource = fs.readFileSync(
    path.join(__dirname, '..', 'android', 'app', 'src', 'main', 'assets', 'bridge.js'),
    'utf8'
);

const REPORTED_KEY = 'sendpilot.ebay.reported';

const tests = [];
function check(name, fn) {
    tests.push([name, fn]);
}

function plain(value) {
    return JSON.parse(JSON.stringify(value));
}

function loadBridge({ storage = {} } = {}) {
    const savedPdfs = [];
    const openedUrls = [];
    const native = {
        storageGet: (key) => (Object.prototype.hasOwnProperty.call(storage, key) ? JSON.stringify(storage[key]) : ''),
        storageSet: (key, json) => { storage[key] = JSON.parse(json); },
        storageRemove: (key) => { delete storage[key]; },
        savePdf: (name, base64, openAfter) => {
            savedPdfs.push({ name, base64, openAfter });
            return '{"ok":true}';
        },
        openUrl: (url) => { openedUrls.push(url); },
        toast: () => {}
    };
    const origFetch = () => Promise.resolve({ ok: true, status: 200, text: async () => '' });
    const context = {
        console,
        setTimeout,
        clearTimeout,
        window: { SendPilotNative: native, fetch: origFetch }
    };
    context.globalThis = context;
    vm.runInNewContext(bridgeSource, context);
    return {
        window: context.window,
        chrome: context.window.chrome,
        origFetch,
        storage,
        savedPdfs,
        openedUrls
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

// --- Lokale Nachrichten ------------------------------------------------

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
    assert.strictEqual(reported.scopeInfo, undefined);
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

check('SENDPILOT_OPEN, SENDPILOT_PERSIST_COOKIES und SENDPILOT_INFO funktionieren', async () => {
    const { chrome, openedUrls } = loadBridge();
    const openRes = await sendMessage(chrome, { type: 'SENDPILOT_OPEN', url: 'https://example.com' });
    assert.deepStrictEqual(openRes, { ok: true });
    assert.deepStrictEqual(openedUrls, ['https://example.com']);
    const persistRes = await sendMessage(chrome, { type: 'SENDPILOT_PERSIST_COOKIES' });
    assert.strictEqual(persistRes.ok, true);
    const infoRes = await sendMessage(chrome, { type: 'SENDPILOT_INFO' });
    assert.strictEqual(infoRes.ok, true);
});

check('eBay-API-Nachrichten ohne Token liefern saubere No-ops bzw. Hinweise', async () => {
    const { chrome } = loadBridge();
    assert.deepStrictEqual(await sendMessage(chrome, { type: 'SENDPILOT_EBAY_SYNC' }), { ok: true, count: 0, orders: [] });
    assert.deepStrictEqual(await sendMessage(chrome, { type: 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS' }), { ok: true, fulfillments: [] });
    for (const apiType of ['SENDPILOT_EBAY_GET_OPEN_ORDERS', 'SENDPILOT_EBAY_CREATE_FULFILLMENT']) {
        const res = await sendMessage(chrome, { type: apiType });
        assert.strictEqual(res.ok, false);
        assert.match(res.error, /eBay-API-Token/);
    }
});

// --- Entfernte tote eBay-API-/OAuth-Teile ------------------------------

check('Keine toten NativeBridge-Aufrufe, OAuth-Globals oder fetch-Patches vorhanden', async () => {
    const { window, chrome, origFetch } = loadBridge();
    assert.strictEqual(window.fetch, origFetch);
    assert.strictEqual(window.__spConnectEbay, undefined);
    assert.strictEqual(window.__spHandleAuthCode, undefined);
    assert.strictEqual(window.__spPushEbayStatus, undefined);
    assert.strictEqual(window.__spDisconnectEbay, undefined);
    assert.strictEqual(chrome.runtime.openOptionsPage, undefined);
    assert.strictEqual(chrome.identity, undefined);

    assert.strictEqual(/N\.(?:http|beginAuth|openEbaySettings|onEbayStatus)\b/.test(bridgeSource), false);
    assert.strictEqual(/api\.ebay\.com|auth\.ebay\.com/.test(bridgeSource), false);

    const res = await sendMessage(chrome, { type: 'SENDPILOT_OPEN_OPTIONS' });
    assert.strictEqual(res.ok, false);
    assert.match(res.error, /Unbekannte Nachricht/);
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
