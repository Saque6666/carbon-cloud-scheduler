// CarbonShift — green-score Lambda
// Node.js 20, zero dependencies.
// Purpose: the single source of truth for the cost / energy / CO2 maths used
// by the CarbonShift app. Given a region, a start hour, a duration, a price
// and a carbon intensity, it returns the cost, energy and CO2 of running a
// workload there. The scheduler Lambda calls the same maths for every
// candidate window; this function exposes it as the POST /score endpoint.
//
// Input event:
//   {
//     "region": "eu-west-2",            // any non-empty string (region id)
//     "hourISO": "2026-12-30T02:00:00Z",
//     "durationHours": 4,               // > 0
//     "pricePerHour": 0.058,            // USD per compute-hour, >= 0
//     "intensityGPerKwh": 120           // gCO2/kWh at that hour, >= 0
//   }
//
// Success response:
//   { "region", "hourISO", "durationHours", "pricePerHour",
//     "intensityGPerKwh", "energyKwh", "costUSD", "co2Grams" }
//
// Error response (bad input): { "statusCode": 400, "error": "<reason>" }
//   — never throws; API Gateway maps statusCode 400 to the HTTP response.
//
// Formulae (kept identical in the app engine and ARCHITECTURE.md):
//   energyKwh = durationHours x 0.4        (0.4 kWh per compute-hour)
//   costUSD   = durationHours x pricePerHour
//   co2Grams  = energyKwh x intensityGPerKwh

const KWH_PER_COMPUTE_HOUR = 0.4;

function badInput(message) {
  return { statusCode: 400, error: message };
}

function isFiniteNumber(value) {
  return typeof value === 'number' && Number.isFinite(value);
}

export const handler = async (event = {}) => {
  const { region, hourISO, durationHours, pricePerHour, intensityGPerKwh } =
    event ?? {};

  if (typeof region !== 'string' || region.trim() === '') {
    return badInput('region must be a non-empty string (e.g. "eu-west-2").');
  }

  const hour = new Date(hourISO);
  if (typeof hourISO !== 'string' || Number.isNaN(hour.getTime())) {
    return badInput('hourISO must be a valid ISO 8601 date-time string.');
  }

  if (!isFiniteNumber(durationHours) || durationHours <= 0) {
    return badInput('durationHours must be a number greater than 0.');
  }

  if (!isFiniteNumber(pricePerHour) || pricePerHour < 0) {
    return badInput('pricePerHour must be a number greater than or equal to 0.');
  }

  if (!isFiniteNumber(intensityGPerKwh) || intensityGPerKwh < 0) {
    return badInput(
      'intensityGPerKwh must be a number greater than or equal to 0.',
    );
  }

  const energyKwh = durationHours * KWH_PER_COMPUTE_HOUR;
  const costUSD = durationHours * pricePerHour;
  const co2Grams = energyKwh * intensityGPerKwh;

  return {
    region: region.trim(),
    hourISO: hour.toISOString(),
    durationHours,
    pricePerHour,
    intensityGPerKwh,
    // Rounded for display; the scheduler uses the same rounded values so
    // the numbers a user sees always match the numbers that were ranked.
    energyKwh: round(energyKwh, 4),
    costUSD: round(costUSD, 4),
    co2Grams: round(co2Grams, 2),
  };
};

function round(value, decimals) {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}
