/* Selbsttests für Multi-Carrier-Erkennung und eBay-Sammel-Reporting in
 * src/klick-n-schick.js – Aufruf: node --test tests/*.test.js */
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let passed = 0;

console.log('SendPilot klick-n-schick.js (eBay-Reporting)');

// ---------------------------------------------------------------------------
// Echten Implementierungsblock aus src/klick-n-schick.js extrahieren
// ---------------------------------------------------------------------------
const knsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'klick-n-schick.js'), 'utf8');
const startMarker = '// --- 12.5 FEATURE: eBay-Reporting (Multi-Carrier-Erkennung & Sammel-Dialog) ---';
const endMarker = '// --- 13. FEATURE: Vom Warenkorb automatisch zur Kasse weiterleiten ---';
const startIdx = knsSource.indexOf(startMarker);
const endIdx = knsSource.indexOf(endMarker, startIdx);
assert.ok(startIdx !== -1 && endIdx !== -1, 'eBay-Reporting-Block in src/klick-n-schick.js nicht gefunden');
const reportingBlock = knsSource.slice(startIdx, endIdx);

// ---------------------------------------------------------------------------
// Minimales DOM für die Tests (kein externes Paket)
// ---------------------------------------------------------------------------
class FakeClassList {
    constructor(initial = []) {
        this._set = new Set(initial);
    }
    contains(cls) { return this._set.has(cls); }
    add(cls) { this._set.add(cls); }
    remove(cls) { this._set.delete(cls); }
    toggle(cls, force) {
        const shouldHave = force === undefined ? !this._set.has(cls) : Boolean(force);
        if (shouldHave) this._set.add(cls);
        else this._set.delete(cls);
        return shouldHave;
    }
    toArray() { return Array.from(this._set); }
}

