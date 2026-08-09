"use strict";

/* ------------------------------------------------------------------------
 * Konfiguration
 *
 * Datenquelle: existenz.ch (inoffizielle, frei nutzbare JSON-Aufbereitung
 * der BAFU-Hydrodaten, CORS-offen). Offizielle Rohdaten: BAFU Station 2168
 * (Sempach) via https://www.hydrodaten.admin.ch/de/seen-und-fluesse/stationen-und-daten/2168
 *
 * API-Struktur verifiziert anhand des quelloffenen Projekts
 * github.com/vikramgorla/mcp-swiss (src/modules/weather.ts), das dieselbe
 * existenz.ch-API produktiv nutzt:
 *   GET /apiv1/hydro/locations                       -> { payload: { "<id>": { id, name, details: { "water-body-name", "water-body-type" } } } }
 *   GET /apiv1/hydro/latest?locations=<id>            -> { payload: [ { timestamp (unix s), loc, par, val }, ... ] }
 *   GET /apiv1/hydro/daterange?locations=<id>&startdt=YYYY-MM-DD&enddt=YYYY-MM-DD -> gleiche Form wie latest
 *
 * Die genauen String-Werte von "par" (Pegel vs. Temperatur) sind nicht
 * dokumentiert, da existenz.ch sie unveraendert durchreicht. Der Code
 * matched daher per Regex und protokolliert alle gesehenen "par"-Werte im
 * "Datenquelle & Diagnose"-Panel - falls die Regex nicht passt, dort
 * nachsehen und PAR_LEVEL_MATCH / PAR_TEMP_MATCH unten anpassen.
 * ---------------------------------------------------------------------- */
const EXISTENZ_BASE = "https://api.existenz.ch/apiv1/hydro";
const LOCATIONS_URL = `${EXISTENZ_BASE}/locations`;
const STATION_NAME_MATCH = /sempach/i;
const FALLBACK_STATION_ID = "2168"; // BAFU-Stationsnummer Sempach, falls Namenssuche fehlschlaegt
const APP_ID = "sempachersee-pwa";

// existenz.ch liefert fuer Sempach real den par-Wert "height" (verifiziert
// im Diagnose-Log). Zusaetzlich abgedeckt: sprechende Namen ("level-mean")
// und kurze BAFU-Kuerzel ("P" = Pegel, "T" = Temperatur).
// Bewusst NICHT erfasst: "Q" (Abfluss) - das ist kein Seepegel.
const PAR_LEVEL_MATCH = /^p$|height|lev|pegel|stand|wsp/i;
const PAR_TEMP_MATCH = /^t$|temp/i;

// Wird als erste Zeile ins Diagnose-Panel geschrieben, damit auf einen Blick
// erkennbar ist, welcher Stand tatsaechlich laeuft (Cache-Probleme!).
const APP_VERSION = "6";

const RECENT_DAYS = 30;
const CACHE_KEY = "sempachersee-cache-v2";
const STATION_ID_KEY = "sempachersee-station-id";

/* ------------------------------------------------------------------------
 * Diagnose-Log
 * ---------------------------------------------------------------------- */
const debugLines = [];
function logDebug(msg) {
  const line = `${new Date().toLocaleTimeString("de-CH")}  ${msg}`;
  debugLines.push(line);
  const el = document.getElementById("debug-content");
  if (el) el.textContent = debugLines.join("\n");
}

/* ------------------------------------------------------------------------
 * Helpers
 * ---------------------------------------------------------------------- */
