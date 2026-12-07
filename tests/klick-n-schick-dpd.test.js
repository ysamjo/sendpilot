/* Selbsttests für Multi-Paket-DPD-Vorauswahl in src/klick-n-schick.js - Aufruf: node tests/klick-n-schick-dpd.test.js */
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

console.log('SendPilot klick-n-schick.js (Multi-Paket DPD)');

// setupAlwaysDpd direkt aus src/klick-n-schick.js laden, damit die echte Implementierung getestet wird
const knsSource = fs.readFileSync(path.join(__dirname, '..', 'src', 'klick-n-schick.js'), 'utf8');
const startMarker = '// --- 10. FEATURE: Immer DPD als Versanddienstleister vorauswählen ---';
const endMarker = '// --- 10.5 FEATURE:';
const startIdx = knsSource.indexOf(startMarker);
const endIdx = knsSource.indexOf(endMarker, startIdx);
assert.ok(startIdx !== -1 && endIdx !== -1, 'setupAlwaysDpd-Block in src/klick-n-schick.js nicht gefunden');
const dpdBlock = knsSource.slice(startIdx, endIdx);

class FakeClassList {
    constructor(initial = []) {
        this._set = new Set(initial);
    }
    contains(cls) { return this._set.has(cls); }
    add(cls) { this._set.add(cls); }
    remove(cls) { this._set.delete(cls); }
}

class FakeElement {
    constructor(tag, { id = '', classes = [], attrs = {}, text = '', name = '', type = '', value = '', checked = false, disabled = false, onClickFn = null } = {}) {
        this.tagName = tag.toUpperCase();
        this.id = id;
        this.classList = new FakeClassList(classes);
        this.attrs = { ...attrs };
        this.innerText = text;
        this.textContent = text;
        this.name = name;
        this.type = type;
        this.value = value;
        this.checked = checked;
        this.disabled = disabled;
        this.dataset = {};
        this.children = [];
        this.parentElement = null;
        this.clickCount = 0;
        this.events = [];
        this._onClickFn = onClickFn;
    }

    appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
    }

    getAttribute(name) {
        return Object.prototype.hasOwnProperty.call(this.attrs, name) ? this.attrs[name] : null;
    }

    matches(selector) {
        return selector.split(',').map((s) => s.trim()).some((part) => {
            if (part === '#kns-powertools-modal') return this.id === 'kns-powertools-modal';
            if (part === 'div.methodesitem') return this.tagName === 'DIV' && this.classList.contains('methodesitem');
            if (part === 'input[type="radio"]') return this.tagName === 'INPUT' && this.type === 'radio';
            if (part === 'input[type="checkbox"][id*="dpd" i]') {
                return this.tagName === 'INPUT' && this.type === 'checkbox' && this.id.toLowerCase().includes('dpd');
            }
            if (part === 'label') return this.tagName === 'LABEL';
            if (part === 'td' || part === 'tr' || part === 'li' || part === 'div') return this.tagName === part.toUpperCase();
            if (part === '[id*="divMethoden"]') return this.id.includes('divMethoden');
            const labelForMatch = part.match(/^label\[for="(.+)"\]$/);
            if (labelForMatch) {
                return this.tagName === 'LABEL' && this.attrs.for === labelForMatch[1].replace(/\\/g, '');
            }
            return false;
        });
    }

    closest(selector) {
        let cur = this;
        while (cur) {
            if (cur.matches(selector)) return cur;
            cur = cur.parentElement;
        }
        return null;
    }

    querySelectorAll(selector) {
        const res = [];
        const walk = (node) => {
            for (const child of node.children) {
                if (child.matches(selector)) res.push(child);
                walk(child);
            }
        };
        walk(this);
        return res;
    }

    querySelector(selector) {
        return this.querySelectorAll(selector)[0] || null;
    }

    click() {
        this.clickCount += 1;
        if (this._onClickFn) this._onClickFn(this);
    }

    dispatchEvent(evt) {
        this.events.push(evt.type);
    }
}

