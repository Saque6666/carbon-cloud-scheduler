// AWS Sustainability client tests — node:test + node:assert only.
//
// The SigV4 test uses AWS's published documentation example verbatim:
// GET https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08,
// with Content-Type: application/x-www-form-urlencoded; charset=utf-8,
// access key AKIDEXAMPLE, secret wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY,
// region us-east-1, service iam, 2015-08-30T12:36:00Z. Expected hashed
// canonical request
// f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59 and
// signature 5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7.
// (AKIDEXAMPLE is AWS's public example key, not a real credential.)
// The Sustainability API calls are tested against stubbed fetch responses;
// no AWS account exists, so the live path is not called here.

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  getEstimatedCarbonEmissions,
  signAwsRequest,
  buildCanonicalRequest,
  getAwsCredentials,
  isAwsConnected,
  NOT_CONNECTED_MESSAGE,
  SUSTAINABILITY_PATH,
} from "../src/sustainability.mjs";

const EXAMPLE_CREDS = {
  accessKeyId: "AKIDEXAMPLE",
  secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
};

test("SigV4: canonical request matches AWS's published IAM ListUsers vector", () => {
  const { canonicalRequest } = signAwsRequest({
    method: "GET",
    service: "iam",
    region: "us-east-1",
    host: "iam.amazonaws.com",
    path: "/",
    query: { Action: "ListUsers", Version: "2010-05-08" },
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: "",
    includeContentSha256: false,
    ...EXAMPLE_CREDS,
    now: new Date("2015-08-30T12:36:00Z"),
  });
  assert.equal(
    canonicalRequest,
    [
      "GET",
      "/",
      "Action=ListUsers&Version=2010-05-08",
      "content-type:application/x-www-form-urlencoded; charset=utf-8",
      "host:iam.amazonaws.com",
      "x-amz-date:20150830T123600Z",
      "",
      "content-type;host;x-amz-date",
      "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855",
    ].join("\n")
  );
});

test("SigV4: string to sign and signature match AWS's published vector", () => {
  const { stringToSign, signature, authorization } = signAwsRequest({
    method: "GET",
    service: "iam",
    region: "us-east-1",
    host: "iam.amazonaws.com",
    path: "/",
    query: { Action: "ListUsers", Version: "2010-05-08" },
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
    body: "",
    includeContentSha256: false,
    ...EXAMPLE_CREDS,
    now: new Date("2015-08-30T12:36:00Z"),
  });
  assert.equal(
    stringToSign,
    [
      "AWS4-HMAC-SHA256",
      "20150830T123600Z",
      "20150830/us-east-1/iam/aws4_request",
      "f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59",
    ].join("\n")
  );
  assert.equal(signature, "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  assert.equal(
    authorization,
    "AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/iam/aws4_request, " +
      "SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7"
  );
});

test("SigV4: session token is added as a signed header when present", () => {
  const { headers } = signAwsRequest({
    method: "GET",
    service: "iam",
    region: "us-east-1",
    host: "iam.amazonaws.com",
    path: "/",
    query: { Action: "ListUsers", Version: "2010-05-08" },
    body: "",
    ...EXAMPLE_CREDS,
    sessionToken: "SESSIONTOKEN",
    now: new Date("2015-08-30T12:36:00Z"),
  });
  assert.equal(headers["x-amz-security-token"], "SESSIONTOKEN");
  assert.match(headers.Authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token/);
});

test("buildCanonicalRequest sorts query parameters and headers", () => {
  const cr = buildCanonicalRequest({
    method: "POST",
    path: "/v1/estimated-carbon-emissions",
    query: { b: "2", a: "1" },
    headers: { "x-amz-date": "20261229T000000Z", host: "sustainability.us-east-1.amazonaws.com" },
    payloadHash: "abc",
  });
  assert.ok(cr.startsWith("POST\n/v1/estimated-carbon-emissions\na=1&b=2\n"));
  assert.ok(cr.includes("host:sustainability.us-east-1.amazonaws.com\nx-amz-date:20261229T000000Z\n"));
});

test("getAwsCredentials returns null and isAwsConnected false with no credentials", () => {
  assert.equal(getAwsCredentials({}), null);
  assert.equal(isAwsConnected({}), false);
  assert.equal(getAwsCredentials({ AWS_ACCESS_KEY_ID: "AKID" }), null);
});

test("getEstimatedCarbonEmissions throws NOT_CONNECTED when no AWS credentials exist", async () => {
  // Deterministic regardless of the shell: remove any ambient credentials.
  const savedKey = process.env.AWS_ACCESS_KEY_ID;
  const savedSecret = process.env.AWS_SECRET_ACCESS_KEY;
  delete process.env.AWS_ACCESS_KEY_ID;
  delete process.env.AWS_SECRET_ACCESS_KEY;
  try {
    await assert.rejects(
      () =>
        getEstimatedCarbonEmissions({
          startDate: "2026-12-01T00:00:00Z",
          endDate: "2026-12-31T23:59:59.999Z",
          credentials: null,
          fetchImpl: async () => {
            throw new Error("fetch must not be called without credentials");
          },
        }),
      (err) => {
        assert.equal(err.code, "NOT_CONNECTED");
        assert.equal(err.message, NOT_CONNECTED_MESSAGE);
        return true;
      }
    );
  } finally {
    if (savedKey !== undefined) process.env.AWS_ACCESS_KEY_ID = savedKey;
    if (savedSecret !== undefined) process.env.AWS_SECRET_ACCESS_KEY = savedSecret;
  }
});