function parseCompound(part) {
    let rest = part.trim();
    const compound = { tag: null, id: null, classes: [], attrs: [] };
    const tagMatch = rest.match(/^([a-zA-Z][a-zA-Z0-9-]*)/);
    if (tagMatch) {
        compound.tag = tagMatch[1].toUpperCase();
        rest = rest.slice(tagMatch[0].length);
    }
    while (rest.length) {
        if (rest[0] === '#') {
            const m = rest.match(/^#([\w-]+)/);
            if (!m) break;
            compound.id = m[1];
            rest = rest.slice(m[0].length);
        } else if (rest[0] === '.') {
            const m = rest.match(/^\.([\w-]+)/);
            if (!m) break;
            compound.classes.push(m[1]);
            rest = rest.slice(m[0].length);
        } else if (rest[0] === '[') {
            const m = rest.match(/^\[([\w-]+)(?:=["']?([^\]"']*)["']?)?\]/);
            if (!m) break;
            compound.attrs.push({ name: m[1], value: m[2] });
            rest = rest.slice(m[0].length);
        } else {
            break;
        }
    }
    return compound;
}

function matchesCompound(el, compound) {
    if (compound.tag && el.tagName !== compound.tag) return false;
    if (compound.id && el.id !== compound.id) return false;
    for (const cls of compound.classes) {
        if (!el.classList.contains(cls)) return false;
    }
    for (const attr of compound.attrs) {
        const actual = el.getAttribute(attr.name);
        if (actual == null) return false;
        if (attr.value !== undefined && String(actual) !== String(attr.value)) return false;
    }
    return true;
}

function matchesSelector(el, selector) {
    return String(selector).split(',').some((part) => {
        const trimmed = part.trim();
        if (!trimmed) return false;
        return matchesCompound(el, parseCompound(trimmed));
    });
}

class FakeElement {
    constructor(tag) {
        this.tagName = String(tag).toUpperCase();
        this.id = '';
        this.classList = new FakeClassList();
        this.attrs = {};
        this.dataset = {};
        this.style = {};
        this.children = [];
        this.parentElement = null;
        this._text = '';
        this.type = '';
        this.name = '';
        this.value = '';
        this.checked = false;
        this.selected = false;
        this.disabled = false;
        this.title = '';
        this._listeners = {};
        this._removed = false;
    }

    get className() {
        return this.classList.toArray().join(' ');
    }
    set className(value) {
        this.classList = new FakeClassList(String(value).split(/\s+/).filter(Boolean));
    }

    get textContent() {
        if (!this.children.length) return this._text;
        return this._text + this.children.map((child) => child.textContent).join('');
    }
    set textContent(value) {
        this._text = String(value);
        for (const child of this.children) child.parentElement = null;
        this.children = [];
    }

    setAttribute(name, value) {
        if (name === 'class') {
            this.className = String(value);
            return;
        }
        this.attrs[name] = String(value);
    }

    getAttribute(name) {
        if (name === 'class') return this.className;
        return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }

    appendChild(child) {
        if (child.parentElement) {
            child.parentElement.children = child.parentElement.children.filter((c) => c !== child);
        }
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    insertBefore(newNode, reference) {
        const index = this.children.indexOf(reference);
        if (index === -1) return this.appendChild(newNode);
        if (newNode.parentElement) {
            newNode.parentElement.children = newNode.parentElement.children.filter((c) => c !== newNode);
        }
        newNode.parentElement = this;
        this.children.splice(index, 0, newNode);
        return newNode;
    }

    remove() {
        if (this.parentElement) {
            this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
            this.parentElement = null;
        }
        this._removed = true;
    }

    matches(selector) {
        return matchesSelector(this, selector);
    }

    closest(selector) {
        let current = this;
        while (current) {
            if (current.matches && current.matches(selector)) return current;
            current = current.parentElement;
        }
        return null;
    }

    querySelectorAll(selector) {
        const result = [];
        const walk = (node) => {
            for (const child of node.children) {
                if (matchesSelector(child, selector)) result.push(child);
                walk(child);
            }
        };
        walk(this);
        return result;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    addEventListener(type, handler) {
        if (!this._listeners[type]) this._listeners[type] = [];
        this._listeners[type].push(handler);
    }

    dispatchEvent(event) {
        const evt = event || {};
        evt.type = evt.type || 'event';
        evt.target = evt.target || this;
        if (!evt.preventDefault) evt.preventDefault = () => {};
        if (!evt.stopPropagation) evt.stopPropagation = () => {};
        const handlers = this._listeners[evt.type] || [];
        for (const handler of handlers) handler(evt);
        return true;
    }

    click() {
        this.dispatchEvent({ type: 'click' });
    }
}

class FakeDocument {
    constructor() {
        this.body = new FakeElement('body');
        this.head = new FakeElement('head');
    }

    createElement(tag) {
        return new FakeElement(tag);
    }

    _roots() {
        return [this.body, this.head];
    }

    querySelectorAll(selector) {
        const result = [];
        for (const root of this._roots()) {
            if (matchesSelector(root, selector)) result.push(root);
            result.push(...root.querySelectorAll(selector));
        }
        return result;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    getElementById(id) {
        for (const root of this._roots()) {
            if (root.id === id) return root;
            const found = root.querySelector(`#${id}`);
            if (found) return found;
        }
        return null;
    }
}

function appendParcelRow(doc, { tracking, date = '07.12.2026 08:26', sender = 'Herr Andreas Stegmann', recipient, weight = '2,00', dataid }) {
    const table = doc.createElement('table');
    const tbody = doc.createElement('tbody');
    const tr = doc.createElement('tr');

    const values = [tracking, date, sender, recipient, weight];
    const tds = values.map((value) => {
        const td = doc.createElement('td');
        td.className = 'tdoverflow';
        const span = doc.createElement('span');
        span.setAttribute('title', value);
        span.textContent = value;
        td.appendChild(span);
        tr.appendChild(td);
        return td;
    });

    const actionCell = doc.createElement('td');
    const link = doc.createElement('a');
    link.setAttribute('class', 'openpdf');
    link.setAttribute('dataid', String(dataid));
    link.setAttribute('href', '#');
    link.textContent = 'PDF';
    actionCell.appendChild(link);
    tr.appendChild(actionCell);

    tbody.appendChild(tr);
    table.appendChild(tbody);
    doc.body.appendChild(table);

    return { table, tbody, tr, tds, actionCell, link };
}

/** Erste Inhaltszelle einer Zeile – ohne die eingefügte eBay-Artikelspalte. */
function trackingCell(row) {
    const cells = Array.from(row.children).filter((cell) => cell.tagName === 'TD'
        && !(cell.classList && cell.classList.contains('sp-ebay-article-cell')));
    return cells[0] || row.children[0];
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// ---------------------------------------------------------------------------
// Harness: Implementierung im VM-Kontext ausführen
// ---------------------------------------------------------------------------
function createHarness(options = {}) {
    const {
        rows = [],
        reported = [],
        orders = [],
        shipped = [],
        fetchError = null,
        createResponses = {},
        printFormat = 'a4_centered',
        portalHtml = '',
        portalRows = [],
        fulfillments = [],
        currentPath = '/portal/meinklicknschick/meinepaketscheine',
        importRows = null,
        parcels = [],
        parcelPages = null
    } = options;

    const fetchCalls = [];
    const printCalls = [];
    const downloadCalls = [];
    const postCalls = [];

    /** Fake-DOM der Ebay-Import-Tabelle (tblebaydata). */
    function buildPortalDoc() {
        const portalDoc = new FakeDocument();
        const table = portalDoc.createElement('table');
        table.setAttribute('class', 'tblebaydata');
        if (portalRows.length) {
            const header = portalDoc.createElement('tr');
            ['', 'Artikel', 'Preis', 'Kaeuferadresse'].forEach((label) => {
                const th = portalDoc.createElement('th');
                th.textContent = label;
                header.appendChild(th);
            });
            table.appendChild(header);
        }
        portalRows.forEach((entry) => {
            const tr = portalDoc.createElement('tr');
            const tdCheck = portalDoc.createElement('td');
            tdCheck.className = 'datarow';
            tr.appendChild(tdCheck);
            const tdItem = portalDoc.createElement('td');
            tdItem.textContent = entry.item;
            tr.appendChild(tdItem);
            const tdPrice = portalDoc.createElement('td');
            tdPrice.textContent = '19,90 EUR';
            tr.appendChild(tdPrice);
            const tdAddr = portalDoc.createElement('td');
            tdAddr.className = 'datarow';
            const span = portalDoc.createElement('span');
            span.setAttribute('title', ['Adresse', entry.buyer, 'Musterweg 1', '00000 Musterstadt', 'Musterland'].join('::'));
            tdAddr.appendChild(span);
            tr.appendChild(tdAddr);
            table.appendChild(tr);
        });
        portalDoc.body.appendChild(table);
        return portalDoc;
    }

    /** Fake-DOM einer Paketschein-Antwort (overviewprovider.aspx) mit Pager. */
    function buildParcelPageDoc(list, totalPages) {
        const pageDoc = new FakeDocument();
        const table = pageDoc.createElement('table');
        (list || []).forEach((parcel) => {
            const tr = pageDoc.createElement('tr');
            const values = [
                parcel.trackingNumber,
                parcel.date || '31.12.2026 20:11',
                parcel.sender || 'Herr Andreas Stegmann',
                parcel.recipient || '',
                parcel.weight || '2,00'
            ];
            values.forEach((value) => {
                const td = pageDoc.createElement('td');
                td.className = 'tdoverflow';
                const span = pageDoc.createElement('span');
                span.setAttribute('title', String(value));
                span.textContent = String(value);
                td.appendChild(span);
                tr.appendChild(td);
            });
            const actionTd = pageDoc.createElement('td');
            const link = pageDoc.createElement('a');
            link.setAttribute('class', 'openpdf');
            link.setAttribute('dataid', String(parcel.dataid || ''));
            actionTd.appendChild(link);
            tr.appendChild(actionTd);
            table.appendChild(tr);
        });
        if (totalPages > 1) {
            const pagerRow = pageDoc.createElement('tr');
            const pagerTd = pageDoc.createElement('td');
            pagerTd.className = 'tdPager';
            for (let page = 2; page <= totalPages; page += 1) {
                const link = pageDoc.createElement('a');
                link.className = 'pagerlink';
                link.setAttribute('pageid', String(page));
                pagerTd.appendChild(link);
            }
            pagerRow.appendChild(pagerTd);
            table.appendChild(pagerRow);
        }
        pageDoc.body.appendChild(table);
        return pageDoc;
    }

    /** Fake-DOM der eBay-Import-Seite inklusive Kopf- und Datentabelle. */
    function buildImportDoc(entries) {
        const container = doc.createElement('div');
        container.id = 'ContentPlaceHolder1_ebaydata';

        const headerGrid = doc.createElement('div');
        headerGrid.className = 'ajaxgrid';
        const headerTable = doc.createElement('table');
        headerTable.setAttribute('class', 'tblebaydata');
        const headerRow = doc.createElement('tr');
        ['Käufer', 'Bezeichnung', 'Importiert', 'Bezahlt', ''].forEach((label, index) => {
            const td = doc.createElement('td');
            td.className = 'headerrow';
            td.textContent = label;
            td.setAttribute('style', `width:${[15, 44, 17, 17, 7][index]}%`);
            headerRow.appendChild(td);
        });
        headerTable.appendChild(headerRow);
        headerGrid.appendChild(headerTable);

        const bodyGrid = doc.createElement('div');
        bodyGrid.className = 'ajaxgrid';
        const bodyTable = doc.createElement('table');
        bodyTable.setAttribute('class', 'tblebaydata');
        entries.forEach((entry) => {
            const tr = doc.createElement('tr');
            const buyerTd = doc.createElement('td');
            buyerTd.className = 'datarow tdoverflow';
            const buyerSpan = doc.createElement('span');
            buyerSpan.setAttribute('title', [
                entry.account || 'konto',
                entry.buyer,
                'Musterweg 1',
                '00000 Musterstadt',
                'Germany'
            ].join(' :: '));
            buyerSpan.textContent = entry.account || 'konto';
            buyerTd.appendChild(buyerSpan);
            tr.appendChild(buyerTd);

            const cells = [
                { value: entry.article || 'LEGO Set', title: `${entry.article || 'LEGO Set'}\n` },
                { value: entry.imported || '20.12.2026 10:00', title: entry.imported || '20.12.2026 10:00' },
                { value: entry.paid || '19.12.2026 09:00', title: entry.paid || '19.12.2026 09:00' }
            ];
            cells.forEach((cell) => {
                const td = doc.createElement('td');
                td.className = 'datarow tdoverflow';
                const span = doc.createElement('span');
                span.setAttribute('title', cell.title);
                span.textContent = cell.value;
                td.appendChild(span);
                tr.appendChild(td);
            });

            const actionTd = doc.createElement('td');
            actionTd.className = 'datarow';
            const addLink = doc.createElement('a');
            addLink.className = 'pakadd';
            addLink.setAttribute('dataid', String(entry.dataid || '1'));
            addLink.textContent = ' + ';
            actionTd.appendChild(addLink);
            tr.appendChild(actionTd);
            bodyTable.appendChild(tr);
        });
        bodyGrid.appendChild(bodyTable);
        container.appendChild(headerGrid);
        container.appendChild(bodyGrid);
        doc.body.appendChild(container);
        return { container, headerGrid, headerTable, headerRow, bodyGrid, bodyTable };
    }

    const doc = new FakeDocument();
    rows.forEach((row) => appendParcelRow(doc, row));
    if (importRows) buildImportDoc(importRows);

    const messages = [];
    const toasts = [];
    const downloads = [];
    const printedBlobs = [];
    const processedModes = [];
    const processedOptions = [];
    const createCalls = [];
    const shippedCalls = [];
    let createCounter = 0;
    let activeCreates = 0;
    let maxActiveCreates = 0;
    let shippedList = Array.isArray(shipped) ? shipped.slice() : [];

    const extension = {
        runtime: {
            lastError: null,
            sendMessage(message, callback) {
                messages.push(message);
                const respond = (response) => {
                    if (typeof callback === 'function') callback(response);
                };
                if (message.type === 'SENDPILOT_EBAY_GET_REPORTED') {
                    setTimeout(() => respond({ ok: true, reported, scopeInfo: { hasWriteScope: true } }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_GET_CACHED_ORDERS') {
                    setTimeout(() => respond({ ok: true, orders }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_SYNC') {
                    setTimeout(() => respond({ ok: true, count: orders.length }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS') {
                    setTimeout(() => respond({ ok: true, fulfillments }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_ADD_REPORTED') {
                    setTimeout(() => respond({ ok: true, added: true }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_GET_SHIPPED') {
                    setTimeout(() => respond({ ok: true, shipped: shippedList }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_SET_SHIPPED') {
                    shippedCalls.push(message);
                    const keys = (Array.isArray(message.trackings) ? message.trackings : [])
                        .map((nr) => String(nr == null ? '' : nr).toUpperCase().replace(/[^0-9A-Z]/g, ''))
                        .filter(Boolean);
                    const set = new Set(shippedList.map((nr) => String(nr).toUpperCase().replace(/[^0-9A-Z]/g, '')));
                    keys.forEach((key) => {
                        if (message.shipped === false) set.delete(key);
                        else set.add(key);
                    });
                    shippedList = [...set];
                    setTimeout(() => respond({ ok: true, shipped: shippedList }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_GET_OPEN_ORDERS') {
                    if (fetchError) {
                        setTimeout(() => respond(fetchError), 0);
                        return;
                    }
                    setTimeout(() => respond({
                        ok: true,
                        orders,
                        reported,
                        scopeInfo: { hasWriteScope: true, scope: 'sell.fulfillment', needsReauth: false }
                    }), 0);
                    return;
                }
                if (message.type === 'SENDPILOT_EBAY_CREATE_FULFILLMENT') {
                    createCalls.push(message);
                    activeCreates += 1;
                    maxActiveCreates = Math.max(maxActiveCreates, activeCreates);
                    const override = createResponses[message.trackingNumber];
                    setTimeout(() => {
                        activeCreates -= 1;
                        if (override) {
                            respond(override);
                            return;
                        }
                        createCounter += 1;
                        respond({
                            ok: true,
                            orderId: message.orderId,
                            trackingNumber: message.trackingNumber,
                            carrier: message.shippingCarrierCode,
                            fulfillmentId: `F${createCounter}`,
                            reportedAt: '2026-12-07T10:00:00.000Z'
                        });
                    }, 0);
                    return;
                }
                if (message.type === 'SENDPILOT_OPEN_OPTIONS') {
                    setTimeout(() => respond({ ok: true }), 0);
                    return;
                }
                setTimeout(() => respond({ ok: false, error: `Unbekannter Nachrichtentyp: ${message.type}` }), 0);
            }
        }
    };

    const scheduledTimers = [];
    const localStore = new Map();
    const sandbox = {
        document: doc,
        extension,
        isIframe: false,
        currentPath,
        localStorage: {
            getItem: (key) => (localStore.has(key) ? localStore.get(key) : null),
            setItem: (key, val) => localStore.set(key, String(val)),
            removeItem: (key) => localStore.delete(key)
        },
        showToast: (msg, type, duration) => toasts.push({ msg, type, duration }),
        setTimeout: (fn, delay) => {
            const entry = { fn, delay, cleared: false };
            scheduledTimers.push(entry);
            return entry;
        },
        clearTimeout: (entry) => {
            if (entry) entry.cleared = true;
        },
        config: { printFormat },
        Blob: class FakeBlob {
            constructor(parts, options) {
                this.parts = parts;
                this.type = options && options.type;
            }
        },
        loadPdfLib: async () => ({
            PDFDocument: {
                create: async () => ({
                    embedPage: async (page) => ({ width: page.width, height: page.height }),
                    addPage: () => ({ drawPage: () => {} }),
                    save: async () => new Uint8Array([1, 2, 3])
                }),
                load: async () => ({ getPages: () => [{ width: 100, height: 200 }] })
            }
        }),
        fetchPdfBuffer: async () => new Uint8Array([4]),
        processLabelPdf: async (_bytes, mode, opts) => {
            processedModes.push(mode);
            processedOptions.push(opts || null);
            return new Uint8Array([5]);
        },
        downloadPdfBlob: (blob, filename) => downloads.push({ blob, filename }),
        printPdfBlob: (blob) => printedBlobs.push(blob),
        fetch: (url, init) => {
            fetchCalls.push(url);
            if (String(url).includes('overviewprovider.aspx')) {
                const body = init && init.body ? String(init.body) : '';
                postCalls.push({ url: String(url), body, method: init && init.method });
                const pageMatch = body.match(/page=(\d+)/);
                const page = pageMatch ? Number(pageMatch[1]) : 1;
                const pages = parcelPages && parcelPages.length ? parcelPages : [parcels];
                return Promise.resolve({
                    ok: true,
                    status: 200,
                    text: async () => `__PARCEL_PAGE__${page}|${pages.length}`
                });
            }
            return Promise.resolve({ ok: true, status: 200, text: async () => portalHtml });
        },
        DOMParser: class {
            parseFromString(input) {
                const text = String(input || '');
                if (text.startsWith('__PARCEL_PAGE__')) {
                    const [pagePart, totalPart] = text.slice('__PARCEL_PAGE__'.length).split('|');
                    const page = Number(pagePart);
                    const pages = parcelPages && parcelPages.length ? parcelPages : [parcels];
                    const list = page >= 1 && page <= pages.length ? pages[page - 1] : [];
                    return buildParcelPageDoc(list, Number(totalPart) || pages.length);
                }
                return buildPortalDoc();
            }
        },
        printLabelDirect: (url, dataid, mode, opts) => printCalls.push({ url, dataid, mode, opts }),
        downloadLabelProcessed: (url, dataid, mode, opts) => downloadCalls.push({ url, dataid, mode, opts }),
        console
    };

    vm.createContext(sandbox);
    vm.runInContext(
        `${reportingBlock}\n` +
        'this.detectCarrierFromTracking = detectCarrierFromTracking;\n' +
        'this.getTrackingUrl = getTrackingUrl;\n' +
        'this.normalizeRecipientName = normalizeRecipientName;\n' +
        'this.matchParcelToOrders = matchParcelToOrders;\n' +
        'this.setupEbayReporting = setupEbayReporting;\n' +
        'this.openEbayBatchModal = openEbayBatchModal;\n' +
        'this.confirmEbayReporting = confirmEbayReporting;\n' +
        'this.collectEbayParcels = collectEbayParcels;\n' +
        'this.readParcelFromRow = readParcelFromRow;\n' +
        'this.addEbayArticleColumn = addEbayArticleColumn;\n' +
        'this.selectNewEbayParcels = selectNewEbayParcels;\n' +
        'this.parcelPdfUrl = parcelPdfUrl;\n' +
        'this.getKnsReportedIndex = getKnsReportedIndex;\n' +
        'this.printNewEbayLabels = printNewEbayLabels;\n' +
        'this.printAndReportNewEbayLabels = printAndReportNewEbayLabels;\n' +
        'this.markEbayReported = markEbayReported;\n' +
        'this.markAllEbayShipped = markAllEbayShipped;\n' +
        'this.toggleEbayShipped = toggleEbayShipped;\n' +
        'this.downloadNewEbayLabels = downloadNewEbayLabels;\n' +
        'this.resolveEbayTitleForPdf = resolveEbayTitleForPdf;\n' +
        'this.formatEbayOrderTitle = formatEbayOrderTitle;\n' +
        'this.parseKnsDateTime = parseKnsDateTime;\n' +
        'this.parsePortalParcels = parsePortalParcels;\n' +
        'this.parsePortalParcelLastPage = parsePortalParcelLastPage;\n' +
        'this.fetchPortalParcels = fetchPortalParcels;\n' +
        'this.readEbayImportRow = readEbayImportRow;\n' +
        'this.matchImportParcels = matchImportParcels;\n' +
        'this.ebayImportContext = ebayImportContext;\n' +
        'this.collectEbayImportRows = collectEbayImportRows;\n' +
        'this.setupEbayImportTable = setupEbayImportTable;\n' +
        'this.refreshEbayImportTable = refreshEbayImportTable;\n' +
        'this.applyEbayImportFilterAndSort = applyEbayImportFilterAndSort;\n' +
        'this.setEbayImportColumnHidden = setEbayImportColumnHidden;\n' +
        'this.ebayImportParcelPdfUrl = ebayImportParcelPdfUrl;\n' +
        'this.renderEbayImportPdfCell = renderEbayImportPdfCell;\n',
        sandbox
    );

    return {
        doc,
        sandbox,
        messages,
        toasts,
        orders,
        fetchCalls,
        postCalls,
        printCalls,
        downloadCalls,
        downloads,
        printedBlobs,
        processedModes,
        processedOptions,
        scheduledTimers,
        createCalls,
        shippedCalls,
        setupImport: () => sandbox.setupEbayImportTable(),
        get maxActiveCreates() { return maxActiveCreates; },
        get shippedList() { return shippedList.slice(); },
        setup: () => sandbox.setupEbayReporting(),
        rowFor: (tracking) => doc.querySelectorAll('a.openpdf[dataid]')
            .find((link) => {
                const row = link.closest('tr');
                return row && trackingCell(row).querySelector('span[title]').getAttribute('title') === tracking;
            }),
        statusFor: (tracking) => {
            const link = doc.querySelectorAll('a.openpdf[dataid]')
                .find((candidate) => {
                    const row = candidate.closest('tr');
                    return row && trackingCell(row).querySelector('span[title]').getAttribute('title') === tracking;
                });
            const row = link ? link.closest('tr') : null;
            return row ? row.querySelector('.sp-ebay-status-cell') : null;
        },
        cellFor: (tracking) => {
            const link = doc.querySelectorAll('a.openpdf[dataid]')
                .find((candidate) => {
                    const row = candidate.closest('tr');
                    return row && trackingCell(row).querySelector('span[title]').getAttribute('title') === tracking;
                });
            if (!link) return null;
            const row = link.closest('tr');
            return row ? trackingCell(row) : null;
        }
    };
}

function findModalRow(doc, tracking) {
    return doc.querySelectorAll('.sp-ebay-modal-row')
        .find((row) => row.dataset.tracking === tracking) || null;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
const tests = [];
function check(name, fn) { tests.push({ name, fn }); }

// --- Multi-Carrier-Erkennung -------------------------------------------------
check('detectCarrierFromTracking erkennt DPD, DHL, Hermes, GLS, UPS und Unbekannt', () => {
    const h = createHarness();

    assert.strictEqual(h.sandbox.detectCarrierFromTracking('01906066268541'), 'DPD');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('00340000000000000000'), 'DHL');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('123456789012'), 'DHL');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('H1234567890123456789'), 'Hermes');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('1234567890123456'), 'Hermes');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('12345678901'), 'GLS');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('1Z12345E0205271688'), 'UPS');
    assert.strictEqual(h.sandbox.detectCarrierFromTracking('SKIP-123'), null);
    assert.strictEqual(h.sandbox.detectCarrierFromTracking(''), null);
});

check('getTrackingUrl erzeugt die passenden Carrier-URLs', () => {
    const h = createHarness();

    assert.ok(h.sandbox.getTrackingUrl('DPD', '01906066268541').includes('tracking.dpd.de'));
    assert.ok(h.sandbox.getTrackingUrl('DHL', '123456789012').includes('dhl.de'));
    assert.ok(h.sandbox.getTrackingUrl('Hermes', '1234567890123456').includes('myhermes.de'));
    assert.ok(h.sandbox.getTrackingUrl('GLS', '12345678901').includes('gls-pakete.de'));
    assert.ok(h.sandbox.getTrackingUrl('UPS', '1Z12345E0205271688').includes('ups.com'));
    assert.ok(h.sandbox.getTrackingUrl('DPD', '01906066268541').includes('01906066268541'));
});

// --- Namens-Normalisierung & Matching ---------------------------------------
check('normalizeRecipientName entfernt Anreden, Leerzeichen und normalisiert Umlaute', () => {
    const h = createHarness();

    assert.strictEqual(h.sandbox.normalizeRecipientName('  Herr Andreas Stegmann '), 'andreas stegmann');
    assert.strictEqual(h.sandbox.normalizeRecipientName('Frau Dr. Celina Knäbler'), 'celina knaebler');
    assert.strictEqual(h.sandbox.normalizeRecipientName('Firma Müller & Söhne GmbH'), 'mueller soehne gmbh');
    assert.strictEqual(h.sandbox.normalizeRecipientName('Straße   Groß'), 'strasse gross');
});

check('matchParcelToOrders: exakt, führende Leerzeichen, Anrede und Umlaute', () => {
    const h = createHarness();
    const orders = [
        { orderId: 'A', buyer: 'Celina Knäbler' },
        { orderId: 'B', buyer: 'Andreas Stegmann' },
        { orderId: 'C', buyer: 'Celina Knaebler' }
    ];

    const leadingSpace = h.sandbox.matchParcelToOrders({ recipient: ' Celina Knäbler' }, [orders[0]]);
    assert.strictEqual(leadingSpace.confidence, 'exact');
    assert.strictEqual(leadingSpace.order.orderId, 'A');

    const salutation = h.sandbox.matchParcelToOrders({ recipient: 'Herr Andreas Stegmann' }, [orders[1]]);
    assert.strictEqual(salutation.confidence, 'exact');
    assert.strictEqual(salutation.order.orderId, 'B');

    const umlaut = h.sandbox.matchParcelToOrders({ recipient: 'Celina Knäbler' }, [orders[2]]);
    assert.strictEqual(umlaut.confidence, 'exact');
    assert.strictEqual(umlaut.order.orderId, 'C');
});

check('matchParcelToOrders: mehrdeutig, Fuzzy (Initiale & vertauscht) und kein Treffer', () => {
    const h = createHarness();

    const ambiguous = h.sandbox.matchParcelToOrders(
        { recipient: 'Celina Knäbler' },
        [{ orderId: 'A', buyer: 'Celina Knäbler' }, { orderId: 'B', buyer: 'Celina Knäbler' }]
    );
    assert.strictEqual(ambiguous.confidence, 'ambiguous');
    assert.strictEqual(ambiguous.candidates.length, 2);

    const initial = h.sandbox.matchParcelToOrders(
        { recipient: 'M Tubbesing' },
        [{ orderId: 'C', buyer: 'Michael Tubbesing' }]
    );
    assert.strictEqual(initial.confidence, 'fuzzy');
    assert.strictEqual(initial.order.orderId, 'C');

    const swapped = h.sandbox.matchParcelToOrders(
        { recipient: 'Tubbesing Michael' },
        [{ orderId: 'D', buyer: 'Michael Tubbesing' }]
    );
    assert.strictEqual(swapped.confidence, 'fuzzy');
    assert.strictEqual(swapped.order.orderId, 'D');

    const none = h.sandbox.matchParcelToOrders(
        { recipient: 'Niemand Anders' },
        [{ orderId: 'E', buyer: 'Michael Tubbesing' }]
    );
    assert.strictEqual(none.confidence, 'none');
    assert.strictEqual(none.order, null);
});

// --- DOM-Integration auf meinepaketscheine ----------------------------------
check('Batch-Button erscheint und bereits gemeldete Zeile zeigt ✓ eBay', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '135931' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '135932' }
        ],
        reported: [
            { orderId: '10-12345', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    const bar = h.doc.getElementById('sp-ebay-batch-bar');
    assert.ok(bar, 'Sammel-Leiste muss existieren');
    const batchButton = h.doc.getElementById('sp-ebay-batch-open');
    assert.ok(batchButton, 'Sammel-Button muss existieren');
    assert.ok(batchButton.textContent.includes('Offene an eBay melden'));

    const reportedCell = h.statusFor('01906066268541');
    const badge = reportedCell.querySelector('.sp-ebay-reported-badge');
    assert.ok(badge, 'Bereits gemeldete Zeile braucht einen Status');
    assert.strictEqual(badge.textContent, '✓ Gemeldet');
    assert.ok(badge.title.includes('10-12345'));

    const openCell = h.statusFor('1234567890123456');
    assert.ok(openCell.querySelector('.sp-ebay-status-open'), 'Offene Zeile zeigt Status "offen"');
    assert.ok(openCell.querySelector('.sp-ebay-row-btn'), 'Offene Zeile braucht eBay-Button');
    assert.strictEqual(openCell.querySelector('.sp-ebay-reported-badge'), null);
});

check('Modal hakt nur eindeutige Treffer vorab an, Fuzzy/Offen bleiben offen', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'M Tubbesing', dataid: '2' },
            { tracking: '12345678901', recipient: 'Niemand Anders', dataid: '3' }
        ],
        orders: [
            { orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Set', quantity: 1, street: 'Hauptstr. 1', zip: '12345', city: 'Berlin', country: 'DE' },
            { orderId: 'B', buyer: 'Michael Tubbesing', item: 'LEGO Figur', quantity: 2, street: 'Nebenweg 2', zip: '54321', city: 'Hamburg', country: 'DE' }
        ]
    });

    h.setup();
    await wait(20);

    h.doc.getElementById('sp-ebay-batch-open').click();
    await wait(20);

    const modal = h.doc.getElementById('sp-ebay-batch-modal');
    assert.ok(modal, 'Modal muss existieren');

    const exactRow = findModalRow(h.doc, '01906066268541');
    const fuzzyRow = findModalRow(h.doc, '1234567890123456');
    const noneRow = findModalRow(h.doc, '12345678901');
    assert.ok(exactRow && fuzzyRow && noneRow);

    assert.strictEqual(exactRow.querySelector('.sp-ebay-row-check').checked, true, 'Exakter Treffer wird angehakt');
    assert.strictEqual(fuzzyRow.querySelector('.sp-ebay-row-check').checked, false, 'Fuzzy bleibt abgehakt');
    assert.strictEqual(noneRow.querySelector('.sp-ebay-row-check').checked, false, 'Kein Treffer bleibt abgehakt');

    assert.strictEqual(exactRow.querySelector('.sp-ebay-row-status').textContent, '✓ Eindeutig');
    assert.strictEqual(fuzzyRow.querySelector('.sp-ebay-row-status').textContent, '⚠ Prüfen');
    assert.strictEqual(noneRow.querySelector('.sp-ebay-row-status').textContent, '– Offen');

    assert.strictEqual(exactRow.querySelector('.sp-ebay-order-select').value, 'A');
    assert.strictEqual(fuzzyRow.querySelector('.sp-ebay-order-select').value, 'B');
    assert.strictEqual(noneRow.querySelector('.sp-ebay-order-select').value, '');

    // Einzeilig und ruhig: keine Vorschauzeile und keine separate Datumszeile,
    // der Artikel steht direkt im Bestell-Dropdown.
    assert.strictEqual(exactRow.querySelector('.sp-ebay-order-preview'), null);
    assert.strictEqual(exactRow.querySelector('.sp-ebay-row-date'), null);
    const chosenOption = exactRow.querySelector('.sp-ebay-order-select option[value="A"]');
    assert.ok(chosenOption && chosenOption.textContent.includes('LEGO Set'));
    assert.ok(exactRow.querySelector('.sp-ebay-row-info').textContent.includes('Celina Knäbler'),
        'Empfänger steht in derselben Zeile wie die Sendungsnummer');
});

check('Bei fehlender eBay-Konfiguration erscheinen Meldung und Einstellungen-Button', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        fetchError: { ok: false, error: 'eBay-API ist nicht eingerichtet', notConfigured: true }
    });

    h.setup();
    await wait(20);
    h.doc.getElementById('sp-ebay-batch-open').click();
    await wait(20);

    const modal = h.doc.getElementById('sp-ebay-batch-modal');
    assert.ok(modal.textContent.includes('nicht eingerichtet'));
    const optionsButton = modal.querySelector('.sp-ebay-open-options');
    assert.ok(optionsButton, 'Einstellungen-Button muss erscheinen');
    assert.ok(optionsButton.textContent.includes('SendPilot-Einstellungen öffnen'));
    assert.strictEqual(modal.querySelector('.sp-ebay-batch-confirm').disabled, true);
});

check('Bestätigen meldet sequentiell, aktualisiert Badges und zeigt Zusammenfassung', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        orders: [
            { orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Set', quantity: 1, street: 'Hauptstr. 1', zip: '12345', city: 'Berlin', country: 'DE' },
            { orderId: 'B', buyer: 'Andreas Stegmann', item: 'LEGO Figur', quantity: 2, street: 'Nebenweg 2', zip: '54321', city: 'Hamburg', country: 'DE' }
        ]
    });

    h.setup();
    await wait(20);
    h.doc.getElementById('sp-ebay-batch-open').click();
    await wait(20);

    const modal = h.doc.getElementById('sp-ebay-batch-modal');
    const confirm = modal.querySelector('.sp-ebay-batch-confirm');
    assert.strictEqual(confirm.disabled, false, 'Beide exakten Treffer sind vorausgewählt');
    assert.ok(confirm.textContent.includes('(2)'));

    confirm.click();
    await wait(80);

    assert.strictEqual(h.createCalls.length, 2, 'Für jede Zeile genau ein Fulfillment');
    assert.strictEqual(h.maxActiveCreates, 1, 'Fulfillments werden sequentiell gesendet');
    assert.deepStrictEqual(
        h.createCalls.map((call) => call.trackingNumber),
        ['01906066268541', '1234567890123456'],
        'Reihenfolge der Tabellenzeilen bleibt erhalten'
    );
    assert.strictEqual(h.createCalls[0].shippingCarrierCode, 'DPD');
    assert.strictEqual(h.createCalls[1].shippingCarrierCode, 'Hermes');
    assert.strictEqual(h.createCalls[0].orderId, 'A');
    assert.strictEqual(h.createCalls[1].orderId, 'B');
    assert.strictEqual(h.createCalls[0].pdfDataId, '1');
    assert.strictEqual(h.createCalls[0].item, 'LEGO Set',
        'Artikeltitel wird beim Melden mit übergeben');
    assert.strictEqual(h.createCalls[1].item, 'LEGO Figur');

    const firstBadge = h.statusFor('01906066268541').querySelector('.sp-ebay-reported-badge');
    const secondBadge = h.statusFor('1234567890123456').querySelector('.sp-ebay-reported-badge');
    assert.ok(firstBadge && firstBadge.textContent === '✓ Gemeldet');
    assert.ok(secondBadge && secondBadge.textContent === '✓ Gemeldet');

    const summary = modal.querySelector('.sp-ebay-batch-status');
    assert.ok(summary.textContent.includes('2 von 2 erfolgreich'));

    const firstStatus = findModalRow(h.doc, '01906066268541').querySelector('.sp-ebay-row-status');
    assert.ok(firstStatus.textContent.includes('✓ Gemeldet'));
    assert.strictEqual(modal.style.display, 'none', 'Batch-Modal schließt bei komplettem Erfolg');
    assert.strictEqual(h.toasts.length, 0, 'Kein Toast statt Overlay');

    const overlay = h.doc.getElementById('sp-ebay-result-overlay');
    assert.ok(overlay, 'Erfolgs-Overlay muss erscheinen');
    assert.ok(overlay.textContent.includes('✓ 2 von 2 erfolgreich an eBay gemeldet'));

    const overlayTimer = h.scheduledTimers.find((t) => !t.cleared && t.delay === 2000);
    assert.ok(overlayTimer, 'Overlay-Timer auf 2000 ms geplant');
    overlayTimer.fn();
    assert.strictEqual(h.doc.getElementById('sp-ebay-result-overlay'), null, 'Overlay verschwindet nach 2 Sekunden');
});

check('Doppelte Order-ID blockiert das Bestätigen', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        orders: [
            { orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Set', quantity: 1 },
            { orderId: 'B', buyer: 'Andreas Stegmann', item: 'LEGO Figur', quantity: 1 }
        ]
    });

    h.setup();
    await wait(20);
    h.doc.getElementById('sp-ebay-batch-open').click();
    await wait(20);

    const modal = h.doc.getElementById('sp-ebay-batch-modal');
    const secondRow = findModalRow(h.doc, '1234567890123456');
    const secondSelect = secondRow.querySelector('.sp-ebay-order-select');
    secondSelect.value = 'A';
    secondSelect.dispatchEvent({ type: 'change' });

    const confirm = modal.querySelector('.sp-ebay-batch-confirm');
    assert.strictEqual(confirm.disabled, true, 'Doppelte Order-ID deaktiviert Bestätigen');
    assert.ok(modal.querySelector('.sp-ebay-batch-status').textContent.includes('mehrfach'));

    assert.strictEqual(h.createCalls.length, 0);
});

// --- Batch-Druck: Alle neuen Paketscheine -----------------------------------
check('Sammel-Leiste zeigt keinen eigenen Druck-Knopf mehr für alle neuen Paketscheine', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '135931' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '135932' }
        ],
        reported: [
            { orderId: '10-12345', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    const bar = h.doc.getElementById('sp-ebay-batch-bar');
    assert.ok(bar, 'Sammel-Leiste muss existieren');
    assert.strictEqual(h.doc.getElementById('sp-ebay-batch-print'), null,
        'Eigener Druck-Knopf ist entfernt');
});

check('selectNewEbayParcels filtert bereits gemeldete Paketscheine heraus', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        reported: [
            { orderId: '10-12345', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    // Melde-Index aus der Antwort ist geladen
    const parcels = h.sandbox.selectNewEbayParcels();
    assert.strictEqual(parcels.length, 1, 'Nur der ungemeldete Paketschein bleibt übrig');
    assert.strictEqual(parcels[0].trackingNumber, '1234567890123456');
    assert.strictEqual(parcels[0].dataid, '2');
});

check('selectNewEbayParcels ohne Melde-Index zählt alle Zeilen der Seite als neu', () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ]
    });

    assert.strictEqual(h.sandbox.selectNewEbayParcels(null).length, 2);
    assert.strictEqual(h.sandbox.selectNewEbayParcels(undefined).length, 2);

    const onlyFirst = new Map([['01906066268541', { orderId: 'A' }]]);
    const filtered = h.sandbox.selectNewEbayParcels(onlyFirst);
    assert.strictEqual(filtered.length, 1);
    assert.strictEqual(filtered[0].trackingNumber, '1234567890123456');
});

