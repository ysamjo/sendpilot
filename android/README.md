# SendPilot für Android

Native Android-App (`tk.stegmann.sendpilot`) für den Versandalltag auf dem Handy.
Die zwei Bereiche sind echte native Screens; das Klick-n-Schick-Portal steckt
dahinter in einer versteckten Portal-Engine (WebView) mit einem Adapter, der
dieselben Portal-Schritte automatisiert wie die Chrome-Extension. Die WebView
wird nur sichtbar, wenn der Nutzer wirklich etwas im Portal tun muss (Zahlung,
Login-Fallback, Klick-n-Schick eBay-Import).

## Aufbau

- **Kopfleiste (weiß):** Bereichstitel, kurze Beschreibung, Aktualisieren.
- **Inhalt:** nativer Screen des aktiven Bereichs (Karten, Felder, Buttons, Chips).
- **Untere Navigation** mit genau zwei Bereichen (je 60 dp hoch, aktiver Bereich mit blauer
  Pille `#E8EEFF` und blauem Icon/Text):

| Bereich | Screen | Zweck |
| --- | --- | --- |
| Verkäufe | `EbayImportScreen` | Eine Liste für eBay-Verkäufe aus dem Klick-n-Schick eBay-Import (`/portal/ebayimport`) und Paketscheine: offene Verkäufe mit „Paketschein kaufen“, Verkäufe mit Paketschein inkl. Sendungsnummer, Status, PDF A4/A6/Original und Verschickt; dazu weitere Paketscheine ohne zugeordneten Verkauf und Sammelaktionen |
| Paketschein | `LabelScreen` | Natives Formular für Absender (wird gespeichert), Empfänger und Maße/Gewicht; „Weiter zur Kasse“ öffnet die native Kasse-Seite (`CheckoutScreen`), dort folgen Anmeldung, Preis und DPD, dann der Bezahlschritt im Portal-Fenster |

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
                          Portal-Fenster (Zahlung, Login, eBay-Import), Deep Link
  PortalEngine.java       versteckte WebView auf klick-n-schick.com; hält die Portal-Sitzung
                          und führt Adapter-Aktionen aus (Queue + Rückruf)
  Ui.java                 native UI-Bausteine (Karten, Buttons, Chips, Felder, Ländernamen)
  EbayImportScreen.java   Verkaufsliste: Klick-n-Schick eBay-Import mit Paketschein-Spalte
  LabelCard.java          Paketschein-Anzeige und -Aktionen (PDF, Verschickt, Sammelaktionen)
  LabelScreen.java        Paketschein-Formular, speichert den Absender
  CheckoutScreen.java     native Kasse-Seite: Bestellübersicht, native Anmeldung, Preis/DPD
  NativeBridge.java       JS-Brücke: Speicher, Dateien, Außenlinks, Adapter-Ergebnisse
android/app/src/main/assets/
  app-adapter.js          Aktions-API für die Screens (fetch/parse/Automatik im Portal)
  bridge.js               chrome.*-Shim + Download/Print-Hooks (ohne direkten eBay-API-Zugang)
  mobile.css              mobile Anpassungen für das verbleibende Portal-Fenster (löst das 1020-px-Layout
                          auf, breite Tabellen scrollen horizontal)
```

### Portal-Engine und Adapter

Die Engine lädt `https://www.klick-n-schick.com/portal/` und injiziert beim Laden
`bridge.js`, `src/vendor/pdf-lib.min.js` (beim Build aus `src/` mitkopiert) und
`app-adapter.js`. Java ruft Aktionen über
`window.SPApp.dispatch(id, action, payloadJson)` auf; die Antwort kommt als
`SendPilotNative.engineResult(id, json)` zurück.

Im sichtbaren Portal-Fenster wird `SendPilotNative` nach dem Minimal-Rechte-Prinzip
nur dann angehängt, wenn eine Portal-URL mit auszuführender Adapter-Aktion geöffnet wird.

Aktionen in `app-adapter.js`:

| Aktion | Zweck |
| --- | --- |
| `session.status` | Login-Erkennung der Portal-Seite |
| `session.login` | Anmeldung über das Login-Formular des Portals (POST per `fetch`), Rückgabe `loggedIn` oder Fehlermeldung |
| `sales.list` | lädt die eBay-Verkäufe aus `/portal/ebayimport` (same-origin `fetch`) und führt sie mit den Paketscheinen aus `labels.list` zusammen |
| `sales.import` | löst den eBay-Import-Button auf `/portal/ebayimport` per POST aus (falls vorhanden) und liefert anschließend die aktualisierte Liste (`sales.list`) |
| `labels.list` | Paketscheine per same-origin `fetch` der Paketscheine-Seite parsen, mit den importierten Verkäufen (Namensabgleich) und dem lokalen Verschickt-Speicher zusammenführen |
| `labels.setShipped` | Paketschein lokal als verschickt markieren |
| `labels.pdf` | PDF laden, per pdf-lib auf A4 zentriert / A6 / Original zuschneiden und speichern |
| `labels.pdfAll` | mehrere neue Paketscheine zu einem PDF zusammenführen und speichern |
| `checkout.prepare` | in der versteckten Engine die Paketschein-Seite mit Absender/Empfänger/Paket füllen, DPD wählen und `needsLogin`, Betrag und Methode zurückgeben |
| `sheet.prepareLabel` | im sichtbaren Portal-Fenster dasselbe für den letzten Bezahlschritt vorbereiten (Absender/Empfänger, Paket, DPD) |

