/* Selbsttests für die eBay-DOM-Erfassung
 *
 * Prüft, dass src/ebay.js nur auf Anforderung durch das Toolbar-Popup liest
 * und auf Angebotsseiten ohne Lieferadresse nichts liefert.
 *
 * Aufruf: node --test tests/ebay-dom.test.js
 */

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '..', 'src', 'ebay.js'), 'utf8');

/**
 * Lädt src/ebay.js mit einem minimalen DOM-Fake. `blocks` bildet CSS-Selektor
 * auf innerText ab.
 */
function loadEbay({ blocks = {}, href = 'https://www.ebay.de/mesh/seller/orders' } = {}) {
    let listener = null;
    const created = [];

    const document = {
        querySelector(selector) {
            const text = blocks[selector];
            return text === undefined ? null : { innerText: text };
        },
        createElement(tag) {
            created.push(tag);
            return { style: {}, append() {}, addEventListener() {} };
        }
    };

    const context = {
        console,
        document,
        location: { href },
        window: {},
        chrome: {
            runtime: {
                onMessage: {
                    addListener(fn) { listener = fn; }
                }
            }
        }
    };

    vm.runInNewContext(source, context);
    return {
        created,
        ask(message = { type: 'SENDPILOT_EBAY_READ_ACTIVE' }) {
            let response;
            listener(message, {}, (value) => { response = value; });
            return response;
        }
    };
}

const address = 'Max Muster\nHauptstr. 1\n12345 Berlin\nDeutschland';

const tests = [];
const check = (name, fn) => tests.push([name, fn]);

check('kein Overlay beim Laden der eBay-Seite', () => {
    const ebay = loadEbay({ blocks: { '#fulfillmentOrderAddress': address } });
    assert.deepStrictEqual(ebay.created, []);
});

check('Anfrage liest Adresse, Artikel und Bestellnummer', () => {
    const ebay = loadEbay({
        blocks: {
            '#fulfillmentOrderAddress': address,
            '[data-testid="item-title"]': 'LEGO Set',
            '[data-testid="order-id"]': 'Bestellung 12-34567-89012'
        }
    });
    const order = ebay.ask();
    assert.strictEqual(order.buyer, 'Max Muster');
    assert.strictEqual(order.street, 'Hauptstr. 1');
    assert.strictEqual(order.zip, '12345');
    assert.strictEqual(order.city, 'Berlin');
    assert.strictEqual(order.country, 'DE');
    assert.strictEqual(order.item, 'LEGO Set');
    assert.strictEqual(order.orderId, '12-34567-89012');
});

check('Angebotsseite ohne Lieferadresse liefert nichts', () => {
    const ebay = loadEbay({
        blocks: { '[data-testid="item-title"]': 'LEGO Set im Angebot' },
        href: 'https://www.ebay.de/itm/1234567890'
    });
    assert.strictEqual(ebay.ask(), null);
});

check('fremde Nachrichten werden ignoriert', () => {
    const ebay = loadEbay({ blocks: { '#fulfillmentOrderAddress': address } });
    assert.strictEqual(ebay.ask({ type: 'SENDPILOT_OTHER' }), undefined);
});

(async () => {
    let passed = 0;
    for (const [name, fn] of tests) {
        await fn();
        passed += 1;
        console.log(`  ok  ${name}`);
    }
    console.log(`\n${passed} Tests bestanden.`);
})().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});