check('Batch-Druck druckt keine frisch gemeldeten Paketscheine erneut', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        reported: [
            { orderId: 'A', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: Date.now() },
            { orderId: 'B', trackingNumber: '1234567890123456', carrier: 'DPD', reportedAt: Date.now() }
        ]
    });

    h.setup();
    await wait(20);
    h.sandbox.markEbayReported('01906066268541', { orderId: 'A' });
    h.sandbox.markEbayReported('1234567890123456', { orderId: 'B' });

    await h.sandbox.printNewEbayLabels();
    await wait(30);

    assert.strictEqual(h.printedBlobs.length, 0);
    assert.ok(h.toasts.some((toast) => toast.msg.includes('Keine druckbaren Paketscheine')));
});

check('Kombi-Knopf meldet frisch gemeldete Sendungen nicht erneut', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        reported: [
            { orderId: 'A', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: Date.now() }
        ]
    });

    h.setup();
    await wait(20);
    h.sandbox.markEbayReported('01906066268541', { orderId: 'A' });

    h.doc.getElementById('sp-ebay-batch-print-report').click();
    await wait(30);

    assert.strictEqual(h.printedBlobs.length, 0);
    assert.strictEqual(h.doc.getElementById('sp-ebay-batch-modal'), null);
});

check('parcelPdfUrl nutzt den openpdf-Href und fällt auf showdata.aspx zurück', () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '42' }]
    });

    const parcel = h.sandbox.collectEbayParcels()[0];
    assert.ok(parcel.link, 'Paket-Zeile muss einen Link haben');

    // href="#" (Standard der Test-Zeile) -> Fallback auf showdata.aspx
    const fallback = h.sandbox.parcelPdfUrl(parcel);
    assert.ok(fallback.includes('showdata.aspx'), 'Fallback zeigt auf showdata.aspx');
    assert.ok(fallback.includes('dataid=42'), 'Fallback enthält die dataid');

    // echter Href wird übernommen
    parcel.link.setAttribute('href', '/portal/popups/showdata.aspx?type=pakete&dataid=99');
    assert.ok(h.sandbox.parcelPdfUrl(parcel).includes('dataid=99'));
});