Die Kasse ist eine eigene native Seite (`CheckoutScreen`). Ablauf:
1. „Weiter zur Kasse“ öffnet `CheckoutScreen`; die Engine lädt im Hintergrund
   `https://www.klick-n-schick.com/portal/paketschein/paketversand` und führt
   `checkout.prepare` aus.
2. Die Seite zeigt Bestellübersicht, Preis und DPD-Status. Ohne Portal-Login
   erscheint ein natives Anmeldeformular (`session.login`); das Passwort wird nur
   an das Portal geschickt und nicht gespeichert.
3. „Weiter zur Zahlung“ öffnet das Portal-Fenster auf der Paketschein-Seite
   (`sheet.prepareLabel`), dort werden Bestellung und Zahlung abgeschlossen.

Das Adapter-Füllen setzt Werte direkt (keine synthetischen Change-Events, die lösten
Portal-Postbacks aus). Das Gewicht im Paket-Popup wird mit Dezimalkomma gesetzt.

Das Portal ist desktopfest auf 1020 px ausgelegt. Nur noch im verbleibenden Portal-Fenster
(Zahlung, Login-Fallback, eBay-Import) setzen Viewport-Meta und `mobile.css` das Layout auf
Handybreite um: feste Seitenbreiten werden aufgelöst, Kopf und Menü kompakt, breite Tabellen
(z. B. die Adresstabelle) stecken in einer horizontal scrollbaren Hülle (`.sp-table-wrap` mit
Scroll-Hinweis). Die nativen Screens nutzen mindestens 44–48 dp große Touchziele,
umbrechende Aktions-Chips (keine versteckten Horizontal-Scroller), größere Eingabefelder
und eine auf 560 dp begrenzte, zentrierte Inhaltsbreite im Querformat.

### Was die Brücke ersetzt

| Extension | App |
| --- | --- |
| `chrome.storage.local/sync` | `SharedPreferences` `sendpilot_store` (JSON) |
| `chrome.runtime.sendMessage` | gleiche Nachrichten + Antworten wie im Content-Script-Shim |
| `chrome.cookies` (Portal-Sitzung) | WebView-CookieManager |
| Blob-Download (`<a download>`) | `FileReader` → `SendPilotNative.savePdf` → `Download/SendPilot/` |
| Druck über unsichtbares iframe | `contentWindow.print` → PDF in System-App öffnen |

### Klick-n-Schick eBay-Import

Die App nutzt keinen direkten eBay-API-Zugang mehr. Verkäufe werden ausschließlich
über die bestehende Klick-n-Schick-Anbindung unter `/portal/ebayimport` gelesen und
aktualisiert:

- `sales.list` lädt `/portal/ebayimport` per same-origin `fetch` und führt die
  Einträge mit den Paketscheinen zusammen (`labels.list`).
- `sales.import` stößt auf `/portal/ebayimport` den Import-Vorgang an, sofern ein
  entsprechender Import-Button gefunden wird (`canImport: true`).
- Über **„Im Portal öffnen“** lässt sich `/portal/ebayimport` jederzeit direkt im
  Portal-Fenster öffnen; nach dem Schließen wird die Verkaufsliste automatisch
  aktualisiert.
- Nicht eindeutig zuordenbare Paketscheine (`confidence: "ambiguous"`, leere
  `orderId`) erscheinen unten unter **„Weitere Paketscheine“**.
- Eventuell vorhandene Alt-Schlüssel früherer Versionen (`sendpilot.ebay.api`,
  `sendpilot.ebay.tokens`) werden beim App-Start einmalig aus `sendpilot_store`
  entfernt.

### Bewusst weggelassen

- Direkter eBay-API-Zugang und Rückmeldungen an eBay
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
- Klick-n-Schick muss in der App einmal angemeldet werden (native Anmeldung in
  `CheckoutScreen` oder im Portal-Fenster; eigene WebView-Sitzung).
- Der Zahl-Schritt, der eBay-Import und die Paketschein-Liste mit echten Daten brauchen
  einen angemeldeten Portal-Zugang; ohne Login liefern `sales.list`/`labels.list` `needsLogin: true`.
- Captcha/Bot-Schutz auf dem Portal kann Automatik blockieren.
- Nur Android 10+ (MediaStore-Downloads ohne Speicherberechtigung).
- Externe Zahlungsseiten öffnen im Systembrowser. Nach der Zahlung in der App
  aktualisieren, dann erscheint der Paketschein direkt beim Verkauf (oder unter
  „Weitere Paketscheine“).
