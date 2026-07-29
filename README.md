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

- Aktueller Pegel/Temperatur sowie ein kurzer Verlauf werden zur Laufzeit
  im Browser von [existenz.ch](https://api.existenz.ch/) geladen (freie
  Aufbereitung der BAFU-Messwerte, Station 2168 Sempach).
- **Diese Integration wurde beim Bauen nicht live gegen das Internet
  getestet**, da die Entwicklungsumgebung keinen allgemeinen
  Internetzugriff hatte. Der Code in `app.js` parst die Antwort defensiv
  (mehrere mögliche Feldnamen), protokolliert aber jeden Schritt im
  aufklappbaren Bereich **„Datenquelle & Diagnose“** am Seitenende.
  → Nach dem ersten echten Öffnen im Browser bitte kurz prüfen, ob die
  aktuellen Werte erscheinen. Falls nicht: Diagnose-Panel öffnen, Fehler
  kopieren und melden – meist reicht eine kleine Anpassung der
  Feldnamen/URL in `app.js` (Konstanten `EXISTENZ_BASE`, `LEVEL_KEYS`,
  `TEMP_KEYS` ganz oben in der Datei).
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
