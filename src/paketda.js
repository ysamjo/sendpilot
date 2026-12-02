/* Paketda Preisvergleich – Content-Script der SendPilot-Extension
 *
 * Portiert aus `Paketda.user.js` v2.4 (Tampermonkey).
 * Ergänzt Klick-n-Schick- und Packlink-Angebote in die Vergleichstabellen,
 * zeigt Novapost-Rabatte, entfernt den Adblock-Hinweis und setzt drei
 * Schnellbuttons über den Rechner.
 * Zusätzlich: SendPilot-Badge, das den zuletzt eingegebenen Paketdatensatz meldet.
 */

(function () {
    'use strict';

    if (window.__sendPilotPaketdaLoaded) return;
    window.__sendPilotPaketdaLoaded = true;

    // --- 0. Preisvergleich direkt auslösen, wenn vollständige Maße per URL ankommen ---
    const AUTO_SUBMIT_GUARD_KEY = 'sendpilot.paketda.autosubmit';
    const params = new URLSearchParams(window.location.search);
    const hasCompleteUrlParams = ['laenge', 'breite', 'hoehe', 'gewicht'].every((key) => {
        const value = Number.parseFloat(String(params.get(key) || '').replace(',', '.'));
        return Number.isFinite(value) && value > 0;
    });
    const hasResultSection = Boolean(
        document.querySelector('#desktop_tabelle, #tabelle_porto_online, #ergebnis')
    );
    if (hasCompleteUrlParams && params.get('action') !== 'submit' && !hasResultSection) {
        let alreadyTried = false;
        try {
            alreadyTried = sessionStorage.getItem(AUTO_SUBMIT_GUARD_KEY) === window.location.search;
            if (!alreadyTried) sessionStorage.setItem(AUTO_SUBMIT_GUARD_KEY, window.location.search);
        } catch (e) {}
        if (!alreadyTried) {
            const nextUrl = new URL(window.location.href);
            nextUrl.searchParams.set('action', 'submit');
            if (!nextUrl.hash) nextUrl.hash = '#ergebnis';
            window.location.replace(nextUrl.toString());
            return;
        }
    }

    const KNS_URL = 'https://www.klick-n-schick.com/portal/paketschein/paketversand';
    const KNS_LOGO = 'https://www.klick-n-schick.com/images/portal/logo.png';
    const PACKLINK_URL = 'https://paypal.packlink.com/de/private/shipments/create/info';
    const PACKLINK_QUOTE_URL = 'https://www.packlink.com/de-DE/';
    const PACKLINK_LOGO = 'https://cdn.packlink.com/apps/giger/logos/packlink.svg';

    // --- 1. Adblock-Banner entfernen ---
    function removeAdblockBanner() {
        document.querySelectorAll('div, .alert').forEach((element) => {
            const text = (element.innerText || '').toLowerCase();
            if (text.includes('adblocker') && text.includes('deaktiviere') && text.length < 500) {
                element.remove();
            }
        });
    }

    removeAdblockBanner();

    let adblockTimer;
    const observer = new MutationObserver(() => {
        clearTimeout(adblockTimer);
        adblockTimer = setTimeout(removeAdblockBanner, 100);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // --- 2. Maße, Gewicht und Zielland lesen ---
    function findField(name) {
        return document.querySelector(`[name="${name}"]`)
            || document.getElementById(name)
            || document.querySelector(`input[name*="${name}" i]`);
    }

    ['laenge', 'breite', 'hoehe', 'gewicht'].forEach((name) => {
        const input = findField(name);
        if (!input) return;
        input.addEventListener('change', () => {
            input.dataset.sendpilotChanged = '1';
        });
    });

    function readNumber(name) {
        const input = findField(name);
        const paramNum = params.has(name)
            ? Number.parseFloat(String(params.get(name) || '').replace(',', '.'))
            : NaN;
        const hasMatchingOption = input?.tagName === 'SELECT' && Number.isFinite(paramNum)
            ? Array.from(input.options).some((opt) => Number.parseFloat(opt.value) === paramNum)
            : false;
        const isUnmatchedSelect = input?.tagName === 'SELECT'
            && !input.dataset.sendpilotChanged
            && Number.isFinite(paramNum)
            && !hasMatchingOption;
        const rawValue = (isUnmatchedSelect ? params.get(name) : input?.value) || params.get(name) || '';
        return Number.parseFloat(String(rawValue).replace(',', '.'));
    }

    const weight = readNumber('gewicht');
    const dimensions = [readNumber('laenge'), readNumber('breite'), readNumber('hoehe')]
        .sort((a, b) => b - a);
    const land = params.has('land')
        ? params.get('land')
        : document.querySelector('[name="land"]')?.value;

    const [longest, middle, shortest] = dimensions;
    const girth = longest + (2 * middle) + (2 * shortest);
    const hasPackageData = [weight, longest, middle, shortest].every(Number.isFinite);
    const isGermany = !land || String(land).trim() === '' || String(land).toLowerCase() === 'de' || String(land).toLowerCase() === 'deutschland';
    const fitsKlickNSchick = hasPackageData
        && isGermany
        && weight > 0
        && weight <= 10
        && longest <= 200
        && middle <= 80
        && shortest <= 60
        && girth <= 300;
    const dpdSizeMetric = longest + shortest;
    const packlinkDpdTariff = dpdSizeMetric <= 35
        ? { size: 'XS', netPrice: 4.74 }
        : dpdSizeMetric <= 50
            ? { size: 'S', netPrice: 5.31 }
            : dpdSizeMetric <= 70
                ? { size: 'M', netPrice: 7.38 }
                : dpdSizeMetric <= 90
                    ? { size: 'L', netPrice: 16.37 }
                    : { size: 'XL', netPrice: 28.61 };
    const fitsPacklink = hasPackageData
        && isGermany
        && weight > 0
        && weight <= 20
        && dimensions.every((dimension) => dimension > 0)
        && longest <= 100
        && girth <= 250;

    // --- 3. Einheitliches Styling ---
    const style = document.createElement('style');
    style.textContent = `
        .custom-btn-modern {
            display: inline-flex;
            align-items: center;
            justify-content: center;
            gap: 8px;
            padding: 0 16px;
            height: 38px;
            box-sizing: border-box;
            border-radius: 6px;
            text-decoration: none !important;
            font-weight: 600;
            font-size: 14px;
            margin: 5px 12px 5px 0;
            transition: all 0.2s ease-in-out;
            cursor: pointer;
            color: #ffffff !important;
        }

        .custom-btn-modern svg {
            width: 16px;
            height: 16px;
            fill: currentColor;
            flex-shrink: 0;
        }

        .btn-packlink {
            background: linear-gradient(135deg, #0052cc, #003d99);
            border: 1px solid #003380;
            box-shadow: 0 2px 4px rgba(0, 82, 204, 0.2);
        }

        .btn-packlink:hover {
            background: linear-gradient(135deg, #003d99, #002966);
            transform: translateY(-2px);
            box-shadow: 0 4px 8px rgba(0, 82, 204, 0.35);
        }

        .btn-klick {
            background: linear-gradient(135deg, #10b981, #059669);
            border: 1px solid #047857;
            box-shadow: 0 2px 4px rgba(16, 185, 129, 0.2);
        }

        .btn-klick:hover {
            background: linear-gradient(135deg, #059669, #047857);
            transform: translateY(-2px);
            box-shadow: 0 4px 8px rgba(16, 185, 129, 0.35);
        }

        .btn-anchor {
            background: linear-gradient(135deg, #4b5563, #374151);
            border: 1px solid #1f2937;
            box-shadow: 0 2px 4px rgba(75, 85, 99, 0.2);
        }

        .btn-anchor:hover {
            background: linear-gradient(135deg, #374151, #1f2937);
            transform: translateY(-2px);
            box-shadow: 0 4px 8px rgba(75, 85, 99, 0.35);
        }

        .custom-btn-modern:active {
            transform: translateY(0);
        }

        .kns-offer-logo {
            width: 106px;
            height: 22px;
            object-fit: contain;
        }

        .kns-offer-row td {
            background: #f5fff9;
        }

        .packlink-offer-logo {
            width: 100px;
            height: 32px;
            object-fit: contain;
        }

        .packlink-offer-row td {
            background: #f5f8ff;
        }

        .novapost-original-price {
            color: #777;
            font-size: 0.85em;
            text-decoration: line-through;
            white-space: nowrap;
        }

        .novapost-discount-price {
            color: #17833b;
            font-weight: 700;
            white-space: nowrap;
        }

        .novapost-discount-price small {
            font-size: 0.72em;
            font-weight: 600;
        }

        .sendpilot-hint {
            display: flex;
            align-items: center;
            gap: 8px;
            margin: 8px 0 4px;
            padding: 8px 12px;
            border-radius: 8px;
            background: #eff6ff;
            border: 1px solid #bfdbfe;
            color: #1e3a8a;
            font-size: 13px;
            font-weight: 500;
        }

        .sendpilot-hint button {
            margin-left: auto;
            background: #1e40af;
            color: #fff;
            border: 0;
            border-radius: 6px;
            padding: 5px 10px;
            font-size: 12px;
            font-weight: 600;
            cursor: pointer;
        }

        html {
            scroll-behavior: smooth;
        }
    `;
    document.head.appendChild(style);

    // --- 4. Klick-n-Schick in die Desktop- und Mobil-Angebotsliste einfügen ---
    function euro(value) {
        return `€ ${value.toFixed(2).replace('.', ',')}`;
    }

    function getKlickNSchickUrl() {
        const curWeight = readNumber('gewicht');
        const curDims = [readNumber('laenge'), readNumber('breite'), readNumber('hoehe')]
            .filter(Number.isFinite)
            .sort((a, b) => b - a);

        const curLongest = curDims.length > 0 ? curDims[0] : (Number.isFinite(longest) ? longest : null);
        const curMiddle = curDims.length > 1 ? curDims[1] : (Number.isFinite(middle) ? middle : null);
        const curShortest = curDims.length > 2 ? curDims[2] : (Number.isFinite(shortest) ? shortest : null);
        const curW = Number.isFinite(curWeight) && curWeight > 0 ? curWeight : (Number.isFinite(weight) ? weight : null);

        const p = new URLSearchParams();
        if (curLongest && curLongest > 0) p.set('laenge', String(curLongest));
        if (curMiddle && curMiddle > 0) p.set('breite', String(curMiddle));
        if (curShortest && curShortest > 0) p.set('hoehe', String(curShortest));
        if (curW && curW > 0) p.set('gewicht', String(curW));

        const qs = p.toString();
        return qs ? `${KNS_URL}?${qs}` : KNS_URL;
    }

    function offerDetails(productName) {
        const wrapper = document.createDocumentFragment();
        const link = document.createElement('a');
        link.href = getKlickNSchickUrl();
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';
        link.addEventListener('pointerdown', () => {
            link.href = getKlickNSchickUrl();
        });
        link.addEventListener('click', () => {
            link.href = getKlickNSchickUrl();
        });

        const logo = document.createElement('img');
        logo.src = KNS_LOGO;
        logo.alt = 'Klick-n-Schick';
        logo.title = 'Klick-n-Schick';
        logo.className = 'kns-offer-logo';
        link.append(logo, document.createElement('br'), productName);

        const details = document.createElement('div');
        details.style.cssText = 'font-size:0.8em;margin-top:0.5em;';
        details.textContent = '🖨 Paketschein zum Drucken · Abgabe im DPD-Paketshop';

        wrapper.append(link, document.createElement('br'), details);
        return wrapper;
    }

    function insertByPrice(tbody, row, price, priceCellIndex) {
        const existingRows = Array.from(tbody.rows);
        const nextRow = existingRows.find((candidate) => {
            if (candidate === row) return false;
            const cell = candidate.cells[priceCellIndex];
            const raw = cell?.getAttribute('sorttable_customkey') || cell?.textContent || '';
            const candidatePrice = Number.parseFloat(raw.replace(/[^0-9,.-]/g, '').replace(',', '.'));
            return Number.isFinite(candidatePrice) && candidatePrice > price;
        });

        tbody.insertBefore(row, nextRow || null);
    }

    function addKlickNSchickOffer() {
        if (!fitsKlickNSchick) return;

        const price = weight <= 2 ? 4.90 : 5.80;
        const netPrice = price / 1.19;
        const productName = `Klick-n-Schick Paket bis ${weight <= 2 ? 2 : 10} kg`;

        const desktopBody = document.querySelector('#desktop_tabelle tbody');
        if (desktopBody && !desktopBody.querySelector('.kns-offer-row')) {
            const row = document.createElement('tr');
            row.className = 'kns-offer-row';

            const providerCell = document.createElement('td');
            providerCell.append(offerDetails(productName));

            const onlineCell = document.createElement('td');
            onlineCell.setAttribute('sorttable_customkey', String(price));
            onlineCell.dataset.netto = euro(netPrice);
            onlineCell.dataset.brutto = euro(price);
            onlineCell.textContent = euro(price);

            const pickupCell = document.createElement('td');
            pickupCell.setAttribute('sorttable_customkey', '999');
            pickupCell.dataset.netto = '';
            pickupCell.dataset.brutto = '';

            const shopCell = pickupCell.cloneNode(true);
            row.append(providerCell, onlineCell, pickupCell, shopCell);
            insertByPrice(desktopBody, row, price, 1);
        }

        const mobileBody = document.querySelector('#tabelle_porto_online tbody');
        if (mobileBody && !mobileBody.querySelector('.kns-offer-row')) {
            const row = document.createElement('tr');
            row.className = 'kns-offer-row kns-offer-row-mobile';

            const providerCell = document.createElement('td');
            providerCell.append(offerDetails(productName));

            const priceCell = document.createElement('td');
            priceCell.textContent = euro(price);

            row.append(providerCell, priceCell);
            insertByPrice(mobileBody, row, price, 1);
        }
    }

    addKlickNSchickOffer();

    // Falls die Tabelle noch nicht im DOM ist (Seite noch nicht fertig), nochmal versuchen
    if (fitsKlickNSchick) {
        const knsRetry = new MutationObserver(() => {
            addKlickNSchickOffer();
            const hasDesktop = !document.querySelector('#desktop_tabelle') || document.querySelector('#desktop_tabelle .kns-offer-row');
            const hasMobile = !document.querySelector('#tabelle_porto_online') || document.querySelector('#tabelle_porto_online .kns-offer-row');
            if (hasDesktop && hasMobile && document.querySelector('.kns-offer-row')) {
                knsRetry.disconnect();
            }
        });
        knsRetry.observe(document.body, { childList: true, subtree: true });
    }

    // --- 5. Öffentlichen Packlink-Ab-Preis in die Angebotsliste einfügen ---
    function packlinkOfferDetails(productName) {
        const wrapper = document.createDocumentFragment();
        const link = document.createElement('a');
        link.href = PACKLINK_QUOTE_URL;
        link.target = '_blank';
        link.rel = 'noopener noreferrer nofollow';

        const logo = document.createElement('img');
        logo.src = PACKLINK_LOGO;
        logo.alt = 'Packlink';
        logo.title = 'Packlink';
        logo.className = 'packlink-offer-logo';
        link.append(logo, document.createElement('br'), productName);

        const details = document.createElement('div');
        details.style.cssText = 'font-size:0.8em;margin-top:0.5em;';
        details.textContent = 'DPD-Paketshop-Richtpreis · inklusive 19 % MwSt. · kann je nach PLZ abweichen';

        wrapper.append(link, document.createElement('br'), details);
        return wrapper;
    }

    function addPacklinkOffer() {
        if (!fitsPacklink) return;

        const netPrice = packlinkDpdTariff.netPrice;
        const price = netPrice * 1.19;
        const productName = `Packlink DPD Paketshop ${packlinkDpdTariff.size} (bis 20 kg)`;

        const desktopBody = document.querySelector('#desktop_tabelle tbody');
        if (desktopBody && !desktopBody.querySelector('.packlink-offer-row')) {
            const row = document.createElement('tr');
            row.className = 'packlink-offer-row';

            const providerCell = document.createElement('td');
            providerCell.append(packlinkOfferDetails(productName));

            const onlineCell = document.createElement('td');
            onlineCell.setAttribute('sorttable_customkey', String(price));
            onlineCell.dataset.netto = euro(netPrice);
            onlineCell.dataset.brutto = euro(price);
            onlineCell.textContent = euro(price);

            const pickupCell = document.createElement('td');
            pickupCell.setAttribute('sorttable_customkey', '999');
            pickupCell.dataset.netto = '';
            pickupCell.dataset.brutto = '';

            const shopCell = pickupCell.cloneNode(true);
            row.append(providerCell, onlineCell, pickupCell, shopCell);
            insertByPrice(desktopBody, row, price, 1);
        }

        const mobileBody = document.querySelector('#tabelle_porto_online tbody');
        if (mobileBody && !mobileBody.querySelector('.packlink-offer-row')) {
            const row = document.createElement('tr');
            row.className = 'packlink-offer-row packlink-offer-row-mobile';

            const providerCell = document.createElement('td');
            providerCell.append(packlinkOfferDetails(productName));

            const priceCell = document.createElement('td');
            priceCell.textContent = euro(price);

            row.append(providerCell, priceCell);
            insertByPrice(mobileBody, row, price, 1);
        }
    }

    addPacklinkOffer();

    // Falls die Tabelle noch nicht im DOM ist, nochmal versuchen
    if (fitsPacklink) {
        const plRetry = new MutationObserver(() => {
            addPacklinkOffer();
            const hasDesktop = !document.querySelector('#desktop_tabelle') || document.querySelector('#desktop_tabelle .packlink-offer-row');
            const hasMobile = !document.querySelector('#tabelle_porto_online') || document.querySelector('#tabelle_porto_online .packlink-offer-row');
            if (hasDesktop && hasMobile && document.querySelector('.packlink-offer-row')) {
                plRetry.disconnect();
            }
        });
        plRetry.observe(document.body, { childList: true, subtree: true });
    }

    // --- 6. Novapost-Preise zusätzlich mit 25 % Rabatt anzeigen ---
    function parseEuro(value) {
        const normalized = String(value || '')
            .replace(/[^0-9,.-]/g, '')
            .replace(',', '.');
        const number = Number.parseFloat(normalized);
        return Number.isFinite(number) ? number : null;
    }

    function discountedPriceHtml(originalPrice) {
        const reducedPrice = originalPrice * 0.75;
        return `<span class="novapost-original-price">${euro(originalPrice)}</span><br>`
            + `<span class="novapost-discount-price">${euro(reducedPrice)} <small>(−25 %)</small></span>`;
    }

    function addNovapostDiscounts() {
        const tables = document.querySelectorAll(
            '#desktop_tabelle, #tabelle_porto_online, #tabelle_porto_abholung, #tabelle_porto_filiale'
        );

        tables.forEach((table) => {
            Array.from(table.tBodies[0]?.rows || []).forEach((row) => {
                if (!row.cells[0]?.textContent.toLowerCase().includes('novapost')) return;

                Array.from(row.cells).slice(1).forEach((cell, cellOffset) => {
                    const grossPrice = parseEuro(cell.dataset.brutto || cell.textContent);
                    if (grossPrice === null || grossPrice <= 0) return;

                    if (cellOffset === 0) {
                        row.dataset.novapostReducedPrice = String(grossPrice * 0.75);
                    }

                    const netPrice = parseEuro(cell.dataset.netto);
                    const grossHtml = discountedPriceHtml(grossPrice);
                    cell.innerHTML = grossHtml;

                    if ('brutto' in cell.dataset) {
                        cell.dataset.brutto = grossHtml;
                    }
                    if (netPrice !== null) {
                        cell.dataset.netto = discountedPriceHtml(netPrice);
                    }
                    if (cell.hasAttribute('sorttable_customkey')) {
                        cell.setAttribute('sorttable_customkey', String(grossPrice * 0.75));
                    }
                });

                const priceCellIndex = 1;
                const reducedPrice = Number.parseFloat(row.dataset.novapostReducedPrice);
                if (Number.isFinite(reducedPrice)) {
                    insertByPrice(table.tBodies[0], row, reducedPrice, priceCellIndex);
                }
            });
        });
    }

    addNovapostDiscounts();

    // --- 7. Vorhandenen Brief-Link durch die drei Schnellbuttons ersetzen ---
    const briefLink = document.querySelector('a[href*="deutschepost.de/de/p/portoberater.html"]');
    const container = briefLink?.parentElement;
    if (briefLink && container && !document.querySelector('.custom-btn-modern')) {
        const packageIcon = `
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 16.5C21 16.88 20.79 17.21 20.47 17.38L12.57 21.82C12.41 21.91 12.21 21.96 12 21.96C11.79 21.96 11.59 21.91 11.43 21.82L3.53 17.38C3.21 17.21 3 16.88 3 16.5V7.5C3 7.12 3.21 6.79 3.53 6.62L11.43 2.18C11.59 2.09 11.79 2.04 12 2.04C12.21 2.04 12.41 2.09 12.57 2.18L20.47 6.62C20.79 6.79 21 7.12 21 7.5V16.5ZM12 4.15L5.61 7.74L12 11.33L18.39 7.74L12 4.15ZM4.5 9.22V15.78L11.25 19.57V13.01L4.5 9.22ZM12.75 13.01V19.57L19.5 15.78V9.22L12.75 13.01Z"/>
            </svg>
        `;

        const truckIcon = `
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 8h-3V4H3c-1.1 0-2 .9-2 2v11h2c0 1.66 1.34 3 3 3s3-1.34 3-3h6c0 1.66 1.34 3 3 3s3-1.34 3-3h2v-5l-3-4zM6 18.5c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5zm13.5-9l1.96 2.5H17V9.5h2.5zm-1.5 9c-.83 0-1.5-.67-1.5-1.5s.67-1.5 1.5-1.5 1.5.67 1.5 1.5-.67 1.5-1.5 1.5z"/>
            </svg>
        `;

        const arrowDownIcon = `
            <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M12 19L5 12h4V5h6v7h4l-7 7z"/>
            </svg>
        `;

        function makeButton(className, href, icon, label, newTab = false) {
            const link = document.createElement('a');
            link.className = `custom-btn-modern ${className}`;
            link.href = href;
            if (newTab) {
                link.target = '_blank';
                link.rel = 'noopener noreferrer';
            }
            link.innerHTML = `${icon}<span>${label}</span>`;
            return link;
        }

        const packlinkButton = makeButton(
            'btn-packlink',
            PACKLINK_URL,
            packageIcon,
            'Versenden mit Packlink',
            true
        );
        const klickButton = makeButton('btn-klick', getKlickNSchickUrl(), truckIcon, 'Klick-n-Schick', true);
        klickButton.addEventListener('pointerdown', () => {
            klickButton.href = getKlickNSchickUrl();
        });
        klickButton.addEventListener('click', () => {
            klickButton.href = getKlickNSchickUrl();
        });

        ['laenge', 'breite', 'hoehe', 'gewicht'].forEach((name) => {
            const input = document.querySelector(`[name="${name}"]`)
                || document.getElementById(name)
                || document.querySelector(`input[name*="${name}" i]`);
            if (input) {
                input.addEventListener('input', () => {
                    klickButton.href = getKlickNSchickUrl();
                });
                input.addEventListener('change', () => {
                    klickButton.href = getKlickNSchickUrl();
                });
            }
        });

        const resultButton = makeButton('btn-anchor', '#ergebnis', arrowDownIcon, 'Zum Ergebnis');

        briefLink.remove();
        container.prepend(packlinkButton, klickButton, resultButton);
    }

    // --- 8. SendPilot-Anbindung: Werte melden + Hinweis bei fremden Parametern ---
    function collectPackage() {
        const pkg = {
            laenge: readNumber('laenge'),
            breite: readNumber('breite'),
            hoehe: readNumber('hoehe'),
            gewicht: readNumber('gewicht')
        };
        const country = params.get('land') || document.querySelector('[name="land"]')?.value || 'DE';
        if (![pkg.laenge, pkg.breite, pkg.hoehe, pkg.gewicht].every(Number.isFinite)) return null;
        return { pkg, country: String(country).toUpperCase().slice(0, 2) };
    }

    function reportPackage() {
        const data = collectPackage();
        if (!data) return;
        try {
            chrome.runtime.sendMessage({ type: 'SENDPILOT_PACKAGE', package: data.pkg, country: data.country }, () => void chrome.runtime.lastError);
        } catch (e) {}
    }

    reportPackage();

    ['laenge', 'breite', 'hoehe', 'gewicht'].forEach((name) => {
        const input = document.querySelector(`[name="${name}"]`)
            || document.getElementById(name)
            || document.querySelector(`input[name*="${name}" i]`);
        if (!input) return;
        input.addEventListener('change', reportPackage);
        input.addEventListener('blur', reportPackage);
    });

    function showManualHint() {
        if (!params.has('laenge')) return;
        if (document.querySelector('.sendpilot-hint')) return;

        const anchor = document.querySelector('#ergebnis')
            || document.querySelector('#desktop_tabelle')
            || document.querySelector('form[name="form1"]');
        if (!anchor || !anchor.parentElement) return;

        const pkg = collectPackage();
        if (!pkg) return;

        const hint = document.createElement('div');
        hint.className = 'sendpilot-hint';
        hint.innerHTML = `<span>✈️ <strong>SendPilot</strong> hat ${pkg.pkg.laenge} × ${pkg.pkg.breite} × ${pkg.pkg.hoehe} cm · ${pkg.pkg.gewicht} kg eingetragen.</span>`;
        anchor.parentElement.insertBefore(hint, anchor);
    }

    showManualHint();
})();