check('Batch-Druck zeigt Hinweis, wenn alle Paketscheine bereits gemeldet sind', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }
        ],
        reported: [
            { orderId: '10-12345', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    await h.sandbox.printNewEbayLabels();
    await wait(30);

    assert.ok(h.toasts.some((toast) => toast.msg.includes('Keine druckbaren Paketscheine')),
        'Toast muss auf fehlende druckbare Paketscheine hinweisen');
});

check('Sammel-Leiste zeigt den Download-Knopf für alle neuen Paketscheine', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '135931' }]
    });

    h.setup();
    await wait(20);

    const button = h.doc.getElementById('sp-ebay-batch-download');
    assert.ok(button, 'Download-Knopf muss in der Sammel-Leiste existieren');
    assert.ok(button.textContent.includes('Alle neuen herunterladen'));
    assert.ok(button.title.includes('A6-Thermo'));
});

check('Download-Knopf zeigt Hinweis, wenn alle Paketscheine bereits gemeldet sind', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        reported: [
            { orderId: '10-12345', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    h.doc.getElementById('sp-ebay-batch-download').click();
    await wait(30);

    assert.ok(h.toasts.some((toast) => toast.msg.includes('Keine neuen Paketscheine')));
    assert.strictEqual(h.downloads.length, 0, 'Kein Download ohne neue Paketscheine');
});

check('downloadNewEbayLabels fasst alle neuen Paketscheine in einem PDF zusammen', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        reported: [
            { orderId: '10-12345', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    await h.sandbox.downloadNewEbayLabels();

    assert.deepStrictEqual(h.processedModes, ['a4_centered'], 'Nur der neue Paketschein wird zugeschnitten');
    assert.strictEqual(h.downloads.length, 1, 'Genau ein zusammengeführtes PDF wird gespeichert');
    assert.strictEqual(h.downloads[0].filename, 'Paketscheine_alle_neu_A4.pdf');
    assert.strictEqual(h.downloads[0].blob.type, 'application/pdf');
    assert.ok(h.toasts.some((toast) => toast.msg.includes('gespeichert')));
});

check('Batch-Druck lädt Paketscheine parallel, sperrt die Knöpfe und zeigt Fortschritt', async () => {
    const h = createHarness({
        rows: [1, 2, 3, 4, 5, 6].map((n) => ({
            tracking: `0190606626854${n}`,
            recipient: `Kunde ${n}`,
            dataid: String(n)
        }))
    });

    h.setup();
    await wait(20);

    const printButton = h.doc.getElementById('sp-ebay-batch-print-report');
    const downloadButton = h.doc.getElementById('sp-ebay-batch-download');
    let active = 0;
    let maxActive = 0;
    let sawDisabled = false;
    h.sandbox.fetchPdfBuffer = async () => {
        active += 1;
        maxActive = Math.max(maxActive, active);
        if (printButton.disabled && downloadButton.disabled) sawDisabled = true;
        await Promise.resolve();
        await Promise.resolve();
        active -= 1;
        return new Uint8Array([4]);
    };

    await h.sandbox.printNewEbayLabels();

    assert.strictEqual(maxActive, 4, 'Maximal vier PDFs werden gleichzeitig geladen');
    assert.ok(sawDisabled, 'Beide Batch-Knöpfe sind während der Vorbereitung gesperrt');
    assert.ok(h.toasts.some((toast) => toast.msg.includes('Paketscheine geladen')),
        'Fortschritt wird angezeigt');
    assert.strictEqual(h.processedModes.length, 6);
    assert.strictEqual(h.printedBlobs.length, 1);
    assert.strictEqual(printButton.disabled, false, 'Druck-Knopf wird wieder freigegeben');
    assert.strictEqual(downloadButton.disabled, false, 'Download-Knopf wird wieder freigegeben');
    assert.ok(printButton.textContent.includes('Drucken & melden'),
        'Knopftext wird nach dem Lauf wiederhergestellt');
});

check('downloadNewEbayLabels nutzt A6-Thermo, wenn es in den Einstellungen gewählt ist', async () => {
    const h = createHarness({
        rows: [{ tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }],
        printFormat: 'a6_label'
    });

    h.setup();
    await wait(20);

    await h.sandbox.downloadNewEbayLabels();

    assert.deepStrictEqual(h.processedModes, ['a6_label']);
    assert.strictEqual(h.downloads[0].filename, 'Paketscheine_alle_neu_A6.pdf');
});

// --- Drucken & melden in einem Flow ----------------------------------------

check('Sammel-Leiste zeigt den kombinierten Drucken-und-melden-Knopf', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    h.setup();
    await wait(20);

    const button = h.doc.getElementById('sp-ebay-batch-print-report');
    assert.ok(button, 'Kombi-Knopf muss in der Sammel-Leiste existieren');
    assert.ok(button.textContent.includes('Drucken & melden'));
    assert.ok(button.title.includes('gedruckten Sendungsnummern'));
});

check('Kombi-Knopf druckt und öffnet den Melde-Dialog nur mit den gedruckten Sendungen', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' },
            { tracking: '12345678901', recipient: 'Niemand Anders', dataid: '3' }
        ],
        reported: [
            { orderId: 'X', trackingNumber: '12345678901', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ],
        orders: [
            { orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Set', quantity: 1 },
            { orderId: 'B', buyer: 'Andreas Stegmann', item: 'LEGO Figur', quantity: 1 }
        ]
    });

    h.setup();
    await wait(20);
    h.doc.getElementById('sp-ebay-batch-print-report').click();
    await wait(40);

    assert.strictEqual(h.printedBlobs.length, 1, 'Genau ein Druck-PDF wurde erzeugt');
    const modal = h.doc.getElementById('sp-ebay-batch-modal');
    assert.ok(modal, 'Melde-Dialog muss geöffnet sein');
    assert.strictEqual(modal.style.display, 'flex');

    const rows = h.doc.querySelectorAll('.sp-ebay-modal-row');
    assert.strictEqual(rows.length, 2, 'Nur die zwei gedruckten, noch nicht gemeldeten Sendungen erscheinen');
    assert.ok(findModalRow(h.doc, '01906066268541'));
    assert.ok(findModalRow(h.doc, '1234567890123456'));
    assert.strictEqual(findModalRow(h.doc, '12345678901'), null, 'Bereits gemeldete Sendung bleibt außen vor');

    const heading = modal.querySelector('.sp-ebay-batch-header').querySelector('strong');
    assert.ok(heading.textContent.includes('Gedruckte Paketscheine'));
});

