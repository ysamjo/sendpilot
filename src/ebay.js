/* SendPilot – eBay-Verkaufsdaten für das Toolbar-Popup erfassen
 *
 * Läuft ausschließlich auf eBay-Verkaufsseiten. Die Bestelldaten werden erst
 * gelesen, wenn das SendPilot-Toolbar-Popup sie aktiv anfordert. Es gibt kein
 * Overlay auf der eBay-Seite und keine automatische Speicherung beim Laden.
 */

(function () {
    'use strict';

    if (window.__sendPilotEbayLoaded) return;
    window.__sendPilotEbayLoaded = true;

    function pickText(selectors) {
        for (const selector of selectors) {
            const el = document.querySelector(selector);
            const text = el?.innerText?.trim();
            if (text) return text.replace(/\s+/g, ' ');
        }
        return '';
    }

    /** Zerlegt einen eBay-Adressblock in Name, Straße, PLZ, Ort und Land. */
    function parseAddressBlock(raw) {
        if (!raw) return null;
        const lines = raw.split('\n').map((line) => line.trim()).filter(Boolean);
        if (lines.length < 2) return null;

        const result = { buyer: '', street: '', zip: '', city: '', country: 'DE' };
        const zipCity = /^([A-Z]{0,2}-?\s?)?(\d{4,5})\s+(.+)$/;
        const countryLine = /^(deutschland|germany|österreich|austria|schweiz|switzerland|niederlande|frankreich)$/i;

        const last = lines[lines.length - 1];
        if (countryLine.test(last)) {
            result.country = /deutschland|germany/i.test(last) ? 'DE'
                : /österreich|austria/i.test(last) ? 'AT'
                    : /schweiz|switzerland/i.test(last) ? 'CH'
                        : /niederlande/i.test(last) ? 'NL' : 'FR';
            lines.pop();
        }

        for (let i = lines.length - 1; i >= 0; i--) {
            const match = lines[i].match(zipCity);
            if (match) {
                result.zip = match[2];
                result.city = match[3].trim();
                lines.splice(i, 1);
                break;
            }
        }

        if (lines.length > 0) result.buyer = lines.shift();
        if (lines.length > 0) result.street = lines.shift();
        if (!result.buyer || !result.street || !result.zip) return null;
        return result;
    }

    function readOrder() {
        const rawAddress = [
            '#fulfillmentOrderAddress',
            '[data-testid="shipping-address"]',
            '[data-testid="buyer-address"]',
            '.ux-layout-section__item .ux-textspans--PSEUDO_LINK',
            '#shippingAddress',
            '.shipping-address'
        ].map((selector) => document.querySelector(selector))
            .map((el) => el?.innerText || '')
            .find((text) => text.split('\n').filter((line) => line.trim()).length >= 2) || '';

        const address = parseAddressBlock(rawAddress);
        // Angebots-/Artikelseiten enthalten keinen Versandauftrag und dürfen
        // nicht als Verkauf in SendPilot auftauchen.
        if (!address) return null;

        const item = pickText([
            '[data-testid="item-title"]',
            '.it-ttl',
            'h1.x-item-title__mainTitle',
            '#itemTitle'
        ]);
        const orderId = (pickText([
            '[data-testid="order-id"]',
            '.order-id',
            '[data-testid="order-number"]'
        ]).match(/\d{2}-\d{5}-\d{5}/) || [])[0] || '';

        return {
            ...address,
            item,
            orderId,
            url: location.href.split('?')[0],
            ts: Date.now()
        };
    }

    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        if (message?.type !== 'SENDPILOT_EBAY_READ_ACTIVE') return;
        sendResponse(readOrder());
    });
})();
