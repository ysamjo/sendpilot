# SendPilot – Chrome-Extension für Paketmaße

Führt die beiden Userscripte **Paketda** und **Klick-n-Schick** in einer Chrome-Extension (Manifest V3) zusammen.
Maße & Gewicht werden einmal eingetippt und landen per Toolbar-Popup direkt im Preisvergleich und in den
Versand-Portalen.

## Kernfunktionen

1. **Toolbar-Popup mit Maß-Eingabe** (L × B × H + Gewicht), Presets, Verlauf und Live-Kennzahlen:
   Gurtmaß, Volumengewicht, Frachtgewicht, Brief-Klasse (Standard-/Groß-/Maxibrief).
2. **Ein Klick zu Paketda**: `https://www.paketda.de/paket-preis-rechner.php?laenge=…&breite=…&hoehe=…&gewicht=…&action=submit#ergebnis`
   – bei vollständigen Maßen startet der Preisvergleich direkt ohne zweiten Klick, das Userscript-Verhalten
   (Klick-n-Schick-Angebot, Packlink-Richtpreis, Novapost-Rabatt, Buttons, Adblock-Entferner) läuft als Content-Script weiter.
3. **Klick-n-Schick PowerTools** als Content-Script: PDF-Zuschnitt/Zentrierung, LEGO-Presets, Sperrgut = Nein,
   eBay-Auto-Import, DPD-Vorauswahl, Adress-/Tracking-Kopierer, Warenkorb → Kasse.
4. **Weitere Paketdienste** mit einem Klick: Packlink, DHL Online-Porto, Hermes, DPD, GLS, UPS, Deutsche Post.
   Wo Portale keine URL-Parameter akzeptieren, wird die Seite geöffnet und die Maße bleiben in der Zwischenablage
   bzw. im Verlauf verfügbar.
5. **Autofill für DHL, Hermes und DPD**: Auf `dhl.de/…/online-frankieren.html`, `myhermes.de/versenden/…` und
   `my.dpd.de/sending/…` werden Maße & Gewicht aus SendPilot automatisch in die Formularfelder eingetragen
   (native Inputs + Events, damit React sie übernimmt), sobald sie erscheinen. Hermes und DPD haben für
   Privatkunden keine cm-Felder – dort wählt SendPilot stattdessen die kleinste passende Paketklasse
   (längste + kürzeste Seite; DPD XL über das Gurtmaß). Füllt nie belegte Felder, ignoriert E-Mail/Adresse/IBAN,
   meldet das Ergebnis per Badge.
6. **eBay-Übergabe**: Auf der eBay-Verkaufsdetailseite liest SendPilot Käuferadresse, Artikelnummer und
   Bestellnummer erst nach Klick auf das Toolbar-Icon aus. Der Verkauf wird lokal im Popup angezeigt und kann
   dort übernommen (Maße als Entwurf + Adresse in die Zwischenablage) oder als Hermes-CSV-Zeile kopiert werden.
   Auf Angebotsseiten erscheint nichts.
7. **eBay-API (Sell Fulfillment)**: Mit eigenem eBay-Entwickler-Keyset holt SendPilot offene Verkäufe direkt
   per API – ohne Adresskopieren. Einrichtung in *Einstellungen → eBay-API*.

### eBay-Import über die API

Statt die Adresse auf der Verkaufsseite abzulesen (Login nötig, nur was die Seite zeigt), kann SendPilot die
Bestellungen über die offizielle **Sell Fulfillment API** lesen. Dafür wird ein eBay-Entwickler-Keyset benötigt.

**Warum die Einrichtung etwas anders läuft als bei anderen OAuth-Anbietern:**

