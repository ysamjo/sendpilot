/* Selbsttests für android/app/src/main/assets/app-adapter.js
 * Aufruf: node tests/android-adapter.test.js
 */
'use strict';

const assert = require('node:assert');
const adapter = require('../android/app/src/main/assets/app-adapter.js');

let passed = 0;
function check(name, fn) {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
}

console.log('SendPilot Android Portal-Adapter');

check('normalizeTracking entfernt Leerzeichen und Kleinschreibung', () => {
    assert.strictEqual(adapter.normalizeTracking(' 0190 6066 2685 41 '), '01906066268541');
    assert.strictEqual(adapter.normalizeTracking(null), '');
});

check('detectCarrierFromTracking erkennt DPD, GLS, UPS', () => {
    assert.strictEqual(adapter.detectCarrierFromTracking('01906066268541'), 'DPD');
    assert.strictEqual(adapter.detectCarrierFromTracking('12345678901'), 'GLS');
    assert.strictEqual(adapter.detectCarrierFromTracking('1Z999AA10123456784'), 'UPS');
    assert.strictEqual(adapter.detectCarrierFromTracking('abc'), '');
});

check('getTrackingUrl baut Tracking-Links', () => {
    assert.ok(adapter.getTrackingUrl('DPD', '01906066268541').includes('tracking.dpd.de'));
    assert.ok(adapter.getTrackingUrl('GLS', '12345678901').includes('gls-pakete.de'));
    assert.ok(adapter.getTrackingUrl('Deutsche Post', '123456789012').includes('deutschepost.de'));
});

check('normalizeRecipientName entfernt Anreden und Sonderzeichen', () => {
    assert.strictEqual(adapter.normalizeRecipientName('Herr Dr. Max Mustermann'), 'max mustermann');
    assert.strictEqual(adapter.normalizeRecipientName('Frau Müller-Lüdenscheidt'), 'mueller luedenscheidt');
    assert.strictEqual(adapter.normalizeRecipientName('Firma, Test GmbH'), 'test gmbh');
});

check('isFuzzyNameMatch erkennt vertauschte Namen und Initialen', () => {
    const a = adapter.normalizeRecipientName('Michael Tubbesing');
    const b = adapter.normalizeRecipientName('Tubbesing Michael');
    assert.ok(adapter.isFuzzyNameMatch(a, b));
    assert.ok(adapter.isFuzzyNameMatch('m tubbesing', a));
    assert.strictEqual(adapter.isFuzzyNameMatch('m tubbesing', 'p tubbesing'), false);
});

check('matchParcelToOrders liefert exakt, mehrdeutig und fuzzy', () => {
    const orders = [
        { orderId: '1', buyer: 'Michael Tubbesing', item: 'LEGO Set' },
        { orderId: '2', buyer: 'Celina Knäbler', item: 'LEGO 2' },
        { orderId: '3', buyer: 'Celina Knäbler', item: 'LEGO 3' }
    ];
    const exact = adapter.matchParcelToOrders({ recipient: 'Herr Michael Tubbesing' }, orders);
    assert.strictEqual(exact.confidence, 'exact');
    assert.strictEqual(exact.order.orderId, '1');

    const ambiguous = adapter.matchParcelToOrders({ recipient: 'Celina Knäbler' }, orders);
    assert.strictEqual(ambiguous.confidence, 'ambiguous');
    assert.strictEqual(ambiguous.candidates.length, 2);

    const fuzzy = adapter.matchParcelToOrders({ recipient: 'M Tubbesing' }, orders);
    assert.strictEqual(fuzzy.confidence, 'fuzzy');
    assert.strictEqual(fuzzy.order.orderId, '1');

    const none = adapter.matchParcelToOrders({ recipient: 'Niemand Anders' }, orders);
    assert.strictEqual(none.confidence, 'none');
    assert.strictEqual(none.order, null);
});

check('countryName akzeptiert ISO-Codes und deutsche Namen', () => {
    assert.strictEqual(adapter.countryName('DE'), 'Deutschland');
    assert.strictEqual(adapter.countryName('AT'), 'Österreich');
    assert.strictEqual(adapter.countryName('Österreich'), 'Österreich');
    assert.strictEqual(adapter.countryName('Frankreich'), 'Frankreich');
    assert.strictEqual(adapter.countryName('XX'), 'Deutschland');
});

check('orderTitle nutzt item oder lineItems', () => {
    assert.strictEqual(adapter.orderTitle({ item: 'LEGO Set' }), 'LEGO Set');
    assert.strictEqual(adapter.orderTitle({ lineItems: [{ title: 'A' }, { title: 'B' }] }), 'A, B');
    assert.strictEqual(adapter.orderTitle(null), '');
});

check('isLoginHtml erkennt die Portal-Loginseite', () => {
    assert.ok(adapter.isLoginHtml('<input id="ContentPlaceHolder1_loginpanel_txtBenutzername">'));
    assert.strictEqual(adapter.isLoginHtml('<html><body>Meine Paketscheine</body></html>'), false);
});

check('resolvePdfUrl nutzt href oder showdata-Fallback', () => {
    assert.strictEqual(
        adapter.resolvePdfUrl('/portal/popups/showdata.aspx?type=pakete&dataid=42', '1'),
        'https://www.klick-n-schick.com/portal/popups/showdata.aspx?type=pakete&dataid=42'
    );
    assert.strictEqual(
        adapter.resolvePdfUrl('#', '42'),
        'https://www.klick-n-schick.com/portal/popups/showdata.aspx?type=pakete&dataid=42'
    );
});

check('bytesToBase64 kodiert PDF-Bytes', () => {
    assert.strictEqual(adapter.bytesToBase64(new Uint8Array([37, 80, 68, 70])), 'JVBERg==');
});

check('buildLoginFormBody übernimmt versteckte Felder und Zugangsdaten', () => {
    const html = '<form><input type="hidden" name="__VIEWSTATE" value="abc+/=" />'
        + '<input type="hidden" name="__EVENTVALIDATION" value="xyz" />'
        + '<input name="ctl00$ContentPlaceHolder1$txtBenutzername" type="text" />'
        + '<input name="ctl00$ContentPlaceHolder1$txtPasswort" type="password" />'
        + '<input type="submit" name="ctl00$ContentPlaceHolder1$btnLogin" value="anmelden" /></form>';
    const body = adapter.buildLoginFormBody(html, 'nutzer@example.de', 'geheim & 1');
    const params = new URLSearchParams(body);
    assert.strictEqual(params.get('__VIEWSTATE'), 'abc+/=');
    assert.strictEqual(params.get('__EVENTVALIDATION'), 'xyz');
    assert.strictEqual(params.get('ctl00$ContentPlaceHolder1$txtBenutzername'), 'nutzer@example.de');
    assert.strictEqual(params.get('ctl00$ContentPlaceHolder1$txtPasswort'), 'geheim & 1');
    assert.strictEqual(params.get('ctl00$ContentPlaceHolder1$btnLogin'), 'anmelden');
    assert.strictEqual(adapter.buildLoginFormBody('<html></html>', 'a', 'b'), '');
});

check('parseLoginError liest die Fehlermeldung', () => {
    assert.strictEqual(
        adapter.parseLoginError('<span id="ContentPlaceHolder1_lblError" class="lblError">Benutzername oder Passwort falsch</span>'),
        'Benutzername oder Passwort falsch'
    );
    assert.strictEqual(adapter.parseLoginError('<html></html>'), '');
});

console.log(`\n${passed} Tests bestanden.`);
