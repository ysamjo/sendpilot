/* Selbsttests für Klick-n-Schick Post-Login-Redirect (z. B. /portal/ebayimport)
 * Aufruf: node tests/klick-n-schick-redirect.test.js */
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;
function check(name, fn) {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
}

console.log('SendPilot klick-n-schick.js (Post-Login Redirect / eBay-Import)');

// 1) Funktionen direkt aus src/klick-n-schick.js extrahieren
const knsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'klick-n-schick.js'), 'utf8');
const startMarker = '// --- 4. FEATURE: Login speichern & lückenloser Auto-Login ---';
const endMarker = 'function setupLoginEnhancements()';
const startIdx = knsSource.indexOf(startMarker);
const endIdx = knsSource.indexOf(endMarker, startIdx);
assert.ok(startIdx !== -1 && endIdx !== -1, 'Login/Redirect-Block in src/klick-n-schick.js nicht gefunden');
const redirectBlock = knsSource.slice(startIdx, endIdx);

// 2) rememberPendingKnsDestination aus src/background.js extrahieren
const bgSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'background.js'), 'utf8');
const bgStart = bgSource.indexOf('function rememberPendingKnsDestination(');
assert.ok(bgStart !== -1, 'rememberPendingKnsDestination in src/background.js nicht gefunden');
const bgSnippet = bgSource.slice(bgStart);

function createRedirectHarness({ href, loggedIn = false, sessionData = {}, storageData = {} }) {
    const sess = new Map(Object.entries(sessionData));
    const store = { ...storageData };
    const replacedUrls = [];
    const toasts = [];
    const timers = [];

    const parsedUrl = new URL(href);
    const sandbox = {
        isIframe: false,
        URL,
        URLSearchParams,
        Date,
        window: {
            location: {
                href: parsedUrl.href,
                origin: parsedUrl.origin,
                pathname: parsedUrl.pathname,
                search: parsedUrl.search,
                replace: (u) => { replacedUrls.push(u); },
            },
        },
        document: {
            querySelector: (sel) => {
                if (sel.includes('btnLogout')) return loggedIn ? { dataset: {}, addEventListener: () => {} } : null;
                return null;
            },
        },
        sessionStorage: {
            getItem: (k) => (sess.has(k) ? sess.get(k) : null),
            setItem: (k, v) => { sess.set(k, String(v)); },
            removeItem: (k) => { sess.delete(k); },
        },
        extension: {
            storage: {
                local: {
                    get: (k, cb) => {
                        const key = Array.isArray(k) ? k[0] : k;
                        cb({ [key]: store[key] });
                    },
                    remove: (k) => { delete store[k]; },
                },
            },
        },
        showToast: (msg) => toasts.push(msg),
        setTimeout: (fn, delay) => { timers.push({ fn, delay }); return timers.length; },
    };

    vm.createContext(sandbox);
    vm.runInContext(`${redirectBlock}\nthis._exports = { isRedirectablePortalUrl, extractReturnUrl, normalizePortalUrl, handlePostLoginRedirect };`, sandbox);
    return {
        ...sandbox._exports,
        sess,
        store,
        replacedUrls,
        toasts,
        timers,
        flushTimers: () => { while (timers.length) timers.shift().fn(); },
    };
}

function createBgHarness() {
    const stored = [];
    const listeners = { onCreated: [], onUpdated: [] };
    const sandbox = {
        Date,
        chrome: {
            storage: {
                local: {
                    set: (obj) => { stored.push(obj); return Promise.resolve(); },
                },
            },
            tabs: {
                onCreated: { addListener: (fn) => listeners.onCreated.push(fn) },
                onUpdated: { addListener: (fn) => listeners.onUpdated.push(fn) },
            },
        },
    };
    vm.createContext(sandbox);
    vm.runInContext(bgSnippet, sandbox);
    return { stored, listeners, rememberPendingKnsDestination: sandbox.rememberPendingKnsDestination };
}

check('isRedirectablePortalUrl akzeptiert /portal/ebayimport (mit/ohne www) und ignoriert /portal/, default.aspx, login.aspx', () => {
    const h = createRedirectHarness({ href: 'https://www.klick-n-schick.com/portal/' });
    assert.strictEqual(h.isRedirectablePortalUrl('https://www.klick-n-schick.com/portal/ebayimport'), true);
    assert.strictEqual(h.isRedirectablePortalUrl('https://klick-n-schick.com/portal/ebayimport?foo=1'), true);
    assert.strictEqual(h.isRedirectablePortalUrl('https://www.klick-n-schick.com/portal/'), false);
    assert.strictEqual(h.isRedirectablePortalUrl('https://www.klick-n-schick.com/portal/default.aspx'), false);
    assert.strictEqual(h.isRedirectablePortalUrl('https://www.klick-n-schick.com/portal/login.aspx?ReturnUrl=%2Fportal%2Febayimport'), false);
    assert.strictEqual(h.isRedirectablePortalUrl('https://example.com/portal/ebayimport'), false);
});