- eBay erwartet als `redirect_uri` keine URL, sondern eine **RuName** (Redirect-URL-Name).
- Als *Auth accepted URL* der RuName akzeptiert eBay **kein** `http://localhost` und kein HTTP – nur HTTPS.
- Chrome-Extensions können für `chrome.identity.launchWebAuthFlow` die Adresse
  `https://<extension-id>.chromiumapp.org/` nutzen. Diese wird von Chrome **intern abgefangen** und nie
  über das Netzwerk aufgerufen. Genau diese Adresse wird in die RuName eingetragen.

**Einrichtung (einmalig):**

1. `developer.ebay.com/my/keys` → Produktions-Keyset. **App ID** = Client-ID, **Cert ID** = Client-Secret.
2. *User Tokens* → *Add eBay Redirect URL* → RuName übernehmen.
3. Als *Auth accepted URL* die in den Einstellungen angezeigte `chromiumapp.org`-Adresse eintragen,
   *OAuth Enabled* ankreuzen, speichern.
4. Scope `sell.fulfillment` für das Keyset freischalten (für Bestellungen lesen und Sendungsnummern melden).
5. Werte in *Einstellungen → eBay-API* eintragen → **Speichern** → **Verbinden** → **Bestellungen laden**.

**Haltbarkeit der Tokens:**

| Token | Laufzeit | Erneuerung |
| --- | --- | --- |
| Access-Token | 2 Stunden | automatisch 60 s vor Ablauf |
| Refresh-Token | ~18 Monate | still im Hintergrund, kein erneutes Login |

Ein neues Login ist nur nötig, wenn der Refresh-Token abläuft oder das eBay-Passwort geändert wird.

**Grenzen:**

- eBay liefert `getOrders` nur für die **letzten 90 Tage**.
- Nur **eigene** Verkäufe (der autorisierte Account), kein Käufer-Konto.
- Client-Secret und Refresh-Token liegen ausschließlich in `chrome.storage.local` (nicht `sync`), das Secret
  wird nie geloggt und nie in einer URL übergeben.
- Ohne eingerichtete API funktioniert die Extension vollständig weiter – die manuelle Übernahme im Toolbar-Popup bleibt der Fallback.

### eBay-Import in Klick-n-Schick und Hermes

Klick-n-Schick **und Hermes** haben einen eigenen eBay-Adressimport im Konto (`/portal/ebayimport` bzw.
`/meinkonto/ebayimport`). Beide brauchen Login. DHL und Novapost bieten **keinen** eBay-Import für Privatkunden an –
dort ist die Übergabe über die eBay-Seite bzw. die API der Weg.

### Sammel-Aktionen auf „Meine Paketscheine"

Über der Tabelle erscheint eine Leiste mit Aktionen für die noch nicht an eBay gemeldeten Paketscheine:
**Offene an eBay melden**, **📦 Alle als verschickt markieren**,
**🖨️+📦 Drucken & melden**
(druckt alle neuen und übergibt genau diese Sendungsnummern direkt an den Melde-Dialog – zwei Klicks weniger),
**⬇ Alle neuen herunterladen** (ein zusammengeführtes PDF `Paketscheine_alle_neu_A4.pdf` bzw. `_A6.pdf`)
und **🏷 Alle Titel abrufen**.
Der Download nutzt das in *Einstellungen → Klick-n-Schick PowerTools → Druckformat* gewählte Format –
A4 zentriert oder A6-Thermo. Download, Kombi-Knopf und Melde-Dialog sind auf noch nicht gemeldete
Sendungen begrenzt; **Alle als verschickt markieren** betrifft die offenen Zeilen der Seite.
Leiste und Melde-Dialog brechen bei vielen Buttons bzw. langen Texten um;
die Zeilenliste bleibt scrollbar, während der Bestätigen-Button immer sichtbar bleibt.

Der Melde-Dialog ist bewusst **einzeilig und ruhig**: pro Paketschein eine Zeile mit
Sendungsnummer · Empfänger · Datum, Versanddienstleister und Bestell-Dropdown – ohne farbige
Rahmen und ohne Vorschaublock. Der Artikel steht direkt im Bestell-Dropdown.

