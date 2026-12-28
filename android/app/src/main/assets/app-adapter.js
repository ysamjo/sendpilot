/* SendPilot Android – Portal-Adapter.
 *
 * Läuft in der versteckten Portal-WebView (Engine) und im sichtbaren
 * Portal-Fenster (Kasse/Login). Kapselt alle Portal- und eBay-Zugriffe hinter
 * einer kleinen Aktions-API (window.SPApp.dispatch), damit die nativen
 * Screens nichts über Klick-n-Schick-Seiten oder eBay-APIs wissen müssen.
 *
 * Die reinen Hilfsfunktionen sind unten ohne DOM nutzbar und werden von
 * tests/android-adapter.test.js geprüft.
 */

(function (global) {
    'use strict';

    const PORTAL = 'https://www.klick-n-schick.com';
    const PORTAL_URL = PORTAL + '/portal/';
    const LABELS_PATH = '/portal/meinklicknschick/meinepaketscheine';

    const SALUTATIONS = ['herr', 'frau', 'dr', 'prof', 'firma', 'dipl', 'ing'];

    const CARRIER_TRACKING = [
        { carrier: 'DPD', pattern: /^\d{14}$/, url: (nr) => `https://tracking.dpd.de/status/de_DE/parcel/${nr}` },
        { carrier: 'UPS', pattern: /^1Z[0-9A-Z]{16}$/i, url: (nr) => `https://www.ups.com/track?tracknum=${encodeURIComponent(nr)}` },
        { carrier: 'DHL', pattern: /^(?:0034\d{16}|JJD\d{12,18}|[A-Z]{2}\d{9}DE|\d{12}|\d{20})$/i, url: (nr) => `https://www.dhl.de/de/privatkunden/pakete-empfangen/verfolgen.html?piececode=${encodeURIComponent(nr)}` },
        { carrier: 'Hermes', pattern: /^(?:H\d{19}|\d{16}|\d{19})$/i, url: (nr) => `https://www.myhermes.de/empfangen/sendungsverfolgung/sendungsinformation#${encodeURIComponent(nr)}` },
        { carrier: 'GLS', pattern: /^\d{11}$/, url: (nr) => `https://www.gls-pakete.de/sendungsverfolgung?match=${encodeURIComponent(nr)}` }
    ];

    const COUNTRY_NAMES = {
        DE: 'Deutschland', AT: 'Österreich', BE: 'Belgien', DK: 'Dänemark',
        FR: 'Frankreich', IT: 'Italien', LU: 'Luxemburg', NL: 'Niederlande',
        PL: 'Polen', RO: 'Rumänien', SE: 'Schweden', SK: 'Slowakei',
        SI: 'Slowenien', CZ: 'Tschechien', HU: 'Ungarn'
    };

    // --- reine Hilfsfunktionen --------------------------------------------

    function normalizeTracking(value) {
        return String(value == null ? '' : value).toUpperCase().replace(/[^0-9A-Z]/g, '');
    }

    function detectCarrierFromTracking(trackingNumber) {
        const value = String(trackingNumber == null ? '' : trackingNumber).trim();
        if (!value) return '';
        for (const entry of CARRIER_TRACKING) {
            if (entry.pattern.test(value)) return entry.carrier;
        }
        return '';
    }

    function getTrackingUrl(carrier, trackingNumber) {
        const value = String(trackingNumber == null ? '' : trackingNumber).trim();
        const name = String(carrier == null ? '' : carrier).trim().toLowerCase();
        const entry = CARRIER_TRACKING.find((item) => item.carrier.toLowerCase() === name);
        if (entry) return entry.url(value);
        if (name === 'deutsche post' || name === 'deutschepost') {
            return `https://www.deutschepost.de/sendung/simpleQuery.html?form.sendungsnummer=${encodeURIComponent(value)}`;
        }
        return CARRIER_TRACKING[0].url(value);
    }

    function normalizeRecipientName(name) {
        let value = String(name == null ? '' : name)
            .trim()
            .toLowerCase()
            .replace(/ä/g, 'ae')
            .replace(/ö/g, 'oe')
            .replace(/ü/g, 'ue')
            .replace(/ß/g, 'ss');
        value = value.replace(/[.,;:()/\\-]/g, ' ');
        value = value.replace(/[^a-z0-9\s]/g, ' ');
        value = value.replace(/\s+/g, ' ').trim();

        let changed = true;
        while (changed && value) {
            changed = false;
            for (const salutation of SALUTATIONS) {
                if (value === salutation) {
                    value = '';
                    changed = true;
                    break;
                }
                if (value.startsWith(salutation + ' ')) {
                    value = value.slice(salutation.length + 1).trim();
                    changed = true;
                    break;
                }
            }
        }
        return value.replace(/\s+/g, ' ').trim();
    }

    function isFuzzyNameMatch(normalizedA, normalizedB) {
        if (!normalizedA || !normalizedB) return false;
        if (normalizedA === normalizedB) return true;

        const aTokens = normalizedA.split(' ').filter(Boolean);
        const bTokens = normalizedB.split(' ').filter(Boolean);
        if (!aTokens.length || !bTokens.length) return false;
        if (aTokens.slice().reverse().join(' ') === bTokens.join(' ')) return true;

        const aLast = aTokens[aTokens.length - 1];
        const bLast = bTokens[bTokens.length - 1];
        if (!aLast || aLast !== bLast) return false;

        const aFirst = aTokens[0];
        const bFirst = bTokens[0];
        if (!aFirst || !bFirst) return false;
        return aFirst.charAt(0) === bFirst.charAt(0);
    }

    function matchParcelToOrders(parcel, orders) {
        const list = Array.isArray(orders) ? orders : [];
        const rawName = parcel && (parcel.recipient || parcel.recipientName || parcel.buyer) || '';
        const target = normalizeRecipientName(rawName);
        if (!target) return { confidence: 'none', order: null, candidates: [] };

        const exactMatches = list.filter((order) => order && normalizeRecipientName(order.buyer) === target);
        if (exactMatches.length === 1) {
            return { confidence: 'exact', order: exactMatches[0], candidates: exactMatches };
        }
        if (exactMatches.length > 1) {
            return { confidence: 'ambiguous', order: exactMatches[0], candidates: exactMatches };
        }

        const fuzzyMatches = list.filter((order) => order && isFuzzyNameMatch(target, normalizeRecipientName(order.buyer)));
        if (fuzzyMatches.length > 0) {
            return { confidence: 'fuzzy', order: fuzzyMatches[0], candidates: fuzzyMatches };
        }
        return { confidence: 'none', order: null, candidates: [] };
    }

    function countryName(code) {
        const key = String(code == null ? '' : code).trim().toUpperCase();
        if (!key) return 'Deutschland';
        if (key === 'GERMANY' || key === 'DEUTSCHLAND' || key === 'DE') return 'Deutschland';
        if (COUNTRY_NAMES[key]) return COUNTRY_NAMES[key];
        const names = Object.values(COUNTRY_NAMES);
        const direct = names.find((name) => name.toUpperCase() === key);
        return direct || 'Deutschland';
    }

    function normalizeText(value) {
        return String(value == null ? '' : value)
            .trim()
            .toLowerCase()
            .replace(/ä/g, 'ae')
            .replace(/ö/g, 'oe')
            .replace(/ü/g, 'ue')
            .replace(/ß/g, 'ss')
            .replace(/\s+/g, ' ');
    }

    function decodeHtmlEntities(value) {
        return String(value == null ? '' : value)
            .replace(/&nbsp;/gi, ' ')
            .replace(/&quot;/gi, '"')
            .replace(/&#39;|&apos;/gi, "'")
            .replace(/&lt;/gi, '<')
            .replace(/&gt;/gi, '>')
            .replace(/&amp;/gi, '&');
    }

    function htmlAttr(tag, name) {
        const pattern = new RegExp('(?:^|\\s)' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\'|([^\\s>]+))', 'i');
        const match = String(tag || '').match(pattern);
        if (!match) return '';
        if (match[1] !== undefined) return match[1];
        if (match[2] !== undefined) return match[2];
        return match[3] || '';
    }

    /** Baut den POST-Body für das Login-Popup des Portals (ASP.NET-Formular). */
    function buildLoginFormBody(html, username, password) {
        const inputs = String(html || '').match(/<input\b[^>]*>/gi) || [];
        const params = new URLSearchParams();
        let hasUserField = false;
        for (const tag of inputs) {
            const name = htmlAttr(tag, 'name');
            if (!name) continue;
            if (name === 'ctl00$ContentPlaceHolder1$txtBenutzername') hasUserField = true;
            if (htmlAttr(tag, 'type').toLowerCase() === 'hidden') {
                params.append(name, htmlAttr(tag, 'value'));
            }
        }
        if (!hasUserField) return '';
        params.set('ctl00$ContentPlaceHolder1$txtBenutzername', String(username == null ? '' : username));
        params.set('ctl00$ContentPlaceHolder1$txtPasswort', String(password == null ? '' : password));
        params.set('ctl00$ContentPlaceHolder1$btnLogin', 'anmelden');
        return params.toString();
    }

    /** Liest die Fehlermeldung aus der Login-Antwort des Portals. */
    function parseLoginError(html) {
        const match = String(html || '').match(/<[^>]*id=["']ContentPlaceHolder1_lblError["'][^>]*>([\s\S]*?)</i);
        if (!match) return '';
        return decodeHtmlEntities(match[1].replace(/<[^>]*>/g, '')).trim();
    }

    function orderTitle(order) {
        if (!order) return '';
        if (order.item) return String(order.item);
        const lineItems = Array.isArray(order.lineItems) ? order.lineItems : [];
        return lineItems.map((item) => item && item.title).filter(Boolean).join(', ');
    }

    /** Formatiert den eBay-Auktionstitel für den PDF-Rand (inkl. Stückzahl & Mehrfach-Positionen). */
    function formatOrderPdfTitle(order) {
        if (!order) return '';
        const lineItems = Array.isArray(order.lineItems)
            ? order.lineItems.filter((li) => li && String(li.title || '').trim())
            : [];
        if (lineItems.length > 1) {
            return lineItems
                .map((li) => {
                    const qty = Number(li.quantity) || 1;
                    const title = String(li.title).trim();
                    return qty > 1 ? `${qty}x ${title}` : title;
                })
                .join(' | ');
        }
        if (lineItems.length === 1) {
            const li = lineItems[0];
            const qty = Number(li.quantity) || 1;
            const title = String(li.title).trim();
            return qty > 1 ? `${qty}x ${title}` : title;
        }
        const item = String(order.item || '').trim();
        if (!item) return '';
        const qty = Number(order.quantity) || 1;
        return qty > 1 ? `${qty}x ${item}` : item;
    }

    function isLoginHtml(html) {
        return /loginpanel_txtBenutzername|loginpanel_btnLogin/i.test(String(html || ''));
    }

    function parseParcelsFromHtml(html) {
        if (typeof DOMParser === 'undefined') throw new Error('DOMParser fehlt.');
        const doc = new DOMParser().parseFromString(String(html || ''), 'text/html');
        const parcels = [];
        doc.querySelectorAll('a.openpdf[dataid]').forEach((link) => {
            if (link.closest && link.closest('#ContentPlaceHolder1_divRechnungenResult')) return;
            const row = link.closest('tr');
            if (!row) return;
            const cells = Array.from(row.children).filter((cell) => String(cell.tagName || '').toUpperCase() === 'TD');
            const readCell = (index) => {
                const cell = cells[index];
                if (!cell) return '';
                const span = cell.querySelector('span[title]');
                const raw = span ? span.getAttribute('title') : cell.textContent;
                return String(raw == null ? '' : raw).trim();
            };
            const trackingNumber = readCell(0);
            if (!trackingNumber) return;
            parcels.push({
                dataid: link.getAttribute('dataid') || '',
                trackingNumber,
                date: readCell(1),
                sender: readCell(2),
                recipient: readCell(3),
                weight: readCell(4),
                href: link.getAttribute('href') || ''
            });
        });
        return parcels;
    }

    function resolvePdfUrl(href, dataid) {
        if (href && href !== '#' && !/^javascript:/i.test(href)) {
            try {
                return new URL(href, PORTAL + LABELS_PATH).toString();
            } catch (error) {
            }
        }
        return PORTAL + '/portal/popups/showdata.aspx?type=pakete&dataid=' + encodeURIComponent(dataid || '');
    }

    // --- Browser-Teil (Engine und Kassen-Fenster) --------------------------

    const N = (typeof window !== 'undefined' && window.SendPilotNative) ? window.SendPilotNative : null;
    const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

    function sendMessage(message) {
        if (!global.chrome || !global.chrome.runtime || typeof global.chrome.runtime.sendMessage !== 'function') {
            return Promise.resolve({ ok: false, error: 'SendPilot-Brücke ist nicht verfügbar.' });
        }
        return Promise.resolve(global.chrome.runtime.sendMessage(message)).then((response) => response || { ok: false, error: 'Keine Antwort von SendPilot.' });
    }

    function sleep(ms) {
        return new Promise((resolve) => setTimeout(resolve, ms));
    }

    async function waitFor(find, timeoutMs, intervalMs) {
        const deadline = Date.now() + (timeoutMs || 10000);
        const step = intervalMs || 200;
        for (;;) {
            let value = null;
            try {
                value = find();
            } catch (error) {
                value = null;
            }
            if (value) return value;
            if (Date.now() > deadline) throw new Error('Zeitüberschreitung beim Warten auf das Portal.');
            await sleep(step);
        }
    }

    async function portalFetch(path) {
        const response = await fetch(path, { credentials: 'same-origin' });
        const html = await response.text();
        return { html, status: response.status, url: response.url || path, login: isLoginHtml(html) };
    }

    function bytesToBase64(bytes) {
        let binary = '';
        const chunk = 0x8000;
        for (let i = 0; i < bytes.length; i += chunk) {
            binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
        }
        return btoa(binary);
    }

    async function ensurePdfLib() {
        if (!global.PDFLib) throw new Error('PDF-Bibliothek nicht geladen.');
        return global.PDFLib;
    }

    /** Bereinigt einen Titel für pdf-lib (WinAnsi/StandardFonts-sicher). */
    function sanitizePdfText(text, font) {
        const cleaned = String(text == null ? '' : text)
            .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
            .replace(/[\u2010-\u2012\u2212]/g, '-')
            .replace(/[\u00A0\s]+/g, ' ')
            .trim();
        if (!cleaned) return '';
        if (!font || typeof font.encodeText !== 'function') return cleaned;
        try {
            font.encodeText(cleaned);
            return cleaned;
        } catch (error) {
            let out = '';
            for (const ch of Array.from(cleaned)) {
                try {
                    font.encodeText(ch);
                    out += ch;
                } catch (charError) {
                    const fallback = ch.normalize('NFKD')
                        .replace(/[\u0300-\u036f]/g, '')
                        .replace(/[^\x20-\x7E]/g, '');
                    if (fallback) out += fallback;
                }
            }
            return out.replace(/\s+/g, ' ').trim();
        }
    }

    /** Bricht Text anhand der echten Font-Breite auf maximal maxLines Zeilen um. */
    function wrapPdfText(text, font, fontSize, maxWidth, maxLines) {
        const value = String(text == null ? '' : text).trim();
        if (!value || !font || typeof font.widthOfTextAtSize !== 'function') return [];
        if (!(maxWidth > 0) || !(maxLines > 0)) return [];

        const measure = (s) => font.widthOfTextAtSize(s, fontSize);
        const truncate = (s) => {
            const chars = Array.from(String(s || ''));
            if (measure('...') > maxWidth) return '';
            while (chars.length > 0 && measure(chars.join('') + '...') > maxWidth) {
                chars.pop();
            }
            return chars.length ? chars.join('').trimEnd() + '...' : '';
        };

        const words = value.split(' ').filter(Boolean);
        const lines = [];
        let current = '';

        for (let i = 0; i < words.length; i++) {
            const word = words[i];
            if (!current) {
                if (measure(word) <= maxWidth) {
                    current = word;
                    continue;
                }
                const chars = Array.from(word);
                let chunk = '';
                for (let c = 0; c < chars.length; c++) {
                    const next = chunk + chars[c];
                    if (measure(next) <= maxWidth) {
                        chunk = next;
                        continue;
                    }
                    if (lines.length === maxLines - 1) {
                        const rest = chunk + chars.slice(c).join('');
                        const truncated = truncate(rest);
                        if (truncated) lines.push(truncated);
                        return lines;
                    }
                    if (chunk) {
                        lines.push(chunk);
                        chunk = chars[c];
                    } else {
                        lines.push(chars[c]);
                        chunk = '';
                    }
                }
                current = chunk;
                continue;
            }

            const candidate = current + ' ' + word;
            if (measure(candidate) <= maxWidth) {
                current = candidate;
                continue;
            }

            if (lines.length === maxLines - 1) {
                const remaining = [candidate].concat(words.slice(i + 1)).join(' ');
                const truncated = truncate(remaining);
                if (truncated) lines.push(truncated);
                return lines;
            }

            lines.push(current);
            current = '';
            i -= 1;
        }

        if (current && lines.length < maxLines) {
            lines.push(current);
        }
        return lines.slice(0, maxLines);
    }

    /**
     * Extrahiert bei LEGO-Artikeln die Setnummer aus dem Auktionstitel
     * (bevorzugt 5-stellige, dann 6-stellige / 500xxxx-Promos, dann 4-stellige
     * Nicht-Jahreszahlen). Ignoriert Teile-/Gewichts-/Preisangaben.
     */
    function extractLegoSetNumber(title) {
        const text = String(title == null ? '' : title)
            .replace(/[\u200B-\u200D\uFEFF\u00AD]/g, '')
            .trim();
        if (!text || !/\blego\b/i.test(text)) return '';

        const unitFollow = /^(?:\+?\s*|-)(?:teile|steine|st(?:ü|ue)ck|stk\.?|tlg\.?|teilig|pcs\.?|pieces|parts|eur|euro|€|cm|mm|kg|gramm|gr\.?|jahre?)(?=$|[^A-Za-z0-9])/i;
        const setPrefix = /(?:set[\s-]*(?:nr\.?|no\.?)?|nr\.?|no\.?|#)[\s:]*$/i;
        const numberOnlyPrefix = /(?:nr\.?|no\.?|#)[\s:]*$/i;
        const regex = /(?:^|[^A-Za-z0-9])(\d{4,7})(?=$|[^A-Za-z0-9])/g;

        const candidates = [];
        let match;
        while ((match = regex.exec(text)) !== null) {
            const num = match[1];
            const numStart = match.index + match[0].length - num.length;
            const after = text.slice(numStart + num.length);
            if (unitFollow.test(after)) continue;

            const before = text.slice(0, numStart);
            const hasSetPrefix = setPrefix.test(before);
            const hasNumberPrefix = numberOnlyPrefix.test(before);
            const numeric = Number(num);

            if (num.length === 5) {
                candidates.push({ num, priority: hasSetPrefix ? 0 : 1 });
            } else if (num.length === 6) {
                candidates.push({ num, priority: hasSetPrefix ? 2 : 3 });
            } else if (num.length === 7) {
                if (num.startsWith('500') || hasNumberPrefix) {
                    candidates.push({ num, priority: 4 });
                }
            } else if (num.length === 4) {
                const looksLikeYear = numeric >= 1970 && numeric <= 2039;
                if (!looksLikeYear) {
                    candidates.push({ num, priority: hasSetPrefix ? 5 : 6 });
                } else if (hasNumberPrefix) {
                    candidates.push({ num, priority: 7 });
                }
            }
        }

        if (!candidates.length) return '';
        candidates.sort((a, b) => a.priority - b.priority);
        return candidates[0].num;
    }

    /**
     * Kürzt bei LEGO-Auktionen den PDF-Randtitel auf die Setnummer
     * (Stückzahl-Präfix wie "2x " und Mehrfach-Positionen mit " | " bleiben erhalten).
     * Nicht-LEGO-Titel und LEGO-Titel ohne Setnummer bleiben unverändert.
     */
    function formatPdfMarginTitle(rawTitle) {
        const clean = String(rawTitle == null ? '' : rawTitle).trim();
        if (!clean) return '';
        return clean
            .split(/\s*\|\s*/)
            .map((segment) => {
                const part = segment.trim();
                if (!part) return '';
                const qtyMatch = part.match(/^(\d+)\s*[x×]\s+(.+)$/i);
                const prefix = qtyMatch ? `${qtyMatch[1]}x ` : '';
                const body = qtyMatch ? qtyMatch[2].trim() : part;
                const setNumber = extractLegoSetNumber(body);
                return setNumber ? `${prefix}${setNumber}` : part;
            })
            .filter(Boolean)
            .join(' | ');
    }

    /** Zeichnet den eBay-Auktionstitel (bei LEGO nur die Setnummer) dezent in den oberen Rand der Label-Seite. */
    function drawTitleOnLabelPage(page, pdfLib, font, rawTitle, mode, layout) {
        if (!page || !pdfLib || !font || typeof page.drawText !== 'function') return;
        const pageW = layout && Number.isFinite(layout.pageW) ? layout.pageW : 0;
        const pageH = layout && Number.isFinite(layout.pageH) ? layout.pageH : 0;
        if (!(pageW > 40 && pageH > 24)) return;

        const safeTitle = sanitizePdfText(formatPdfMarginTitle(rawTitle), font);
        if (!safeTitle) return;

        const color = typeof pdfLib.rgb === 'function' ? pdfLib.rgb(0.18, 0.18, 0.18) : undefined;
        if (mode === 'a6_label') {
            const marginX = 8;
            const maxWidth = pageW - marginX * 2;
            if (!(maxWidth > 0)) return;
            const fontSize = 6.5;
            const lines = wrapPdfText(safeTitle, font, fontSize, maxWidth, 1);
            if (!lines.length) return;
            const y = Math.max(2, pageH - 10);
            page.drawText(lines[0], { x: marginX, y, size: fontSize, font, color });
            return;
        }

        const labelTop = layout && Number.isFinite(layout.labelTop) ? layout.labelTop : pageH;
        const topSpace = pageH - labelTop;
        if (topSpace < 22) return;
        const clamp = (val, min, max) => Math.max(min, Math.min(max, val));
        const marginX = clamp(pageW * 0.04, 18, 28);
        const maxWidth = pageW - marginX * 2;
        if (!(maxWidth > 0)) return;
        const marginTop = clamp(topSpace * 0.2, 16, 26);
        const fontSize = 10;
        const lineHeight = 13.5;
        const availableHeight = topSpace - marginTop - 8;
        if (availableHeight < fontSize) return;
        const maxLines = Math.max(1, Math.min(3, Math.floor(availableHeight / lineHeight)));
        const lines = wrapPdfText(safeTitle, font, fontSize, maxWidth, maxLines);
        let y = pageH - marginTop - fontSize;
        for (const line of lines) {
            if (y < labelTop + 6) break;
            page.drawText(line, { x: marginX, y, size: fontSize, font, color });
            y -= lineHeight;
        }
    }

    /** Schneidet den DPD-Paketschein aus dem JasperReports-A4-Bogen aus. */
    async function processLabelPdf(pdfBytes, mode, options) {
        const pdfLib = await ensurePdfLib();
        const srcDoc = await pdfLib.PDFDocument.load(pdfBytes);
        const outDoc = await pdfLib.PDFDocument.create();
        const rawTitle = options && typeof options === 'object' ? String(options.title || '').trim() : '';
        let titleFont = null;
        if (rawTitle && pdfLib.StandardFonts && typeof outDoc.embedFont === 'function') {
            try {
                titleFont = await outDoc.embedFont(pdfLib.StandardFonts.Helvetica);
            } catch (error) {
                titleFont = null;
            }
        }
        for (const srcPage of srcDoc.getPages()) {
            const { width: srcW, height: srcH } = srcPage.getSize();
            const boundingBox = {
                left: 0,
                bottom: Math.floor(srcH / 2),
                right: Math.ceil(srcW / 2),
                top: srcH
            };
            const embedded = await outDoc.embedPage(srcPage, boundingBox);
            if (mode === 'a6_label') {
                const a6 = outDoc.addPage([embedded.width, embedded.height]);
                a6.drawPage(embedded, { x: 0, y: 0 });
                if (titleFont) {
                    drawTitleOnLabelPage(a6, pdfLib, titleFont, rawTitle, 'a6_label', {
                        pageW: embedded.width,
                        pageH: embedded.height,
                        labelTop: embedded.height
                    });
                }
            } else {
                const drawX = (srcW - embedded.width) / 2;
                const drawY = (srcH - embedded.height) / 2;
                const a4 = outDoc.addPage([srcW, srcH]);
                a4.drawPage(embedded, {
                    x: drawX,
                    y: drawY,
                    width: embedded.width,
                    height: embedded.height
                });
                if (titleFont) {
                    drawTitleOnLabelPage(a4, pdfLib, titleFont, rawTitle, 'a4_centered', {
                        pageW: srcW,
                        pageH: srcH,
                        labelTop: drawY + embedded.height
                    });
                }
            }
        }
        return await outDoc.save();
    }

    async function mergeLabelPdfs(pdfLib, buffers) {
        const outDoc = await pdfLib.PDFDocument.create();
        for (const bytes of buffers) {
            const src = await pdfLib.PDFDocument.load(bytes);
            for (const srcPage of src.getPages()) {
                const embedded = await outDoc.embedPage(srcPage);
                const page = outDoc.addPage([embedded.width, embedded.height]);
                page.drawPage(embedded, { x: 0, y: 0 });
            }
        }
        return await outDoc.save();
    }

    async function fetchPdf(url) {
        const response = await fetch(url, { credentials: 'same-origin' });
        if (!response.ok) throw new Error(`PDF konnte nicht geladen werden (HTTP ${response.status}).`);
        return new Uint8Array(await response.arrayBuffer());
    }

    // --- Aktionen für die nativen Screens ----------------------------------

    async function actionEbayOpenOrders(payload) {
        return await sendMessage({
            type: 'SENDPILOT_EBAY_GET_OPEN_ORDERS',
            options: {
                days: (payload && payload.days) || 30,
                limit: (payload && payload.limit) || 50
            }
        });
    }

    async function actionSessionStatus() {
        const page = await portalFetch(LABELS_PATH);
        return { ok: true, loggedIn: !page.login };
    }

    async function actionSessionLogin(payload) {
        const username = String((payload && payload.username) || '').trim();
        const password = String((payload && payload.password) || '');
        if (!username || !password) {
            return { ok: false, error: 'Benutzername und Passwort sind Pflicht.' };
        }
        const before = await actionSessionStatus();
        if (before.loggedIn) return { ok: true, loggedIn: true };

        const loginPath = '/portal/popups/login.aspx?action=redirect';
        const page = await portalFetch(loginPath);
        const body = buildLoginFormBody(page.html, username, password);
        if (!body) return { ok: false, error: 'Login-Seite des Portals wurde nicht erkannt.' };

        const response = await fetch(loginPath, {
            method: 'POST',
            credentials: 'same-origin',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
            body
        });
        const html = await response.text();
        const after = await actionSessionStatus();
        if (after.loggedIn) return { ok: true, loggedIn: true };
        return { ok: false, error: parseLoginError(html) || 'Anmeldung fehlgeschlagen. Bitte Zugangsdaten prüfen.' };
    }

    async function actionLabelsList() {
        const page = await portalFetch(LABELS_PATH);
        if (page.login) return { ok: true, needsLogin: true, parcels: [] };

        const rawParcels = parseParcelsFromHtml(page.html);
        const reportedResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_REPORTED' });
        let reported = Array.isArray(reportedResp && reportedResp.reported) ? reportedResp.reported.slice() : [];
        const shippedResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_SHIPPED' });
        const shipped = Array.isArray(shippedResp && shippedResp.shipped) ? shippedResp.shipped.slice() : [];

        // Order-Titel frisch holen (90 Tage); Fehler blockieren die Liste nicht.
        const syncResp = await sendMessage({ type: 'SENDPILOT_EBAY_SYNC', options: { unfulfilledOnly: false, days: 90, limit: 100 } });
        const syncError = syncResp && syncResp.ok === true ? '' : ((syncResp && syncResp.error) || '');
        const cachedResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
        const orders = Array.isArray(cachedResp && cachedResp.orders) ? cachedResp.orders : [];

        const reportedMap = new Map();
        reported.forEach((entry) => {
            const key = normalizeTracking(entry && entry.trackingNumber);
            if (key) reportedMap.set(key, entry);
        });
        const shippedSet = new Set(shipped.map((nr) => normalizeTracking(nr)).filter(Boolean));

        // Bereits an eBay gemeldete Zeilen erkennen (z. B. Meldung direkt auf ebay.de).
        const reconcileCandidates = rawParcels.filter((parcel) => {
            const key = normalizeTracking(parcel.trackingNumber);
            if (reportedMap.has(key) || shippedSet.has(key)) return false;
            const match = matchParcelToOrders(parcel, orders);
            if (!match.order || !match.order.orderId || match.candidates.length > 1) return false;
            return String(match.order.status || '').toUpperCase() === 'FULFILLED';
        });
        if (reconcileCandidates.length) {
            try {
                const orderIds = [...new Set(reconcileCandidates.map((parcel) => matchParcelToOrders(parcel, orders).order.orderId))];
                const fulfillResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS', orderIds });
                if (fulfillResp && fulfillResp.ok === true && Array.isArray(fulfillResp.fulfillments)) {
                    const byTracking = new Map();
                    fulfillResp.fulfillments.forEach((fulfillment) => {
                        const key = normalizeTracking(fulfillment && fulfillment.trackingNumber);
                        if (key) byTracking.set(key, fulfillment);
                    });
                    for (const parcel of reconcileCandidates) {
                        const match = matchParcelToOrders(parcel, orders);
                        const fulfillment = byTracking.get(normalizeTracking(parcel.trackingNumber));
                        if (!fulfillment || fulfillment.orderId !== match.order.orderId) continue;
                        const entry = {
                            orderId: match.order.orderId,
                            trackingNumber: parcel.trackingNumber,
                            carrier: fulfillment.carrier || '',
                            fulfillmentId: fulfillment.fulfillmentId || '',
                            item: orderTitle(match.order),
                            reportedAt: fulfillment.shippedDate || new Date().toISOString(),
                            source: 'ebay-api'
                        };
                        await sendMessage({ type: 'SENDPILOT_EBAY_ADD_REPORTED', entry });
                        reportedMap.set(normalizeTracking(parcel.trackingNumber), entry);
                    }
                }
            } catch (error) {
                // Abgleich ist nur Komfort.
            }
        }

        const parcels = rawParcels.map((parcel) => {
            const key = normalizeTracking(parcel.trackingNumber);
            const reportedEntry = reportedMap.get(key) || null;
            const isShipped = shippedSet.has(key);
            const nameMatch = matchParcelToOrders(parcel, orders);
            const match = (reportedEntry || isShipped) ? { confidence: 'none', order: null } : nameMatch;
            const article = (reportedEntry && reportedEntry.item)
                || (match.order ? orderTitle(match.order) : '')
                || (nameMatch.order ? orderTitle(nameMatch.order) : '');
            const pdfTitle = (match.order ? formatOrderPdfTitle(match.order) : '')
                || (nameMatch.order ? formatOrderPdfTitle(nameMatch.order) : '')
                || article;
            const status = reportedEntry ? 'reported' : (isShipped ? 'shipped' : 'open');
            return {
                dataid: parcel.dataid,
                trackingNumber: parcel.trackingNumber,
                date: parcel.date,
                recipient: parcel.recipient,
                weight: parcel.weight,
                href: parcel.href,
                status,
                article,
                pdfTitle,
                orderId: (reportedEntry && reportedEntry.orderId) || (match.order && match.order.orderId)
                    || (nameMatch.order && nameMatch.order.orderId) || '',
                carrier: detectCarrierFromTracking(parcel.trackingNumber) || (reportedEntry && reportedEntry.carrier) || '',
                confidence: reportedEntry ? 'reported' : match.confidence,
                reportedAt: reportedEntry ? (reportedEntry.reportedAt || 0) : 0
            };
        });

        return { ok: true, needsLogin: false, parcels, syncError };
    }

    /** Eine Liste: eBay-Verkäufe (90 Tage) und Portal-Paketscheine zusammen. */
    async function actionSalesList() {
        const labels = await actionLabelsList();
        if (labels.needsLogin) {
            const syncResp = await sendMessage({
                type: 'SENDPILOT_EBAY_SYNC',
                options: { unfulfilledOnly: false, days: 90, limit: 100 }
            });
            const cachedResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
            return {
                ok: true,
                orders: Array.isArray(cachedResp && cachedResp.orders) ? cachedResp.orders : [],
                parcels: [],
                needsLogin: true,
                ebayError: syncResp && syncResp.ok === true ? '' : String((syncResp && syncResp.error) || '')
            };
        }
        const cachedResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
        return {
            ok: true,
            orders: Array.isArray(cachedResp && cachedResp.orders) ? cachedResp.orders : [],
            parcels: Array.isArray(labels.parcels) ? labels.parcels : [],
            needsLogin: false,
            ebayError: labels.syncError || ''
        };
    }

    async function actionLabelCandidates(payload) {
        const cachedResp = await sendMessage({ type: 'SENDPILOT_EBAY_GET_CACHED_ORDERS' });
        const orders = Array.isArray(cachedResp && cachedResp.orders) ? cachedResp.orders : [];
        const match = matchParcelToOrders({ recipient: payload && payload.recipient }, orders);
        const candidates = (match.candidates || [])
            .filter((order) => order && order.orderId)
            .map((order) => ({
                orderId: order.orderId,
                item: orderTitle(order),
                buyer: order.buyer || '',
                createdDate: order.createdDate || '',
                status: order.status || '',
                total: order.total || '',
                confidence: match.confidence
            }));
        return { ok: true, confidence: match.confidence, candidates };
    }

    async function actionLabelReport(payload) {
        const orderId = String((payload && payload.orderId) || '').trim();
        const trackingNumber = String((payload && payload.trackingNumber) || '').trim();
        const shippingCarrierCode = String((payload && payload.shippingCarrierCode) || '').trim();
        const pdfDataId = String((payload && payload.pdfDataId) || '').trim();
        const item = String((payload && payload.item) || '').trim();
        if (!orderId || !trackingNumber || !shippingCarrierCode) {
            return { ok: false, error: 'Bestellung, Sendungsnummer und Versanddienst sind Pflicht.' };
        }
        const response = await sendMessage({
            type: 'SENDPILOT_EBAY_CREATE_FULFILLMENT',
            orderId, trackingNumber, shippingCarrierCode, pdfDataId, item
        });
        if (response && response.ok) {
            await sendMessage({
                type: 'SENDPILOT_EBAY_ADD_REPORTED',
                entry: {
                    orderId: response.orderId || orderId,
                    trackingNumber,
                    carrier: response.carrier || shippingCarrierCode,
                    fulfillmentId: response.fulfillmentId || '',
                    pdfDataId,
                    item: response.item || item,
                    reportedAt: response.reportedAt || new Date().toISOString()
                }
            });
        }
        return response || { ok: false, error: 'Keine Antwort von SendPilot.' };
    }

    async function actionLabelSetShipped(payload) {
        const trackings = Array.isArray(payload && payload.trackings)
            ? payload.trackings
            : [payload && payload.trackingNumber];
        const shipped = payload && payload.shipped === false ? false : true;
        const response = await sendMessage({ type: 'SENDPILOT_EBAY_SET_SHIPPED', trackings, shipped });
        return response || { ok: false, error: 'Keine Antwort von SendPilot.' };
    }

    async function actionLabelPdf(payload) {
        const mode = payload && payload.mode ? payload.mode : 'a4_centered';
        const dataid = payload && payload.dataid ? String(payload.dataid) : '';
        const url = resolvePdfUrl(payload && payload.href, dataid);
        const raw = await fetchPdf(url);
        let bytes = raw;
        const title = String((payload && (payload.title || payload.article)) || '').trim();
        if (mode !== 'original') bytes = await processLabelPdf(raw, mode, title ? { title } : undefined);
        const suffix = mode === 'a6_label' ? 'A6' : (mode === 'original' ? 'original' : 'zentriert');
        const filename = `Paketschein_${dataid || 'pdf'}_${suffix}.pdf`;
        const saved = N ? JSON.parse(N.savePdf(filename, bytesToBase64(bytes), Boolean(payload && payload.openAfter)) || '{}') : { ok: false, error: 'Speichern nicht verfügbar.' };
        return saved;
    }

    async function actionLabelsPdfAll(payload) {
        const items = Array.isArray(payload && payload.items) ? payload.items.filter((item) => item && item.dataid) : [];
        if (!items.length) return { ok: false, error: 'Keine offenen Paketscheine zum Herunterladen.' };
        const mode = payload && payload.mode === 'a6_label' ? 'a6_label' : 'a4_centered';
        const pdfLib = await ensurePdfLib();
        const processed = [];
        for (const item of items) {
            const raw = await fetchPdf(resolvePdfUrl(item.href, item.dataid));
            const title = String((item && (item.title || item.article)) || '').trim();
            processed.push(await processLabelPdf(raw, mode, title ? { title } : undefined));
        }
        const merged = await mergeLabelPdfs(pdfLib, processed);
        const filename = `Paketscheine_alle_neu_${mode === 'a6_label' ? 'A6' : 'A4'}.pdf`;
        const saved = N ? JSON.parse(N.savePdf(filename, bytesToBase64(merged), false) || '{}') : { ok: false, error: 'Speichern nicht verfügbar.' };
        return saved;
    }

    // --- Kassen-Fenster: Paketschein-Seite vorbefüllen ---------------------

    function fillFieldById(id, value) {
        const el = document.getElementById(id);
        if (!el) return;
        // Keine synthetischen Events: Das Portal liest die Werte direkt beim
        // Absenden und einzelne Event-Handler lösen ungewollte Postbacks aus.
        el.value = value === null || value === undefined ? '' : String(value);
    }

    function setSelectByText(el, text) {
        if (!el) return false;
        const want = normalizeText(text);
        if (!want) return false;
        const options = Array.from(el.options || []);
        const found = options.find((option) => normalizeText(option.value) === want)
            || options.find((option) => normalizeText(option.textContent) === want)
            || options.find((option) => normalizeText(option.textContent).startsWith(want));
        if (!found) return false;
        el.value = found.value;
        return true;
    }

    function fillParty(suffix, data) {
        const source = data || {};
        setSelectByText(document.getElementById('ContentPlaceHolder1_ddlAnrede_' + suffix), source.salutation || 'Herr');
        fillFieldById('ContentPlaceHolder1_txtName_' + suffix, source.name || '');
        fillFieldById('ContentPlaceHolder1_txtZusatz_' + suffix, source.extra || '');
        fillFieldById('ContentPlaceHolder1_txtStrasse_' + suffix, source.street || '');
        fillFieldById('ContentPlaceHolder1_txtPLZ_' + suffix, source.zip || '');
        fillFieldById('ContentPlaceHolder1_txtOrt_' + suffix, source.city || '');
        setSelectByText(document.getElementById('ContentPlaceHolder1_ddlLand_' + suffix), countryName(source.country));
        fillFieldById('ContentPlaceHolder1_txtAnsprechpartner_' + suffix, source.contact || source.name || '');
        fillFieldById('ContentPlaceHolder1_txtEmail_' + suffix, source.email || '');
        fillFieldById('ContentPlaceHolder1_txtTelefon_' + suffix, source.phone || '');
    }

    async function addPackage(pkg) {
        const existing = document.querySelectorAll('#ContentPlaceHolder1_divPakete .divpaketitem[dataid]:not([dataid="0"])');
        if (existing.length > 0) return;
        const addBtn = document.querySelector('#ContentPlaceHolder1_btnAdd');
        if (!addBtn) throw new Error('„Packstück hinzufügen" nicht gefunden.');
        addBtn.click();

        const frame = await waitFor(() => {
            const candidate = document.querySelector('.popupcontent iframe');
            if (!candidate) return null;
            const src = String(candidate.getAttribute('src') || candidate.src || '');
            if (!/addpackstueck\.aspx/i.test(src)) return null;
            try {
                if (!candidate.contentDocument || !candidate.contentDocument.getElementById('ContentPlaceHolder1_btnadd1')) return null;
            } catch (error) {
                return null;
            }
            return candidate;
        }, 12000, 150);

        const doc = frame.contentDocument;
        const set = (id, value) => {
            const el = doc.getElementById(id);
            if (!el) return;
            el.value = String(value);
            ['input', 'change', 'blur'].forEach((type) => {
                try { el.dispatchEvent(new Event(type, { bubbles: true })); } catch (error) { }
            });
        };
        const laenge = Number(pkg.laenge) || 0;
        const breite = Number(pkg.breite) || 0;
        const hoehe = Number(pkg.hoehe) || 0;
        const gewicht = Number(String(pkg.gewicht == null ? '' : pkg.gewicht).replace(',', '.')) || 0;
        set('ContentPlaceHolder1_txtpophoehe', hoehe);
        set('ContentPlaceHolder1_txtpopbreite', breite);
        set('ContentPlaceHolder1_txtpoplaenge', laenge);
        set('ContentPlaceHolder1_txtpopgewicht', String(gewicht).replace('.', ','));
        set('ContentPlaceHolder1_txtGurtmass', laenge + 2 * breite + 2 * hoehe);

        const anzahl = doc.getElementById('ContentPlaceHolder1_ddlAnzahl');
        if (anzahl) {
            anzahl.value = String(Math.min(10, Math.max(1, parseInt(pkg.anzahl, 10) || 1)));
            try { anzahl.dispatchEvent(new Event('change', { bubbles: true })); } catch (error) { }
        }
        const no = doc.getElementById('ContentPlaceHolder1_rbSperrgutNo');
        if (no && !no.checked) {
            try { no.click(); } catch (error) { }
            no.checked = true;
            try { no.dispatchEvent(new Event('change', { bubbles: true })); } catch (error) { }
        }
        const hiddenSperrgut = doc.getElementById('ContentPlaceHolder1_hfSperrgut');
        if (hiddenSperrgut) hiddenSperrgut.value = 'false';

        doc.getElementById('ContentPlaceHolder1_btnadd1').click();

        await waitFor(() => {
            const tiles = document.querySelectorAll('#ContentPlaceHolder1_divMethoden .methodesitem, #ContentPlaceHolder1_divMethoden .methodesitem_sel');
            return tiles.length > 0;
        }, 25000, 250);
    }

    async function selectDpdForAllPackages() {
        const container = document.getElementById('ContentPlaceHolder1_divMethoden');
        if (!container) throw new Error('Versandmethoden fehlen.');
        for (let round = 0; round < 10; round++) {
            const groups = Array.from(container.querySelectorAll('.divpaketitem[dataid]'))
                .filter((group) => group.getAttribute('dataid') !== '0');
            const scopes = groups.length ? groups : [container];
            let clicked = 0;
            for (const group of scopes) {
                const selected = group.querySelector('.methodesitem_sel');
                if (selected && /DPD/i.test(selected.textContent || '')) continue;
                const tiles = Array.from(group.querySelectorAll('.methodesitem'));
                const dpdTile = tiles.find((tile) => /DPD/i.test(tile.textContent || ''));
                if (dpdTile) {
                    dpdTile.click();
                    clicked += 1;
                }
            }
            if (!clicked) break;
            try {
                await waitFor(() => {
                    const current = document.getElementById('ContentPlaceHolder1_divMethoden') || container;
                    const sel = current.querySelector('.methodesitem_sel');
                    return sel && /DPD/i.test(sel.textContent || '') ? sel : null;
                }, 8000, 200);
            } catch (error) {
            }
            await sleep(350);
        }
        const current = document.getElementById('ContentPlaceHolder1_divMethoden') || container;
        const groups = Array.from(current.querySelectorAll('.divpaketitem[dataid]'))
            .filter((group) => group.getAttribute('dataid') !== '0');
        const scopes = groups.length ? groups : [current];
        const allDpd = scopes.every((group) => {
            const selected = group.querySelector('.methodesitem_sel');
            return selected && /DPD/i.test(selected.textContent || '');
        });
        const scope = current || document.body;
        const match = String((scope.textContent || '')).match(/Gesamtbetrag:\s*([\d.,]+)\s*€/);
        const selected = current.querySelector('.methodesitem_sel');
        return {
            ok: allDpd,
            total: match ? `${match[1]} €` : '',
            method: selected ? String(selected.textContent || '').replace(/\s+/g, ' ').trim() : ''
        };
    }

    async function actionSheetPrepareLabel(payload) {
        if (!document.getElementById('ContentPlaceHolder1_txtName_Empfaenger')) {
            throw new Error('Die Paketschein-Seite ist nicht geladen.');
        }
        // Warten, bis die Portal-Skripte (jQuery-Handler) sicher gebunden sind.
        await waitFor(() => document.readyState === 'complete', 8000, 100);
        await sleep(200);
        fillParty('Absender', payload.sender || {});
        fillParty('Empfaenger', payload.recipient || {});
        const product = document.getElementById('ContentPlaceHolder1_produkt_1');
        if (product && !product.checked) {
            try { product.click(); } catch (error) { }
        }
        await sleep(250);
        await addPackage(payload.pkg || {});
        const dpd = await selectDpdForAllPackages();
        return { ok: true, dpdSelected: Boolean(dpd.ok), total: dpd.total, method: dpd.method };
    }

    /** Kasse im Hintergrund: Paketschein-Seite füllen und Login-Bedarf melden. */
    async function actionCheckoutPrepare(payload) {
        const result = await actionSheetPrepareLabel(payload || {});
        const loginBox = document.getElementById('ContentPlaceHolder1_box_abschluss_noLogin');
        const needsLogin = Boolean(loginBox && loginBox.offsetParent !== null);
        return {
            ok: result.ok,
            dpdSelected: result.dpdSelected,
            total: result.total,
            method: result.method,
            needsLogin
        };
    }

    // --- Dispatch ----------------------------------------------------------

    const actions = {
        'session.status': actionSessionStatus,
        'session.login': actionSessionLogin,
        'ebay.openOrders': actionEbayOpenOrders,
        'labels.list': actionLabelsList,
        'sales.list': actionSalesList,
        'labels.candidates': actionLabelCandidates,
        'labels.report': actionLabelReport,
        'labels.setShipped': actionLabelSetShipped,
        'labels.pdf': actionLabelPdf,
        'labels.pdfAll': actionLabelsPdfAll,
        'sheet.prepareLabel': actionSheetPrepareLabel,
        'checkout.prepare': actionCheckoutPrepare
    };

    async function dispatch(id, action, payloadJson) {
        let result;
        try {
            const payload = payloadJson ? JSON.parse(payloadJson) : {};
            const fn = actions[action];
            if (typeof fn !== 'function') throw new Error('Unbekannte Aktion: ' + action);
            result = await fn(payload || {});
            if (!result || typeof result !== 'object') result = { ok: true };
            else if (result.ok === undefined) result.ok = true;
        } catch (error) {
            result = { ok: false, error: String(error && error.message ? error.message : error) };
        }
        try {
            if (N && typeof N.engineResult === 'function') N.engineResult(String(id), JSON.stringify(result));
        } catch (error) {
        }
        return result;
    }

    if (isBrowser) {
        window.SPApp = { dispatch, actions, PORTAL, PORTAL_URL, LABELS_PATH };
    }

    const exported = {
        PORTAL, PORTAL_URL, LABELS_PATH,
        normalizeTracking, detectCarrierFromTracking, getTrackingUrl,
        normalizeRecipientName, isFuzzyNameMatch, matchParcelToOrders,
        countryName, normalizeText, orderTitle, formatOrderPdfTitle, isLoginHtml, parseParcelsFromHtml,
        resolvePdfUrl, bytesToBase64, sanitizePdfText, wrapPdfText,
        extractLegoSetNumber, formatPdfMarginTitle, processLabelPdf,
        buildLoginFormBody, parseLoginError, actions, dispatch
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = exported;
    if (typeof global !== 'undefined') global.__spAdapterTest = exported;
})(typeof window !== 'undefined' ? window : globalThis);
