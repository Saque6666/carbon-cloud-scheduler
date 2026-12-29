// CarbonShift carbon data providers — LIVE DATA ONLY.
// Sources: "live-uk" (UK Carbon Intensity API: current England intensity +
// 48-hour forecast curve, free, no key), "live-fr" (RTE éCO2mix open data:
// latest real-time CO2 rate for France, free, no key) and
// "live-electricitymaps" (Electricity Maps, only when
// ELECTRICITYMAPS_API_KEY is set).
// Regions with no live source return source "unavailable" and intensity null.
// Nothing here invents a number: no baselines, no day-profile, no fallback
// to made-up values. When live data is down, the app says so and the
// scheduler refuses to schedule.

import { REGIONS } from "./engine.mjs";

const UK_CURRENT_URL = "https://api.carbonintensity.org.uk/regional/england";
const UK_FORECAST_URL = (fromISO) =>
  // Do NOT encodeURIComponent the timestamp: the API 400s on %3A colons.
  `https://api.carbonintensity.org.uk/intensity/${fromISO}/fw48h`;
const FETCH_TIMEOUT_MS = 8000;

function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

// Live UK Carbon Intensity API (free, no key) — England region, which
// includes London (eu-west-2). Current half-hour slot.
// Response shape: { data: [ { data: [ { intensity: { actual, forecast } } ] } ] }
export async function fetchUkCurrent() {
  const res = await fetchWithTimeout(UK_CURRENT_URL, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`UK Carbon Intensity API returned HTTP ${res.status}`);
  const json = await res.json();
  const entry = json?.data?.[0]?.data?.[0];
  const value = entry?.intensity?.actual ?? entry?.intensity?.forecast;
  if (typeof value !== "number") throw new Error("UK Carbon Intensity API returned no intensity value");
  return { region: "eu-west-2", intensity: value, source: "live-uk", fetchedAt: new Date().toISOString() };
}

