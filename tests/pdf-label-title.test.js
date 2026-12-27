/* Selbsttests für den eBay-Auktionstitel am PDF-Rand (mit echtem pdf-lib)
 * Prüft sowohl die Chrome-Extension (src/klick-n-schick.js) als auch den
 * Android-Adapter (android/app/src/main/assets/app-adapter.js).
 * Aufruf: node tests/pdf-label-title.test.js
 */
'use strict';

const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

const ROOT = path.join(__dirname, '..');
const PDFLib = require(path.join(ROOT, 'src', 'vendor', 'pdf-lib.min.js'));
const knsSource = fs.readFileSync(path.join(ROOT, 'src', 'klick-n-schick.js'), 'utf8');
assert.ok(PDFLib && PDFLib.PDFDocument, 'PDFLib muss geladen sein');

// ---------------------------------------------------------------------------
// Abschnitt 10.5 aus src/klick-n-schick.js im selben JS-Realm laden
// (pdf-lib prüft Array-Instanzen via instanceof Array)
// ---------------------------------------------------------------------------
const startMarker = '// --- 10.5 FEATURE: Paketschein-Zuschnitt & Druck-Engine (pdf-lib) ---';
const endMarker = 'async function fetchPdfBuffer(url)';
const startIdx = knsSource.indexOf(startMarker);
const endIdx = knsSource.indexOf(endMarker, startIdx);
assert.ok(startIdx !== -1 && endIdx !== -1, 'Abschnitt 10.5 in src/klick-n-schick.js nicht gefunden');
const pdfBlock = knsSource.slice(startIdx, endIdx);

const knsSandbox = new Function(
    'loadPdfLib',
    `${pdfBlock}\nreturn { processLabelPdf, sanitizePdfText, wrapPdfText };`
)(async () => PDFLib);

// ---------------------------------------------------------------------------
// Android-Adapter mit echtem PDFLib auf globalThis laden
// ---------------------------------------------------------------------------
globalThis.PDFLib = PDFLib;
const androidAdapter = require(path.join(ROOT, 'android', 'app', 'src', 'main', 'assets', 'app-adapter.js'));

// ---------------------------------------------------------------------------
// Hilfsfunktionen: synthetisches A4-Etikett erzeugen & PDF-Content-Streams lesen
// ---------------------------------------------------------------------------
async function makeSampleJasperA4Pdf() {
    const doc = await PDFLib.PDFDocument.create();
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    // Standard DIN A4 in pt: 595.28 x 841.89
    const page = doc.addPage([595.28, 841.89]);
    // Linker oberer Quadrant: DPD-Paketschein
    page.drawRectangle({
        x: 16,
        y: 440,
        width: 265,
        height: 380,
        borderWidth: 1,
        borderColor: PDFLib.rgb(0, 0, 0)
    });
    page.drawText('DPD PAKETSCHEIN TEST', { x: 40, y: 760, size: 14, font });
    // Rechter oberer Quadrant: Kundenquittung (wird weggeschnitten)
    page.drawText('KUNDENQUITTUNG', { x: 340, y: 760, size: 12, font });
    return await doc.save();
}

function extractDecompressedStreams(pdfBytes) {
    const buf = Buffer.from(pdfBytes);
    const latin = buf.toString('latin1');
    const chunks = [latin];
    let pos = 0;
    while (pos < buf.length) {
        const start = buf.indexOf(Buffer.from('stream'), pos);
        if (start === -1) break;
        let dataStart = start + 6;
        if (buf[dataStart] === 13 && buf[dataStart + 1] === 10) dataStart += 2;
        else if (buf[dataStart] === 10) dataStart += 1;
        const end = buf.indexOf(Buffer.from('endstream'), dataStart);
        if (end === -1) break;
        const rawStream = buf.subarray(dataStart, end);
        try {
            chunks.push(zlib.inflateSync(rawStream).toString('latin1'));
        } catch (_) {
            chunks.push(rawStream.toString('latin1'));
        }
        pos = end + 9;
    }
    return chunks.join('\n');
}