function createHarness(root, { alwaysDpd = true } = {}) {
    const toasts = [];
    const timers = [];
    const sandbox = {
        config: { alwaysDpd },
        document: {
            body: root,
            querySelectorAll: (sel) => root.querySelectorAll(sel),
            querySelector: (sel) => root.querySelector(sel),
        },
        Event: class FakeEvent {
            constructor(type, opts) {
                this.type = type;
                this.opts = opts;
            }
        },
        showToast: (msg, type, duration) => toasts.push({ msg, type, duration }),
        setTimeout: (fn, delay) => {
            const id = timers.length + 1;
            timers.push({ id, fn, delay, cleared: false });
            return id;
        },
        clearTimeout: (id) => {
            const entry = timers.find((t) => t.id === id);
            if (entry) entry.cleared = true;
        },
    };
    vm.createContext(sandbox);
    vm.runInContext(`${dpdBlock}\nthis.setupAlwaysDpd = setupAlwaysDpd;`, sandbox);
    return {
        run: () => sandbox.setupAlwaysDpd(),
        toasts,
        timers,
    };
}

function createMethodTile({ carrier, selected = false, radioName = '', postBack = false, onSelect = null }) {
    const tile = new FakeElement('div', {
        classes: selected ? ['methodesitem', 'methodesitem_sel'] : ['methodesitem'],
        text: `${carrier} Paket 6,95 €`,
        attrs: postBack ? { onclick: `__doPostBack('${radioName || carrier}','')` } : {},
    });
    const radio = new FakeElement('input', {
        type: 'radio',
        name: radioName,
        value: carrier.toLowerCase(),
        checked: selected,
    });
    tile.appendChild(radio);
    tile._onClickFn = () => {
        if (onSelect) {
            onSelect(tile, radio);
        } else {
            // Standard-Verhalten ohne PostBack: Gruppe umschalten
            const siblings = tile.parentElement ? tile.parentElement.querySelectorAll('div.methodesitem') : [];
            siblings.forEach((s) => {
                const r = s.querySelector('input[type="radio"]');
                if (!radioName || (r && r.name === radioName)) {
                    s.classList.remove('methodesitem_sel');
                    if (r) r.checked = false;
                }
            });
            tile.classList.add('methodesitem_sel');
            radio.checked = true;
        }
    };
    return { tile, radio };
}

check('Mehrere Pakete in getrennten Containern: Paket 1 DPD, Paket 2 & 3 GLS -> alle werden DPD', () => {
    const root = new FakeElement('body');
    const pkg1 = new FakeElement('div', { id: 'ContentPlaceHolder1_divMethoden' });
    const pkg2 = new FakeElement('div', { id: 'ContentPlaceHolder1_rptPakete_divMethoden_1' });
    const pkg3 = new FakeElement('div', { id: 'ContentPlaceHolder1_rptPakete_divMethoden_2' });
    root.appendChild(pkg1);
    root.appendChild(pkg2);
    root.appendChild(pkg3);

    const p1Gls = createMethodTile({ carrier: 'GLS', selected: false, radioName: 'pkg1' });
    const p1Dpd = createMethodTile({ carrier: 'DPD', selected: true, radioName: 'pkg1' });
    pkg1.appendChild(p1Gls.tile);
    pkg1.appendChild(p1Dpd.tile);

    const p2Gls = createMethodTile({ carrier: 'GLS', selected: true, radioName: 'pkg2' });
    const p2Dpd = createMethodTile({ carrier: 'DPD', selected: false, radioName: 'pkg2' });
    pkg2.appendChild(p2Gls.tile);
    pkg2.appendChild(p2Dpd.tile);

    const p3Gls = createMethodTile({ carrier: 'GLS', selected: true, radioName: 'pkg3' });
    const p3Dpd = createMethodTile({ carrier: 'DPD', selected: false, radioName: 'pkg3' });
    pkg3.appendChild(p3Gls.tile);
    pkg3.appendChild(p3Dpd.tile);

    const h = createHarness(root);
    h.run();

    assert.strictEqual(p1Dpd.tile.clickCount, 0, 'Paket 1 war bereits DPD');
    assert.strictEqual(p2Dpd.tile.clickCount, 1, 'Paket 2 muss auf DPD geklickt werden');
    assert.strictEqual(p3Dpd.tile.clickCount, 1, 'Paket 3 muss auf DPD geklickt werden');
    assert.strictEqual(p2Dpd.radio.checked, true);
    assert.strictEqual(p3Dpd.radio.checked, true);
    assert.ok(h.toasts[0].msg.includes('2 Pakete'));
});

