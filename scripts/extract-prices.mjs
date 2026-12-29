// CarbonShift AWS price extractor — streaming, memory-flat.
//
// The AWS Price List region files are 260–485 MB of single-line JSON.
// JSON.parse of one would spike RSS past 3 GB and risk OOM, so this
// extractor streams the file and pulls out only the SKUs we need, using a
// brace-matching scanner that never holds more than a few KB in memory.
// It merges one region at a time into src/prices.json (atomic write), so a
// killed run loses nothing: re-running it re-downloads only missing regions.
//
// Usage: node scripts/extract-prices.mjs <region-file> <region-id>
//   [out-path]   (out-path defaults to src/prices.json)
// Env: PRICE_INDEX_JSON — path to the downloaded offer index, for the
//   offerVersion recorded in the output (defaults to cache/index.json).
//
// Filters (same as the original bulk extractor): On-Demand, Linux, shared
// tenancy, no pre-installed software, capacitystatus Used. A cell that
// cannot be found is null, never invented.

import fs from "node:fs";
import { StringDecoder } from "node:string_decoder";

const INSTANCE_TYPES = ["t3.small", "t3.medium", "c5.large", "m5.large", "r5.large", "g4dn.xlarge"];
const OUT_DEFAULT = new URL("../src/prices.json", import.meta.url).pathname;

const file = process.argv[2];
const regionId = process.argv[3];
const outPath = process.argv[4] || OUT_DEFAULT;
if (!file || !regionId) {
  console.error("usage: node scripts/extract-prices.mjs <region-file> <region-id> [out-path]");
  process.exit(2);
}