function fmtNumber(v, digits) {
  if (v === null || v === undefined || Number.isNaN(v)) return "–";
  return v.toLocaleString("de-CH", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

function fmtDateTime(d) {
  if (!d) return "";
  return d.toLocaleString("de-CH", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });
}

function fmtDateShort(d) {
  return d.toLocaleDateString("de-CH", { day: "2-digit", month: "2-digit" });
}

async function fetchJSON(url, timeoutMs = 8000) {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal, headers: { Accept: "application/json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(t);
  }
}

function findKeyCaseInsensitive(obj, candidates) {
  if (!obj || typeof obj !== "object") return undefined;
  const keys = Object.keys(obj);
  for (const cand of candidates) {
    const found = keys.find((k) => k.toLowerCase() === cand);
    if (found) return obj[found];
  }
  return undefined;
}

function fmtISODate(d) {
  return d.toISOString().slice(0, 10);
}

/** Splits a flat array of {timestamp (unix s), loc, par, val} readings into
 * level/temperature series, sorted by time. Logs any "par" values that
 * don't match either pattern so mismatches are visible in the debug panel. */
function classifyReadings(readings) {
  const level = [];
  const temperature = [];
  const unclassified = new Set();

  for (const r of readings) {
    if (typeof r.val !== "number" || typeof r.timestamp !== "number") continue;
    const point = { t: new Date(r.timestamp * 1000), v: r.val };
    if (PAR_LEVEL_MATCH.test(r.par)) {
      level.push(point);
    } else if (PAR_TEMP_MATCH.test(r.par)) {
      temperature.push(point);
    } else {
      unclassified.add(r.par);
    }
  }

  if (unclassified.size) {
    logDebug(`Nicht zugeordnete par-Werte: ${[...unclassified].join(", ")}`);
  }

  level.sort((a, b) => a.t - b.t);
  temperature.sort((a, b) => a.t - b.t);
  return { level, temperature };
}

/* ------------------------------------------------------------------------
 * Datenbeschaffung
 * ---------------------------------------------------------------------- */
/** Der Stationseintrag traegt mehrere Kennungen: den Dictionary-Key, ein
 * "name"-Feld (bei Sempach die BAFU-Nummer 2168) und eine interne "id"
 * (dort 86). Welche davon der "locations"-Parameter erwartet, ist nicht
 * dokumentiert - die interne id liefert jedenfalls keine Messwerte. Statt
 * zu raten, sammeln wir alle Kandidaten und probieren sie der Reihe nach. */
async function resolveStationCandidates() {
  const candidates = [];
  const add = (v) => {
    const s = v === null || v === undefined ? "" : String(v).trim();
    if (s && !candidates.includes(s)) candidates.push(s);
  };

  try {
    logDebug(`GET ${LOCATIONS_URL}`);
    const data = await fetchJSON(LOCATIONS_URL);
    const dict = (data && data.payload) || {};
    const entries = Object.entries(dict);
    logDebug(`${entries.length} Stationen erhalten`);

    // Es koennen mehrere Stationen am selben Gewaesser liegen (z.B. eine
    // separate fuer die Wassertemperatur), deshalb alle passenden sammeln.
    const hits = entries.filter(([key, s]) => {
      const name = s && s.name ? String(s.name) : "";
      const waterBody = s && s.details ? String(s.details["water-body-name"] || "") : "";
      return STATION_NAME_MATCH.test(name) || STATION_NAME_MATCH.test(waterBody) || key === FALLBACK_STATION_ID;
    });

    if (hits.length) {
      hits.forEach(([key, s]) => {
        const waterBody = s && s.details ? s.details["water-body-name"] : "";
        logDebug(`Station: key=${key} name=${s && s.name} id=${s && s.id} (${waterBody})`);
      });

      // "locations" ist ein Plural-Parameter: zuerst alle passenden Stationen
      // gemeinsam abfragen, damit eine evtl. separate Temperaturstation
      // mitkommt. Liefert das nichts, greifen die Einzel-Kandidaten unten.
      if (hits.length > 1) {
        add(hits.map(([key]) => key).join(","));
      }
      hits.forEach(([key, s]) => {
        add(key);
        add(s && s.name);
      });
      hits.forEach(([, s]) => add(s && s.id));
    } else {
      logDebug("Sempach nicht in Stationsliste gefunden");
    }
  } catch (err) {
    logDebug(`Stationssuche fehlgeschlagen: ${err.message}`);
  }

  add(FALLBACK_STATION_ID);
  logDebug(`Kandidaten fuer locations: ${candidates.join(", ")}`);
  return candidates;
}

/** Holt payload und meldet klar, wenn die Antwort nicht die erwartete Form
 * hat - sonst sieht eine leere Antwort wie ein leeres Array aus. */
async function fetchPayload(url, label) {
  logDebug(`GET ${url}`);
  const data = await fetchJSON(url);
  const payload = data && data.payload;
  if (!Array.isArray(payload)) {
    logDebug(`${label}: unerwartete Antwortform (payload=${typeof payload})`);
    return [];
  }
  logDebug(`${label}: ${payload.length} Messwerte`);
  if (payload.length) {
    const pars = [...new Set(payload.map((r) => r.par))];
    logDebug(`  vorhandene par-Werte: ${pars.join(", ")}`);
  }
  return payload;
}

function latestUrl(stationId) {
  return `${EXISTENZ_BASE}/latest?locations=${encodeURIComponent(stationId)}&app=${APP_ID}`;
}

function daterangeUrl(stationId, startDate, endDate) {
  return `${EXISTENZ_BASE}/daterange?locations=${encodeURIComponent(stationId)}&startdt=${fmtISODate(startDate)}&enddt=${fmtISODate(endDate)}&app=${APP_ID}`;
}

/** Probiert die Kandidaten durch, bis /latest tatsaechlich Messwerte
 * liefert, und holt dann den Verlauf fuer dieselbe Kennung. */
async function loadMeasurements(startDate, endDate) {
  let remembered = null;
  try {
    remembered = localStorage.getItem(STATION_ID_KEY);
  } catch (e) {
    /* localStorage nicht verfuegbar - unkritisch */
  }

  let candidates = await resolveStationCandidates();
  if (remembered) {
    // Zuletzt funktionierende Kennung zuerst probieren.
    candidates = [remembered, ...candidates.filter((c) => c !== remembered)];
  }

  for (const id of candidates) {
    const latestRaw = await fetchPayload(latestUrl(id), `latest (locations=${id})`);
    if (!latestRaw.length) {
      logDebug(`  -> keine Daten fuer locations=${id}, naechster Kandidat`);
      continue;
    }
    try {
      localStorage.setItem(STATION_ID_KEY, id);
    } catch (e) {
      /* localStorage nicht verfuegbar - unkritisch */
    }
    const rangeRaw = await fetchPayload(daterangeUrl(id, startDate, endDate), `daterange (locations=${id})`);
    return { latest: classifyReadings(latestRaw), recent: classifyReadings(rangeRaw) };
  }

  throw new Error("Keine der Stations-Kennungen lieferte Messwerte (siehe Log oben)");
}

function latestOf(series) {
  if (!series.length) return null;
  const last = series[series.length - 1];
  return { value: last.v, timestamp: last.t };
}

/* ------------------------------------------------------------------------
 * Cache (localStorage) fuer Offline-/Soforteinblendung
 * ---------------------------------------------------------------------- */
function saveCache(payload) {
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({ savedAt: Date.now(), payload }));
  } catch (e) {
    /* Speicher voll oder nicht verfuegbar - ignorieren, nicht kritisch */
  }
}