Die Tabelle wird außerdem um zwei Spalten ergänzt:

- **Artikel (eBay)** – am **Anfang** der Tabelle (vor der Paketnummer), etwas breiter, im
  Kopfzeilen-Design des Portals. Quellen sind **beide**: die Ebay-Import-Seite des Portals
  (`/portal/ebayimport`, Tabelle `tblebaydata` – Käufername aus dem Adress-Span, Artikeltitel über
  die Spaltenüberschrift („Artikel"/„Titel") bzw. die längste Textzelle) **und** die eBay-API
  (alle Bestellungen der letzten 90 Tage). Das Portal allein reicht nicht, weil dort nur noch
  nicht importierte Verkäufe stehen. Zuordnung über den Empfängernamen. Die Titel werden beim
  Öffnen der Seite **automatisch abgerufen** (Portal + eBay-API, ohne Toast-Spam); der kleine
  **⟳-Knopf** in einer Zelle und der Leisten-Knopf **🏷 Alle Titel abrufen** laden bei Bedarf neu.
  Steht in der Zelle schon ein Titel, gibt es keinen Knopf. Der Titel bleibt auch nach dem Melden
  erhalten, weil er mit ins Melde-Protokoll geschrieben wird. Der Abruf gleicht auch falsch als
  „offen" geführte Zeilen ab: Ist die zugeordnete Bestellung bei eBay erfüllt und ihre dort
  hinterlegte Sendungsnummer identisch, wird die Zeile als ✓ Gemeldet erkannt und dauerhaft ins
  Melde-Protokoll übernommen (z. B. wenn die Meldung direkt auf ebay.de erfolgte).
  Die Sammel-Leiste selbst ist ein festes 2-Spalten-Grid (Überschrift plus Knopfreihen) –
  kein einzelner Knopf bricht mehr allein um.
- **eBay-Status** – direkt vor der PDF-Aktionsspalte: **✓ Gemeldet**, **✓ Verschickt** oder
  **offen** plus **melden**-Knopf für genau diese Zeile.

