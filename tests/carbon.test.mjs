// Carbon provider tests: the France (RTE éCO2mix) live source.
// The UK API is covered by the stub in api.test.mjs; this file pins the
// France fetcher: fresh reading accepted, stale reading rejected, null
// CO2 rate rejected, and getIntensities marking Paris live while every
// region without a live source stays "unavailable".
import test from "node:test";
import assert from "node:assert/strict";
import { fetchFrCurrent, getIntensities } from "../src/carbon.mjs";

const realFetch = globalThis.fetch;
const NOW = new Date("2026-12-29T07:21:00.000Z");

function odreResponse(dateHeure, tauxCo2) {
  return {
    results: [{
      date_heure: dateHeure,
      taux_co2: tauxCo2,
      consommation: 54577,
    }],
  };
}

function installStub(frPayload) {
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("opendata.reseaux-energies.fr")) {
      return { ok: true, json: async () => frPayload };
    }
    if (u.includes("api.carbonintensity.org.uk/regional")) {
      return { ok: true, json: async () => ({ data: [{ data: [{ intensity: { actual: 48, forecast: 48 } }] }] }) };
    }
    if (u.includes("api.carbonintensity.org.uk/intensity/")) {
      const slots = [];
      for (let h = 0; h < 48; h++) {
        const from = new Date(Date.UTC(2026, 11, 29, 0) + h * 3600_000);
        slots.push({ from: from.toISOString(), intensity: { forecast: 100 + h } });
      }
      return { ok: true, json: async () => ({ data: slots }) };
    }
    throw new Error(`unexpected fetch: ${u}`);
  };
}

test("France: fresh real-time reading is accepted as live-fr", async () => {
  installStub(odreResponse("2026-12-29T07:00:00+00:00", 16));
  try {
    const r = await fetchFrCurrent(NOW);
    assert.equal(r.region, "eu-west-3");
    assert.equal(r.intensity, 16);
    assert.equal(r.source, "live-fr");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("France: a reading older than 2 hours is rejected, not used", async () => {
  installStub(odreResponse("2026-12-29T04:00:00+00:00", 16));
  try {
    await assert.rejects(fetchFrCurrent(NOW), /stale/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("France: a null CO2 rate is rejected, not treated as zero", async () => {
  installStub(odreResponse("2026-12-29T07:00:00+00:00", null));
  try {
    await assert.rejects(fetchFrCurrent(NOW), /no CO2 rate/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("getIntensities: London live-uk and Paris live-fr, all other regions unavailable", async () => {
  delete process.env.ELECTRICITYMAPS_API_KEY;
  installStub(odreResponse("2026-12-29T07:00:00+00:00", 16));
  try {
    const { values, liveAvailable } = await getIntensities({ now: NOW });
    assert.equal(liveAvailable, true);
    assert.equal(values["eu-west-2"].source, "live-uk");
    assert.equal(values["eu-west-2"].intensity, 48);
    assert.equal(values["eu-west-3"].source, "live-fr");
    assert.equal(values["eu-west-3"].intensity, 16);
    for (const region of ["ap-south-1", "eu-west-1", "us-east-1", "ap-southeast-1", "us-west-1", "us-west-2", "eu-central-1", "ap-northeast-1", "ap-southeast-2"]) {
      assert.equal(values[region].source, "unavailable", region);
      assert.equal(values[region].intensity, null, region);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