// Live UK 48-hour forecast (free, no key): half-hourly forecast intensities
// for Great Britain, aggregated to an hourly curve keyed by hour-start ISO.
// This is what lets the scheduler genuinely move work to lower-carbon hours.
export async function fetchUkForecast(now = new Date()) {
  const from = new Date(now);
  from.setUTCMinutes(0, 0, 0);
  // The API wants YYYY-MM-DDTHH:MMZ — full ISO (seconds/milliseconds) 400s.
  const res = await fetchWithTimeout(UK_FORECAST_URL(from.toISOString().slice(0, 16) + 'Z'), {
    headers: { Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`UK Carbon Intensity forecast API returned HTTP ${res.status}`);
  const json = await res.json();
  const slots = Array.isArray(json?.data) ? json.data : [];
  const buckets = {};
  for (const slot of slots) {
    const v = slot?.intensity?.forecast;
    if (typeof v !== "number" || !slot.from) continue;
    const hour = new Date(slot.from);
    hour.setUTCMinutes(0, 0, 0);
    const key = hour.toISOString();
    buckets[key] = buckets[key] || [];
    buckets[key].push(v);
  }
  const curve = {};
  for (const [key, vals] of Object.entries(buckets)) {
    curve[key] = Math.round(vals.reduce((a, b) => a + b, 0) / vals.length);
  }
  if (Object.keys(curve).length === 0) {
    throw new Error("UK Carbon Intensity forecast API returned no forecast values");
  }
  return { region: "eu-west-2", source: "live-uk", fetchedAt: new Date().toISOString(), curve };
}

// Live France CO2 rate (free, no key) — RTE éCO2mix open data (ODRÉ).
// Latest real-time 15-minute row with a non-null taux_co2 (gCO2/kWh).
// Verified live 2026-12-29 07:21 UTC: 2026-12-29T07:00Z, 16 gCO2/kWh.
// No forecast is published for the CO2 rate, so the engine uses the current
// value flat (the same fallback it uses for any live region without a curve).
// Staleness guard: a reading older than 2 hours is rejected — stale grid
// data must never steer a scheduling decision.
const FR_CURRENT_URL =
  "https://opendata.reseaux-energies.fr/api/explore/v2.1/catalog/datasets/eco2mix-national-tr/records?limit=1&order_by=date_heure%20DESC&where=taux_co2%20IS%20NOT%20NULL";
export async function fetchFrCurrent(now = new Date()) {
  const res = await fetchWithTimeout(FR_CURRENT_URL, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`RTE éCO2mix API returned HTTP ${res.status}`);
  const json = await res.json();
  const row = Array.isArray(json?.results) ? json.results[0] : null;
  const value = row?.taux_co2;
  const at = row?.date_heure ? new Date(row.date_heure) : null;
  if (typeof value !== "number" || !at || Number.isNaN(at.getTime())) {
    throw new Error("RTE éCO2mix API returned no CO2 rate");
  }
  if (now.getTime() - at.getTime() > 2 * 3600_000 || at.getTime() - now.getTime() > 3600_000) {
    throw new Error(`RTE éCO2mix reading is stale (${row.date_heure})`);
  }
  return { region: "eu-west-3", intensity: value, source: "live-fr", fetchedAt: new Date().toISOString() };
}

// Electricity Maps (only when ELECTRICITYMAPS_API_KEY is set).
// https://api.electricitymap.org/v3/carbon-intensity/latest?zone=...
const EM_ZONES = {
  "ap-south-1": "IN-MH",
  "eu-west-1": "IE",
  "us-east-1": "US-MIDA-PJM",
  "eu-west-2": "GB",
  "ap-southeast-1": "SG",
  "us-west-1": "US-CAL-CISO",
  "us-west-2": "US-NW-PACW",
  "eu-central-1": "DE",
  "ap-northeast-1": "JP-TK",
  "ap-southeast-2": "AU-NSW",
  "eu-west-3": "FR",
};

export async function fetchElectricityMapsIntensity(regionId, apiKey) {
  const zone = EM_ZONES[regionId];
  if (!zone) throw new Error(`No Electricity Maps zone for ${regionId}`);
  const res = await fetchWithTimeout(
    `https://api.electricitymap.org/v3/carbon-intensity/latest?zone=${encodeURIComponent(zone)}`,
    { headers: { "auth-token": apiKey, Accept: "application/json" } }
  );
  if (!res.ok) throw new Error(`Electricity Maps returned HTTP ${res.status}`);
  const json = await res.json();
  if (typeof json?.carbonIntensity !== "number")
    throw new Error("Electricity Maps returned no carbonIntensity value");
  return {
    region: regionId,
    intensity: json.carbonIntensity,
    source: "live-electricitymaps",
    fetchedAt: new Date().toISOString(),
  };
}

// Get current intensities for all regions — live values only.
// Returns { values: {regionId: {intensity|null, source, fetchedAt, curve?}},
// liveAvailable: bool, liveErrors: [] }.
// Regions with no live source are marked source "unavailable" with a null
// intensity. They are never scheduled.
export async function getIntensities({ now = new Date() } = {}) {
  const values = {};
  const liveErrors = [];
  const apiKey = process.env.ELECTRICITYMAPS_API_KEY;

  for (const regionId of Object.keys(REGIONS)) {
    values[regionId] = { region: regionId, intensity: null, source: "unavailable", fetchedAt: now.toISOString() };
  }

  // 1) UK live API for London (eu-west-2): current reading + 48h forecast curve.
  try {
    const [current, forecast] = await Promise.all([fetchUkCurrent(), fetchUkForecast(now)]);
    values["eu-west-2"] = {
      region: "eu-west-2",
      intensity: current.intensity,
      source: "live-uk",
      fetchedAt: current.fetchedAt,
      curve: forecast.curve,
    };
  } catch (err) {
    liveErrors.push({ provider: "live-uk", region: "eu-west-2", error: err.message });
  }

  // 2) France live API for Paris (eu-west-3): latest real-time CO2 rate.
  try {
    const fr = await fetchFrCurrent(now);
    values["eu-west-3"] = {
      region: "eu-west-3",
      intensity: fr.intensity,
      source: "live-fr",
      fetchedAt: fr.fetchedAt,
    };
  } catch (err) {
    liveErrors.push({ provider: "live-fr", region: "eu-west-3", error: err.message });
  }

  // 3) Electricity Maps for all regions, only when a key is configured.
  // A live Electricity Maps reading replaces the UK value for London too.
  if (apiKey) {
    for (const regionId of Object.keys(REGIONS)) {
      try {
        const em = await fetchElectricityMapsIntensity(regionId, apiKey);
        values[regionId] = em;
      } catch (err) {
        liveErrors.push({ provider: "live-electricitymaps", region: regionId, error: err.message });
      }
    }
  }

  const liveAvailable = Object.values(values).some((v) => v.source !== "unavailable");
  return { values, liveAvailable, liveErrors };
}

// Build the `overrides` map the engine consumes: regionId ->
// { source, fetchedAt, current, curve? }. Only regions with live data are
// included; the engine refuses to schedule any region missing from this map.
export function overridesFromIntensities(intensities) {
  const overrides = {};
  for (const [regionId, v] of Object.entries(intensities.values)) {
    if (v.source === "unavailable") continue;
    overrides[regionId] = {
      source: v.source,
      fetchedAt: v.fetchedAt,
      current: v.intensity,
      curve: v.curve || undefined,
    };
  }
  return overrides;
}