function loadCache() {
  try {
    const raw = localStorage.getItem(CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

/* ------------------------------------------------------------------------
 * Rendering: aktuelle Werte
 * ---------------------------------------------------------------------- */
/** Markiert eine Kachel als "von der Quelle nicht geliefert" - einmalig,
 * damit wiederholte Aufrufe (Cache + Live) den Hinweis nicht duplizieren. */
function markValueUnavailable(cardId, valueId) {
  const card = document.getElementById(cardId);
  const valueEl = document.getElementById(valueId);
  if (!card || !valueEl) return;
  valueEl.textContent = "–";
  if (card.querySelector(".value-missing")) return;
  const note = document.createElement("span");
  note.className = "value-missing";
  note.textContent = "von der Datenquelle nicht geliefert";
  card.appendChild(note);
}

function renderCurrent(current, sourceLabel) {
  const levelEl = document.getElementById("level-value");
  const tempEl = document.getElementById("temp-value");
  const updatedEl = document.getElementById("last-updated");

  if (current.level) {
    levelEl.textContent = fmtNumber(current.level.value, 2);
  }
  if (current.temperature) {
    tempEl.textContent = fmtNumber(current.temperature.value, 1);
  } else {
    // Nicht kommentarlos "–" stehen lassen: die Quelle liefert fuer diese
    // Station schlicht keine Wassertemperatur.
    markValueUnavailable("card-temp", "temp-value");
  }
  if (!current.level) {
    markValueUnavailable("card-level", "level-value");
  }

  const rawTs = (current.level && current.level.timestamp) || (current.temperature && current.temperature.timestamp);
  const ts = rawTs ? (rawTs instanceof Date ? rawTs : new Date(rawTs)) : null;
  updatedEl.textContent = ts
    ? `Stand: ${fmtDateTime(ts)} · ${sourceLabel}`
    : `${sourceLabel}`;
}

/* ------------------------------------------------------------------------
 * Charts
 * ---------------------------------------------------------------------- */
const charts = {};

function renderLineChart(canvasId, series, color, unit, digits) {
  const canvas = document.getElementById(canvasId);
  if (!canvas) return;
  const labels = series.map((p) => fmtDateShort(p.t) + " " + p.t.toLocaleTimeString("de-CH", { hour: "2-digit", minute: "2-digit" }));
  const values = series.map((p) => p.v);

  if (charts[canvasId]) charts[canvasId].destroy();
  charts[canvasId] = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels,
      datasets: [
        {
          data: values,
          borderColor: color,
          backgroundColor: color,
          pointRadius: 0,
          borderWidth: 2,
          tension: 0.25,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { maxTicksLimit: 6, autoSkip: true }, grid: { display: false } },
        y: { ticks: { callback: (v) => `${Number(v).toFixed(digits)} ${unit}` }, grid: { color: "rgba(128,128,128,0.15)" } },
      },
    },
  });
}

