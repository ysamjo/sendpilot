# SendPilot für Android

Native Android-App (`tk.stegmann.sendpilot`) für den Versandalltag auf dem Handy.
Die App lädt die Klick-n-Schick-Portalseiten in einer WebView und spritzt dieselben
Content-Scripts wie die Chrome-Extension ein. Die drei Bereiche sind auf das reduziert,
was am Handy genutzt wird.

## Design

### Aufbau

- **Kopfleiste (weiß):** Bereichstitel, kurze Beschreibung, Aktualisieren, eBay-API-Einstellungen.
- **Fortschrittslinie** direkt unter der Kopfleiste.
- **WebView** als Inhalt, mit Pull-to-Refresh.
- **Untere Navigation** mit genau drei Bereichen (je 60 dp hoch, aktiver Bereich mit blauer
  Pille `#E8EEFF` und blauem Icon/Text):

| Bereich | Portal-Seite | Zweck |
| --- | --- | --- |
| eBay-Import | `/portal/ebayimport` | eBay-Verkäufe ins Portal holen (Auto-Import, Adresskopierer, DPD-Vorauswahl) |
| Paketschein | `/portal/paketschein/paketversand` | Paketschein mit Maßen, Presets, Sperrgut=Nein, DPD-Vorauswahl |
| Meine Paketscheine | `/portal/meinklicknschick/meinepaketscheine` | Status, Artikelspalte, Melde-Leiste, `Drucken & melden`, `Alle als verschickt`, `Alle neuen herunterladen` |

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

Kein Bilder-Overhead, nur Vektor-Icons (24 dp). Eingaben im Portal werden per
`mobile.css` auf 16 px und 42 dp Mindesthöhe gebracht; breite Tabellen scrollen
horizontal statt die Seite zu sprengen.

### Deep-Link aus BrickOps

```
sendpilot://label?laenge=40&breite=30&hoehe=10&gewicht=2
```

Die App öffnet dann den Bereich **Paketschein** und hängt die Parameter an die
Klick-n-Schick-URL an (der Content-Script übernimmt sie in die Formularfelder).
Erlaubt sind die Schlüssel `laenge`, `breite`, `hoehe`, `gewicht`, `anzahl`
mit Zahlenwerten. Kein Token, keine Verkaufsdaten in der URL.

## Architektur

```
android/app/src/main/java/tk/stegmann/sendpilot/
  MainActivity.java     Tabs, WebView, Injektion, Auth-Rückweg, eBay-Dialog, PDF-Speichern
  NativeBridge.java     JS-Brücke: Speicher, HTTP zu api.ebay.com, Dateien, Außenlinks
android/app/src/main/assets/
  bridge.js             chrome.*-Shim + eBay-Logik (Port aus src/background.js) + Download/Print-Hooks
  mobile.css            mobile Anpassungen für das Portal
```

Zur Laufzeit injiziert `MainActivity` auf jeder `klick-n-schick.com`-Seite:

1. `mobile.css` als `<style>` und ein Viewport-Meta, falls es fehlt.
2. `bridge.js` → `window.chrome.storage`, `window.chrome.runtime.sendMessage`,
   `fetch` zu `api.ebay.com` über `SendPilotNative.http`.
3. Auf `/portal/*`: `src/vendor/pdf-lib.min.js` (wird beim Build aus `src/` mitkopiert).
4. `src/klick-n-schick.js` (unverändert aus der Extension).

### Was die Brücke ersetzt

| Extension | App |
| --- | --- |
| `chrome.storage.local/sync` | `SharedPreferences` `sendpilot_store` (JSON) |
| `chrome.runtime.sendMessage` | gleiche Nachrichten + Antworten wie `src/background.js` |
| `fetch` im Service Worker | `SendPilotNative.http` (blockierend im JavaBridge-Thread, kein CORS) |
| `chrome.cookies` (Portal-Sitzung) | WebView-CookieManager |
| Blob-Download (`<a download>`) | `FileReader` → `SendPilotNative.savePdf` → `Download/SendPilot/` |
| Druck über unsichtbares iframe | `contentWindow.print` → PDF in System-App öffnen |
| `chrome.identity.launchWebAuthFlow` | eBay-Zustimmung in der WebView, Rücksprung auf `*.chromiumapp.org` |

### eBay-API in der App

Zahnrad oben rechts → **eBay-API**. Eingetragen werden App-ID, Cert-ID, RuName und
die Umgebung. Die RuName nutzt unverändert die Rücksprung-URL der Extension
(`https://ddopcgannoebebnoeedclaoocklgddoi.chromiumapp.org/`, aus dem `key` in
`manifest.json`). Die WebView fängt die Weiterleitung auf `*.chromiumapp.org` ab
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

## Build

Voraussetzungen: JDK 17+, Android SDK (`compileSdk = 36`, `minSdk = 29`).

```bash
cd android
./gradlew :app:assembleDebug
```

Die Content-Scripts werden beim Build aus dem Repo-Root nach
`app/build/generated/sendpilotAssets/` kopiert. Es gibt keine zweiten Kopien.

Hinweis: Auf dem Entwicklungsrechner, auf dem diese App entstanden ist, war kein
Android SDK installiert. Der Build wurde dort nicht ausgeführt. Die JS-Seite ist mit
`node --check` und `node tests/android-bridge.test.js` geprüft.

## Grenzen

- Die App ist ein privater WebView-Container für eine fremde Website. Änderungen an
  Klick-n-Schick können Skripte oder Layout brechen. Einspritzen kann gegen deren AGB
  verstoßen; Play-Store-Veröffentlichung ist nicht vorgesehen.
- Klick-n-Schick muss in der App einmal angemeldet werden (eigene WebView-Sitzung).
- Captcha/Bot-Schutz auf dem Portal kann den Auto-Login blockieren.
- `mobile.css` ist ein konservativer Anfang und muss auf einem echten Gerät geprüft werden.
- Nur Android 10+ (MediaStore-Downloads ohne Speicherberechtigung).
- Externe Zahlungsseiten öffnen im Systembrowser. Nach der Zahlung in der App aktualisieren, dann erscheint der Paketschein unter „Meine Paketscheine“.