check('Mehrere Pakete in EINEM #ContentPlaceHolder1_divMethoden mit eigenen Radio-Namen', () => {
    const root = new FakeElement('body');
    const singleContainer = new FakeElement('div', { id: 'ContentPlaceHolder1_divMethoden' });
    root.appendChild(singleContainer);

    const p1Dpd = createMethodTile({ carrier: 'DPD', selected: true, radioName: 'ctl00$pkg0' });
    const p1Gls = createMethodTile({ carrier: 'GLS', selected: false, radioName: 'ctl00$pkg0' });
    const p2Gls = createMethodTile({ carrier: 'GLS', selected: true, radioName: 'ctl00$pkg1' });
    const p2Dpd = createMethodTile({ carrier: 'DPD', selected: false, radioName: 'ctl00$pkg1' });

    singleContainer.appendChild(p1Dpd.tile);
    singleContainer.appendChild(p1Gls.tile);
    singleContainer.appendChild(p2Gls.tile);
    singleContainer.appendChild(p2Dpd.tile);

    const h = createHarness(root);
    h.run();

    assert.strictEqual(p1Dpd.tile.clickCount, 0);
    assert.strictEqual(p2Dpd.tile.clickCount, 1, 'Paket 2 im selben Container muss trotzdem DPD wählen');
    assert.strictEqual(p2Dpd.radio.checked, true);
});

check('ASP.NET __doPostBack: wählt Pakete sequentiell statt parallele PostBacks zu verlieren', () => {
    const root = new FakeElement('body');
    const pkg1 = new FakeElement('div', { id: 'pkg1' });
    const pkg2 = new FakeElement('div', { id: 'pkg2' });
    root.appendChild(pkg1);
    root.appendChild(pkg2);

    const p1Gls = createMethodTile({ carrier: 'GLS', selected: true, radioName: 'pb1', postBack: true });
    const p1Dpd = createMethodTile({
        carrier: 'DPD',
        selected: false,
        radioName: 'pb1',
        postBack: true,
        onSelect: (tile, radio) => {
            p1Gls.tile.classList.remove('methodesitem_sel');
            p1Gls.radio.checked = false;
            tile.classList.add('methodesitem_sel');
            radio.checked = true;
        },
    });
    pkg1.appendChild(p1Gls.tile);
    pkg1.appendChild(p1Dpd.tile);

    const p2Gls = createMethodTile({ carrier: 'GLS', selected: true, radioName: 'pb2', postBack: true });
    const p2Dpd = createMethodTile({
        carrier: 'DPD',
        selected: false,
        radioName: 'pb2',
        postBack: true,
        onSelect: (tile, radio) => {
            p2Gls.tile.classList.remove('methodesitem_sel');
            p2Gls.radio.checked = false;
            tile.classList.add('methodesitem_sel');
            radio.checked = true;
        },
    });
    pkg2.appendChild(p2Gls.tile);
    pkg2.appendChild(p2Dpd.tile);

    const h = createHarness(root);
    h.run();

    assert.strictEqual(p1Dpd.tile.clickCount, 1, 'Erster Durchlauf klickt Paket 1');
    assert.strictEqual(p2Dpd.tile.clickCount, 0, 'Paket 2 wartet auf Abschluss von PostBack 1');
    assert.strictEqual(h.timers.length, 1, 'Fallback-Timer für nächstes Paket wurde geplant');

    // Simuliere Abschluss von PostBack 1 (Timer oder MutationObserver feuert erneut)
    h.timers[0].fn();

    assert.strictEqual(p1Dpd.tile.clickCount, 1);
    assert.strictEqual(p2Dpd.tile.clickCount, 1, 'Zweiter Durchlauf klickt Paket 2');
});

