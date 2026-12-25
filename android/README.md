# SendPilot für Android

Native Android-App (`tk.stegmann.sendpilot`) für den Versandalltag auf dem Handy.
Die drei Bereiche sind echte native Screens; das Klick-n-Schick-Portal steckt
dahinter in einer versteckten Portal-Engine (WebView) mit einem Adapter, der
dieselben Portal-Schritte automatisiert wie die Chrome-Extension. Die WebView
wird nur sichtbar, wenn der Nutzer wirklich etwas im Portal tun muss (Login,
Kasse/Bezahlen, eBay-Zustimmung).

## Aufbau

- **Kopfleiste (weiß):** Bereichstitel, kurze Beschreibung, Aktualisieren, eBay-API-Einstellungen.
- **Inhalt:** nativer Screen des aktiven Bereichs (Karten, Felder, Buttons, Chips).
- **Untere Navigation** mit genau drei Bereichen (je 60 dp hoch, aktiver Bereich mit blauer
  Pille `#E8EEFF` und blauem Icon/Text):

| Bereich | Screen | Zweck |
| --- | --- | --- |
| eBay-Import | `EbayImportScreen` | Offene eBay-Verkäufe als native Liste; „Paketschein erstellen“ übernimmt den Empfänger ins Formular, „Melden“ öffnet die Paketscheine mit passendem Vorschlag |
| Paketschein | `LabelScreen` | Natives Formular für Absender (wird gespeichert), Empfänger und Maße/Gewicht; „Kasse öffnen“ öffnet das Portal-Fenster, der Adapter füllt alles aus, legt das Paket an und wählt DPD |
| Meine Paketscheine | `MyLabelsScreen` | Native Liste der Portal-Paketscheine (kombiniert mit eBay-Bestellungen und Melde-/Verschickt-Status); PDF A4/A6/Original, Melden an eBay, als verschickt markieren, Sammel-Download/verschickt |

### Farben

| Rolle | Farbe |
| --- | --- |
| Marke / primär | `#1E40AF` (Teal-Blau wie im Popup) |
| Aktive Fläche | `#E8EEFF` |
| Erfolg | `#10B981` |
| Hintergrund | `#F5F7FB` |
| Fläche | `#FFFFFF` |
| Text | `#0F172A` |
| Gedämpft | `#64748B` |

Kein Bilder-Overhead, nur Vektor-Icons (24 dp).

### Deep-Link aus BrickOps

```
sendpilot://label?laenge=40&breite=30&hoehe=10&gewicht=2
```

Die App wechselt in den Bereich **Paketschein** und setzt Maße/Gewicht im nativen
Formular. Erlaubt sind die Schlüssel `laenge`, `breite`, `hoehe`, `gewicht`, `anzahl`
mit Zahlenwerten. Kein Token, keine Verkaufsdaten in der URL.

## Architektur

```
android/app/src/main/java/tk/stegmann/sendpilot/
  MainActivity.java       Rahmen: Header, Tabs, Screen-Container, Engine-Aufrufe,
                          Portal-Fenster (Kasse, Login), eBay-OAuth, Einstellungen, Deep Link
  PortalEngine.java       versteckte WebView auf klick-n-schick.com; hält die Portal-Sitzung
                          und führt Adapter-Aktionen aus (Queue + Rückruf)
  Ui.java                 native UI-Bausteine (Karten, Buttons, Chips, Felder, Ländernamen)
  EbayImportScreen.java   offene eBay-Verkäufe
  LabelScreen.java        Paketschein-Formular, speichert den Absender
  MyLabelsScreen.java     Paketschein-Liste inkl. PDF, Melden, Verschickt, Sammelaktionen
  NativeBridge.java       JS-Brücke: Speicher, HTTP zu api.ebay.com, Dateien, Außenlinks
android/app/src/main/assets/
  app-adapter.js          Aktions-API für die Screens (fetch/parse/Automatik im Portal)
  bridge.js               chrome.*-Shim + eBay-Logik (Port aus src/background.js) + Download/Print-Hooks
  mobile.css              mobile Anpassungen für Kassen-/Login-Fenster (löst das 1020-px-Layout auf,
                          breite Tabellen scrollen horizontal)
```

### Portal-Engine und Adapter

Die Engine lädt `https://www.klick-n-schick.com/portal/meinklicknschick/meinepaketscheine`
und injiziert beim Laden `bridge.js`, `src/vendor/pdf-lib.min.js` (beim Build aus `src/`
mitkopiert) und `app-adapter.js`. Java ruft Aktionen über
`window.SPApp.dispatch(id, action, payloadJson)` auf; die Antwort kommt als
`SendPilotNative.engineResult(id, json)` zurück.

Aktionen in `app-adapter.js`:

