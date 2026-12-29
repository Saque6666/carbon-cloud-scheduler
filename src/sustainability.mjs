// AWS Sustainability API client — self-contained, zero dependencies.
//
// Calls the AWS Sustainability service (successor to the deprecated
// Customer Carbon Footprint Tool, deprecated 30 Jun 2026) to fetch the
// AWS-reported monthly carbon total for the account, for reconciliation
// against CarbonShift's own estimates (market-research build list M3).
//
//   POST https://sustainability.{region}.amazonaws.com/v1/estimated-carbon-emissions
//   Body: { TimePeriod: { Start, End }, Granularity: "MONTHLY",
//           EmissionsTypes: ["TOTAL_LBM_CARBON_EMISSIONS"] }
//   Response: { Results: [{ EmissionsValues: {
//     TOTAL_LBM_CARBON_EMISSIONS: { Unit: "MTCO2e", Value: <number> } },
//     ModelVersion, TimePeriod }], NextToken? }
//
// Signing is a minimal, self-contained SigV4 implementation (node:crypto
// only) — no AWS SDK, no dependency on any other agent's files. The signer
// is tested against AWS's published SigV4 documentation example (IAM
// ListUsers, 2015-08-30; hashed canonical request
// f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59,
// signature 5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7).
//
// Credentials come from the environment (AWS_ACCESS_KEY_ID /
// AWS_SECRET_ACCESS_KEY, optional AWS_SESSION_TOKEN, region AWS_REGION or
// AWS_DEFAULT_REGION, default us-east-1). No AWS account is connected yet:
// when credentials are absent every call throws a clear NOT_CONNECTED
// error instead of inventing a figure. The live path is therefore
// ready-to-connect, not live-tested.

import { createHash, createHmac } from "node:crypto";

export const SUSTAINABILITY_SERVICE = "sustainability";
export const SUSTAINABILITY_API_VERSION = "2018-05-10";
export const SUSTAINABILITY_PATH = "/v1/estimated-carbon-emissions";
export const SUSTAINABILITY_REGION_DEFAULT = "us-east-1";
export const LBM_EMISSIONS_TYPE = "TOTAL_LBM_CARBON_EMISSIONS";
export const MTCO2E_TO_KG = 1_000;

export const NOT_CONNECTED_MESSAGE =
  "AWS account not connected — connect your AWS account to reconcile";

export function notConnectedError() {
  const err = new Error(NOT_CONNECTED_MESSAGE);
  err.code = "NOT_CONNECTED";
  return err;
}

// --- Credentials ------------------------------------------------------------
// Returns { accessKeyId, secretAccessKey, sessionToken, region } or null
// when no credentials are configured. `env` is injectable for tests.
export function getAwsCredentials(env = process.env) {
  const accessKeyId = env.AWS_ACCESS_KEY_ID || "";
  const secretAccessKey = env.AWS_SECRET_ACCESS_KEY || "";
  if (!accessKeyId || !secretAccessKey) return null;
  return {
    accessKeyId,
    secretAccessKey,
    sessionToken: env.AWS_SESSION_TOKEN || "",
    region: env.AWS_REGION || env.AWS_DEFAULT_REGION || SUSTAINABILITY_REGION_DEFAULT,
  };
}

export function isAwsConnected(env = process.env) {
  return getAwsCredentials(env) !== null;
}

export function sustainabilityHost(region) {
  return `${SUSTAINABILITY_SERVICE}.${region}.amazonaws.com`;
}

// --- SigV4 -------------------------------------------------------------------
function sha256Hex(data) {
  return createHash("sha256").update(data).digest("hex");
}

function hmacSha256(key, data) {
  return createHmac("sha256", key).update(data).digest();
}

function amzDateParts(now = new Date()) {
  const iso = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
  // iso is now YYYYMMDDTHHMMSSZ
  return { amzDate: iso, dateStamp: iso.slice(0, 8) };
}