check('extractReturnUrl liest ReturnUrl aus Login-Redirect-Query', () => {
    const h = createRedirectHarness({ href: 'https://www.klick-n-schick.com/portal/login.aspx?ReturnUrl=%2Fportal%2Febayimport' });
    assert.strictEqual(
        h.extractReturnUrl('?ReturnUrl=%2Fportal%2Febayimport'),
        'https://www.klick-n-schick.com/portal/ebayimport'
    );
});

check('Uneingeloggt auf /portal/ebayimport: Ziel wird in sessionStorage gemerkt und nach Login auf /portal/ weitergeleitet', () => {
    const step1 = createRedirectHarness({
        href: 'https://www.klick-n-schick.com/portal/ebayimport',
        loggedIn: false,
    });
    step1.handlePostLoginRedirect();
    assert.strictEqual(step1.sess.get('kns_intended_destination'), 'https://www.klick-n-schick.com/portal/ebayimport');

    const step2 = createRedirectHarness({
        href: 'https://www.klick-n-schick.com/portal/default.aspx',
        loggedIn: true,
        sessionData: { kns_intended_destination: step1.sess.get('kns_intended_destination') },
    });
    step2.handlePostLoginRedirect();
    step2.flushTimers();
    assert.deepStrictEqual(step2.replacedUrls, ['https://www.klick-n-schick.com/portal/ebayimport']);
    assert.strictEqual(step2.sess.has('kns_intended_destination'), false);
});

check('Server-302 von /portal/ebayimport nach /portal/: background.js merkt pendingUrl und leitet nach Login weiter', () => {
    const bg = createBgHarness();
    bg.listeners.onCreated[0]({ pendingUrl: 'https://www.klick-n-schick.com/portal/ebayimport' });
    assert.strictEqual(bg.stored.length, 1);
    const pending = bg.stored[0].kns_pending_destination;
    assert.strictEqual(pending.url, 'https://www.klick-n-schick.com/portal/ebayimport');

    // Uneingeloggt auf /portal/ nach 302: darf pending nicht verlieren
    const loginPage = createRedirectHarness({
        href: 'https://www.klick-n-schick.com/portal/',
        loggedIn: false,
        storageData: { kns_pending_destination: pending },
    });
    loginPage.handlePostLoginRedirect();
    assert.strictEqual(loginPage.replacedUrls.length, 0);
    assert.ok(loginPage.store.kns_pending_destination, 'pending darf vor Login nicht gelöscht werden');

    // Nach Login auf /portal/default.aspx: leitet zu /portal/ebayimport weiter
    const afterLogin = createRedirectHarness({
        href: 'https://www.klick-n-schick.com/portal/default.aspx',
        loggedIn: true,
        storageData: { kns_pending_destination: pending },
    });
    afterLogin.handlePostLoginRedirect();
    afterLogin.flushTimers();
    assert.deepStrictEqual(afterLogin.replacedUrls, ['https://www.klick-n-schick.com/portal/ebayimport']);
    assert.strictEqual(afterLogin.store.kns_pending_destination, undefined, 'pending muss nach Redirect gelöscht sein');
});

check('Bereits auf /portal/ebayimport nach Login: keine Endlosschleife', () => {
    const h = createRedirectHarness({
        href: 'https://www.klick-n-schick.com/portal/ebayimport/',
        loggedIn: true,
        sessionData: { kns_intended_destination: 'https://www.klick-n-schick.com/portal/ebayimport' },
    });
    h.handlePostLoginRedirect();
    h.flushTimers();
    assert.deepStrictEqual(h.replacedUrls, [], 'Gleiche Ziel-URL darf nicht neu geladen werden');
});

check('Abgelaufenes kns_pending_destination (> 5 Min) wird ignoriert und bereinigt', () => {
    const h = createRedirectHarness({
        href: 'https://www.klick-n-schick.com/portal/',
        loggedIn: true,
        storageData: {
            kns_pending_destination: {
                url: 'https://www.klick-n-schick.com/portal/ebayimport',
                ts: Date.now() - 360000,
            },
        },
    });
    h.handlePostLoginRedirect();
    h.flushTimers();
    assert.deepStrictEqual(h.replacedUrls, []);
    assert.strictEqual(h.store.kns_pending_destination, undefined);
});

check('background.js ignoriert /portal/ und /portal/login.aspx', () => {
    const bg = createBgHarness();
    bg.rememberPendingKnsDestination('https://www.klick-n-schick.com/portal/');
    bg.rememberPendingKnsDestination('https://www.klick-n-schick.com/portal/default.aspx');
    bg.rememberPendingKnsDestination('https://www.klick-n-schick.com/portal/login.aspx');
    bg.rememberPendingKnsDestination('https://www.google.de/');
    assert.strictEqual(bg.stored.length, 0);
});

console.log(`\n${passed} Tests bestanden.`);