function showEmptyState(statusId, message) {
  const el = document.getElementById(statusId);
  if (el) el.textContent = message;
}

/* ------------------------------------------------------------------------
 * Jahresvergleich / Allzeit: mit freier Live-Quelle nicht verfuegbar.
 *
 * Erweiterungspfad: Sobald ein CSV-Export mit mehrjaehrigen Messwerten
 * vorliegt (z.B. manueller Export von hydrodaten.admin.ch oder Bestellung
 * beim BAFU-Datenservice Hydrologie), kann er hier als statisches JSON
 * eingebunden und ueber renderLineChart() je Jahr als eigenes Dataset
 * dargestellt werden.
 * ---------------------------------------------------------------------- */
function renderUnavailable(prefix) {
  showEmptyState(
    `status-level-${prefix}`,
    "Keine mehrjährige Datenquelle konfiguriert. Historische Daten können beim BAFU-Datenservice Hydrologie bestellt werden (siehe Link unten)."
  );
  showEmptyState(
    `status-temp-${prefix}`,
    "Keine mehrjährige Datenquelle konfiguriert. Historische Daten können beim BAFU-Datenservice Hydrologie bestellt werden (siehe Link unten)."
  );
}

/* ------------------------------------------------------------------------
 * Tabs
 * ---------------------------------------------------------------------- */
function setupTabs() {
  const buttons = document.querySelectorAll(".tab-btn");
  buttons.forEach((btn) => {
    btn.addEventListener("click", () => {
      buttons.forEach((b) => {
        b.classList.remove("active");
        b.setAttribute("aria-selected", "false");
      });
      btn.classList.add("active");
      btn.setAttribute("aria-selected", "true");

      const range = btn.dataset.range;
      document.querySelectorAll(".chart-panel").forEach((panel) => {
        panel.hidden = panel.dataset.panel !== range;
      });
    });
  });
}

/* ------------------------------------------------------------------------
 * Bootstrap
 * ---------------------------------------------------------------------- */