check('openEbayBatchModal kann auf einzelne gedruckte Sendungen eingegrenzt werden', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ]
    });

    h.setup();
    await wait(20);
    h.sandbox.openEbayBatchModal(null, ['1234567890123456']);
    await wait(20);

    const rows = h.doc.querySelectorAll('.sp-ebay-modal-row');
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].dataset.tracking, '1234567890123456');
});

check('Kombi-Knopf druckt und öffnet nichts, wenn alle Sendungen gemeldet sind', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        reported: [
            { orderId: 'X', trackingNumber: '01906066268541', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);
    h.doc.getElementById('sp-ebay-batch-print-report').click();
    await wait(40);

    assert.strictEqual(h.printedBlobs.length, 0);
    assert.strictEqual(h.doc.getElementById('sp-ebay-batch-modal'), null);
});

check('Overflow-Schutz: Modal-Body schrumpft, Footer umbricht', () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });
    h.setup();

    const css = h.doc.getElementById('sp-ebay-reporting-style').textContent;
    assert.ok(css.includes('flex-wrap: wrap'), 'Footer muss umbrechen können');
    assert.ok(css.includes('flex: 1 1 auto'), 'Modal-Body muss den verfügbaren Platz einnehmen');
    assert.ok(css.includes('min-height: 0'), 'Modal-Body muss unter seine Inhaltshöhe schrumpfen können');
    assert.ok(css.includes('overflow-x: hidden'), 'Breite Inhalte dürfen den Footer nicht verdrängen');
    assert.ok(!css.includes('minmax(150px'), 'Feste Mindestbreiten erzeugen horizontalen Überlauf');
});

// --- Artikelspalte in der Paketscheinliste ----------------------------------

check('Paketscheinliste zeigt den verkauften eBay-Artikel aus dem Import', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        orders: [
            { orderId: '10-1', buyer: 'Celina Knäbler', item: 'LEGO Set 12345', quantity: 2 },
            { orderId: '10-2', buyer: 'Andreas Stegmann', item: 'LEGO Figur', quantity: 1 }
        ]
    });

    h.setup();
    await wait(30);

    const cells = h.doc.querySelectorAll('.sp-ebay-article-cell');
    assert.strictEqual(cells.length, 2, 'Jede Zeile bekommt eine Artikelspalte');
    assert.ok(cells[0].textContent.includes('LEGO Set 12345'));
    assert.ok(cells[0].textContent.includes('10-1'));
    assert.strictEqual(cells[0].dataset.confidence, 'exact');
    assert.ok(cells[1].textContent.includes('LEGO Figur'));

    const parcel = h.sandbox.collectEbayParcels()[0];
    const parsed = h.sandbox.readParcelFromRow(parcel.row, parcel.link);
    assert.strictEqual(parsed.trackingNumber, '01906066268541', 'Spaltenindizes bleiben stabil');
    assert.strictEqual(parsed.recipient, 'Celina Knäbler');
    assert.strictEqual(parsed.weight, '2,00');
    const rowCells = parcel.row.children;
    assert.ok(rowCells[rowCells.length - 1].querySelector('a.openpdf'), 'PDF-Zelle bleibt letzte Spalte');
});

check('Gemeldete Zeile behält ihr Badge trotz abweichender Schreibweise der Sendungsnummer', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        reported: [
            { orderId: '10-1', trackingNumber: ' 0190 6066 2685 41 ', carrier: 'DPD', reportedAt: '2026-12-06T09:00:00.000Z' }
        ]
    });

    h.setup();
    await wait(20);

    const cell = h.statusFor('01906066268541');
    assert.ok(cell.querySelector('.sp-ebay-reported-badge'), 'Status darf nicht verschwinden');
    assert.strictEqual(cell.querySelector('.sp-ebay-row-btn'), null, 'Kein Melde-Knopf bei gemeldeter Zeile');
});

check('Artikelspalte steht am Zeilenanfang', () => {
    const h = createHarness({
        orders: [{ orderId: '10-1', buyer: 'Celina Knäbler', item: 'LEGO Set' }],
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    h.setup();
    h.sandbox.addEbayArticleColumn([{ orderId: '10-1', buyer: 'Celina Knäbler', item: 'LEGO Set' }]);

    const link = h.doc.querySelectorAll('a.openpdf[dataid]')[0];
    const row = link.closest('tr');
    assert.ok(row.children[0].classList.contains('sp-ebay-article-cell'), 'Artikelspalte ist die erste Zelle');
    assert.ok(row.children[row.children.length - 1].querySelector('a.openpdf'), 'PDF-Zelle bleibt letzte Spalte');
});

check('Druck-Knopf ist ein Icon, Tabellentext hat eine einheitliche Schriftgröße', () => {
    assert.ok(
        knsSource.includes("printBtn.textContent = '\\u{1F5A8}\\uFE0F';"),
        'Druck-Knopf zeigt nur noch ein Icon'
    );
    const anchor = knsSource.indexOf('.sp-kns-pdf-table td *,');
    assert.ok(anchor > 0, 'Regel für Tabellentexte muss existieren');
    const block = knsSource.slice(anchor - 400, anchor + 400);
    assert.ok(block.includes('.sp-kns-pdf-header th *'), 'Kopfzeile wird mitgesetzt');
    assert.ok(block.includes('font-size: 12px !important'), 'einheitliche Schriftgröße 12px');
});

check('Leiste hat den Knopf "Alle Titel abrufen" und liest das Portal', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        portalRows: [{ buyer: 'Celina Knäbler', item: 'LEGO Set 12345' }]
    });

    h.setup();
    await wait(20);

    const titlesButton = h.doc.getElementById('sp-ebay-batch-titles');
    assert.ok(titlesButton, 'Leiste braucht den Knopf "Alle Titel abrufen"');
    assert.ok(titlesButton.textContent.includes('Alle Titel abrufen'));

    titlesButton.click();
    await wait(40);
    assert.strictEqual(h.fetchCalls[0], '/portal/ebayimport',
        'Titel kommen aus der Ebay-Import-Seite des Portals');
    const cell = h.doc.querySelectorAll('.sp-ebay-article-cell')[0];
    assert.ok(cell && cell.textContent.includes('LEGO Set 12345'),
        'Portal-Titel erscheint in der Artikelspalte');
    assert.ok(h.toasts.some((toast) => toast.msg.includes('Titel geladen') && toast.msg.includes('Portal: 1')),
        'Toast zeigt, wie viele Titel aus dem Portal geladen wurden');
});

check('Portal-Abruf ohne Verkäufe meldet das freundlich', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        portalRows: []
    });

    h.setup();
    await wait(20);

    h.doc.getElementById('sp-ebay-batch-titles').click();
    await wait(40);
    assert.ok(h.toasts.some((toast) => toast.msg.includes('keine Verkäufe gefunden')),
        'Hinweis, wenn die Ebay-Import-Seite leer ist');
});

check('Alle Titel abrufen holt Titel auch aus der eBay-API, wenn das Portal leer ist', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        // Portal leer (bereits importierte Verkäufe stehen dort nicht mehr),
        // die API liefert die Bestellung aber weiterhin.
        portalRows: [],
        orders: [{ orderId: '10-9', buyer: 'Celina Knäbler', item: 'LEGO API Set 4711', status: 'NOT_STARTED' }]
    });

    h.setup();
    await wait(20);

    h.doc.getElementById('sp-ebay-batch-titles').click();
    await wait(60);

    const syncMessage = h.messages.find((m) => m.type === 'SENDPILOT_EBAY_SYNC');
    assert.ok(syncMessage, 'Alle Titel abrufen synchronisiert die eBay-API');
    assert.strictEqual(syncMessage.options.unfulfilledOnly, false,
        'Auch erfüllte Bestellungen werden geladen (Titel + Status)');
    assert.ok(h.toasts.some((toast) => toast.msg.includes('eBay-API: 1')),
        'Toast nennt die Titel aus der eBay-API');
    assert.ok(h.fetchCalls.includes('/portal/ebayimport'), 'Portal wird weiterhin gelesen');
});