test("getEstimatedCarbonEmissions validates its dates", async () => {
  const creds = { ...EXAMPLE_CREDS, region: "us-east-1" };
  await assert.rejects(
    () => getEstimatedCarbonEmissions({ startDate: "not-a-date", endDate: "2026-12-31T00:00:00Z", credentials: creds }),
    /valid ISO/
  );
  await assert.rejects(
    () =>
      getEstimatedCarbonEmissions({
        startDate: "2026-12-31T00:00:00Z",
        endDate: "2026-12-01T00:00:00Z",
        credentials: creds,
      }),
    /startDate must be before endDate/
  );
  await assert.rejects(
    () => getEstimatedCarbonEmissions({ credentials: creds }),
    /startDate and endDate are required/
  );
});

function stubFetch(responses) {
  const calls = [];
  let i = 0;
  const fetchImpl = async (url, opts) => {
    calls.push({ url, opts });
    const r = responses[Math.min(i++, responses.length - 1)];
    return {
      ok: r.status === 200,
      status: r.status,
      text: async () => JSON.stringify(r.body),
    };
  };
  return { fetchImpl, calls };
}

const TEST_CREDS = { ...EXAMPLE_CREDS, region: "us-east-1" };

test("getEstimatedCarbonEmissions posts the right request and converts MTCO2e to kg", async () => {
  const { fetchImpl, calls } = stubFetch([
    {
      status: 200,
      body: {
        Results: [
          {
            EmissionsValues: { TOTAL_LBM_CARBON_EMISSIONS: { Unit: "MTCO2e", Value: 1.5 } },
            ModelVersion: "v3.0.1",
            TimePeriod: { Start: "2026-12-01T00:00:00Z", End: "2027-01-01T00:00:00Z" },
          },
        ],
      },
    },
  ]);
  const out = await getEstimatedCarbonEmissions({
    startDate: "2026-12-01T00:00:00Z",
    endDate: "2026-12-31T23:59:59.999Z",
    credentials: TEST_CREDS,
    fetchImpl,
    now: new Date("2026-12-29T09:30:00Z"),
  });
  assert.equal(out.mtco2e, 1.5);
  assert.equal(out.kg, 1500);
  assert.equal(out.unit, "MTCO2e");
  assert.equal(out.modelVersion, "v3.0.1");
  assert.equal(out.source, "aws-sustainability");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `https://sustainability.us-east-1.amazonaws.com${SUSTAINABILITY_PATH}`);
  assert.equal(calls[0].opts.method, "POST");
  const sent = JSON.parse(calls[0].opts.body);
  assert.equal(sent.Granularity, "MONTHLY");
  assert.deepEqual(sent.EmissionsTypes, ["TOTAL_LBM_CARBON_EMISSIONS"]);
  assert.equal(sent.TimePeriod.Start, "2026-12-01T00:00:00.000Z");
  const auth = calls[0].opts.headers.Authorization;
  assert.match(auth, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20261229\/us-east-1\/sustainability\/aws4_request, SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$/);
  assert.equal(calls[0].opts.headers["x-amz-date"], "20261229T093000Z");
});

test("getEstimatedCarbonEmissions follows NextToken pagination and sums pages", async () => {
  const { fetchImpl, calls } = stubFetch([
    {
      status: 200,
      body: {
        Results: [{ EmissionsValues: { TOTAL_LBM_CARBON_EMISSIONS: { Unit: "MTCO2e", Value: 2 } } }],
        NextToken: "page-2",
      },
    },
    {
      status: 200,
      body: {
        Results: [{ EmissionsValues: { TOTAL_LBM_CARBON_EMISSIONS: { Unit: "MTCO2e", Value: 0.25 } } }],
      },
    },
  ]);
  const out = await getEstimatedCarbonEmissions({
    startDate: "2026-12-01T00:00:00Z",
    endDate: "2026-12-31T23:59:59.999Z",
    credentials: TEST_CREDS,
    fetchImpl,
  });
  assert.equal(out.kg, 2250);
  assert.equal(calls.length, 2);
  assert.equal(JSON.parse(calls[1].opts.body).NextToken, "page-2");
});

test("getEstimatedCarbonEmissions reports a 403 as a missing-permission error", async () => {
  const { fetchImpl } = stubFetch([{ status: 403, body: { message: "AccessDenied" } }]);
  await assert.rejects(
    () =>
      getEstimatedCarbonEmissions({
        startDate: "2026-12-01T00:00:00Z",
        endDate: "2026-12-31T23:59:59.999Z",
        credentials: TEST_CREDS,
        fetchImpl,
      }),
    (err) => {
      assert.equal(err.status, 403);
      assert.match(err.message, /sustainability:GetEstimatedCarbonEmissions/);
      return true;
    }
  );
});

test("getEstimatedCarbonEmissions reports a non-JSON response plainly", async () => {
  const fetchImpl = async () => ({ ok: true, status: 200, text: async () => "not json" });
  await assert.rejects(
    () =>
      getEstimatedCarbonEmissions({
        startDate: "2026-12-01T00:00:00Z",
        endDate: "2026-12-31T23:59:59.999Z",
        credentials: TEST_CREDS,
        fetchImpl,
      }),
    /non-JSON/
  );
});