/** Dekodiert PDF-Hex-Strings (<4C45474F...>) in lesbaren WinAnsi-Text. */
function decodePdfHexStrings(streamText) {
    return streamText.replace(/<([0-9A-Fa-f]{4,})>/g, (_m, hex) => {
        if (hex.length % 2 !== 0) return _m;
        const bytes = Buffer.from(hex, 'hex');
        return bytes.toString('latin1');
    });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
const tests = [];
function check(name, fn) { tests.push({ name, fn }); }

console.log('SendPilot PDF-Randtitel (Extension + Android)');

check('Extension A4 zentriert: druckt eBay-Titel am oberen Rand ohne Seitengröße zu ändern', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', {
        title: 'LEGO Star Wars 75288 AT-AT Walker Neu OVP'
    });
    const outDoc = await PDFLib.PDFDocument.load(outBytes);
    assert.strictEqual(outDoc.getPageCount(), 1);
    const { width, height } = outDoc.getPages()[0].getSize();
    assert.ok(Math.abs(width - 595.28) < 0.5, 'A4 Breite bleibt erhalten');
    assert.ok(Math.abs(height - 841.89) < 0.5, 'A4 Höhe bleibt erhalten');

    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('LEGO Star Wars 75288 AT-AT Walker Neu OVP'),
        'eBay-Titel muss im PDF-Stream stehen');
    // Prüfe, dass eine Textmatrix (Tm) für den Titel im oberen Randbereich (y > 750) gesetzt wird
    const yMatches = [...decoded.matchAll(/0\.18 0\.18 0\.18 rg[\s\S]*?\b1 0 0 1 \d+(?:\.\d+)?\s+(\d+(?:\.\d+)?)\s+Tm\b/g)]
        .map((m) => parseFloat(m[1]));
    assert.ok(yMatches.some((y) => y > 750 && y < 830),
        `Titel-Y-Koordinate muss im oberen Rand liegen (gefunden: ${yMatches.join(', ')})`);
});

check('Extension A4: Emojis und Nicht-WinAnsi-Zeichen werden sicher bereinigt statt zu crashen', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const trickyTitle = '🔥 LEGO Star Wars 75288 – AT-AT™ Łódź ★ Neu & OVP ✅';
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', { title: trickyTitle });
    const outDoc = await PDFLib.PDFDocument.load(outBytes);
    assert.strictEqual(outDoc.getPageCount(), 1);

    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('LEGO Star Wars 75288'), 'Normaler Text bleibt erhalten');
    assert.ok(decoded.includes('Neu & OVP'), 'Umlaute/ASCII bleiben erhalten');
});

check('Extension A4: sehr langer Titel bricht um und überschneidet nicht das Etikett', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const longTitle = 'LEGO Star Wars Ultimate Collector Series 75192 Millennium Falcon Komplett Neu Ungeoeffnet Originalverpackt Sammlerstueck Mit Versandkarton Extra Lang '
        + 'Noch Mehr Text Damit Sicher Umgebrochen Und Bei Bedarf Sauber Gekuerzt Wird 1234567890 ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', { title: longTitle });
    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('LEGO Star Wars Ultimate Collector Series'), 'Anfang des Titels vorhanden');
    const yMatches = [...decoded.matchAll(/0\.18 0\.18 0\.18 rg[\s\S]*?\b1 0 0 1 \d+(?:\.\d+)?\s+(\d+(?:\.\d+)?)\s+Tm\b/g)]
        .map((m) => parseFloat(m[1]));
    // Zentriertes A6-Etikett endet bei ca. y = 631 pt; alle Titel-Zeilen müssen deutlich darüber bleiben
    assert.ok(yMatches.length >= 2, `Langer Titel wird auf mehrere Zeilen umgebrochen (gefunden: ${yMatches.length})`);
    assert.ok(yMatches.every((y) => y > 700), `Alle Titelzeilen bleiben oberhalb des Etiketts (${yMatches.join(', ')})`);
});

