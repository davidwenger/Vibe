"use strict";

/* ------------------------------------------------------------------------
 * Konfiguration
 *
 * Datenquelle: existenz.ch (inoffizielle, frei nutzbare JSON-Aufbereitung
 * der BAFU-Hydrodaten, CORS-offen). Offizielle Rohdaten: BAFU Station 2168
 * (Sempach) via https://www.hydrodaten.admin.ch/de/seen-und-fluesse/stationen-und-daten/2168
 *
 * WICHTIG: Der genaue Antwortaufbau der existenz.ch-API wurde beim Bauen
 * dieser Seite nicht live gegen das Internet verifiziert (Sandbox ohne
 * Netzzugriff). Der Code parst daher defensiv (mehrere mögliche Feld-
 * namen) und protokolliert jeden Schritt im "Datenquelle & Diagnose"-Panel
 * am Seitenende. Falls beim echten Testen im Browser ein Feldname nicht
 * passt, hier (EXISTENZ_BASE / KEY-Listen unten) nachjustieren.
 * ---------------------------------------------------------------------- */
const EXISTENZ_BASE = "https://api.existenz.ch/v1/hydro";
const LOCATIONS_URL = `${EXISTENZ_BASE}/locations`;
const STATION_NAME_MATCH = /sempach/i;

const LEVEL_KEYS = ["level", "waterlevel", "water_level", "pegel", "height", "stand"];
const TEMP_KEYS = ["temperature", "watertemperature", "water_temperature", "temp", "wassertemperatur"];

const CACHE_KEY = "sempachersee-cache-v1";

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

/** Normalizes a single "current value" entry which might be a plain number,
 * or an object like {value, unit, timestamp|datetime|time}. */
function normalizeValueEntry(entry) {
  if (entry === null || entry === undefined) return null;
  if (typeof entry === "number") return { value: entry, timestamp: null };
  if (typeof entry === "object") {
    const value = findKeyCaseInsensitive(entry, ["value", "val", "measurement"]);
    const ts = findKeyCaseInsensitive(entry, ["timestamp", "datetime", "time", "date", "ts"]);
    if (typeof value === "number") {
      return { value, timestamp: ts ? new Date(ts) : null };
    }
  }
  return null;
}

/** Normalizes a time series which might be an array of {timestamp,value}
 * objects or an array of [timestamp, value] tuples. */
function normalizeSeries(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (Array.isArray(item) && item.length >= 2) {
      const t = new Date(item[0]);
      const v = Number(item[1]);
      if (!Number.isNaN(v) && !Number.isNaN(t.getTime())) out.push({ t, v });
    } else if (item && typeof item === "object") {
      const ts = findKeyCaseInsensitive(item, ["timestamp", "datetime", "time", "date", "ts"]);
      const val = findKeyCaseInsensitive(item, ["value", "val", "measurement"]);
      const t = ts ? new Date(ts) : null;
      const v = Number(val);
      if (t && !Number.isNaN(t.getTime()) && !Number.isNaN(v)) out.push({ t, v });
    }
  }
  out.sort((a, b) => a.t - b.t);
  return out;
}

/* ------------------------------------------------------------------------
 * Datenbeschaffung
 * ---------------------------------------------------------------------- */
async function loadSempachLocation() {
  logDebug(`GET ${LOCATIONS_URL}`);
  const data = await fetchJSON(LOCATIONS_URL);
  const list = Array.isArray(data)
    ? data
    : findKeyCaseInsensitive(data, ["locations", "data", "results", "items"]) || [];
  logDebug(`${list.length} Stationen erhalten`);

  const match = list.find((loc) => {
    const name = findKeyCaseInsensitive(loc, ["name"]) || "";
    const waterBody = findKeyCaseInsensitive(loc, ["water_body_name", "waterbodyname"]) || "";
    return STATION_NAME_MATCH.test(name) || STATION_NAME_MATCH.test(waterBody);
  });

  if (!match) throw new Error("Sempachersee nicht in Stationsliste gefunden");
  logDebug("Station Sempach gefunden");
  return match;
}

function extractCurrent(location) {
  const latest = findKeyCaseInsensitive(location, ["latest_values", "latestvalues", "latest"]) || {};
  const levelRaw = findKeyCaseInsensitive(latest, LEVEL_KEYS);
  const tempRaw = findKeyCaseInsensitive(latest, TEMP_KEYS);
  return {
    level: normalizeValueEntry(levelRaw),
    temperature: normalizeValueEntry(tempRaw),
  };
}

function extractRecentSeries(location) {
  const last24 = findKeyCaseInsensitive(location, ["last_24h_values", "last24hvalues", "last_24h", "recent_values"]) || {};
  const levelRaw = findKeyCaseInsensitive(last24, LEVEL_KEYS);
  const tempRaw = findKeyCaseInsensitive(last24, TEMP_KEYS);
  return {
    level: normalizeSeries(levelRaw),
    temperature: normalizeSeries(tempRaw),
  };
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
function renderCurrent(current, sourceLabel) {
  const levelEl = document.getElementById("level-value");
  const tempEl = document.getElementById("temp-value");
  const updatedEl = document.getElementById("last-updated");

  if (current.level) levelEl.textContent = fmtNumber(current.level.value, 2);
  if (current.temperature) tempEl.textContent = fmtNumber(current.temperature.value, 1);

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
    const location = await loadSempachLocation();
    const current = extractCurrent(location);
    const recent = extractRecentSeries(location);

    if (!current.level && !current.temperature) {
      throw new Error("Keine aktuellen Werte in Antwort gefunden (Feldnamen pruefen)");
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
      showEmptyState("status-temp-recent", "Keine Verlaufsdaten in der Antwort gefunden.");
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
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((e) => logDebug(`SW-Registrierung fehlgeschlagen: ${e.message}`));
  });
}
