/* Selbsttests für android/app/src/main/assets/app-adapter.js
 * Aufruf: node tests/android-adapter.test.js
 */
'use strict';

const assert = require('node:assert');
const adapter = require('../android/app/src/main/assets/app-adapter.js');

const tests = [];
function check(name, fn) {
    tests.push([name, fn]);
}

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

check('decodeHtmlEntities dekodiert deutsche, gängige und numerische Entities ohne Doppel-Dekodierung', () => {
    assert.strictEqual(
        adapter.decodeHtmlEntities('&auml;&ouml;&uuml;&Auml;&Ouml;&Uuml;&szlig; &euro; &ndash; &mdash; &laquo;x&raquo; &copy;&reg;&times;'),
        'äöüÄÖÜß € – — «x» ©®×'
    );
    assert.strictEqual(
        adapter.decodeHtmlEntities('A&nbsp;B &quot;C&quot; &#39;D&#39; &apos;E&apos; &lt;F&gt; &amp; G'),
        'A B "C" \'D\' \'E\' <F> & G'
    );
    assert.strictEqual(adapter.decodeHtmlEntities('M&#252;ller K&#246;ln &#xD6;sterreich &#x20AC;'), 'Müller Köln Österreich €');
    assert.strictEqual(adapter.decodeHtmlEntities('&amp;lt;tag&amp;gt;'), '&lt;tag&gt;');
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

check('parseZipCity zerlegt PLZ und Ort inkl. Länderpräfix und alphanumerischer PLZ', () => {
    assert.deepStrictEqual(adapter.parseZipCity('12345 Musterstadt'), { zip: '12345', city: 'Musterstadt' });
    assert.deepStrictEqual(adapter.parseZipCity('D-12345 Musterstadt'), { zip: '12345', city: 'Musterstadt' });
    assert.deepStrictEqual(adapter.parseZipCity('DE-12345 Musterstadt'), { zip: '12345', city: 'Musterstadt' });
    assert.deepStrictEqual(adapter.parseZipCity('A-1010 Wien'), { zip: '1010', city: 'Wien' });
    assert.deepStrictEqual(adapter.parseZipCity('AT-1010 Wien'), { zip: '1010', city: 'Wien' });
    assert.deepStrictEqual(adapter.parseZipCity('DE 12345 Musterstadt'), { zip: '12345', city: 'Musterstadt' });
    assert.deepStrictEqual(adapter.parseZipCity('1234 AB Amsterdam'), { zip: '1234 AB', city: 'Amsterdam' });
    assert.deepStrictEqual(adapter.parseZipCity('NL-1234 AB Amsterdam'), { zip: '1234 AB', city: 'Amsterdam' });
    assert.deepStrictEqual(adapter.parseZipCity('12345'), { zip: '12345', city: '' });
    assert.deepStrictEqual(adapter.parseZipCity('Musterstadt'), { zip: '', city: 'Musterstadt' });
    assert.deepStrictEqual(adapter.parseZipCity(''), { zip: '', city: '' });
});

check('parsePortalAddress parst 5- und 6-teilige ::-Adressen und weist Fake-Tooltips ab', () => {
    assert.deepStrictEqual(
        adapter.parsePortalAddress('Adresse::Max Mustermann::Musterweg 1::12345 Musterstadt::Deutschland'),
        {
            buyer: 'Max Mustermann',
            street: 'Musterweg 1',
            zip: '12345',
            city: 'Musterstadt',
            country: 'Deutschland',
            countryCode: 'DE'
        }
    );
    assert.deepStrictEqual(
        adapter.parsePortalAddress('Adresse::Anna Beispiel::Ring 7::AT-1010 Wien::AT'),
        {
            buyer: 'Anna Beispiel',
            street: 'Ring 7',
            zip: '1010',
            city: 'Wien',
            country: 'Österreich',
            countryCode: 'AT'
        }
    );
    assert.deepStrictEqual(
        adapter.parsePortalAddress('Adresse::Erika M&uuml;ller::c/o Firma::Domstr. 1::50667 K&ouml;ln::&Ouml;sterreich'),
        {
            buyer: 'Erika Müller',
            street: 'c/o Firma, Domstr. 1',
            zip: '50667',
            city: 'Köln',
            country: 'Österreich',
            countryCode: 'AT'
        }
    );
    assert.deepStrictEqual(
        adapter.parsePortalAddress('Adresse::Max &amp; Moritz::Weg 1::12345 Ort::CH', { decoded: true }),
        {
            buyer: 'Max &amp; Moritz',
            street: 'Weg 1',
            zip: '12345',
            city: 'Ort',
            country: 'Deutschland',
            countryCode: 'CH'
        }
    );
    assert.strictEqual(adapter.parsePortalAddress('Info::Hinweis::Details'), null);
    assert.strictEqual(adapter.parsePortalAddress('Info::Hinweis::Details::Mehr'), null);
    assert.strictEqual(adapter.parsePortalAddress('Adresse::Foo::Bar::Baz'), null);
    assert.strictEqual(adapter.parsePortalAddress('Adresse::Nur Name'), null);
    assert.strictEqual(adapter.parsePortalAddress('Adresse::::Musterweg 1::12345 Musterstadt::DE'), null);
    assert.strictEqual(adapter.parsePortalAddress(''), null);
});

check('parsePortalEbayOrdersFromHtml parst table.tblebaydata mit Headern, Umlauten und exaktem Euro-Preis', () => {
    const html = `
        <table class="tblebaydata">
            <tr>
                <th>Kaufdatum</th>
                <th>Empf&auml;nger</th>
                <th>Artikel</th>
                <th>Preis</th>
            </tr>
            <tr>
                <td>12.04.2026</td>
                <td><span title="Adresse::Max M&uuml;ller::Musterweg 1::DE-50667 K&ouml;ln::DE">Max M&uuml;ller</span></td>
                <td>LEGO Star Wars 75379 &amp; Bonus</td>
                <td>79,90 &euro;</td>
            </tr>
            <tr>
                <td>13.04.2026</td>
                <td><span title="Adresse::Anna Beispiel::Ring 7::AT-1010 Wien::&Ouml;sterreich">Anna Beispiel</span></td>
                <td>Playmobil Set &quot;Burg&quot;</td>
                <td>45,00 EUR</td>
            </tr>
        </table>
    `;
    const orders = adapter.parsePortalEbayOrdersFromHtml(html);
    assert.strictEqual(orders.length, 2);
    assert.match(orders[0].orderId, /^kns-[0-9a-f]{8}$/);
    assert.strictEqual(orders[0].buyer, 'Max Müller');
    assert.strictEqual(orders[0].street, 'Musterweg 1');
    assert.strictEqual(orders[0].zip, '50667');
    assert.strictEqual(orders[0].city, 'Köln');
    assert.strictEqual(orders[0].country, 'Deutschland');
    assert.strictEqual(orders[0].countryCode, 'DE');
    assert.strictEqual(orders[0].item, 'LEGO Star Wars 75379 & Bonus');
    assert.strictEqual(orders[0].createdDate, '12.04.2026');
    assert.strictEqual(orders[0].status, 'OPEN');
    assert.strictEqual(orders[0].source, 'kns-portal');
    assert.strictEqual(orders[0].total, '79,90 €');

    assert.match(orders[1].orderId, /^kns-[0-9a-f]{8}$/);
    assert.notStrictEqual(orders[0].orderId, orders[1].orderId);
    assert.strictEqual(orders[1].buyer, 'Anna Beispiel');
    assert.strictEqual(orders[1].country, 'Österreich');
    assert.strictEqual(orders[1].countryCode, 'AT');
    assert.strictEqual(orders[1].item, 'Playmobil Set "Burg"');
    assert.strictEqual(orders[1].total, '45,00 EUR');
});

check('parsePortalEbayOrdersFromHtml erkennt td-Header, verschachtelte Tabellen und Präfix-Preise', () => {
    const html = `
        <!-- <table class="tblebaydata"><tr><td><span title="Adresse::Geist::Weg 0::12345 Ort::DE">x</span></td><td>Ignorieren</td></tr></table> -->
        <table class="foo tblebaydata bar">
            <tr>
                <td>Datum</td>
                <td>Käufer</td>
                <td>Artikel</td>
                <td>Betrag</td>
            </tr>
            <tr>
                <td>22.05.2026</td>
                <td><span title="Adresse::Lisa Test::Weg 2::50667 K&ouml;ln::Deutschland">Lisa</span></td>
                <td>LEGO Technic 42151 Bugatti Bolide<table><tr><td>Inneres Detail</td></tr></table></td>
                <td>EUR 19,90</td>
            </tr>
        </table>
        <table class="tblebaydata">
            <tr>
                <td><span title="Adresse::Max &amp;amp; Moritz::Hauptstr. 5::10115 Berlin::DE">Max</span></td>
                <td>€ 29,50</td>
                <td>23.05.2026</td>
                <td>LEGO City 60371 Einsatzleitstelle</td>
            </tr>
        </table>
    `;
    const orders = adapter.parsePortalEbayOrdersFromHtml(html);
    assert.strictEqual(orders.length, 2);
    assert.strictEqual(orders[0].buyer, 'Lisa Test');
    assert.strictEqual(orders[0].city, 'Köln');
    assert.strictEqual(orders[0].total, 'EUR 19,90');
    assert.strictEqual(orders[0].createdDate, '22.05.2026');
    assert.ok(orders[0].item.includes('LEGO Technic 42151 Bugatti Bolide'));

    // Keine Doppel-Dekodierung bei &amp;amp;
    assert.strictEqual(orders[1].buyer, 'Max &amp; Moritz');
    assert.strictEqual(orders[1].total, '€ 29,50');
    assert.strictEqual(orders[1].createdDate, '23.05.2026');
    assert.strictEqual(orders[1].item, 'LEGO City 60371 Einsatzleitstelle');
});

check('parsePortalEbayOrdersFromHtml vergibt stabile orderId unabhängig von Reihenfolge plus Kollisionssuffix', () => {
    const rowA = '<tr><td>12.04.2026</td><td><span title="Adresse::Max Müller::Weg 1::12345 Ort::DE">Max</span></td><td>Set A</td><td>10,00 €</td></tr>';
    const rowB = '<tr><td>13.04.2026</td><td><span title="Adresse::Anna Beispiel::Weg 2::1010 Wien::AT">Anna</span></td><td>Set B</td><td>20,00 €</td></tr>';

    const first = adapter.parsePortalEbayOrdersFromHtml(`<table class="tblebaydata">${rowA}${rowB}</table>`);
    const reversed = adapter.parsePortalEbayOrdersFromHtml(`<table class="tblebaydata">${rowB}${rowA}</table>`);
    assert.strictEqual(first[0].orderId, reversed[1].orderId);
    assert.strictEqual(first[1].orderId, reversed[0].orderId);

    const dupes = adapter.parsePortalEbayOrdersFromHtml(`<table class="tblebaydata">${rowA}${rowA}${rowA}</table>`);
    assert.strictEqual(dupes[0].orderId, first[0].orderId);
    assert.strictEqual(dupes[1].orderId, first[0].orderId + '-2');
    assert.strictEqual(dupes[2].orderId, first[0].orderId + '-3');
});

check('buildEbayImportFormBody ignoriert Kommentare, hidden-btnImport, nutzt Form-Scoping und __doPostBack', () => {
    // Kommentar wird ignoriert
    const commented = '<form><input type="hidden" name="__VIEWSTATE" value="v1" />'
        + '<!-- <input type="submit" id="ContentPlaceHolder1_btnImport" name="ctl00$ContentPlaceHolder1$btnImport" value="Import" /> -->'
        + '</form>';
    assert.strictEqual(adapter.buildEbayImportFormBody(commented), '');

    // Hidden input mit btnImport im Namen darf NICHT als Button gelten
    const hiddenOnly = '<form><input type="hidden" name="__VIEWSTATE" value="v1" />'
        + '<input type="hidden" id="ContentPlaceHolder1_btnImport" name="ctl00$ContentPlaceHolder1$btnImport" value="fake" />'
        + '</form>';
    assert.strictEqual(adapter.buildEbayImportFormBody(hiddenOnly), '');

    // Form-Scoping bei 2 Formularen
    const twoForms = '<form id="f1"><input type="hidden" name="__VIEWSTATE" value="wrong" /><input type="submit" name="other" value="Go" /></form>'
        + '<form id="f2"><input type="hidden" name="__VIEWSTATE" value="right" />'
        + '<input type="hidden" name="__EVENTVALIDATION" value="ev123" />'
        + '<input type="submit" id="ContentPlaceHolder1_btnImport" name="ctl00$ContentPlaceHolder1$btnImport" value="Importieren" /></form>';
    const params = new URLSearchParams(adapter.buildEbayImportFormBody(twoForms));
    assert.strictEqual(params.get('__VIEWSTATE'), 'right');
    assert.strictEqual(params.get('__EVENTVALIDATION'), 'ev123');
    assert.strictEqual(params.get('ctl00$ContentPlaceHolder1$btnImport'), 'Importieren');

    // button-Element
    const btnHtml = '<form><input type="hidden" name="__VIEWSTATE" value="v1" />'
        + '<button name="ctl00$ContentPlaceHolder1$btnImport" value="Start">Start</button></form>';
    const btnParams = new URLSearchParams(adapter.buildEbayImportFormBody(btnHtml));
    assert.strictEqual(btnParams.get('__VIEWSTATE'), 'v1');
    assert.strictEqual(btnParams.get('ctl00$ContentPlaceHolder1$btnImport'), 'Start');

    // ASP.NET LinkButton mit __doPostBack
    const linkHtml = '<form><input type="hidden" name="__VIEWSTATE" value="vpb" />'
        + '<a id="ContentPlaceHolder1_btnImport" href="javascript:__doPostBack(&#39;ctl00$ContentPlaceHolder1$btnImport&#39;,&#39;&#39;)">Import</a>'
        + '</form>';
    const linkParams = new URLSearchParams(adapter.buildEbayImportFormBody(linkHtml));
    assert.strictEqual(linkParams.get('__VIEWSTATE'), 'vpb');
    assert.strictEqual(linkParams.get('__EVENTTARGET'), 'ctl00$ContentPlaceHolder1$btnImport');
    assert.strictEqual(linkParams.get('__EVENTARGUMENT'), '');
});

check('actions exponiert Portal-Aktionen statt eBay-API-Aktionen', () => {
    assert.strictEqual(adapter.EBAY_IMPORT_PATH, '/portal/ebayimport');
    assert.strictEqual(typeof adapter.actions['sales.list'], 'function');
    assert.strictEqual(typeof adapter.actions['sales.import'], 'function');
    assert.strictEqual(adapter.actions['ebay.openOrders'], undefined);
    assert.strictEqual(adapter.actions['labels.report'], undefined);
    assert.strictEqual(adapter.actions['labels.candidates'], undefined);
});

// Hilfsfunktion: temporäre Mocks für fetch, chrome und minimalen DOMParser
async function withPortalMocks({ fetchImpl, reported = [], shipped = [], parcels = [] }, fn) {
    const prevFetch = global.fetch;
    const prevChrome = global.chrome;
    const prevDOMParser = global.DOMParser;

    global.fetch = fetchImpl;
    global.chrome = {
        runtime: {
            sendMessage: (msg) => {
                if (msg && msg.type === 'SENDPILOT_EBAY_GET_REPORTED') return Promise.resolve({ ok: true, reported });
                if (msg && msg.type === 'SENDPILOT_EBAY_GET_SHIPPED') return Promise.resolve({ ok: true, shipped });
                return Promise.resolve({ ok: false });
            }
        }
    };
    global.DOMParser = class MockDOMParser {
        parseFromString(html) {
            return {
                querySelectorAll: (selector) => {
                    if (selector === 'a.openpdf[dataid]') {
                        return parcels.map((p) => ({
                            getAttribute: (name) => (name === 'dataid' ? p.dataid : (name === 'href' ? (p.href || '#') : '')),
                            closest: (sel) => {
                                if (sel === '#ContentPlaceHolder1_divRechnungenResult') return null;
                                if (sel === 'tr') {
                                    const vals = [p.trackingNumber, p.date || '', p.sender || '', p.recipient || '', p.weight || ''];
                                    return {
                                        children: vals.map((val) => ({
                                            tagName: 'TD',
                                            textContent: val,
                                            querySelector: () => null
                                        }))
                                    };
                                }
                                return null;
                            }
                        }));
                    }
                    if (selector === 'table.tblebaydata') {
                        const ordersHtml = String(html || '');
                        const tableMatch = ordersHtml.match(/<table\b[^>]*tblebaydata[^>]*>([\s\S]*?)<\/table>/i);
                        if (!tableMatch) return [];
                        const rowMatches = tableMatch[1].match(/<tr\b[^>]*>[\s\S]*?<\/tr>/gi) || [];
                        const tableObj = {
                            querySelectorAll: (rowSel) => {
                                if (rowSel !== 'tr') return [];
                                return rowMatches.map((rowHtml) => {
                                    const cellRegex = /<(th|td)\b[^>]*>([\s\S]*?)<\/\1>/gi;
                                    const children = [];
                                    let m;
                                    while ((m = cellRegex.exec(rowHtml)) !== null) {
                                        const tag = m[1].toUpperCase();
                                        const inner = m[2];
                                        const spanMatch = inner.match(/<span\b[^>]*title="([^"]*)"/i);
                                        const text = adapter.decodeHtmlEntities(inner.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
                                        children.push({
                                            tagName: tag,
                                            textContent: text,
                                            querySelector: (s) => (s === 'span[title*="::"]' && spanMatch
                                                ? { getAttribute: () => adapter.decodeHtmlEntities(spanMatch[1]) }
                                                : null)
                                        });
                                    }
                                    return {
                                        children,
                                        closest: (s) => (s === 'table' ? tableObj : null)
                                    };
                                });
                            }
                        };
                        return [tableObj];
                    }
                    return [];
                }
            };
        }
    };

    try {
        await fn();
    } finally {
        global.fetch = prevFetch;
        global.chrome = prevChrome;
        global.DOMParser = prevDOMParser;
    }
}

function httpRes(html, { ok = true, status = 200, url = '' } = {}) {
    return Promise.resolve({
        ok,
        status,
        url,
        text: () => Promise.resolve(html)
    });
}

check('actionSalesList meldet HTTP-500 als Fehler und Login-HTML als needsLogin', async () => {
    await withPortalMocks({
        fetchImpl: () => httpRes('Server Error', { ok: false, status: 500 })
    }, async () => {
        const res = await adapter.actions['sales.list']();
        assert.strictEqual(res.ok, false);
        assert.match(res.error, /HTTP 500/);
    });

    await withPortalMocks({
        fetchImpl: () => httpRes('<input id="loginpanel_txtBenutzername" />')
    }, async () => {
        const res = await adapter.actions['sales.list']();
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.needsLogin, true);
    });
});

check('actionSalesImport prüft GET/POST-Status, Login, Portal-Fehler und fehlenden Button', async () => {
    const importFormHtml = '<form><input type="hidden" name="__VIEWSTATE" value="v1" />'
        + '<input type="submit" id="ContentPlaceHolder1_btnImport" name="ctl00$ContentPlaceHolder1$btnImport" value="Import" /></form>';

    // POST HTTP 500 -> ok: false
    await withPortalMocks({
        fetchImpl: (_url, opts) => (opts && opts.method === 'POST'
            ? httpRes('Boom', { ok: false, status: 500 })
            : httpRes(importFormHtml))
    }, async () => {
        const res = await adapter.actions['sales.import']();
        assert.strictEqual(res.ok, false);
        assert.match(res.error, /HTTP 500/);
    });

    // Fehlender Button -> imported: false
    await withPortalMocks({
        fetchImpl: () => httpRes('<html><body>Kein Import-Button</body></html>')
    }, async () => {
        const res = await adapter.actions['sales.import']();
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.imported, false);
    });

    // Portal-Fehlermeldung in POST-Antwort -> imported: false
    await withPortalMocks({
        fetchImpl: (_url, opts) => (opts && opts.method === 'POST'
            ? httpRes('<span id="ContentPlaceHolder1_lblError">Import fehlgeschlagen</span>')
            : httpRes(importFormHtml))
    }, async () => {
        const res = await adapter.actions['sales.import']();
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.imported, false);
    });

    // Login-Seite nach POST -> needsLogin: true, imported: false
    await withPortalMocks({
        fetchImpl: (_url, opts) => (opts && opts.method === 'POST'
            ? httpRes('<input id="loginpanel_txtBenutzername" />')
            : httpRes(importFormHtml))
    }, async () => {
        const res = await adapter.actions['sales.import']();
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.needsLogin, true);
        assert.strictEqual(res.imported, false);
    });

    // Erfolgreicher POST -> imported: true
    await withPortalMocks({
        fetchImpl: (_url, opts) => (opts && opts.method === 'POST'
            ? httpRes('<html><body>OK</body></html>')
            : httpRes(importFormHtml))
    }, async () => {
        const res = await adapter.actions['sales.import']();
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.imported, true);
    });
});