check('Extension A6 Label: druckt kompakten Titel am oberen Rand bei unveränderter A6-Größe', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a6_label', {
        title: 'LEGO Technic 42115 Lamborghini Sian FKP 37 Neu OVP'
    });
    const outDoc = await PDFLib.PDFDocument.load(outBytes);
    assert.strictEqual(outDoc.getPageCount(), 1);
    const { width, height } = outDoc.getPages()[0].getSize();
    assert.ok(Math.abs(width - Math.ceil(595.28 / 2)) < 1, 'A6 Breite bleibt exakt');
    assert.ok(Math.abs(height - (841.89 - Math.floor(841.89 / 2))) < 1, 'A6 Höhe bleibt exakt');

    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('LEGO Technic 42115'), 'Titel erscheint auch auf A6');
});

check('Extension ohne Titel: erzeugt sauberes PDF ohne Fehler', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered');
    const outDoc = await PDFLib.PDFDocument.load(outBytes);
    assert.strictEqual(outDoc.getPageCount(), 1);
});

check('wrapPdfText bricht überlanges Einzelwort korrekt zeichenweise um', async () => {
    const doc = await PDFLib.PDFDocument.create();
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    const word = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const lines = knsSandbox.wrapPdfText(word, font, 10, 120, 2);
    assert.strictEqual(lines.length, 2);
    assert.ok(lines[0].startsWith('ABCDEF'));
    assert.ok(lines[1].endsWith('...'));
    // Keine wiederholten Zeichen vom Wortanfang durch falschen Slice-Index
    assert.ok(!lines[1].startsWith('ABCDEF'), `Zweite Zeile darf nicht wieder am Anfang starten: ${lines[1]}`);
});

check('Android-Adapter processLabelPdf: druckt eBay-Titel auf A4 und A6', async () => {
    assert.strictEqual(typeof androidAdapter.processLabelPdf, 'function',
        'app-adapter.js muss processLabelPdf exportieren');
    const srcBytes = await makeSampleJasperA4Pdf();
    const a4Bytes = await androidAdapter.processLabelPdf(srcBytes, 'a4_centered', {
        title: 'LEGO Ideas 21335 Motorisierter Leuchtturm'
    });
    const decodedA4 = decodePdfHexStrings(extractDecompressedStreams(a4Bytes));
    assert.ok(decodedA4.includes('LEGO Ideas 21335 Motorisierter Leuchtturm'),
        'Android A4-PDF enthält den eBay-Titel');

    const a6Bytes = await androidAdapter.processLabelPdf(srcBytes, 'a6_label', {
        title: 'LEGO Ideas 21335 Motorisierter Leuchtturm'
    });
    const decodedA6 = decodePdfHexStrings(extractDecompressedStreams(a6Bytes));
    assert.ok(decodedA6.includes('LEGO Ideas 21335'),
        'Android A6-PDF enthält den eBay-Titel');
});

check('Android-Adapter sanitizePdfText, wrapPdfText und formatOrderPdfTitle', async () => {
    const doc = await PDFLib.PDFDocument.create();
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);

    const sanitized = androidAdapter.sanitizePdfText('🔥 LEGO 75288 – Łódź ★ OVP ✅', font);
    assert.ok(sanitized.includes('LEGO 75288'));
    assert.ok(sanitized.includes('OVP'));
    assert.ok(!sanitized.includes('🔥'));

    const word = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
    const lines = androidAdapter.wrapPdfText(word, font, 10, 120, 2);
    assert.strictEqual(lines.length, 2);
    assert.ok(lines[0].startsWith('ABCDEF'));
    assert.ok(lines[1].endsWith('...'));
    assert.ok(!lines[1].startsWith('ABCDEF'));

    assert.strictEqual(
        androidAdapter.formatOrderPdfTitle({
            item: 'LEGO A',
            lineItems: [
                { quantity: 2, title: 'LEGO A' },
                { quantity: 1, title: 'LEGO B' }
            ]
        }),
        '2x LEGO A | LEGO B'
    );
});

