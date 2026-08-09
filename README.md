# Sempachersee – Pegel & Temperatur

Single-Purpose Website (installierbar als PWA) für aktuellen Wasserstand
und Wassertemperatur des Sempachersees, mit Verlaufsdiagrammen.

## Struktur

- `index.html`, `styles.css`, `app.js` – die eigentliche Seite
- `vendor/chart.umd.min.js` – lokal eingebundenes Chart.js (für Offline-Nutzung)
- `manifest.webmanifest`, `sw.js`, `icons/` – PWA-Grundlagen (installierbar, offline-fähig)

Kein Build-Schritt nötig – einfach die Dateien auf einen beliebigen
statischen Webhost legen (GitHub Pages, Netlify, Vercel, eigener Server).
**Wichtig:** PWAs benötigen HTTPS (oder `localhost`), sonst wird kein
Service Worker registriert und "Zum Home-Bildschirm hinzufügen" fehlt.

## Datenquellen & bekannte Einschränkung

- Aktueller Pegel/Temperatur sowie ein 30-Tage-Verlauf werden zur Laufzeit
  im Browser von [existenz.ch](https://api.existenz.ch/) geladen (freie
  Aufbereitung der BAFU-Messwerte, Station 2168 Sempach) über
  `GET /apiv1/hydro/locations`, `/apiv1/hydro/latest` und
  `/apiv1/hydro/daterange`.
- Die API-Struktur wurde anhand des quelloffenen Projekts
  [vikramgorla/mcp-swiss](https://github.com/vikramgorla/mcp-swiss)
  verifiziert (das dieselbe API produktiv nutzt) und anschliessend gegen
  die echten Antworten im Diagnose-Panel nachgeschärft:
  - Der `locations`-Parameter erwartet die BAFU-Nummer (`2168`), **nicht**
    die interne `id` (`86`) aus der Stationsliste. `app.js` probiert
    darum alle Kennungen durch, bis Messwerte kommen, und merkt sich die
    funktionierende.
  - Der `par`-Wert für den Pegel lautet real `height`. Erkannt werden
    zusätzlich `P`, `level`, `pegel` u.ä.; `Q` (Abfluss) bewusst nicht.
- **Die Wassertemperatur liefert diese Quelle für Sempach nicht.** In den
  Antworten kommt ausschliesslich `height` vor. Die App zeigt das offen an
  („von der Datenquelle nicht geliefert“), statt eine leere Kachel stehen
  zu lassen. Sollte es eine separate Temperaturstation am selben See geben,
  wird sie automatisch mitgenutzt – die Stationssuche sammelt alle
  Sempachersee-Einträge und fragt sie gemeinsam ab.
  Für echte Temperaturdaten wäre eine andere Quelle nötig (z.B. direkt
  [hydrodaten.admin.ch](https://www.hydrodaten.admin.ch/de/seen-und-fluesse/stationen-und-daten/2168),
  das die Wassertemperatur ausweist, aber keine offene CORS-API bietet).
- **Cache-Hinweis:** Die Asset-URLs in `index.html` tragen einen
  `?v=`-Parameter, und `app.js` schreibt `App-Version <n>` als erste Zeile
  ins Diagnose-Panel. Beim Ausliefern einer neuen Version beide
  hochzählen (`APP_VERSION`, die `?v=`-Parameter, `CACHE_NAME` in `sw.js`) –
  sonst können installierte Instanzen alte Dateien weiterverwenden.
- **Jahresvergleich und Allzeitvergleich sind aktuell nicht befüllt.**
  Das BAFU stellt mehrjährige historische Daten für Seen nicht über eine
  offene Live-API bereit – sie müssen beim
  [Datenservice Hydrologie](https://www.bafu.admin.ch/de/datenservice-hydrologie-fuer-fliessgewaesser-und-seen)
  bestellt werden, oder lassen sich manuell von
  [hydrodaten.admin.ch](https://www.hydrodaten.admin.ch/de/seen-und-fluesse/stationen-und-daten/2168)
  exportieren.

  **Erweiterungspfad:** Sobald ein CSV/JSON-Export mit mehrjährigen
  Werten vorliegt, kann er als statische Datei (z.B. `history.json`)
  ins Projekt gelegt und in `app.js` in der Funktion `renderUnavailable`
  durch echtes Laden + `renderLineChart(...)` pro Jahr ersetzt werden.
  Die Chart-Container und Tabs dafür existieren bereits.

## Lokal testen

```bash
python3 -m http.server 8000
```

Dann `http://localhost:8000` öffnen. Service Worker und "Add to Home
Screen" funktionieren auch über `localhost` ohne HTTPS.
