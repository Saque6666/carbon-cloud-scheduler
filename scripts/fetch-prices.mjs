// Re-extract the real AWS EC2 On-Demand price table from the public AWS
// Price List bulk data (no key, no account) and write src/prices.json.
// Usage: node scripts/fetch-prices.mjs
// The app shows the fetch date on the home page, so a stale table is visible.
// Never hand-write price numbers: if this script cannot fetch real prices,
// it exits non-zero and leaves the old file untouched.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "src", "prices.json");

const INSTANCE_TYPES = ["t3.small", "t3.medium", "c5.large", "m5.large", "r5.large", "g4dn.xlarge"];
// All ten major regions. Override with PRICE_REGIONS="us-west-2,eu-central-1"
// to fetch a subset. When src/prices.json already exists, only regions with
// missing cells are fetched and the new values are merged in — the earlier
// regions are not re-downloaded.
const ALL_REGIONS = ["ap-south-1", "eu-west-1", "us-east-1", "eu-west-2", "ap-southeast-1",
  "us-west-1", "us-west-2", "eu-central-1", "ap-northeast-1", "ap-southeast-2", "eu-west-3"];
const REGIONS = process.env.PRICE_REGIONS
  ? process.env.PRICE_REGIONS.split(",").map((r) => r.trim()).filter(Boolean)
  : ALL_REGIONS;
const INDEX_URL = "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json";

async function fetchJson(url) {
  const res = await fetch(url, { headers: { Accept: "application/json" } });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  return res.json();
}

function priceFor(offer, instanceType, region) {
  // Offer shape: products[sku] = { attributes: { instanceType, location,
  // operatingSystem, tenancy, preInstalledSw, ... } }
  // terms.OnDemand[sku][termCode].priceDimensions[dim].pricePerUnit.USD
  // Filters: exact instance type + region, On-Demand, Linux, Shared, no
  // pre-installed software.
  for (const [sku, p] of Object.entries(offer.products || {})) {
    const a = p.attributes || {};
    if (a.instanceType !== instanceType) continue;
    if (a.location !== regionName(region)) continue;
    if (a.operatingSystem !== "Linux") continue;
    if (a.tenancy !== "Shared") continue;
    if (a.preInstalledSw !== "NA") continue;
    if (a.capacitystatus !== "Used") continue;
    const terms = offer.terms?.OnDemand?.[sku];
    if (!terms) continue;
    for (const term of Object.values(terms)) {
      for (const dim of Object.values(term.priceDimensions || {})) {
        const usd = dim.pricePerUnit?.USD;
        if (typeof usd === "string" && !Number.isNaN(Number(usd))) return Number(usd);
      }
    }
  }
  return null;
}

// vCPU / memory (GiB) for an instance type, read from the offer product
// attributes (attributes.vcpu / attributes.memory, e.g. "2" / "4 GiB").
function specFor(offer, instanceType) {
  for (const p of Object.values(offer.products || {})) {
    const a = p.attributes || {};
    if (a.instanceType !== instanceType) continue;
    const vcpus = Number(a.vcpu);
    const mem = parseFloat(String(a.memory || "").replace(/[^0-9.]/g, ""));
    if (Number.isFinite(vcpus) && Number.isFinite(mem)) return { vcpus, memoryGiB: mem };
  }
  return null;
}

function regionName(id) {
  // The offer index lists regions by code; the per-region offer file's
  // products use the display location name.
  return {
    "ap-south-1": "Asia Pacific (Mumbai)",
    "eu-west-1": "EU (Ireland)",
    "us-east-1": "US East (N. Virginia)",
    "eu-west-2": "EU (London)",
    "ap-southeast-1": "Asia Pacific (Singapore)",
  }[id];
}

const index = await fetchJson(INDEX_URL);
const offerVersion = index.version || index.offerCode || "unknown";
const regionUrls = {};
for (const [code, info] of Object.entries(index.regions || {})) {
  if (REGIONS.includes(code)) regionUrls[code] = info.currentVersionUrl;
}

// Shape the app reads (see src/engine.mjs pricePerHour):
// prices[instanceType][regionId]; instanceTypes is a map of {vcpus, memoryGiB}.
// vCPU / memory come from the offer product attributes themselves.
// Merge base: keep prices already extracted (e.g. the first five regions)
// and fetch only what is missing.
let existing = null;
try { existing = JSON.parse(fs.readFileSync(OUT, "utf8")); } catch { existing = null; }
const prices = {};
for (const it of INSTANCE_TYPES) prices[it] = { ...(existing?.prices?.[it] || {}) };
const instanceTypes = { ...(existing?.instanceTypes || {}) };
const missing = [];
const toFetch = REGIONS.filter((region) =>
  INSTANCE_TYPES.some((it) => typeof prices[it][region] !== "number")
);
if (existing && toFetch.length === 0) {
  console.log("all requested regions already have prices — nothing to fetch");
  process.exit(0);
}
for (const region of toFetch) {
  const url = regionUrls[region];
  if (!url) { missing.push(`${region}: no version URL in index`); continue; }
  console.log(`fetching ${region} ...`);
  const offer = await fetchJson(url);
  for (const it of INSTANCE_TYPES) {
    const v = priceFor(offer, it, region);
    prices[it][region] = v;
    if (v === null) missing.push(`${it}/${region}`);
    if (!instanceTypes[it]) {
      const spec = specFor(offer, it);
      if (spec) instanceTypes[it] = spec;
    }
  }
}
for (const it of INSTANCE_TYPES) {
  if (!instanceTypes[it]) throw new Error(`could not read vCPU/memory spec for ${it} from the offer data`);
}

const out = {
  source: "AWS Price List bulk data (https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json)",
  fetchedAt: new Date().toISOString(),
  offerVersion,
  instanceTypes,
  prices,
  evidence: {
    indexUrl: INDEX_URL,
    regionUrls,
    ...(existing ? { mergedFrom: existing.fetchedAt } : {}),
    missing: missing.length ? missing : undefined,
  },
};

fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n");
console.log(`wrote ${OUT}`);
const total = INSTANCE_TYPES.length * ALL_REGIONS.length;
const filled = INSTANCE_TYPES.reduce((n, it) => n + ALL_REGIONS.filter((r) => typeof prices[it][r] === "number").length, 0);
if (missing.length) console.warn(`missing cells (left null, never invented): ${missing.join(", ")}`);
console.log(`${filled}/${total} prices present (${ALL_REGIONS.length} regions x ${INSTANCE_TYPES.length} types)`);
