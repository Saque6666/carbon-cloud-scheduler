// CarbonShift carbon data providers.
// Sources: "live-uk" (UK Carbon Intensity API, London), "live-electricitymaps"
// (Electricity Maps, only when ELECTRICITYMAPS_API_KEY is set), "reference"
// (built-in regional baselines + day profile from src/engine.mjs).
// Every returned value carries a `source` field. Live failures fall back to
// reference data and are flagged, never silently relabelled.

import { REGIONS, profileMultiplier } from "./engine.mjs";

const UK_API_URL = "https://api.carbonintensity.org.uk/regional/england";
const FETCH_TIMEOUT_MS = 5000;

function fetchWithTimeout(url, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  return fetch(url, { ...options, signal: controller.signal }).finally(() =>
    clearTimeout(timer)
  );
}

// Live UK Carbon Intensity API (free, no key) — London region only.
// Response shape: { data: [ { data: [ { intensity: { actual, forecast, index } } ] } ] }
export async function fetchUkIntensity() {
  const res = await fetchWithTimeout(UK_API_URL, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`UK Carbon Intensity API returned HTTP ${res.status}`);
  const json = await res.json();
  const entry = json?.data?.[0]?.data?.[0];
  const value = entry?.intensity?.actual ?? entry?.intensity?.forecast;
  if (typeof value !== "number") throw new Error("UK Carbon Intensity API returned no intensity value");
  return { region: "eu-west-2", intensity: value, source: "live-uk", fetchedAt: new Date().toISOString() };
}

// Electricity Maps (only when ELECTRICITYMAPS_API_KEY is set).
// https://api.electricitymap.org/v3/carbon-intensity/latest?zone=...
const EM_ZONES = {
  "ap-south-1": "IN-MH",
  "eu-west-1": "IE",
  "us-east-1": "US-MIDA-PJM",
  "eu-west-2": "GB",
  "ap-southeast-1": "SG",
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

function referenceIntensity(regionId, date = new Date()) {
  const region = REGIONS[regionId];
  return {
    region: regionId,
    intensity: Math.round(region.carbonBaseline * profileMultiplier(date.getUTCHours())),
    source: "reference",
    fetchedAt: date.toISOString(),
  };
}

// Get current intensities for all regions.
// Returns { values: {regionId: {intensity, source, fetchedAt}}, liveAvailable: bool, liveErrors: [] }
// Live failures are recorded; those regions fall back to reference data.
export async function getIntensities({ now = new Date() } = {}) {
  const values = {};
  const liveErrors = [];
  const apiKey = process.env.ELECTRICITYMAPS_API_KEY;

  for (const regionId of Object.keys(REGIONS)) {
    values[regionId] = referenceIntensity(regionId, now);
  }

  // 1) UK live API for London.
  try {
    const uk = await fetchUkIntensity();
    values["eu-west-2"] = uk;
  } catch (err) {
    liveErrors.push({ provider: "live-uk", region: "eu-west-2", error: err.message });
  }

  // 2) Electricity Maps for all regions, only when a key is configured.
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

  const liveAvailable = Object.values(values).some((v) => v.source !== "reference");
  return { values, liveAvailable, liveErrors };
}

// Build the `overrides` map the engine consumes: regionId -> {intensity, source}.
export function overridesFromIntensities(intensities) {
  const overrides = {};
  for (const [regionId, v] of Object.entries(intensities.values)) {
    overrides[regionId] = { intensity: v.intensity, source: v.source };
  }
  return overrides;
}