| Aktion | Zweck |
| --- | --- |
| `session.status` | Login-Erkennung der Portal-Seite |
| `ebay.openOrders` | offene eBay-Verkäufe über die Brücke holen |
| `labels.list` | Paketscheine per same-origin `fetch` der Paketscheine-Seite parsen, mit eBay-Bestellungen (Namensabgleich) und Melde-/Verschickt-Speicher zusammenführen |
| `labels.candidates` | passende eBay-Bestellungen zu einem Paketschein vorschlagen |
| `labels.report` | Sendungsnummer an eBay melden (Fulfillment) |
| `labels.setShipped` | Paketschein lokal als verschickt markieren |
| `labels.pdf` | PDF laden, per pdf-lib auf A4 zentriert / A6 / Original zuschneiden und speichern |
| `labels.pdfAll` | mehrere neue Paketscheine zu einem PDF zusammenführen und speichern |
| `sheet.prepareLabel` | im sichtbaren Kassen-Fenster Absender/Empfänger füllen, Paket per Popup `addpackstueck.aspx` anlegen und DPD für alle Pakete wählen; liefert Betrag und Methode zurück |

Das Kassen-Fenster lädt `https://www.klick-n-schick.com/portal/paketschein/paketversand`
und injiziert `bridge.js`, `mobile.css` und `app-adapter.js`. Das Adapter-Füllen setzt
Werte direkt (keine synthetischen Change-Events, die lösten Portal-Postbacks aus).
Das Gewicht im Paket-Popup wird mit Dezimalkomma gesetzt.

Das Portal ist desktopfest auf 1020 px ausgelegt. Im Portal-Fenster setzen Viewport-Meta
und `mobile.css` das Layout auf Handybreite um: feste Seitenbreiten werden aufgelöst,
Kopf und Menü kompakt, breite Tabellen (z. B. die Adresstabelle) stecken in einer
horizontal scrollbaren Hülle (`.sp-table-wrap` mit Scroll-Hinweis). Die nativen Screens
nutzen mindestens 44–48 dp große Touchziele, umbrechende Aktions-Chips (keine versteckten
Horizontal-Scroller), größere Eingabefelder und eine auf 560 dp begrenzte, zentrierte
Inhaltsbreite im Querformat.

### Was die Brücke ersetzt

| Extension | App |
| --- | --- |
| `chrome.storage.local/sync` | `SharedPreferences` `sendpilot_store` (JSON) |
| `chrome.runtime.sendMessage` | gleiche Nachrichten + Antworten wie `src/background.js` |
| `fetch` im Service Worker | `SendPilotNative.http` (blockierend im JavaBridge-Thread, kein CORS) |
| `chrome.cookies` (Portal-Sitzung) | WebView-CookieManager |
| Blob-Download (`<a download>`) | `FileReader` → `SendPilotNative.savePdf` → `Download/SendPilot/` |
| Druck über unsichtbares iframe | `contentWindow.print` → PDF in System-App öffnen |
| `chrome.identity.launchWebAuthFlow` | eBay-Zustimmung im Portal-Fenster, Rücksprung auf `*.chromiumapp.org` |

### eBay-API in der App

Zahnrad oben rechts → **eBay-API**. Eingetragen werden App-ID, Cert-ID, RuName und
die Umgebung. Die RuName nutzt unverändert die Rücksprung-URL der Extension
(`https://ddopcgannoebebnoeedclaoocklgddoi.chromiumapp.org/`, aus dem `key` in
`manifest.json`). Das Portal-Fenster fängt die Weiterleitung auf `*.chromiumapp.org` ab
und übergibt den Code an `window.__spHandleAuthCode`; den Token-Tausch macht die
Brücke über die native HTTP-Brücke.

Tokens liegen nur lokal in `sendpilot_store` (`sendpilot.ebay.tokens`).
„Verbindung trennen“ löscht sie.

### Bewusst weggelassen

- Popup/Rechner, Paketda-Vergleich und die anderen Portale (DHL, Hermes, DPD, GLS, UPS)
- Autofill auf DHL/Hermes/DPD
- Verlauf und das schwebende PowerTools-Panel
- BrickOps-Rückkanal (Sendungsnummer und tatsächliche Versandkosten); der Plan sieht
  dafür `POST /api/shipping/labels` in BrickOps vor

## Build und Tests

Voraussetzungen: JDK 17+, Android SDK (`compileSdk = 36`, `minSdk = 29`).

```bash
cd android
./gradlew :app:assembleDebug
```

Die Content-Scripts (`bridge.js`, `app-adapter.js`, `mobile.css`, `pdf-lib`) werden
beim Build aus dem Repo-Root bzw. `src/` nach `app/build/generated/sendpilotAssets/`
kopiert. Es gibt keine zweiten Kopien.

JS-Tests im Repo-Root:

```bash
node tests/android-bridge.test.js
node tests/android-adapter.test.js
```

## Grenzen

- Die App automatisiert eine fremde Website. Änderungen an Klick-n-Schick können
  Adapter oder Layout brechen. Einspritzen kann gegen deren AGB verstoßen;
  Play-Store-Veröffentlichung ist nicht vorgesehen.
- Klick-n-Schick muss in der App einmal angemeldet werden (eigenes Portal-Fenster,
  eigene WebView-Sitzung).
- Der Kassen-/Login-Schritt und „Meine Paketscheine“ mit echten Daten brauchen einen
  angemeldeten Portal-Zugang; ohne Login liefert `labels.list` `needsLogin: true`.
- Captcha/Bot-Schutz auf dem Portal kann Automatik blockieren.
- Nur Android 10+ (MediaStore-Downloads ohne Speicherberechtigung).
- Externe Zahlungsseiten öffnen im Systembrowser. Nach der Zahlung in der App
  aktualisieren, dann erscheint der Paketschein unter „Meine Paketscheine“.
