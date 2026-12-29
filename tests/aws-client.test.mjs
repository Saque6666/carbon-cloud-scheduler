// AWS client tests (M1): SigV4 signing against the published AWS test
// vector, NOT_CONNECTED behaviour without credentials, and the Cost
// Explorer request shape with a stubbed fetch. No real AWS account or
// network is involved.

import test from "node:test";
import assert from "node:assert/strict";

const { signAwsRequest, getCostAndUsage, hasAwsCredentials } = await import("../src/aws-client.mjs");

// Published AWS SigV4 test vector (docs: "Task 1: Create a Canonical
// Request" / "Task 4: Calculate the Signature"):
//   GET https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08
//   Content-Type: application/x-www-form-urlencoded; charset=utf-8
//   x-amz-date: 20150830T123600Z, access key AKIDEXAMPLE,
//   secret wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY (note: "+" not "/"),
//   region us-east-1, service iam.
//   Expected canonical-request hash:
//   f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59
//   Expected signature:
//   5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7

test("SigV4: canonical request matches the published AWS test vector", () => {
  const signed = signAwsRequest({
    method: "GET",
    url: "https://iam.amazonaws.com/?Action=ListUsers&Version=2010-05-08",
    region: "us-east-1",
    service: "iam",
    accessKey: "AKIDEXAMPLE",
    secretKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY",
    body: "",
    amzDate: "20150830T123600Z",
    headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
  });
  assert.equal(
    signed.canonicalRequest,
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
    ].join("\n"),
  );
  assert.equal(
    signed.stringToSign.split("\n")[3],
    "f536975d06c0309214f805bb90ccff089219ecd68b2577efef23edd43b7e1a59",
  );
  assert.equal(signed.signature, "5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7");
  assert.match(
    signed.headers.Authorization,
    /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/20150830\/us-east-1\/iam\/aws4_request, SignedHeaders=content-type;host;x-amz-date, Signature=5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7$/,
  );
});

test("SigV4: session token is included in signed headers when present", () => {
  const signed = signAwsRequest({
    method: "GET",
    url: "https://iam.amazonaws.com/",
    region: "us-east-1",
    service: "iam",
    accessKey: "AKIDEXAMPLE",
    secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    sessionToken: "SESSIONTOKEN",
    body: "",
    amzDate: "20150830T123600Z",
  });
  assert.match(signed.headers.Authorization, /SignedHeaders=host;x-amz-date;x-amz-security-token/);
  assert.equal(signed.headers["x-amz-security-token"], "SESSIONTOKEN");
});

test("getCostAndUsage: throws NOT_CONNECTED without AWS credentials", async () => {
  const env = {};
  assert.equal(hasAwsCredentials(env), false);
  await assert.rejects(
    getCostAndUsage({ start: "2026-12-01", end: "2027-01-01" }, { env }),
    (e) => e.code === "NOT_CONNECTED" && /AWS_ACCESS_KEY_ID/.test(e.message),
  );
});

test("getCostAndUsage: validates dates before signing", async () => {
  const env = { AWS_ACCESS_KEY_ID: "AKID", AWS_SECRET_ACCESS_KEY: "SECRET" };
  await assert.rejects(
    getCostAndUsage({ start: "2026-13-01", end: "2027-01-01" }, { env }),
    /YYYY-MM-DD/,
  );
  await assert.rejects(
    getCostAndUsage({ start: "2027-01-01", end: "2026-12-01" }, { env }),
    /end after start/,
  );
  await assert.rejects(
    getCostAndUsage({ start: "2026-12-01", end: "2027-01-01", granularity: "WEEKLY" }, { env }),
    /Invalid granularity/,
  );
});

test("getCostAndUsage: signs a Cost Explorer POST and returns parsed JSON", async () => {
  const env = { AWS_ACCESS_KEY_ID: "AKIDEXAMPLE", AWS_SECRET_ACCESS_KEY: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY" };
  let seen = null;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return {
      ok: true,
      json: async () => ({
        ResultsByTime: [{
          TimePeriod: { Start: "2026-12-01", End: "2027-01-01" },
          Total: { UnblendedCost: { Amount: "17.75", Unit: "USD" } },
          Groups: [],
        }],
      }),
    };
  };
  const result = await getCostAndUsage(
    { start: "2026-12-01", end: "2027-01-01", groupBy: [{ Type: "DIMENSION", Key: "SERVICE" }] },
    { env, fetchImpl },
  );
  assert.equal(result.ResultsByTime[0].Total.UnblendedCost.Amount, "17.75");
  assert.equal(seen.url, "https://ce.us-east-1.amazonaws.com/");
  assert.equal(seen.opts.method, "POST");
  assert.equal(seen.opts.headers["x-amz-target"], "AWS Cost Explorer Service.GetCostAndUsage");
  assert.match(seen.opts.headers.Authorization, /^AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE\/\d{8}\/us-east-1\/ce\/aws4_request/);
  const body = JSON.parse(seen.opts.body);
  assert.deepEqual(body.TimePeriod, { Start: "2026-12-01", End: "2027-01-01" });
  assert.equal(body.Granularity, "MONTHLY");
  assert.deepEqual(body.Metrics, ["UnblendedCost"]);
  assert.deepEqual(body.GroupBy, [{ Type: "DIMENSION", Key: "SERVICE" }]);
});

test("getCostAndUsage: HTTP errors surface with status", async () => {
  const env = { AWS_ACCESS_KEY_ID: "AKID", AWS_SECRET_ACCESS_KEY: "SECRET" };
  const fetchImpl = async () => ({
    ok: false,
    status: 403,
    text: async () => "SignatureDoesNotMatch",
  });
  await assert.rejects(
    getCostAndUsage({ start: "2026-12-01", end: "2027-01-01" }, { env, fetchImpl }),
    /HTTP 403/,
  );
});
