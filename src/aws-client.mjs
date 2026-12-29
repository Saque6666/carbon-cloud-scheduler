// Minimal AWS client for CarbonShift (M1): SigV4 signing with pure
// node:crypto, plus a Cost Explorer client.
//
// No AWS account exists yet, so the live path cannot be tested end to end —
// getCostAndUsage() throws a clear NOT_CONNECTED error when
// AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are absent, and is otherwise
// ready to connect. Signing is verified against the published AWS SigV4
// test vector (tests/aws-client.test.mjs).

import { createHash, createHmac } from "node:crypto";

export const COST_EXPLORER_ENDPOINT = "https://ce.us-east-1.amazonaws.com/";
export const COST_EXPLORER_REGION = "us-east-1";
export const COST_EXPLORER_SERVICE = "ce";

function sha256Hex(data) {
  return createHash("sha256").update(data, "utf8").digest("hex");
}

function hmac(key, data) {
  return createHmac("sha256", key).update(data, "utf8").digest();
}

// --- Canonical request (AWS SigV4, Task 1) ------------------------------------

export function buildCanonicalRequest({ method, uri, query = "", headers, signedHeaders, payloadHash }) {
  const headerLines = signedHeaders
    .map((name) => `${name}:${String(headers[name]).trim().replace(/\s+/g, " ")}`)
    .join("\n");
  return [
    method.toUpperCase(),
    uri,
    query,
    headerLines,
    "",
    signedHeaders.join(";"),
    payloadHash,
  ].join("\n");
}

// --- Signing (AWS SigV4, Tasks 2–4) -------------------------------------------

export function signAwsRequest({
  method,
  url,
  region,
  service,
  accessKey,
  secretKey,
  sessionToken,
  body = "",
  headers = {},
  amzDate,
}) {
  if (!accessKey || !secretKey) {
    throw Object.assign(
      new Error("AWS credentials are not configured: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY"),
      { code: "NOT_CONNECTED" },
    );
  }
  const parsed = new URL(url);
  const date = amzDate || new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const dateStamp = date.slice(0, 8);
  const payloadHash = sha256Hex(body);
  const allHeaders = {
    host: parsed.host,
    "x-amz-date": date,
    ...Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v])),
  };
  if (sessionToken) allHeaders["x-amz-security-token"] = sessionToken;
  const signedHeaders = Object.keys(allHeaders).sort();
  const canonicalUri = parsed.pathname || "/";
  const canonicalQuery = [...parsed.searchParams.entries()]
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .sort()
    .join("&");
  const canonicalRequest = buildCanonicalRequest({
    method,
    uri: canonicalUri,
    query: canonicalQuery,
    headers: allHeaders,
    signedHeaders,
    payloadHash,
  });
  const scope = `${dateStamp}/${region}/${service}/aws4_request`;
  const stringToSign = ["AWS4-HMAC-SHA256", date, scope, sha256Hex(canonicalRequest)].join("\n");
  const kDate = hmac(`AWS4${secretKey}`, dateStamp);
  const kRegion = hmac(kDate, region);
  const kService = hmac(kRegion, service);
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning).update(stringToSign, "utf8").digest("hex");
  const authorization =
    `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope}, ` +
    `SignedHeaders=${signedHeaders.join(";")}, Signature=${signature}`;
  return {
    url,
    method: method.toUpperCase(),
    headers: { ...allHeaders, Authorization: authorization },
    canonicalRequest,
    stringToSign,
    signature,
  };
}

export function hasAwsCredentials(env = process.env) {
  return Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY);
}

// --- Cost Explorer ------------------------------------------------------------
// getCostAndUsage({start, end, granularity, groupBy})
//   start, end: "YYYY-MM-DD" (end is exclusive, per Cost Explorer).
//   granularity: "DAILY" | "MONTHLY" | "HOURLY" (default "MONTHLY").
//   groupBy: optional [{Type: "DIMENSION", Key: "SERVICE"}] etc.
// Returns the Cost Explorer JSON (ResultsByTime). Throws NOT_CONNECTED
// without credentials; throws on HTTP errors with status + body excerpt.

export async function getCostAndUsage(
  { start, end, granularity = "MONTHLY", groupBy, metrics = ["UnblendedCost"] } = {},
  { fetchImpl = globalThis.fetch, env = process.env } = {},
) {
  if (!hasAwsCredentials(env)) {
    throw Object.assign(
      new Error(
        "AWS is not connected: set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY " +
        "(and AWS_SESSION_TOKEN for temporary credentials) to pull Cost Explorer data. " +
        "Upload a CUR / FOCUS file instead — see POST /api/billing/upload.",
      ),
      { code: "NOT_CONNECTED" },
    );
  }
  const parseDate = (value) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value || "")) return null;
    const [y, m, d] = value.split("-").map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
    return dt;
  };
  const startDate = parseDate(start);
  const endDate = parseDate(end);
  if (!startDate || !endDate) {
    throw new Error("getCostAndUsage requires start and end as valid YYYY-MM-DD dates");
  }
  if (endDate <= startDate) {
    throw new Error("getCostAndUsage requires end after start (end is exclusive)");
  }
  const validGranularity = ["DAILY", "MONTHLY", "HOURLY"];
  if (!validGranularity.includes(granularity)) {
    throw new Error(`Invalid granularity ${granularity}: expected one of ${validGranularity.join(", ")}`);
  }
  const payload = {
    TimePeriod: { Start: start, End: end },
    Granularity: granularity,
    Metrics: metrics,
    ...(groupBy ? { GroupBy: groupBy } : {}),
  };
  const body = JSON.stringify(payload);
  const signed = signAwsRequest({
    method: "POST",
    url: COST_EXPLORER_ENDPOINT,
    region: COST_EXPLORER_REGION,
    service: COST_EXPLORER_SERVICE,
    accessKey: env.AWS_ACCESS_KEY_ID,
    secretKey: env.AWS_SECRET_ACCESS_KEY,
    sessionToken: env.AWS_SESSION_TOKEN || undefined,
    body,
    headers: {
      "content-type": "application/x-amz-json-1.1",
      "x-amz-target": "AWS Cost Explorer Service.GetCostAndUsage",
    },
  });
  const res = await fetchImpl(signed.url, {
    method: signed.method,
    headers: signed.headers,
    body,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => "");
    throw new Error(`Cost Explorer request failed: HTTP ${res.status} ${text.slice(0, 300)}`);
  }
  return res.json();
}