async function init() {
  logDebug(`App-Version ${APP_VERSION}`);
  setupTabs();
  renderUnavailable("yearly");
  renderUnavailable("alltime");

  const cache = loadCache();
  if (cache && cache.payload) {
    logDebug(`Cache gefunden (Stand ${new Date(cache.savedAt).toLocaleString("de-CH")})`);
    renderCurrent(cache.payload.current, "aus Cache");
    if (cache.payload.recent) {
      const rec = cache.payload.recent;
      if (rec.level && rec.level.length) {
        const levelPoints = rec.level.map((p) => ({ t: new Date(p.t), v: p.v }));
        renderLineChart("chart-level-recent", levelPoints, getComputedColor("--level-color"), "m", 2);
        showEmptyState("status-level-recent", `Zeitraum: ${fmtDateShort(levelPoints[0].t)} – ${fmtDateShort(levelPoints[levelPoints.length - 1].t)} (aus Cache)`);
      }
      if (rec.temperature && rec.temperature.length) {
        const tempPoints = rec.temperature.map((p) => ({ t: new Date(p.t), v: p.v }));
        renderLineChart("chart-temp-recent", tempPoints, getComputedColor("--temp-color"), "°C", 1);
        showEmptyState("status-temp-recent", `Zeitraum: ${fmtDateShort(tempPoints[0].t)} – ${fmtDateShort(tempPoints[tempPoints.length - 1].t)} (aus Cache)`);
      }
    }
  }

  try {
    const endDate = new Date();
    const startDate = new Date(endDate.getTime() - RECENT_DAYS * 24 * 3600 * 1000);

    const { latest, recent } = await loadMeasurements(startDate, endDate);

    const current = {
      level: latestOf(latest.level) || latestOf(recent.level),
      temperature: latestOf(latest.temperature) || latestOf(recent.temperature),
    };

    if (!current.level && !current.temperature) {
      throw new Error("Keine Messwerte in Antwort gefunden (par-Zuordnung pruefen, siehe Log oben)");
    }

    renderCurrent(current, "existenz.ch (BAFU)");
    saveCache({ current, recent });

    if (recent.level.length) {
      renderLineChart("chart-level-recent", recent.level, getComputedColor("--level-color"), "m", 2);
      showEmptyState("status-level-recent", `Zeitraum: ${fmtDateShort(recent.level[0].t)} – ${fmtDateShort(recent.level[recent.level.length - 1].t)}`);
    } else {
      showEmptyState("status-level-recent", "Keine Verlaufsdaten in der Antwort gefunden.");
    }

    if (recent.temperature.length) {
      renderLineChart("chart-temp-recent", recent.temperature, getComputedColor("--temp-color"), "°C", 1);
      showEmptyState("status-temp-recent", `Zeitraum: ${fmtDateShort(recent.temperature[0].t)} – ${fmtDateShort(recent.temperature[recent.temperature.length - 1].t)}`);
    } else {
      showEmptyState(
        "status-temp-recent",
        "Die Messstation Sempach liefert über diese Datenquelle nur den Wasserstand, keine Wassertemperatur."
      );
    }

    logDebug("Live-Daten erfolgreich geladen");
  } catch (err) {
    logDebug(`Fehler: ${err.message}`);
    if (!cache) {
      document.getElementById("last-updated").textContent = "Live-Daten momentan nicht abrufbar.";
      showEmptyState("status-level-recent", "Daten momentan nicht abrufbar. Details siehe „Datenquelle & Diagnose“ unten.");
      showEmptyState("status-temp-recent", "Daten momentan nicht abrufbar. Details siehe „Datenquelle & Diagnose“ unten.");
    } else {
      document.getElementById("last-updated").textContent += " (Live-Aktualisierung fehlgeschlagen, zeige letzten Stand)";
    }
  }
}

function getComputedColor(varName) {
  return getComputedStyle(document.documentElement).getPropertyValue(varName).trim() || "#1e78a0";
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}

if ("serviceWorker" in navigator) {
  // Uebernimmt ein neu installierter Service Worker die Kontrolle, laeuft im
  // Dokument noch der alte (gecachte) Code - einmal neu laden, damit der
  // Nutzer nach einem Update nicht auf einer alten Version sitzen bleibt.
  let reloadingForUpdate = false;
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    if (reloadingForUpdate) return;
    reloadingForUpdate = true;
    window.location.reload();
  });

  window.addEventListener("load", () => {
    navigator.serviceWorker
      // updateViaCache: "none" - sw.js selbst nie aus dem HTTP-Cache nehmen,
      // sonst wird ein Update evtl. gar nicht erst bemerkt.
      .register("sw.js", { updateViaCache: "none" })
      .then((reg) => reg.update())
      .catch((e) => logDebug(`SW-Registrierung fehlgeschlagen: ${e.message}`));
  });
}