check('Bereits an eBay gemeldete Sendung wird automatisch erkannt, fremde Nummer bleibt offen', async () => {
    const tracking = '01906066268814';
    const h = createHarness({
        rows: [{ tracking, recipient: 'Tobias Runge', dataid: '1' }],
        orders: [{ orderId: '10-77', buyer: 'Tobias Runge', item: 'LEGO Set X', status: 'FULFILLED' }],
        fulfillments: [{
            orderId: '10-77',
            trackingNumber: tracking,
            carrier: 'DPD',
            fulfillmentId: 'F77',
            shippedDate: '2026-12-15T12:00:00.000Z'
        }]
    });

    // Der Abruf läuft automatisch beim Seitenaufbau (kein Klick nötig).
    h.setup();
    await wait(80);

    const statusCell = h.statusFor(tracking);
    assert.ok(statusCell.querySelector('.sp-ebay-reported-badge'), 'Automatisch als gemeldet erkannt');
    assert.strictEqual(statusCell.querySelector('.sp-ebay-row-btn'), null, 'Kein Melde-Knopf mehr');
    const persisted = h.messages.find((m) => m.type === 'SENDPILOT_EBAY_ADD_REPORTED');
    assert.ok(persisted, 'Erkannte Meldung wird ins Protokoll übernommen');
    assert.strictEqual(persisted.entry.trackingNumber, tracking);
    assert.strictEqual(persisted.entry.orderId, '10-77');

    // Erfüllte Bestellung, aber ANDERE Sendungsnummer -> Zeile bleibt offen.
    const h2 = createHarness({
        rows: [{ tracking: '01906066268813', recipient: 'Carlo Arachi', dataid: '1' }],
        orders: [{ orderId: '10-78', buyer: 'Carlo Arachi', item: 'LEGO Set Y', status: 'FULFILLED' }],
        fulfillments: [{
            orderId: '10-78',
            trackingNumber: '01906066260000',
            carrier: 'DPD',
            fulfillmentId: 'F78',
            shippedDate: '2026-12-15T12:00:00.000Z'
        }]
    });
    h2.setup();
    await wait(80);

    const openCell = h2.statusFor('01906066268813');
    assert.ok(openCell.querySelector('.sp-ebay-row-btn'), 'Fremde Sendungsnummer bleibt offen');
    assert.strictEqual(openCell.querySelector('.sp-ebay-reported-badge'), null);
    assert.ok(!h2.messages.some((m) => m.type === 'SENDPILOT_EBAY_ADD_REPORTED'),
        'Kein falscher Protokoll-Eintrag');
});

check('Reporting-Leiste bleibt strikt einzeilig ohne Umbruch', () => {
    const anchor = knsSource.indexOf('#sp-ebay-batch-bar {');
    const end = knsSource.indexOf('.sp-ebay-row-btn', anchor);
    assert.ok(anchor > 0 && end > anchor, 'Regel für die Reporting-Leiste muss existieren');
    const block = knsSource.slice(anchor, end);
    assert.ok(block.includes('display: flex'), 'Leiste nutzt Flex statt fester Knopfreihen');
    assert.ok(block.includes('flex-wrap: nowrap'), 'Leiste bleibt strikt einzeilig ohne Umbruch');
    assert.ok(!block.includes('flex-wrap: wrap'), 'Leiste darf nicht mehr umbrechen');
    assert.ok(block.includes('box-sizing: border-box'), 'Leiste rechnet Padding sauber in die Breite ein');
    assert.ok(block.includes('overflow: hidden'), 'Leiste läuft nicht horizontal über');
    assert.ok(block.includes('flex: 0 1 auto'), 'Einträge schrumpfen statt überzulaufen');
    assert.ok(block.includes('align-items: center'), 'Label und Knöpfe stehen auf einer Linie');
    assert.ok(!block.includes('grid-template-columns'), 'Keine festen Knopfreihen mehr');
    assert.ok(block.includes('margin-right: auto'), 'Info-Label steht links in derselben Zeile');
    assert.ok(block.includes('white-space: nowrap'), 'Knopftexte laufen einzeilig ohne Umbruch im Knopf');
});

check('Sammel-Leiste nutzt ruhige, neutrale Knöpfe statt Farbflächen', () => {
    const h = createHarness({ rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }] });
    h.setup();

    const css = h.doc.getElementById('sp-ebay-reporting-style').textContent;
    const barBlock = css.slice(css.indexOf('#sp-ebay-batch-bar'), css.indexOf('.sp-ebay-row-btn'));
    ['#2563eb', '#0f766e', '#7c3aed', '#0891b2', '#dcfce7', '#fef3c7', '#fcd34d'].forEach((color) => {
        assert.ok(!barBlock.includes(color), `Keine Farbfläche ${color} in der Sammel-Leiste`);
    });
    assert.ok(barBlock.includes('background: #fff;'), 'Leisten-Knöpfe sind neutral weiß');
    assert.ok(barBlock.includes('#sp-ebay-batch-open,'), 'Offene-Knopf teilt die neutrale Regel');
    assert.ok(barBlock.includes('#sp-ebay-batch-ship {'), 'Verschickt-Knopf teilt die neutrale Regel');
});

check('Absender-Spalte wird ausgeblendet, Status-Spalte steht vor den PDF-Aktionen', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    h.setup();
    await wait(20);

    const row = h.cellFor('01906066268541').closest('tr');
    const hidden = row.querySelectorAll('.sp-ebay-sender-hidden');
    assert.strictEqual(hidden.length, 1, 'genau eine Absender-Zelle wird ausgeblendet');
    assert.ok(hidden[0].textContent.includes('Andreas Stegmann'), 'ausgeblendet wird die Absender-Spalte');

    const statusCell = h.statusFor('01906066268541');
    assert.ok(statusCell, 'Status-Zelle muss existieren');
    const cells = Array.from(row.children);
    assert.strictEqual(cells.indexOf(statusCell), cells.length - 2,
        'Status-Spalte steht direkt vor der PDF-Aktionsspalte');
    assert.ok(cells[cells.length - 1].querySelector('a.openpdf'), 'PDF-Aktionen bleiben letzte Spalte');
});

check('Status-Kopfzeile wird ergänzt', () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    const table = h.doc.body.children[0];
    const container = h.doc.createElement('div');
    container.className = 'divgreyblock';
    const header = h.doc.createElement('table');
    header.setAttribute('class', 'listheader');
    const headerRow = h.doc.createElement('tr');
    ['Sendung', 'Datum', 'Absender', 'Empfänger', 'Gewicht', 'PDF'].forEach((label) => {
        const th = h.doc.createElement('th');
        th.textContent = label;
        headerRow.appendChild(th);
    });
    header.appendChild(headerRow);
    container.appendChild(header);
    container.appendChild(table);
    h.doc.body.appendChild(container);

    h.sandbox.insertEbayStatusHeader();
    h.sandbox.insertEbayStatusHeader();

    const added = header.querySelectorAll('.sp-ebay-status-header');
    assert.strictEqual(added.length, 1, 'Status-Kopfzelle wird nur einmal ergänzt');
    assert.ok(added[0].textContent.includes('eBay-Status'));
    const headerCells = Array.from(headerRow.children);
    assert.strictEqual(headerCells.indexOf(added[0]), headerCells.length - 2,
        'Status-Kopf steht vor der Aktionsspalte');
});

check('Titel-Knopf nur ohne Titel, Titel kommen aus API oder Melde-Protokoll', async () => {
    // 1) Titel aus dem Melde-Protokoll (gemeldete Bestellung, item gespeichert)
    const hReported = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        reported: [{
            orderId: '10-1',
            trackingNumber: '01906066268541',
            item: 'LEGO Star Wars 75375 Millennium Falcon',
            reportedAt: Date.now()
        }],
        orders: []
    });
    hReported.setup();
    await wait(20);
    // gemeldete Bestellung ist aus "offen" gefallen → Protokoll liefert den Titel
    const reportedCell = hReported.doc.querySelectorAll('.sp-ebay-article-cell')[0];
    assert.ok(reportedCell, 'Artikelspalte existiert');
    assert.ok(reportedCell.textContent.includes('LEGO Star Wars 75375 Millennium Falcon'),
        'Titel aus dem Melde-Protokoll wird angezeigt');
    assert.strictEqual(reportedCell.querySelector('.sp-ebay-title-btn'), null,
        'Bei vorhandenem Titel gibt es keinen Abruf-Knopf');

    // 2) Titel per Match → kein Knopf
    const hMatched = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        orders: [{ orderId: '10-1', buyer: 'Celina Knäbler', item: 'LEGO Set' }]
    });
    hMatched.setup();
    await wait(20);
    const matchedCell = hMatched.doc.querySelectorAll('.sp-ebay-article-cell')[0];
    assert.ok(matchedCell.textContent.includes('LEGO Set'));
    assert.strictEqual(matchedCell.querySelector('.sp-ebay-title-btn'), null,
        'Bei zugeordnetem Titel gibt es keinen Abruf-Knopf');

    // 3) Kein Titel → Knopf da, Klick ruft den Abruf erneut an
    const hOpen = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Niemand Bekannt', dataid: '1' }],
        portalRows: [],
        orders: []
    });
    hOpen.setup();
    await wait(20);
    // Automatischer Abruf fand nichts → Spalte manuell anlegen (ohne Treffer).
    hOpen.sandbox.addEbayArticleColumn([{ orderId: '10-x', buyer: 'Fremder Käufer', item: 'Anderes Set' }]);
    const openCell = hOpen.doc.querySelectorAll('.sp-ebay-article-cell')[0];
    assert.ok(openCell, 'Auch ohne Treffer gibt es eine Artikelzelle');
    const reloadButton = openCell.querySelector('.sp-ebay-title-btn');
    assert.ok(reloadButton, 'Ohne Titel braucht es den Abruf-Knopf');

    const callsBefore = hOpen.fetchCalls.length;
    reloadButton.click();
    await wait(40);

    assert.ok(hOpen.fetchCalls.length > callsBefore, '⟳ löst einen erneuten Abruf aus');
    assert.ok(hOpen.fetchCalls.slice(callsBefore).includes('/portal/ebayimport'),
        'Titel werden aus der Ebay-Import-Seite erneut abgerufen');
    assert.ok(hOpen.doc.querySelectorAll('.sp-ebay-article-cell')[0].querySelector('.sp-ebay-title-btn'),
        'Ohne neuen Titel bleibt der Abruf-Knopf erhalten');
});

check('Ohne gecachte eBay-Verkäufe erscheint keine Artikelspalte', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    h.setup();
    await wait(30);

    assert.strictEqual(h.doc.querySelectorAll('.sp-ebay-article-cell').length, 0);
});

check('Artikelspalte wird bei erneutem Laden nicht verdoppelt', () => {
    const orders = [{ orderId: '10-1', buyer: 'Celina Knäbler', item: 'LEGO Set' }];
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    h.sandbox.addEbayArticleColumn(orders);
    h.sandbox.addEbayArticleColumn(orders);

    const cells = h.doc.querySelectorAll('.sp-ebay-article-cell');
    assert.strictEqual(cells.length, 1);
    assert.ok(cells[0].textContent.includes('LEGO Set'));
});

check('Artikelspalte ergänzt auch die Kopfzeile der Paketscheinliste', () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    const table = h.doc.body.children[0];
    const container = h.doc.createElement('div');
    container.className = 'divgreyblock';
    const header = h.doc.createElement('table');
    header.setAttribute('class', 'listheader');
    const headerRow = h.doc.createElement('tr');
    ['Sendung', 'Datum', 'Absender', 'Empfänger', 'Gewicht', 'PDF'].forEach((label) => {
        const th = h.doc.createElement('th');
        th.textContent = label;
        headerRow.appendChild(th);
    });
    header.appendChild(headerRow);
    container.appendChild(header);
    container.appendChild(table);
    h.doc.body.appendChild(container);

    h.sandbox.addEbayArticleColumn([{ orderId: '10-1', buyer: 'Celina Knäbler', item: 'LEGO Set' }]);

    const added = header.querySelector('th.sp-ebay-article-header');
    assert.ok(added, 'Kopfzelle muss ergänzt werden');
    assert.ok(added.textContent.includes('Artikel'));
    const headerCells = headerRow.children;
    assert.strictEqual(headerCells[headerCells.length - 1].textContent, 'PDF', 'PDF bleibt letzte Spalte');
});