check('Mehrseitiges PDF: jede Seite erhält den eBay-Auktionstitel am Rand', async () => {
    const doc = await PDFLib.PDFDocument.create();
    const font = await doc.embedFont(PDFLib.StandardFonts.Helvetica);
    for (let i = 0; i < 2; i++) {
        const page = doc.addPage([595.28, 841.89]);
        page.drawText(`PAKET ${i + 1}`, { x: 40, y: 760, size: 12, font });
    }
    const srcBytes = await doc.save();

    for (const fn of [knsSandbox.processLabelPdf, androidAdapter.processLabelPdf]) {
        const outBytes = await fn(srcBytes, 'a4_centered', { title: 'LEGO 10294 Titanic Neu OVP' });
        const outDoc = await PDFLib.PDFDocument.load(outBytes);
        assert.strictEqual(outDoc.getPageCount(), 2);
        const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
        const occurrences = decoded.split('LEGO 10294 Titanic Neu OVP').length - 1;
        assert.strictEqual(occurrences, 2, `Titel muss auf beiden Seiten stehen (gefunden: ${occurrences})`);
    }
});

check('Winzige oder schmale PDF-Seiten crashen nicht und überlaufen nicht', async () => {
    const tinyDoc = await PDFLib.PDFDocument.create();
    const tinyPage = tinyDoc.addPage([60, 70]); // topSpace ~ 17.5 < 22, schmale Breite
    tinyPage.drawRectangle({ x: 2, y: 36, width: 20, height: 20 });
    const tinyBytes = await tinyDoc.save();

    for (const fn of [knsSandbox.processLabelPdf, androidAdapter.processLabelPdf]) {
        const outA4 = await fn(tinyBytes, 'a4_centered', { title: 'LEGO Test' });
        assert.strictEqual((await PDFLib.PDFDocument.load(outA4)).getPageCount(), 1);
        const outA6 = await fn(tinyBytes, 'a6_label', { title: 'LEGO Test' });
        assert.strictEqual((await PDFLib.PDFDocument.load(outA6)).getPageCount(), 1);
    }

    // Kürzere Seite, auf der nur 1 Zeile in den oberen Rand passt -> sauber mit "..." gekürzt
    const shortDoc = await PDFLib.PDFDocument.create();
    const shortPage = shortDoc.addPage([300, 140]); // topSpace ~ 35 -> nur 1 Zeile Platz
    shortPage.drawRectangle({ x: 5, y: 75, width: 120, height: 55 });
    const shortBytes = await shortDoc.save();
    const longTitle = 'LEGO Star Wars 75288 AT-AT Walker Neu OVP Originalverpackt Sammlerzustand Mit Versandkarton';
    for (const fn of [knsSandbox.processLabelPdf, androidAdapter.processLabelPdf]) {
        const outBytes = await fn(shortBytes, 'a4_centered', { title: longTitle });
        const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
        assert.ok(decoded.includes('...'), 'Überlanger Titel auf niedriger Seite wird sauber mit ... gekürzt');
    }
});

(async () => {
    let passed = 0;
    let failed = 0;
    for (const test of tests) {
        try {
            await test.fn();
            passed += 1;
            console.log(`  ok  ${test.name}`);
        } catch (err) {
            failed += 1;
            console.error(`  FAIL ${test.name}`);
            console.error(err && err.stack ? err.stack : err);
        }
    }
    console.log(`\n${passed} Tests bestanden${failed ? `, ${failed} fehlgeschlagen` : ''}.`);
    if (failed > 0) process.exitCode = 1;
})();