check('ASP.NET __doPostBack direkt am Radio-Input: klickt Radio statt nur Wrapper-Tile', () => {
    const root = new FakeElement('body');
    const pkg1 = new FakeElement('div', { id: 'pkg1' });
    root.appendChild(pkg1);

    const p1Gls = createMethodTile({ carrier: 'GLS', selected: true, radioName: 'rpb1' });
    const tile = new FakeElement('div', { classes: ['methodesitem'], text: 'DPD 4,76 €' });
    const radio = new FakeElement('input', {
        type: 'radio',
        name: 'rpb1',
        value: 'dpd',
        checked: false,
        attrs: { onclick: "javascript:setTimeout('__doPostBack(\\'rpb1\\',\\'\\')', 0)" },
        onClickFn: () => {
            p1Gls.tile.classList.remove('methodesitem_sel');
            p1Gls.radio.checked = false;
            tile.classList.add('methodesitem_sel');
            radio.checked = true;
        },
    });
    tile.appendChild(radio);
    pkg1.appendChild(p1Gls.tile);
    pkg1.appendChild(tile);

    const h = createHarness(root);
    h.run();

    assert.strictEqual(radio.clickCount, 1, 'Radio mit PostBack-Handler muss direkt geklickt werden');
    assert.strictEqual(tile.clickCount, 0, 'Wrapper-Tile ohne Handler darf nicht statt Radio geklickt werden');
    assert.strictEqual(radio.checked, true, 'DPD-Radio muss danach aktiv sein');
});

check('Plain Radio-Gruppen ohne div.methodesitem (z. B. Tabellen-Zeilen mit Label)', () => {
    const root = new FakeElement('body');
    const row1 = new FakeElement('tr');
    const r1Gls = new FakeElement('input', { type: 'radio', name: 'carrier_0', id: 'c0_gls', value: '1', checked: true });
    const l1Gls = new FakeElement('label', { attrs: { for: 'c0_gls' }, text: 'GLS 4,88 €' });
    const r1Dpd = new FakeElement('input', { type: 'radio', name: 'carrier_0', id: 'c0_dpd', value: '2', checked: false });
    const l1Dpd = new FakeElement('label', { attrs: { for: 'c0_dpd' }, text: 'DPD 4,76 €' });
    row1.appendChild(r1Gls); row1.appendChild(l1Gls); row1.appendChild(r1Dpd); row1.appendChild(l1Dpd);

    const row2 = new FakeElement('tr');
    const r2Gls = new FakeElement('input', { type: 'radio', name: 'carrier_1', id: 'c1_gls', value: '1', checked: true });
    const l2Gls = new FakeElement('label', { attrs: { for: 'c1_gls' }, text: 'GLS 4,88 €' });
    const r2Dpd = new FakeElement('input', { type: 'radio', name: 'carrier_1', id: 'c1_dpd', value: '2', checked: false });
    const l2Dpd = new FakeElement('label', { attrs: { for: 'c1_dpd' }, text: 'DPD 4,76 €' });
    row2.appendChild(r2Gls); row2.appendChild(l2Gls); row2.appendChild(r2Dpd); row2.appendChild(l2Dpd);

    root.appendChild(row1);
    root.appendChild(row2);

    const h = createHarness(root);
    h.run();

    assert.strictEqual(r1Dpd.checked, true, 'Paket 1 Radio auf DPD gesetzt');
    assert.strictEqual(r2Dpd.checked, true, 'Paket 2 Radio auf DPD gesetzt');
});

check('Eigenes Einstellungs-Modal (#kns-powertools-modal) wird ignoriert', () => {
    const root = new FakeElement('body');
    const modal = new FakeElement('div', { id: 'kns-powertools-modal' });
    const modalCb = new FakeElement('input', { type: 'checkbox', id: 'cfg_alwaysDpd', checked: false });
    modal.appendChild(modalCb);
    root.appendChild(modal);

    const h = createHarness(root);
    h.run();

    assert.strictEqual(modalCb.checked, false, 'Checkbox im eigenen Modal darf nicht automatisch angehakt werden');
});

console.log(`\n${passed} Tests bestanden.`);