// --- Titel automatisch abrufen -------------------------------------------

check('Titel werden beim Seitenaufbau automatisch abgerufen (ohne Klick, ohne Toast-Spam)', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        orders: [{ orderId: '10-9', buyer: 'Celina Knäbler', item: 'LEGO Auto Set 4711' }]
    });

    h.setup();
    await wait(60);

    assert.ok(h.fetchCalls.includes('/portal/ebayimport'),
        'Portal wird ohne Klick gelesen');
    assert.ok(h.messages.some((m) => m.type === 'SENDPILOT_EBAY_SYNC'),
        'eBay-API wird ohne Klick synchronisiert');
    const cell = h.doc.querySelectorAll('.sp-ebay-article-cell')[0];
    assert.ok(cell && cell.textContent.includes('LEGO Auto Set 4711'),
        'Titel erscheint automatisch in der Artikelspalte');
    assert.ok(!h.toasts.some((toast) => toast.msg.includes('Titel werden geladen')),
        'Kein Lade- und kein Zusammenfassungs-Toast beim automatischen Abruf');
});

// --- Alle als verschickt markieren ----------------------------------------

check('Sammel-Leiste hat den Knopf "Alle als verschickt markieren"', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }]
    });

    h.setup();
    await wait(20);

    const button = h.doc.getElementById('sp-ebay-batch-ship');
    assert.ok(button, 'Verschickt-Knopf muss in der Sammel-Leiste existieren');
    assert.ok(button.textContent.includes('als verschickt markieren'));
    assert.ok(button.title.includes('nicht mehr abgerufen'), 'Tooltip erklärt die Wirkung');
});

check('Alle als verschickt markieren setzt das Badge und persistiert über die Extension', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ]
    });

    h.setup();
    await wait(20);
    await h.sandbox.markAllEbayShipped();
    await wait(20);

    assert.strictEqual(h.doc.querySelectorAll('.sp-ebay-shipped-badge').length, 2,
        'Beide offenen Zeilen tragen das Verschickt-Badge');
    assert.strictEqual(h.doc.querySelectorAll('.sp-ebay-row-btn').length, 0,
        'Kein Melde-Knopf mehr für verschickte Zeilen');
    assert.ok(h.shippedCalls.some((msg) => msg.type === 'SENDPILOT_EBAY_SET_SHIPPED'),
        'Markierung wird im Hintergrund persistiert');
    assert.ok(h.toasts.some((toast) => toast.msg.includes('als verschickt markiert')));
    assert.ok(h.shippedList.includes('01906066268541'), 'Normalisierte Nummer gespeichert');
});

check('Verschickt markierte Sendungen fallen aus Download und Melde-Dialog heraus', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '2' }
        ],
        orders: [
            { orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Set', quantity: 1 },
            { orderId: 'B', buyer: 'Andreas Stegmann', item: 'LEGO Figur', quantity: 1 }
        ],
        shipped: ['1234567890123456']
    });

    h.setup();
    await wait(20);

    // Download: nur die nicht verschickte Zeile
    const parcels = h.sandbox.selectNewEbayParcels();
    assert.deepStrictEqual(Array.from(parcels, (p) => p.trackingNumber), ['01906066268541'],
        'Verschickte Sendung wird nicht heruntergeladen');

    // Melde-Dialog: nur die nicht verschickte Zeile erscheint
    h.doc.getElementById('sp-ebay-batch-open').click();
    await wait(20);
    const rows = h.doc.querySelectorAll('.sp-ebay-modal-row');
    assert.strictEqual(rows.length, 1, 'Verschickte Sendung wird nicht zum Matching vorgeschlagen');
    assert.strictEqual(rows[0].dataset.tracking, '01906066268541');

    // Artikelspalte: keine eBay-Bestellung mehr vorgeschlagen, kein ⟳-Abruf
    const cells = Array.from(h.doc.querySelectorAll('.sp-ebay-article-cell'));
    const shippedCell = cells.find((cell) => cell.closest('tr').dataset
        && cell.closest('tr') === h.rowFor('1234567890123456').closest('tr'));
    assert.ok(shippedCell && shippedCell.dataset.confidence === 'shipped',
        'Verschickte Zeile bekommt keinen Bestellvorschlag');
    assert.strictEqual(shippedCell.querySelector('.sp-ebay-title-btn'), null);
    assert.strictEqual(shippedCell.textContent.trim(), '–');
});

check('Verschickt-Markierung lässt sich per Klick auf das Badge aufheben', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '1' }],
        shipped: ['01906066268541']
    });

    h.setup();
    await wait(20);

    const badge = h.statusFor('01906066268541').querySelector('.sp-ebay-shipped-badge');
    assert.ok(badge, 'Bereits markierte Zeile zeigt ✓ Verschickt');

    badge.click();
    await wait(20);

    const cell = h.statusFor('01906066268541');
    assert.strictEqual(cell.querySelector('.sp-ebay-shipped-badge'), null,
        'Markierung ist aufgehoben');
    assert.ok(cell.querySelector('.sp-ebay-row-btn'), 'Zeile ist wieder offen mit Melde-Knopf');
    assert.ok(h.shippedCalls.some((msg) => msg.shipped === false),
        'Entfernen wird im Hintergrund persistiert');
});

check('Automatischer eBay-Abgleich überspringt verschickt markierte Sendungen', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Tobias Runge', dataid: '1' }],
        orders: [{ orderId: '10-77', buyer: 'Tobias Runge', item: 'LEGO Set X', status: 'FULFILLED' }],
        fulfillments: [{
            orderId: '10-77',
            trackingNumber: '01906066268541',
            carrier: 'DPD',
            fulfillmentId: 'F77',
            shippedDate: '2026-12-15T12:00:00.000Z'
        }],
        shipped: ['01906066268541']
    });

    h.setup();
    await wait(80);

    const cell = h.statusFor('01906066268541');
    assert.ok(cell.querySelector('.sp-ebay-shipped-badge'),
        'Verschickte Zeile bleibt verschickt statt automatisch "Gemeldet"');
    assert.strictEqual(cell.querySelector('.sp-ebay-reported-badge'), null);
    assert.ok(!h.messages.some((m) => m.type === 'SENDPILOT_EBAY_ADD_REPORTED'),
        'Kein automatischer Protokoll-Eintrag für verschickte Sendung');
});

