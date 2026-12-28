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
    `${pdfBlock}\nreturn { processLabelPdf, sanitizePdfText, wrapPdfText, extractLegoSetNumber, formatPdfMarginTitle };`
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

check('Extension A4 zentriert: druckt bei Nicht-LEGO den ganzen eBay-Titel am oberen Rand', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', {
        title: 'Playmobil 70200 Grosse Ritterburg Neu OVP'
    });
    const outDoc = await PDFLib.PDFDocument.load(outBytes);
    assert.strictEqual(outDoc.getPageCount(), 1);
    const { width, height } = outDoc.getPages()[0].getSize();
    assert.ok(Math.abs(width - 595.28) < 0.5, 'A4 Breite bleibt erhalten');
    assert.ok(Math.abs(height - 841.89) < 0.5, 'A4 Höhe bleibt erhalten');

    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('Playmobil 70200 Grosse Ritterburg Neu OVP'),
        'Nicht-LEGO-Titel muss vollständig im PDF-Stream stehen');
    // Prüfe, dass eine Textmatrix (Tm) für den Titel im oberen Randbereich (y > 750) gesetzt wird
    const yMatches = [...decoded.matchAll(/0\.18 0\.18 0\.18 rg[\s\S]*?\b1 0 0 1 \d+(?:\.\d+)?\s+(\d+(?:\.\d+)?)\s+Tm\b/g)]
        .map((m) => parseFloat(m[1]));
    assert.ok(yMatches.some((y) => y > 750 && y < 830),
        `Titel-Y-Koordinate muss im oberen Rand liegen (gefunden: ${yMatches.join(', ')})`);
});

check('Extension A4 & A6: druckt bei LEGO nur die Setnummer statt des ganzen Titels', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const a4Bytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', {
        title: 'LEGO Star Wars 75288 AT-AT Walker Neu OVP'
    });
    const decodedA4 = decodePdfHexStrings(extractDecompressedStreams(a4Bytes));
    assert.ok(decodedA4.includes('75288'), 'LEGO-Setnummer muss im A4-PDF stehen');
    assert.ok(!decodedA4.includes('AT-AT Walker'), 'Restlicher LEGO-Titel darf nicht im A4-PDF stehen');

    const a6Bytes = await knsSandbox.processLabelPdf(srcBytes, 'a6_label', {
        title: 'LEGO Technic 42115 Lamborghini Sian FKP 37 Neu OVP'
    });
    const outDocA6 = await PDFLib.PDFDocument.load(a6Bytes);
    const { width, height } = outDocA6.getPages()[0].getSize();
    assert.ok(Math.abs(width - Math.ceil(595.28 / 2)) < 1, 'A6 Breite bleibt exakt');
    assert.ok(Math.abs(height - (841.89 - Math.floor(841.89 / 2))) < 1, 'A6 Höhe bleibt exakt');
    const decodedA6 = decodePdfHexStrings(extractDecompressedStreams(a6Bytes));
    assert.ok(decodedA6.includes('42115'), 'LEGO-Setnummer erscheint auch auf A6');
    assert.ok(!decodedA6.includes('Lamborghini'), 'Restlicher LEGO-Titel darf nicht im A6-PDF stehen');
});

check('Extension A4: Emojis und Nicht-WinAnsi-Zeichen werden sicher bereinigt statt zu crashen', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const trickyTitle = '🔥 Modellbahn Märklin 39010 – Dampflok™ Łódź ★ Neu & OVP ✅';
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', { title: trickyTitle });
    const outDoc = await PDFLib.PDFDocument.load(outBytes);
    assert.strictEqual(outDoc.getPageCount(), 1);

    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('39010'), 'Normaler Text bleibt erhalten');
    assert.ok(decoded.includes('Neu & OVP'), 'Umlaute/ASCII bleiben erhalten');
});

check('Extension A4: sehr langer Nicht-LEGO-Titel bricht um und überschneidet nicht das Etikett', async () => {
    const srcBytes = await makeSampleJasperA4Pdf();
    const longTitle = 'Playmobil Ultimate Collector Series Ritterburg Komplett Neu Ungeoeffnet Originalverpackt Sammlerstueck Mit Versandkarton Extra Lang '
        + 'Noch Mehr Text Damit Sicher Umgebrochen Und Bei Bedarf Sauber Gekuerzt Wird 1234567890 ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const outBytes = await knsSandbox.processLabelPdf(srcBytes, 'a4_centered', { title: longTitle });
    const decoded = decodePdfHexStrings(extractDecompressedStreams(outBytes));
    assert.ok(decoded.includes('Playmobil Ultimate Collector Series'), 'Anfang des Titels vorhanden');
    const yMatches = [...decoded.matchAll(/0\.18 0\.18 0\.18 rg[\s\S]*?\b1 0 0 1 \d+(?:\.\d+)?\s+(\d+(?:\.\d+)?)\s+Tm\b/g)]
        .map((m) => parseFloat(m[1]));
    // Zentriertes A6-Etikett endet bei ca. y = 631 pt; alle Titel-Zeilen müssen deutlich darüber bleiben
    assert.ok(yMatches.length >= 2, `Langer Titel wird auf mehrere Zeilen umgebrochen (gefunden: ${yMatches.length})`);
    assert.ok(yMatches.every((y) => y > 700), `Alle Titelzeilen bleiben oberhalb des Etiketts (${yMatches.join(', ')})`);
});

