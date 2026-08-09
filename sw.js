"use strict";

const CACHE_NAME = "sempachersee-shell-v6";
// Muss zu den ?v=-Parametern in index.html passen, sonst laedt der Offline-
// Betrieb Dateien nach, die gar nicht vorab gecacht wurden.
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css?v=6",
  "./app.js?v=6",
  "./manifest.webmanifest",
  "./vendor/chart.umd.min.js?v=6",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-512-maskable.png",
  "./icons/favicon-32.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)));
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  const url = new URL(req.url);

  // Nur eigene (same-origin) Dateien cachen. Live-Datenabfragen (API)
  // sollen immer direkt ans Netz gehen - der App-eigene localStorage-Cache
  // in app.js kuemmert sich um den Offline-Fall fuer Messwerte.
  if (url.origin !== self.location.origin) {
    return;
  }

  // Network-first: immer die aktuelle Datei vom Server holen und den Cache
  // damit auffrischen; nur wenn das Netz nicht erreichbar ist, aus dem Cache
  // ausliefern. Cache-first waere hier falsch - es hat dazu gefuehrt, dass
  // installierte Instanzen nach einem Update wochenlang alten Code
  // ausgeliefert haetten.
  // cache: "no-cache" erzwingt eine Revalidierung beim Server (ETag /
  // Last-Modified). Ohne das kann der HTTP-Cache des Browsers dem Service
  // Worker seinerseits eine veraltete Datei liefern - GitHub Pages setzt
  // z.B. ein max-age, wodurch ein Update sonst verzoegert ankaeme.
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((res) => {
        if (res.ok) {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
        }
        return res;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        // Offline-Navigation auf eine unbekannte URL: App-Shell ausliefern.
        if (req.mode === "navigate") {
          const shell = await caches.match("./index.html");
          if (shell) return shell;
        }
        throw new Error("offline und nicht im Cache");
      })
  );
});