// Find the index of the closing brace matching the "{" at `start`.
// String-aware: braces inside JSON strings do not count. Returns -1 when
// the object is incomplete (more data needed).
function findObjectEnd(text, start) {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (c === "\\") escaped = true;
      else if (c === '"') inString = false;
      continue;
    }
    if (c === '"') inString = true;
    else if (c === "{") depth++;
    else if (c === "}") {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function parseMemoryGiB(memory) {
  const m = String(memory || "").match(/^([\d.]+)\s*GiB$/);
  return m ? Number(m[1]) : null;
}

async function extract() {
  const started = Date.now();
  // Merge base: keep prices already extracted for other regions.
  let base = null;
  try { base = JSON.parse(fs.readFileSync(outPath, "utf8")); } catch { base = null; }
  const prices = {};
  for (const it of INSTANCE_TYPES) prices[it] = { ...(base?.prices?.[it] || {}) };
  const instanceTypes = { ...(base?.instanceTypes || {}) };

  // SKU -> { instanceType } for the SKUs in this region that match the
  // filters (from the products section); prices come from terms.OnDemand.
  const wanted = new Map();
  let mode = "seek-products"; // seek-products | in-products | seek-ondemand | in-ondemand | done
  let headerVersion = null;
  let productsSeen = 0;
  let termsSeen = 0;
  let bytesRead = 0;

  const decoder = new StringDecoder("utf8");
  let buf = "";
  const stream = fs.createReadStream(file, { highWaterMark: 1024 * 1024 });

  function consumePrefix(n) { buf = buf.slice(n); }

  // Try to make progress on the buffered text. Returns false when more
  // data is needed.
  function pump() {
    for (;;) {
      if (mode === "seek-products") {
        if (!headerVersion) {
          const vm = buf.match(/"version"\s*:\s*"([^"]+)"/);
          if (vm) headerVersion = vm[1];
        }
        // Files are pretty-printed: "products" : { — match with whitespace.
        const m = buf.match(/"products"\s*:\s*\{/);
        if (!m) {
          // Keep a tail in case the marker is split across chunks.
          if (buf.length > 64) consumePrefix(buf.length - 64);
          return false;
        }
        consumePrefix(m.index + m[0].length);
        mode = "in-products";
        continue;
      }
      if (mode === "in-products" || mode === "in-ondemand") {
        // Skip whitespace / commas between entries.
        const trimmed = buf.replace(/^[\s,]+/, "");
        consumePrefix(buf.length - trimmed.length);
        if (buf.length === 0) return false;
        if (buf[0] === "}") {
          // End of this section.
          consumePrefix(1);
          mode = mode === "in-products" ? "seek-ondemand" : "done";
          if (mode === "done") return true;
          continue;
        }
        if (buf[0] !== '"') {
          if (buf.length < 64) return false; // split across chunks
          throw new Error(`unexpected char in ${mode}: ${JSON.stringify(buf.slice(0, 40))}`);
        }
        // Entry: "KEY": {...}
        const keyMatch = buf.match(/^"([^"]+)"\s*:\s*\{/);
        if (!keyMatch) {
          if (buf.length < 4096) return false; // key/object split across chunks
          throw new Error(`cannot parse entry in ${mode}: ${JSON.stringify(buf.slice(0, 80))}`);
        }
        const objStart = buf.indexOf("{", keyMatch[0].length - 1);
        const objEnd = findObjectEnd(buf, objStart);
        if (objEnd === -1) return false; // object incomplete, need more data
        const objText = buf.slice(objStart, objEnd + 1);
        const key = keyMatch[1];
        let obj;
        try { obj = JSON.parse(objText); } catch (e) { throw new Error(`bad JSON for ${key}: ${e.message}`); }
        if (mode === "in-products") {
          productsSeen++;
          const a = obj.attributes || {};
          if (
            INSTANCE_TYPES.includes(a.instanceType) &&
            a.regionCode === regionId &&
            a.operatingSystem === "Linux" &&
            a.tenancy === "Shared" &&
            a.preInstalledSw === "NA" &&
            a.capacitystatus === "Used"
          ) {
            wanted.set(key, { instanceType: a.instanceType });
            const vcpus = Number(a.vcpu);
            const mem = parseMemoryGiB(a.memory);
            if (Number.isFinite(vcpus) && mem !== null) {
              instanceTypes[a.instanceType] = { vcpus, memoryGiB: mem };
            }
          }
        } else {
          termsSeen++;
          const want = wanted.get(key);
          if (want) {
            // Walk the term(s) -> priceDimensions -> USD per hour (unit Hrs).
            outer: for (const term of Object.values(obj)) {
              const dims = term?.priceDimensions || {};
              for (const dim of Object.values(dims)) {
                if (dim?.unit === "Hrs" && dim?.pricePerUnit?.USD !== undefined) {
                  const usd = Number(dim.pricePerUnit.USD);
                  if (Number.isFinite(usd)) {
                    prices[want.instanceType][regionId] = usd;
                    break outer;
                  }
                }
              }
            }
          }
        }
        consumePrefix(objEnd + 1);
        continue;
      }
      if (mode === "seek-ondemand") {
        // "OnDemand" : { — whitespace-tolerant; unique within the file.
        const m = buf.match(/"OnDemand"\s*:\s*\{/);
        if (!m) {
          if (buf.length > 64) consumePrefix(buf.length - 64);
          return false;
        }
        consumePrefix(m.index + m[0].length);
        mode = "in-ondemand";
        continue;
      }
      return true; // done
    }
  }

  for await (const chunk of stream) {
    bytesRead += chunk.length;
    buf += decoder.write(chunk);
    pump();
    if (mode === "done") break;
    if (bytesRead % (50 * 1024 * 1024) < 1024 * 1024) {
      process.stdout.write(`\r${regionId}: ${(bytesRead / 1048576).toFixed(0)} MB scanned, ${productsSeen} products, ${termsSeen} terms, ${wanted.size} matching SKUs`);
    }
  }
  buf += decoder.end();
  pump();
  console.log(`\n${regionId}: done, ${(bytesRead / 1048576).toFixed(1)} MB, ${productsSeen} products, ${termsSeen} terms, ${wanted.size} matching SKUs, ${Object.values(prices).filter((p) => typeof p[regionId] === "number").length}/6 prices`);

  // Offer version from this region file's own header ("version" near the
  // top). The service offer index is 9.3 GB and is never downloaded.
  let offerVersion = headerVersion || base?.offerVersion || null;

  const missing = INSTANCE_TYPES.filter((it) => typeof prices[it][regionId] !== "number");
  if (missing.length) console.warn(`${regionId}: missing cells (left null, never invented): ${missing.join(", ")}`);

  const out = {
    source: "AWS Price List bulk data (https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json)",
    fetchedAt: new Date().toISOString(),
    offerVersion,
    instanceTypes,
    prices,
    evidence: {
      indexUrl: "https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json (not downloaded — 9.3 GB; region files use the known URL pattern)",
      regionFile: `https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/${regionId}/index.json`,
      ...(base?.fetchedAt ? { mergedFrom: base.fetchedAt } : {}),
      extractedInMs: Date.now() - started,
    },
  };
  const tmp = `${outPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(out, null, 2));
  fs.renameSync(tmp, outPath);
  const filled = INSTANCE_TYPES.reduce((n, it) => n + (typeof prices[it][regionId] === "number" ? 1 : 0), 0);
  console.log(`${regionId}: ${filled}/6 prices written to ${outPath}`);
}

extract().catch((err) => { console.error(`extract ${regionId} FAILED:`, err.message); process.exit(1); });