check('Batch-Druck und -Download übergeben den eBay-Auktionstitel an processLabelPdf', async () => {
    const h = createHarness({
        rows: [
            { tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '101' },
            { tracking: '1234567890123456', recipient: 'Andreas Stegmann', dataid: '102' },
            { tracking: '12345678901', recipient: 'Unbekannt Person', dataid: '103' }
        ],
        orders: [
            { orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Star Wars 75288 AT-AT', quantity: 1 },
            {
                orderId: 'B',
                buyer: 'Andreas Stegmann',
                item: 'LEGO Technic 42115',
                lineItems: [
                    { lineItemId: '1', quantity: 2, title: 'LEGO Technic 42115' },
                    { lineItemId: '2', quantity: 1, title: 'LEGO Speed Champions 76906' }
                ]
            }
        ]
    });

    h.setup();
    await wait(40);

    await h.sandbox.printNewEbayLabels();
    assert.strictEqual(h.processedOptions.length, 3);
    assert.strictEqual(h.processedOptions[0] && h.processedOptions[0].title, 'LEGO Star Wars 75288 AT-AT');
    assert.strictEqual(h.processedOptions[1] && h.processedOptions[1].title, '2x LEGO Technic 42115 | LEGO Speed Champions 76906');
    assert.strictEqual(h.processedOptions[2], null);

    h.processedOptions.length = 0;
    await h.sandbox.downloadNewEbayLabels();
    assert.strictEqual(h.processedOptions.length, 3);
    assert.strictEqual(h.processedOptions[0] && h.processedOptions[0].title, 'LEGO Star Wars 75288 AT-AT');
});

check('resolveEbayTitleForPdf findet Titel auch über pdfDataId im Melde-Protokoll', async () => {
    const h = createHarness({
        rows: [],
        reported: [
            {
                orderId: '10-999',
                trackingNumber: '01906066268541',
                pdfDataId: '555123',
                item: 'LEGO Ideas 21335 Motorisierter Leuchtturm',
                reportedAt: '2026-12-20T10:00:00.000Z'
            }
        ]
    });

    const title = await h.sandbox.resolveEbayTitleForPdf('555123', null);
    assert.strictEqual(title, 'LEGO Ideas 21335 Motorisierter Leuchtturm');
});

check('Titel wird tab-übergreifend über localStorage für showfile.aspx gemerkt', async () => {
    const h = createHarness({
        rows: [{ tracking: '01906066268541', recipient: 'Celina Knäbler', dataid: '777888' }],
        orders: [{ orderId: 'A', buyer: 'Celina Knäbler', item: 'LEGO Technic 42143 Ferrari Daytona SP3' }]
    });

    h.setup();
    await wait(40);

    // Simuliere neuen Tab (showfile.aspx): nur localStorage und dataid vorhanden, keine Tabelle
    const rawMap = h.sandbox.localStorage.getItem('kns_powertools_pdf_titles');
    assert.ok(rawMap, 'localStorage muss den PDF-Titel-Cache enthalten');
    const parsed = JSON.parse(rawMap);
    assert.strictEqual(parsed['777888'], 'LEGO Technic 42143 Ferrari Daytona SP3');

    const resolvedWithoutParcel = await h.sandbox.resolveEbayTitleForPdf('777888', null);
    assert.strictEqual(resolvedWithoutParcel, 'LEGO Technic 42143 Ferrari Daytona SP3');
});

// --- eBay-Import-Tabelle: Paketschein-Spalten, Filter & Sortierung -----------
function importTestRows() {
    return [
        {
            account: 'plu84477',
            buyer: 'Felix Plmpe',
            article: 'LEGO 43237 Blumentopf',
            imported: '17.12.2026 14:28',
            paid: '16.12.2026 17:29'
        },
        {
            account: 'usedthings0905',
            buyer: 'Marco Eissner',
            article: 'LEGO 77072 Knochen-Schali',
            imported: '21.12.2026 05:20',
            paid: '20.12.2026 15:09'
        },
        {
            account: 'kunde3',
            buyer: 'Alexander Rossner',
            article: 'LEGO 40906 Sushi',
            imported: '31.12.2026 15:00',
            paid: '30.12.2026 12:00'
        }
    ];
}

check('parseKnsDateTime liest deutsche Portal-Datumsangaben', () => {
    const h = createHarness();

    assert.strictEqual(
        h.sandbox.parseKnsDateTime('31.12.2026 20:11'),
        new Date(2026, 11, 31, 20, 11).getTime()
    );
    assert.strictEqual(
        h.sandbox.parseKnsDateTime('20.12.2026'),
        new Date(2026, 11, 20, 0, 0).getTime()
    );
    assert.strictEqual(h.sandbox.parseKnsDateTime(''), 0);
});

check('parsePortalParcels liest Sendungsnummer, Datum, Empfänger, Gewicht und PDF-dataid', () => {
    const h = createHarness();
    const doc = new FakeDocument();
    appendParcelRow(doc, {
        tracking: '01906066269058',
        date: '31.12.2026 20:11',
        recipient: 'Alexander Rossner',
        weight: '2,00',
        dataid: '137208'
    });

    const parcels = h.sandbox.parsePortalParcels(doc);
    assert.strictEqual(parcels.length, 1);
    assert.deepStrictEqual(JSON.parse(JSON.stringify(parcels[0])), {
        trackingNumber: '01906066269058',
        date: '31.12.2026 20:11',
        sender: 'Herr Andreas Stegmann',
        recipient: 'Alexander Rossner',
        weight: '2,00',
        dataid: '137208'
    });
});

check('fetchPortalParcels lädt alle Seiten über overviewprovider.aspx', async () => {
    const h = createHarness({
        parcelPages: [
            [{ trackingNumber: 'TRACK-2', recipient: 'Neu Kunde', dataid: '2' }],
            [{ trackingNumber: 'TRACK-1', recipient: 'Alt Kunde', dataid: '1' }]
        ]
    });

    const parcels = await h.sandbox.fetchPortalParcels();
    assert.strictEqual(parcels.length, 2);
    assert.strictEqual(parcels[0].trackingNumber, 'TRACK-2');
    assert.strictEqual(parcels[1].trackingNumber, 'TRACK-1');

    assert.strictEqual(h.postCalls.length, 2);
    assert.ok(h.postCalls[0].url.includes('/portal/ajax/overviewprovider.aspx'));
    assert.strictEqual(h.postCalls[0].method, 'POST');
    assert.ok(h.postCalls[0].body.includes('aktion=getpaketscheine'));
    assert.ok(h.postCalls[0].body.includes('sort=datum_desc'));
    assert.ok(h.postCalls[0].body.includes('page=1'));
    assert.ok(h.postCalls[1].body.includes('page=2'));
});

check('matchImportParcels ordnet per Empfängername zu (exakt, fuzzy, keiner)', () => {
    const h = createHarness();
    const parcels = [
        { trackingNumber: '01906066269058', recipient: ' Alexander Rossner', dataid: '137208' },
        { trackingNumber: '1234567890123456', recipient: 'Michael Tubbesing', dataid: '9' }
    ];

    const exact = h.sandbox.matchImportParcels(parcels, { buyer: 'Alexander Rossner' });
    assert.strictEqual(exact.parcel.trackingNumber, '01906066269058');

    const fuzzy = h.sandbox.matchImportParcels(parcels, { buyer: 'M Tubbesing' });
    assert.strictEqual(fuzzy.parcel.trackingNumber, '1234567890123456');

    const none = h.sandbox.matchImportParcels(parcels, { buyer: 'Niemand Anders' });
    assert.strictEqual(none.parcel, null);
});

check('eBay-Import-Tabelle bekommt Paketschein-Spalten, PDF-Aktionen und Scroll-Box', async () => {
    const h = createHarness({
        currentPath: '/portal/ebayimport',
        importRows: importTestRows(),
        reported: [
            {
                orderId: '07-15638-50199',
                trackingNumber: '01906066269058',
                carrier: 'DPD',
                reportedAt: '2026-12-31T19:11:00.000Z'
            }
        ],
        parcelPages: [[
            { trackingNumber: '01906066269058', date: '31.12.2026 20:11', recipient: 'Alexander Rossner', weight: '2,00', dataid: '137208' },
            { trackingNumber: '01906066269057', date: '31.12.2026 15:57', recipient: 'Felix Plmpe', weight: '4,00', dataid: '137207' }
        ]]
    });

    h.setupImport();
    await wait(50);

    const bar = h.doc.getElementById('sp-ebay-import-bar');
    assert.ok(bar, 'Filterleiste muss existieren');
    assert.ok(h.doc.getElementById('sp-ei-search'), 'Suchfeld muss existieren');
    assert.ok(h.doc.getElementById('sp-ei-status'), 'Statusfilter muss existieren');
    assert.ok(h.doc.getElementById('sp-ei-sort'), 'Sortierung muss existieren');
    assert.ok(h.doc.getElementById('sp-ei-columns-btn'), 'Spalten-Knopf muss existieren');

    const ctx = h.sandbox.ebayImportContext();
    assert.ok(ctx.container.classList.contains('sp-ebay-scroll'), 'Tabelle liegt in der Scroll-Box');
    assert.strictEqual(bar.parentElement, ctx.container.parentElement, 'Leiste sitzt über der Tabelle');

    const batchBar = h.doc.getElementById('sp-ebay-batch-bar');
    assert.ok(batchBar, 'eBay-Reporting-Leiste muss auch auf der Import-Seite existieren');
    assert.strictEqual(batchBar.parentElement, ctx.container.parentElement, 'Reporting-Leiste sitzt über der Tabelle');
    assert.ok(batchBar.querySelector('#sp-ebay-batch-print-report'), 'Drucken-&-melden-Knopf muss vorhanden sein');
    assert.ok(batchBar.querySelector('#sp-ebay-batch-open'), 'Melden-Knopf muss vorhanden sein');

    const headerTable = ctx.headerTable;
    const trackingHeader = headerTable.querySelector('.sp-ei-header.sp-ei-col-tracking');
    const pdfHeader = headerTable.querySelector('.sp-ei-header.sp-ei-col-pdf');
    assert.ok(trackingHeader, 'Kopfzeile hat Sendungsnummer-Spalte');
    assert.ok(pdfHeader, 'Kopfzeile hat PDF/Status-Spalte');
    assert.strictEqual(trackingHeader.textContent, 'Sendungsnummer');
    assert.strictEqual(pdfHeader.textContent, 'PDF / Status');

    const rows = h.sandbox.collectEbayImportRows(ctx.bodyTable);
    assert.strictEqual(rows.length, 3);
    const rowForBuyer = (name) => rows.find((row) => row.__spEbayImportMeta.info.buyer === name);

    const rossner = rowForBuyer('Alexander Rossner');
    const trackingCell = rossner.querySelector('.sp-ei-cell.sp-ei-col-tracking');
    assert.ok(trackingCell.textContent.includes('01906066269058'));
    assert.ok(trackingCell.textContent.includes('DPD'));
    assert.ok(rossner.querySelector('.sp-ei-col-date').textContent.includes('31.12.2026 20:11'));
    assert.strictEqual(rossner.querySelector('.sp-ei-col-weight').textContent, '2,00 kg');

    const pdfCell = rossner.querySelector('.sp-ei-col-pdf');
    assert.strictEqual(pdfCell.querySelector('.sp-ei-status').textContent, '✓ Gemeldet');
    assert.ok(pdfCell.querySelector('.sp-ei-status-reported'));
    const openLink = pdfCell.querySelector('.sp-ei-pdf-open');
    assert.ok(openLink, 'PDF-Link muss vorhanden sein');
    assert.ok(openLink.getAttribute('href').includes('dataid=137208'));

    pdfCell.querySelector('.sp-ei-pdf-print').click();
    assert.strictEqual(h.printCalls.length, 1);
    assert.strictEqual(h.printCalls[0].dataid, '137208');
    assert.strictEqual(h.printCalls[0].mode, 'a4_centered');
    pdfCell.querySelector('.sp-ei-pdf-a4').click();
    pdfCell.querySelector('.sp-ei-pdf-a6').click();
    assert.strictEqual(h.downloadCalls.length, 2);
    assert.strictEqual(h.downloadCalls[0].mode, 'a4_centered');
    assert.strictEqual(h.downloadCalls[1].mode, 'a6_label');

    const felix = rowForBuyer('Felix Plmpe');
    assert.ok(felix.querySelector('.sp-ei-col-tracking').textContent.includes('01906066269057'));
    const felixPdf = felix.querySelector('.sp-ei-col-pdf');
    assert.strictEqual(felixPdf.querySelector('.sp-ei-status').textContent, 'offen');
    const felixReport = felixPdf.querySelector('.sp-ei-report');
    assert.ok(felixReport, 'Offener Paketschein braucht einen Melden-Knopf');
    assert.strictEqual(pdfCell.querySelector('.sp-ei-report'), null, 'Gemeldeter Paketschein braucht keinen Melden-Knopf');
    felixReport.click();
    const modal = h.doc.getElementById('sp-ebay-batch-modal');
    assert.ok(modal, 'Melde-Dialog muss sich öffnen lassen');
    assert.strictEqual(modal.style.display, 'flex');
    assert.strictEqual(modal.dataset.focusTracking, '01906066269057');
    modal.querySelector('.sp-ebay-batch-close').click();
    assert.strictEqual(modal.style.display, 'none');

    const marco = rowForBuyer('Marco Eissner');
    assert.ok(marco.querySelector('.sp-ei-col-tracking').textContent.includes('–'));
    assert.strictEqual(marco.querySelector('.sp-ei-col-pdf').querySelector('.sp-ei-status'), null);
    assert.ok(bar.querySelector('.sp-ei-info').textContent.includes('2 von 3 Verkäufen'));
});

check('eBay-Import-Tabelle: Filter, Sortierung und Spaltenausblendung', async () => {
    const h = createHarness({
        currentPath: '/portal/ebayimport',
        importRows: importTestRows(),
        parcelPages: [[
            { trackingNumber: '01906066269058', date: '31.12.2026 20:11', recipient: 'Alexander Rossner', weight: '2,00', dataid: '137208' }
        ]]
    });

    h.setupImport();
    await wait(50);

    const ctx = h.sandbox.ebayImportContext();
    const rows = () => h.sandbox.collectEbayImportRows(ctx.bodyTable);
    const visibleRows = () => rows().filter((row) => !row.classList.contains('sp-ei-row-hidden'));

    const search = h.doc.getElementById('sp-ei-search');
    search.value = 'rossner';
    search.dispatchEvent({ type: 'input' });
    assert.strictEqual(visibleRows().length, 1);
    assert.ok(visibleRows()[0].querySelector('.sp-ei-col-tracking').textContent.includes('01906066269058'));

    search.value = '';
    search.dispatchEvent({ type: 'input' });
    assert.strictEqual(visibleRows().length, 3);

    const status = h.doc.getElementById('sp-ei-status');
    status.value = 'noparcel';
    status.dispatchEvent({ type: 'change' });
    assert.strictEqual(visibleRows().length, 2);
    status.value = 'parcel';
    status.dispatchEvent({ type: 'change' });
    assert.strictEqual(visibleRows().length, 1);
    status.value = '';
    status.dispatchEvent({ type: 'change' });
    assert.strictEqual(visibleRows().length, 3);

    const names = () => rows().map((row) => row.__spEbayImportMeta.info.buyer).join('|');
    // Neueste oben ist die Standard-Sortierung.
    assert.strictEqual(h.doc.getElementById('sp-ei-sort').value, 'newest');
    assert.strictEqual(names(), 'Alexander Rossner|Marco Eissner|Felix Plmpe');

    const sort = h.doc.getElementById('sp-ei-sort');
    sort.value = 'standard';
    sort.dispatchEvent({ type: 'change' });
    assert.strictEqual(names(), 'Felix Plmpe|Marco Eissner|Alexander Rossner');

    sort.value = 'newest';
    sort.dispatchEvent({ type: 'change' });
    assert.strictEqual(names(), 'Alexander Rossner|Marco Eissner|Felix Plmpe');

    const toggle = h.doc.querySelector('.sp-ei-col-toggle-buyer');
    assert.ok(toggle, 'Spalten-Schalter für Käufer muss existieren');
    toggle.checked = false;
    toggle.dispatchEvent({ type: 'change' });
    const buyerCells = h.doc.querySelectorAll('.sp-ei-col-buyer');
    assert.ok(buyerCells.length >= 4, 'Kopfzeile plus drei Verkaufszeilen');
    assert.ok(buyerCells.every((cell) => cell.classList.contains('sp-ei-col-hidden')));
    assert.ok(h.sandbox.localStorage.getItem('sp_ebay_import_hidden_cols').includes('buyer'));

    h.sandbox.setEbayImportColumnHidden('buyer', false);
    assert.ok(buyerCells.every((cell) => !cell.classList.contains('sp-ei-col-hidden')));
    assert.strictEqual(toggle.checked, true);
});

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
(async () => {
    let failed = 0;
    for (const test of tests) {
        try {
            await test.fn();
            passed += 1;
            console.log(`  ok  ${test.name}`);
        } catch (error) {
            failed += 1;
            console.error(`  FAIL ${test.name}`);
            console.error(error && error.stack ? error.stack : error);
        }
    }
    console.log(`\n${passed} Tests bestanden${failed ? `, ${failed} fehlgeschlagen` : ''}.`);
    if (failed > 0) process.exitCode = 1;
})();