check('formatPdfMarginTitle: LEGO-Setnummer-Regeln für Extension und Android identisch', () => {
    const cases = [
        ['LEGO Star Wars 75288 AT-AT Walker Neu OVP', '75288'],
        ['LEGO® Technic 42115 Lamborghini Sián FKP 37', '42115'],
        ['Lego Icons 10294 Titanic (9090 Teile) 2021', '10294'],
        ['LEGO Set 2024 Neuheit 75382 TIE Interceptor', '75382'],
        ['LEGO 8880 Super Car Technic 1994', '8880'],
        ['LEGO BrickLink 910034 Brick Cross Bahnhof', '910034'],
        ['LEGO 5006744 Ulysses Space Probe VIP', '5006744'],
        ['LEGO 75288-1 AT-AT Walker', '75288'],
        ['LEGO Nr. 2000 Polybag', '2000'],
        ['LEGO Nr.: 2000 Polybag', '2000'],
        ['LEGO Set-Nr.: 75288 AT-AT', '75288'],
        ['LEGO 75288 - Teile fehlen', '75288'],
        ['2x LEGO Speed Champions 76906 Ferrari 512 M', '2x 76906'],
        ['2× LEGO Speed Champions 76906 Ferrari 512 M', '2x 76906'],
        ['2X LEGO Speed Champions 76906 Ferrari 512 M', '2x 76906'],
        ['2x LEGO Technic 42115 Lamborghini | LEGO Speed Champions 76906', '2x 42115 | 76906'],
        ['LEGO Star Wars 75288 AT-AT | Playmobil 70200 Ritterburg', '75288 | Playmobil 70200 Ritterburg'],
        ['LEGO Konvolut 5kg gemischte Steine', 'LEGO Konvolut 5kg gemischte Steine'],
        ['LEGO 1500 Teile Konvolut', 'LEGO 1500 Teile Konvolut'],
        ['LEGO Konvolut 1500+ Teile', 'LEGO Konvolut 1500+ Teile'],
        ['LEGO 1500-teilig Konvolut', 'LEGO 1500-teilig Konvolut'],
        ['LEGO 1200-tlg. Konvolut', 'LEGO 1200-tlg. Konvolut'],
        ['LEGO Set 2024 Konvolut', 'LEGO Set 2024 Konvolut'],
        ['LEGO Star Wars Minifigur sw0123 Darth Vader', 'LEGO Star Wars Minifigur sw0123 Darth Vader'],
        ['Playmobil 70200 Große Ritterburg', 'Playmobil 70200 Große Ritterburg']
    ];
    for (const [input, expected] of cases) {
        assert.strictEqual(knsSandbox.formatPdfMarginTitle(input), expected, `Extension: ${input}`);
        assert.strictEqual(androidAdapter.formatPdfMarginTitle(input), expected, `Android: ${input}`);
    }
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

check('Android-Adapter processLabelPdf: druckt bei LEGO nur die Setnummer auf A4 und A6', async () => {
    assert.strictEqual(typeof androidAdapter.processLabelPdf, 'function',
        'app-adapter.js muss processLabelPdf exportieren');
    const srcBytes = await makeSampleJasperA4Pdf();
    const a4Bytes = await androidAdapter.processLabelPdf(srcBytes, 'a4_centered', {
        title: 'LEGO Ideas 21335 Motorisierter Leuchtturm'
    });
    const decodedA4 = decodePdfHexStrings(extractDecompressedStreams(a4Bytes));
    assert.ok(decodedA4.includes('21335'), 'Android A4-PDF enthält die LEGO-Setnummer');
    assert.ok(!decodedA4.includes('Motorisierter Leuchtturm'), 'Android A4-PDF druckt keinen vollen LEGO-Titel');

    const a6Bytes = await androidAdapter.processLabelPdf(srcBytes, 'a6_label', {
        title: 'LEGO Ideas 21335 Motorisierter Leuchtturm'
    });
    const decodedA6 = decodePdfHexStrings(extractDecompressedStreams(a6Bytes));
    assert.ok(decodedA6.includes('21335'), 'Android A6-PDF enthält die LEGO-Setnummer');
    assert.ok(!decodedA6.includes('Motorisierter Leuchtturm'), 'Android A6-PDF druckt keinen vollen LEGO-Titel');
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
        const occurrences = decoded.split('10294').length - 1;
        assert.strictEqual(occurrences, 2, `Setnummer muss auf beiden Seiten stehen (gefunden: ${occurrences})`);
        assert.ok(!decoded.includes('Titanic'), 'Restlicher LEGO-Titel darf nicht auf den Seiten stehen');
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
    const longTitle = 'Playmobil Ritterburg Neu OVP Originalverpackt Sammlerzustand Mit Versandkarton Extra Lang';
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
