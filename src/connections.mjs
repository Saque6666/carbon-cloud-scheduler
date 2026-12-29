// CarbonShift AWS connections — pure helpers (no I/O, no store access).
//
// A "connection" is the read-only link between a CarbonShift account and
// the customer's AWS account. It is deliberately read-only: connecting
// never grants CarbonShift permission to start, stop or modify anything
// in the customer's account. Execution (scheduling a job) is a separate,
// explicit, per-job opt-in — see aws/README.md and docs/SECURITY.md.
//
// Store shape (users/{uid}/store/connections — single doc, see
// src/store.mjs):
//   {
//     aws: { status, externalId, roleArn, curDetected, lastSyncAt, note },
//     electricityMaps: { configured }
//   }
//   aws.status is one of "not-connected" | "pending-verification" |
//   "connected". A stored RoleArn alone is NEVER "connected": verification
//   requires real AWS credentials and an AWS account, neither of which
//   exists yet — so a saved RoleArn is "pending-verification" until a
//   verification run (STS GetCallerIdentity + Cost Explorer probe) succeeds.

import crypto from "node:crypto";

// 32 lowercase hex characters (128 bits of entropy). Generated once per
// account when the first AWS connection is saved, then re-used so the
// customer never has to re-deploy the CloudFormation template.
export function newExternalId() {
  return crypto.randomBytes(16).toString("hex");
}

export function isExternalId(value) {
  return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

// IAM role ARN shape for a role in a customer account, e.g.
// arn:aws:iam::123456789012:role/CarbonShiftReadOnly
export function isValidRoleArn(arn) {
  return (
    typeof arn === "string" &&
    /^arn:aws:iam::\d{12}:role\/[A-Za-z0-9+=,.@\-_/]+$/.test(arn)
  );
}

const EMPTY_AWS = Object.freeze({
  status: "not-connected",
  externalId: null,
  roleArn: null,
  curDetected: false,
  lastSyncAt: null,
  note: "No AWS role connected yet. Deploy aws/carbonshift-readonly.yaml in your AWS account, then paste the RoleArn here.",
});

// Summarise a stored connections doc into the status the UI and the API
// return. `doc` may be null/undefined (never connected). Electricity Maps
// is "configured" if and only if ELECTRICITYMAPS_API_KEY is set in the
// server environment — the stored flag is never trusted over the env var,
// so a removed key is reported honestly as unconfigured.
export function connectionStatus(doc) {
  const stored = (doc && doc.aws) || {};
  const aws = stored.roleArn
    ? {
        status: stored.status === "connected" ? "connected" : "pending-verification",
        externalId: stored.externalId || null,
        roleArn: stored.roleArn,
        curDetected: Boolean(stored.curDetected),
        lastSyncAt: stored.lastSyncAt || null,
        note:
          stored.note ||
          (stored.status === "connected"
            ? "Verified: the role assumes successfully and Cost Explorer answers."
            : "Verification requires AWS credentials — the connection is recorded and will be verified when an AWS account is linked."),
      }
    : { ...EMPTY_AWS };
  return {
    aws,
    electricityMaps: {
      configured: Boolean(process.env.ELECTRICITYMAPS_API_KEY),
    },
  };
}
