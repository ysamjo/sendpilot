# SendPilot für Android

Schlanke mobile Ansicht der zwei Klick-n-Schick-Bereiche (`tk.stegmann.sendpilot`).
Die App lädt die Portalseiten direkt in einer WebView mit `mobile.css` sowie denselben
Content-Scripts wie die Chrome-Extension (`bridge.js`, `pdf-lib`, `src/klick-n-schick.js`).
Ein eBay-API-Token wird nicht benötigt.

## Die zwei Bereiche

| Tab | URL | Zweck |
| --- | --- | --- |
| eBay-Import | `https://www.klick-n-schick.com/portal/ebayimport` | Verkäufe aus eBay inkl. Paketschein-Daten, Filtern und Aktionen |
| Paketschein | `https://www.klick-n-schick.com/portal/paketschein/paketversand` | Maße, Adressen und DPD-Auswahl |

Die Daten aus `Meine Paketscheine` (`/portal/meinklicknschick/meinepaketscheine`) werden direkt
in die eBay-Import-Tabelle integriert.

- **Kopfleiste:** Bereichstitel, kurze Beschreibung (im Querformat ausgeblendet) und Aktualisieren-Button.
- **Inhalt:** Eingebettete WebView in einem `SwipeRefreshLayout` (Pull-to-Refresh nur bei `scrollY == 0`).
- **Untere Navigation:** Zwei gleich breite Tabs (`60 dp` hoch) mit aktiver blauer Pille `#E8EEFF`.

## Deep-Link aus BrickOps

```
sendpilot://label?laenge=40&breite=30&hoehe=10&gewicht=2
```

Wechselt in den Tab **Paketschein** und öffnet `/portal/paketschein/paketversand`
mit den validierten Zahlenwerten (`laenge`, `breite`, `hoehe`, `gewicht`, `anzahl`).

## Architektur

```
android/app/src/main/java/tk/stegmann/sendpilot/
  MainActivity.java   WebView-Host, 2 Tabs, SwipeRefreshLayout, Deep-Link, PDF-Speicherung
  NativeBridge.java   JS-Brücke (SharedPreferences, savePdf, openUrl, toast)
android/app/src/main/assets/
  bridge.js           chrome.*-Shim (Storage, lokale Listen, Download-/Print-Hooks)
  mobile.css          Mobile-Optimierungen für das 1020-px-Portal (Viewport, Scroll-Tabellen, Formulare)
```

Beim Laden einer Portalseite injiziert `MainActivity`:
1. `mobile.css` + Viewport-Meta (früh ab 30 % Ladefortschritt gegen Layout-Sprünge) sowie `.sp-table-wrap` für breite Tabellen nach `onPageFinished`.
2. `bridge.js` (`chrome.storage` → `SharedPreferences`, Blob-Downloads/Druck → `Download/SendPilot/`).
3. Auf `/portal*`: `src/vendor/pdf-lib.min.js` (aus `src/` beim Build mitkopiert, geschützt mit `if (!window.PDFLib)`).
4. `src/klick-n-schick.js` (aus `src/` beim Build mitkopiert, geschützt mit `if (!window.__knsPowerToolsLoaded)`).

`SENDPILOT_EBAY_SYNC` und `SENDPILOT_EBAY_GET_ORDER_FULFILLMENTS` werden in `bridge.js` als
No-ops beantwortet, sodass `src/klick-n-schick.js` ohne eBay-Token sauber läuft. Die reinen
eBay-API-Buttons (`#sp-ebay-batch-open`, `#sp-ebay-batch-print-report`, `.sp-ebay-row-btn`)
sind in `mobile.css` ausgeblendet. Alte Keys (`sendpilot.ebay.api`, `sendpilot.ebay.tokens`,
`sendpilot.ebay.orders`, `sendpilot.ebay.ordersAll`) werden in `onCreate()` einmalig entfernt.

## Build und Tests

Voraussetzungen: JDK 17+, Android SDK (`compileSdk = 36`, `minSdk = 29`).

```bash
cd android
ANDROID_HOME=/Users/family/Library/Android/sdk ./gradlew :app:assembleDebug
```

JS-Tests im Repo-Root:

```bash
for t in tests/*.test.js; do node "$t" || exit 1; done
```