check('buildSalesResponse matcht Legacy-reported-IDs an Portal-Order und ordnet ambiguous nicht still zu', async () => {
    const ebayHtml = `
        <table class="tblebaydata">
            <tr><th>Datum</th><th>Käufer</th><th>Artikel</th><th>Preis</th></tr>
            <tr>
                <td>12.04.2026</td>
                <td><span title="Adresse::Max Mustermann::Weg 1::12345 Ort::DE">Max</span></td>
                <td>LEGO 75379</td>
                <td>79,90 €</td>
            </tr>
            <tr>
                <td>13.04.2026</td>
                <td><span title="Adresse::Celina Knäbler::Ring 2::10115 Berlin::DE">Celina</span></td>
                <td>LEGO 1</td>
                <td>19,90 €</td>
            </tr>
            <tr>
                <td>14.04.2026</td>
                <td><span title="Adresse::Celina Knäbler::Ring 2::10115 Berlin::DE">Celina</span></td>
                <td>LEGO 2</td>
                <td>29,90 €</td>
            </tr>
        </table>
    `;

    await withPortalMocks({
        fetchImpl: () => httpRes(''),
        reported: [{ orderId: '24-12345-67890', trackingNumber: '01906066268541', reportedAt: 1700000000000 }],
        parcels: [
            { dataid: '1', trackingNumber: '01906066268541', recipient: 'Max Mustermann' },
            { dataid: '2', trackingNumber: '01906066268542', recipient: 'Celina Knäbler' }
        ]
    }, async () => {
        const res = await adapter.buildSalesResponse('<html></html>', ebayHtml);
        assert.strictEqual(res.ok, true);
        assert.strictEqual(res.orders.length, 3);

        const maxParcel = res.parcels.find((p) => p.dataid === '1');
        assert.strictEqual(maxParcel.status, 'reported');
        assert.strictEqual(maxParcel.confidence, 'reported');
        assert.strictEqual(maxParcel.orderId, res.orders[0].orderId);
        assert.strictEqual(maxParcel.reportedOrderId, '24-12345-67890');
        assert.strictEqual(maxParcel.article, 'LEGO 75379');

        const celinaParcel = res.parcels.find((p) => p.dataid === '2');
        assert.strictEqual(celinaParcel.status, 'open');
        assert.strictEqual(celinaParcel.confidence, 'ambiguous');
        assert.strictEqual(celinaParcel.orderId, '');
        assert.strictEqual(celinaParcel.article, '');
        assert.strictEqual(celinaParcel.ambiguousCount, 2);
    });
});

(async () => {
    console.log('SendPilot Android Portal-Adapter');
    let passed = 0;
    for (const [name, fn] of tests) {
        await fn();
        passed += 1;
        console.log(`  ok  ${name}`);
    }
    console.log(`\n${passed} Tests bestanden.`);
})().catch((error) => {
    console.error(error);
    process.exit(1);
});
