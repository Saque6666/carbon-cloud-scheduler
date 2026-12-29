// CarbonShift — carbon-fetcher Lambda
// Node.js 20, zero dependencies (uses the built-in global fetch).
// Purpose: the live-data leg of POST /carbon. It fetches real, current grid
// carbon intensity from the UK Carbon Intensity API — a free public API
// that needs no key:
//   https://api.carbonintensity.org.uk/regional/england
//
// The response is normalised to the region shape the scheduler expects:
//   { "source": "live-uk", "fetchedAt", "regions": [
//       { "regionId", "name", "intensityGPerKwh", "index", "generationMix" } ] }
//
// HONESTY RULE — this function never invents live data:
//   * On any failure (network error, non-200 status, timeout, unexpected
//     payload) it returns { "source": "reference", "reason": "<what failed>" }
//     plus a static REFERENCE table that is explicitly labelled as reference
//     values, not live readings. Callers must check `source` and show the
//     user "live" vs "reference" accordingly.
//   * The reference values are the same static table the app ships with
//     (see ARCHITECTURE.md); they are a fallback for the demo, not a
//     measurement.
//
// A production deployment can swap the URL for Electricity Maps
// (https://api.electricitymap.org — needs the ElectricityMapsApiKey
// parameter from template.yaml) without changing the response shape.

const CARBON_INTENSITY_URL =
  'https://api.carbonintensity.org.uk/regional/england';
const FETCH_TIMEOUT_MS = 8000;

// Static reference intensities (gCO2/kWh). NOT live data — used only when
// the live API is unreachable, and always labelled source: "reference".
const REFERENCE_REGIONS = [
  { regionId: 'ap-south-1', name: 'Mumbai', intensityGPerKwh: 620 },
  { regionId: 'eu-west-1', name: 'Ireland', intensityGPerKwh: 210 },
  { regionId: 'us-east-1', name: 'N. Virginia', intensityGPerKwh: 380 },
  { regionId: 'eu-west-2', name: 'London', intensityGPerKwh: 190 },
  { regionId: 'ap-southeast-1', name: 'Singapore', intensityGPerKwh: 430 },
];

function referenceResponse(reason) {
  return {
    source: 'reference',
    reason,
    fetchedAt: new Date().toISOString(),
    note: 'Live carbon data was unavailable; these are static reference values, not live readings.',
    regions: REFERENCE_REGIONS.map((r) => ({
      ...r,
      index: 'reference',
      generationMix: null,
    })),
  };
}

export const handler = async () => {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);

  let response;
  try {
    response = await fetch(CARBON_INTENSITY_URL, {
      signal: controller.signal,
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    clearTimeout(timeout);
    const reason =
      error?.name === 'AbortError'
        ? `live API request timed out after ${FETCH_TIMEOUT_MS}ms`
        : `live API request failed: ${error?.message ?? 'unknown network error'}`;
    return referenceResponse(reason);
  } finally {
    clearTimeout(timeout);
  }

  if (!response.ok) {
    return referenceResponse(
      `live API returned HTTP ${response.status} ${response.statusText ?? ''}`.trim(),
    );
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    return referenceResponse('live API returned a response that was not JSON.');
  }

  // UK API shape: { data: [ { regionid, shortname, data: [ { intensity:
  // { forecast, actual, index }, generationmix: [...] } ] } ] }
  const entries = payload?.data;
  if (!Array.isArray(entries) || entries.length === 0) {
    return referenceResponse('live API returned no regional data.');
  }

  const regions = [];
  for (const entry of entries) {
    const latest = Array.isArray(entry.data) ? entry.data[0] : null;
    const intensity = latest?.intensity;
    if (!intensity || typeof intensity.forecast !== 'number') continue;
    regions.push({
      regionId: `uk-${entry.regionid ?? 'unknown'}`,
      name: entry.shortname ?? `UK region ${entry.regionid ?? ''}`,
      intensityGPerKwh: intensity.forecast,
      index: intensity.index ?? null,
      generationMix: Array.isArray(latest.generationmix)
        ? latest.generationmix.map((g) => ({
            fuel: g.fuel,
            percentage: g.perc,
          }))
        : null,
    });
  }

  if (regions.length === 0) {
    return referenceResponse(
      'live API returned regional data with no usable intensity forecast.',
    );
  }

  return {
    source: 'live-uk',
    fetchedAt: new Date().toISOString(),
    regions,
  };
};
