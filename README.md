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
- Die genaue API-Struktur wurde anhand des quelloffenen Projekts
  [vikramgorla/mcp-swiss](https://github.com/vikramgorla/mcp-swiss)
  verifiziert (das dieselbe API produktiv nutzt). Ein Detail bleibt
  unklar: die genauen String-Werte des Felds `par`, das Pegel- von
  Temperaturmesswerten unterscheidet. `app.js` matched diese daher per
  Regex (`PAR_LEVEL_MATCH` / `PAR_TEMP_MATCH`) und protokolliert jeden
  nicht zugeordneten `par`-Wert im aufklappbaren Bereich
  **„Datenquelle & Diagnose“** am Seitenende. Falls dort Werte auftauchen
  bzw. eine der beiden Kacheln leer bleibt: Diagnose-Text kopieren und
  melden, dann wird die Regex angepasst.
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