**Alle als verschickt markieren** setzt einen lokalen Haken für alle offenen Paketscheine der
Seite (persistiert über `chrome.storage.local`). Markierte Sendungen werden danach **nicht mehr
abgerufen, heruntergeladen oder fürs eBay-Tracking-Matching vorgeschlagen** – sie sind „lokal
erledigt", auch ohne eBay-Meldung. Die Zeile zeigt **✓ Verschickt**; ein Klick auf das Badge hebt
die Markierung wieder auf. Automatische Abgleiche (z. B. „als gemeldet erkannt") überspringen
verschickt markierte Zeilen.

Die **Absender-Spalte** wird ausgeblendet (immer derselbe Absender) und ihr Platz anderweitig
verteilt. Die PDF-Aktionsspalte bleibt die letzte Spalte. Alle Texte in der Tabelle nutzen dieselbe
Schriftgröße, und der Druck-Knopf ist nur noch ein Drucker-Icon (Tooltip + `aria-label` „Drucken").
Ohne Treffer erscheint „–", bei mehrdeutigen Namen „⚠ Prüfen" im Tooltip.

Das Melde-Protokoll (✓ eBay) ist tolerant gegen abweichend formatierte Sendungsnummern und
Zeitstempel: Einträge mit ISO-Zeitstempel, Sekunden oder fehlendem Datum werden nicht mehr
stillschweigend verworfen, und ein Teil-Refresh des Index löscht keine bekannten Meldungen mehr.

## Installation (ladenentpackt)

1. `chrome://extensions` → **Entwicklermodus** aktivieren.
2. **Entpackte Erweiterung laden** → Ordner `sendpilot/` wählen.
3. Optional die alten Tampermonkey-Skripte für `paketda.de` und `klick-n-schick.com/portal` deaktivieren –
   die Extension bringt dieselbe Logik mit (das Klick-n-Schick-Skript erkennt Doppel-Injektion).

Shortcut fürs Popup: `Alt+Shift+P` (änderbar unter `chrome://extensions/shortcuts`).

## Struktur

| Datei | Zweck |
| --- | --- |
| `manifest.json` | MV3-Manifest, Content-Scripts, Popup, Optionsseite, Shortcut |
| `src/background.js` | Service Worker: Tabs öffnen, Verlauf, URL-Bau |
| `src/paketda.js` | Port des Paketda-Userscripts v2.4.1 |
| `src/vendor/pdf-lib.min.js` | Lokal gebündelte `pdf-lib@1.17.1` für PDF-Zuschnitt & Direkt-Druck im Isolated World |
| `src/klick-n-schick.js` | Port der Klick-n-Schick PowerTools v1.4.2 (aus `*.part1.js` + `*.part2.js` gebaut) |
| `popup/*` | Popup (Eingabe, Anbieter, Verlauf) und Optionsseite (Settings, Live-Rechner) |
| `popup/lib.js` | Geteilte Rechen-/URL-Logik (auch von Tests genutzt) |
| `popup/ebay-api.js` | eBay OAuth + Sell Fulfillment API (getOrders) |
| `tools/make-icons.py` | erzeugt `icons/*.png` ohne externe Abhängigkeiten |
| `tools/build.py` | baut `dist/sendpilot-<version>.zip` |
| `tests/lib.test.js` | Selbsttests der Rechen-/URL-Logik (`node tests/lib.test.js`) |

## Unterschiede zur Userscript-Fassung

- `GM_*`-APIs → `chrome.storage` (Einstellungen in `sync`, Klick-n-Schick-PowerTools/Verlauf/Zugangsdaten in `local`) und `chrome.cookies` (Session- & Consent-Cookie-Persistenz über den Service Worker).
- `pdf-lib` ist lokal unter `src/vendor/pdf-lib.min.js` gebündelt (funktioniert offline und direkt im MV3 Isolated World).
- Maß-Übernahme via URL-Parameter funktioniert unverändert (inkl. Packstück-Popup-Iframe dank `all_frames: true`); zusätzlich meldet das Content-Script benutzte Pakete an den Verlauf.
- Alle Klick-n-Schick-PowerTools-Optionen liegen direkt in *Einstellungen → Klick-n-Schick PowerTools*; das schwebende Panel auf `klick-n-schick.com` lässt sich dort per Checkbox ebenfalls aktivieren.

## Bauen und prüfen

```bash
node tests/lib.test.js      # Logik-Tests
node tests/ebay-dom.test.js # eBay-Seitenerfassung
python3 tools/make-icons.py # Icons neu erzeugen
python3 tools/build.py      # ZIP für den Store
```

## Grenzen

- `myhermes.de`, `dpd.com`, `gls-group.com`, `ups.com` nehmen Maße **nicht** per URL entgegen –
  dort wird das Portal geöffnet; Hermes/DPD bekommen die Werte per Autofill, sonst stehen sie im Verlauf bereit.
- Der Autofill hängt an den aktuellen Feldnamen der Portale (React); ändern DHL/Hermes/DPD sie, füllt SendPilot
  nichts statt falsch.
- Die Paketklasse bei Hermes/DPD wird nur gesetzt, wenn das Formular eine erkennbare Radio-Gruppe mit mindestens
  drei Klassenwerten oder ein Klassen-Auswahlfeld hat. Eine bereits gewählte Klasse bleibt unangetastet.
- Der Hermes-eBay-Import liegt hinter der Login-Wall – SendPilot übernimmt die Adresse deshalb über die eBay-Seite
  (kopieren bzw. als CSV-Zeile bereitstellen).
- Chrome zeigt bei aktivem Popup immer das Popup; „Direkt zu Paketda“ gilt für Shortcut und Buttons auf den Seiten.
- Das Zuschneiden der Paketscheine lädt pdf-lib von jsDelivr (einmalig, danach aus dem Cache).