// Build the canonical request (AWS SigV4 Task 1). `headers` is a plain
// object of lower-case header name -> value; `query` is a plain object of
// query parameter name -> value (both sorted per the spec). Returns the
// canonical request string.
export function buildCanonicalRequest({ method, path, query = {}, headers = {}, payloadHash }) {
  const canonicalUri = path
    .split("/")
    .map((seg) => encodeURIComponent(decodeURIComponent(seg)))
    .join("/");
  const canonicalQueryString = Object.keys(query)
    .sort()
    .map((k) => `${encodeURIComponent(k)}=${encodeURIComponent(query[k])}`)
    .join("&");
  const sortedNames = Object.keys(headers).sort();
  const canonicalHeaders = sortedNames.map((n) => `${n}:${String(headers[n]).trim()}\n`).join("");
  const signedHeaders = sortedNames.join(";");
  return [
    method,
    canonicalUri || "/",
    canonicalQueryString,
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");
}

function deriveSigningKey(secretAccessKey, dateStamp, region, service) {
  const kDate = hmacSha256(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmacSha256(kDate, region);
  const kService = hmacSha256(kRegion, service);
  return hmacSha256(kService, "aws4_request");
}

// Sign an AWS request (SigV4 Tasks 2–4). Returns the headers to send
// (including Authorization, x-amz-date and — unless
// `includeContentSha256` is false — x-amz-content-sha256, plus
// x-amz-security-token when a session token is present) and the signing
// artefacts, so tests can assert each step against AWS's published vector.
// AWS's published IAM ListUsers vector signs only host + x-amz-date, so
// tests against it pass includeContentSha256: false. `body` is a string
// ("" for an empty body). `now` is injectable for tests.
export function signAwsRequest({
  method,
  service,
  region,
  host,
  path,
  query = {},
  headers = {},
  body = "",
  accessKeyId,
  secretAccessKey,
  sessionToken = "",
  includeContentSha256 = true,
  now = new Date(),
}) {
  const { amzDate, dateStamp } = amzDateParts(now);
  const payloadHash = sha256Hex(body);
  const signingHeaders = { ...headers, host, "x-amz-date": amzDate };
  if (includeContentSha256) signingHeaders["x-amz-content-sha256"] = payloadHash;
  if (sessionToken) signingHeaders["x-amz-security-token"] = sessionToken;
  // Canonical headers must be lower-case and sorted; host/x-amz-* already are.
  const canonicalRequest = buildCanonicalRequest({
    method,
    path,
    query,
    headers: signingHeaders,
    payloadHash,
  });
  const credentialScope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join("\n");
  const signingKey = deriveSigningKey(secretAccessKey, dateStamp, region, service);
  const signature = createHmac("sha256", signingKey).update(stringToSign).digest("hex");
  const signedHeaders = Object.keys(signingHeaders).sort().join(";");
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${credentialScope}, ` +
    `SignedHeaders=${signedHeaders}, Signature=${signature}`;
  return {
    headers: { ...signingHeaders, Authorization: authorization },
    canonicalRequest,
    stringToSign,
    credentialScope,
    signature,
    authorization,
  };
}

// --- Sustainability API -------------------------------------------------------
// Fetch the AWS-reported location-based carbon total (MTCO2e) for a period
// and return it in kg, summing across all paginated results.
//
// { startDate, endDate } are ISO date-time strings. The API requires the
// range to include the start of a month for that month's data to be
// included, and the smallest supported granularity is MONTHLY.
// `fetchImpl` is injectable for tests (defaults to global fetch).
// `credentials` may be passed explicitly; otherwise they come from the
// environment. Throws NOT_CONNECTED when no credentials are configured.
export async function getEstimatedCarbonEmissions({
  startDate,
  endDate,
  fetchImpl = globalThis.fetch,
  credentials = null,
  now = new Date(),
} = {}) {
  const creds = credentials || getAwsCredentials();
  if (!creds) throw notConnectedError();
  if (!startDate || !endDate) {
    throw new Error("startDate and endDate are required (ISO date-time strings)");
  }
  const start = new Date(startDate);
  const end = new Date(endDate);
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
    throw new Error("startDate and endDate must be valid ISO date-time strings");
  }
  if (start.getTime() >= end.getTime()) {
    throw new Error("startDate must be before endDate");
  }

  const region = creds.region || SUSTAINABILITY_REGION_DEFAULT;
  const host = sustainabilityHost(region);
  const url = `https://${host}${SUSTAINABILITY_PATH}`;
  const baseBody = {
    TimePeriod: { Start: start.toISOString(), End: end.toISOString() },
    Granularity: "MONTHLY",
    EmissionsTypes: [LBM_EMISSIONS_TYPE],
  };

  let mtco2e = 0;
  let modelVersion = null;
  const results = [];
  let nextToken;
  do {
    const bodyObj = nextToken ? { ...baseBody, NextToken: nextToken } : baseBody;
    const body = JSON.stringify(bodyObj);
    const signed = signAwsRequest({
      method: "POST",
      service: SUSTAINABILITY_SERVICE,
      region,
      host,
      path: SUSTAINABILITY_PATH,
      headers: { "content-type": "application/json" },
      body,
      accessKeyId: creds.accessKeyId,
      secretAccessKey: creds.secretAccessKey,
      sessionToken: creds.sessionToken,
      now,
    });
    const res = await fetchImpl(url, { method: "POST", headers: signed.headers, body });
    const text = await res.text().catch(() => "");
    if (!res.ok) {
      if (res.status === 403) {
        throw Object.assign(
          new Error(
            "AWS denied the Sustainability request (HTTP 403): the credentials lack " +
            "sustainability:GetEstimatedCarbonEmissions permission"
          ),
          { status: 403 }
        );
      }
      throw Object.assign(
        new Error(`AWS Sustainability API returned HTTP ${res.status} ${text.slice(0, 200)}`),
        { status: res.status }
      );
    }
    let json;
    try {
      json = JSON.parse(text);
    } catch {
      throw new Error("AWS Sustainability API returned a non-JSON response");
    }
    const page = Array.isArray(json.Results) ? json.Results : [];
    for (const r of page) {
      results.push(r);
      if (!modelVersion && typeof r.ModelVersion === "string") modelVersion = r.ModelVersion;
      const entry = r?.EmissionsValues?.[LBM_EMISSIONS_TYPE];
      if (entry && typeof entry.Value === "number") mtco2e += entry.Value;
    }
    nextToken = json.NextToken || undefined;
  } while (nextToken);

  return {
    kg: mtco2e * MTCO2E_TO_KG,
    mtco2e,
    unit: "MTCO2e",
    modelVersion,
    results,
    period: { start: start.toISOString(), end: end.toISOString() },
    fetchedAt: new Date().toISOString(),
    source: "aws-sustainability",
    emissionsType: LBM_EMISSIONS_TYPE,
  };
}
