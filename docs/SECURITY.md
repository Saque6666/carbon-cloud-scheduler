# CarbonShift — Security

## Summary

CarbonShift is a multi-user web application that stores credentials, workload
data and scheduling decisions. The controls below are implemented in the
product and covered by tests where stated.

## Authentication

- **Passwords:** hashed with Node's built-in `scrypt` (N=16384, r=8, p=1,
  64-byte salt, 64-byte key). Plain-text passwords are never stored and never
  logged.
- **Password policy:** at least 12 characters, with an uppercase letter, a
  lowercase letter and a number. Enforced on signup and on password change
  (`validatePassword` in `src/auth.mjs`); the forms state the rule.
- **Sessions:** random 32-byte tokens, stored server-side as SHA-256 hashes
  with a 30-day expiry. Delivered as `HttpOnly`, `SameSite=Lax` cookies
  (`Secure` when `NODE_ENV=production`). Logout deletes the session;
  account deletion deletes all sessions.
- **Rate limiting:** login is limited to 10 failed attempts per 15 minutes
  per IP + account (HTTP 429 with `Retry-After`) — keyed by account so one
  account's failures cannot lock out other users behind a shared IP;
  signup to 20 attempts per hour per IP. Counters are per function instance
  (see Limits).

## Authorisation

- Every authenticated route resolves the user from the session cookie and
  filters all reads and writes by `userId`. Cross-user access returns 404
  (not 403, so record existence is not leaked). Covered by tests.
- Organisation settings, budgets, alerts, audit entries and workloads are
  all per-account.

## Transport and headers

Every response (pages, APIs, static files) carries:

| Header | Value |
|---|---|
| `Strict-Transport-Security` | `max-age=31536000; includeSubDomains` |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'` |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=()` |

Notes: `style-src 'unsafe-inline'` is required for the progress-bar widths
set as inline styles. There are no inline scripts; all client JS is served
from `/app.js`.

## Input validation

- Every endpoint validates its inputs and returns `{error}` JSON with a 400
  status on bad input — never a stack trace, never a blank page.
- Workloads: name (required, ≤120 chars), type and class from fixed enums,
  duration 0–72 hours, compute units 1–64, instance type from the real price
  table, region from the fixed region list, deadline required for deferrable
  jobs and enforced to be after now + duration.
- Budgets: numbers ≥ 0. Organisation: company/department ≤ 120 chars.
- Request bodies are capped at 1 MB (HTTP 413 above that).
- All user-supplied text rendered in pages is HTML-escaped on the client
  (`esc()`) and in server templates where interpolated.

## Secrets

- No secrets, keys, tokens or account IDs are in this repo. The only
  credential is `BLOB_READ_WRITE_TOKEN`, supplied as a Vercel project
  environment variable (created by connecting the private Blob store), and
  `ELECTRICITYMAPS_API_KEY`, supplied the same way when used. Neither is
  ever logged or returned by any endpoint.
- The AWS artefacts under `aws/` contain no credentials, account IDs or ARNs.

## Firebase backend (production)

When `FIREBASE_API_KEY` and `FIREBASE_PROJECT_ID` are set, Firebase is the
backend (project `carbonshift-edc4b`); otherwise the app falls back to
scrypt auth + Blob/local storage. Detail: `docs/FIREBASE.md`.

- **Credentials:** Firebase Auth (email/password) owns the password —
  the server never sees a password hash in Firebase mode. Signup/login go
  through the Identity Toolkit REST API over TLS.
- **Authorisation:** the server acts with the user's own Firebase ID token
  (refreshed from the stored refresh token when it nears expiry). Firestore
  rules (`firestore.rules`) allow a user to read/write only
  `/users/{uid}/**`; cross-user access is denied by the rules, not just by
  application code. The contact-form inbox (`/messages`) is create-only.
- **Email verification:** scheduling is gated on `emailVerified` (re-fetched
  from Firebase on every login). The dashboard shows a verification notice
  with a resend button.
- **Sessions:** the server mints its own 30-day HttpOnly session cookie.
  The session record (Blob store) holds the Firebase ID + refresh tokens so
  later requests can act in Firestore. Tokens are deleted with the session
  and with the account. A Blob-store breach would expose refresh tokens —
  see `docs/FIREBASE.md` for why a service-account backend would avoid that.
- **Rules deployment:** rules are deployed separately (Firebase CLI or
  console) — the web API key cannot deploy them. Until deployed, Firestore
  denies everything and Firebase mode cannot work.

## Data handling

- **Storage:** one JSON document per collection in a **private** Vercel Blob
  store (production) or local files under `data/` (development only,
  git-ignored). Blob keys are namespaced under `carbonshift/`.
- **Logs:** the server logs errors to the console (message + stack) for
  operations. Request bodies, passwords, session tokens and the Blob token
  are never logged.
- **Deletion:** deleting an account removes the user record, workloads,
  budgets, alerts, organisation settings and audit entries.
- **Third parties:** the only outbound calls are the UK Carbon Intensity API
  and (when configured) Electricity Maps — both public data APIs, carrying no
  personal data — and the Vercel Blob API. No analytics, no trackers, no
  advertising cookies. The single session cookie contains only a random token.

## Audit

Every scheduling decision (schedule, reschedule, complete), workload
create/delete, budget change and organisation change is written to the
per-account audit log with user, action, workload, detail, client IP and
timestamp (`GET /api/audit`, History page). The newest 1000 entries are kept.

### Audit-log design — and a tension, stated explicitly

The log is **append-only in normal use**: entries are never edited or
deleted through the app, and the export (`auditExportCsv` in
`src/api-security.mjs`) emits them oldest-first with a methodology-version
header (`METHODOLOGY_VERSION`, currently `1.0.0`) so an auditor can
re-perform any figure from the export alone. Columns:
`actor,action,resource,diff,ip,time`.

The tension: the log is **deleted with the account itself** (account
deletion removes the user record, workloads, budgets, alerts, organisation
settings *and* audit entries), and only the newest 1000 entries are kept.
That is a privacy choice — a deleted account leaves no trace — but it is
not immutability: a truly immutable, retention-locked audit trail (WORM
storage, SIEM forwarding to Splunk/Datadog, 7-year retention where
required) is not implemented. Enterprise buyers who require retention
after account deletion should treat this as a gap, not as a guarantee.

## Read-only AWS onboarding (M9)

Connecting a customer's AWS account is read-only first, modelled on
CloudZero's 5-minute read-only CloudFormation onboarding and CAST AI's
read-only → automation pattern (market research report, §2 and §6 M9).

- **Template:** `aws/carbonshift-readonly.yaml` — one IAM role
  (`CarbonShiftReadOnly`), least privilege, reviewable. Permissions only:
  `ce:Get*`, `ce:Describe*`, `cur:Get*`, `cur:Describe*`,
  `aws-portal:ViewBilling`, `sustainability:GetEstimatedCarbonEmissions`,
  `ec2:Describe*`, and (only when a CUR bucket name is supplied)
  `s3:GetObject` + `s3:ListBucket` on that one bucket. **No write
  permission anywhere.**
- **External ID:** the role's trust policy allows only the CarbonShift
  account ID supplied at deploy time, and only with the account's
  external ID (`sts:ExternalId`, a random 32-hex-character value
  generated once per account by `newExternalId()` in
  `src/connections.mjs`). This stops confused-deputy reuse of the role.
- **Status honesty:** a saved RoleArn is `pending-verification`, never
  `connected`. Verification (assume-role + Cost Explorer probe) is not
  implemented yet — it needs a real AWS account, and none exists for this
  project. The 5-minute flow (deploy → paste RoleArn → hourly CUR
  detected → first recommendation within a day) is documented in
  `aws/README.md`; the live verification step is an explicit blocker,
  not a done item.
- **Execution is a separate opt-in:** connecting the role authorises
  recommendations only. Scheduling a job needs an explicit, per-job
  approval in the app. Revoke any time by deleting the CloudFormation
  stack or removing the connection in CarbonShift.

## Roles and permissions — RBAC (M10)

Five roles, one matrix (`src/rbac.mjs` — `can(role, action)`,
`ROLE_HIERARCHY`, `assertRole(user, members, action)`; the coordinator
enforces it at the route layer):

| Action | owner | admin | editor | viewer | auditor |
| --- | :---: | :---: | :---: | :---: | :---: |
| read | ✓ | ✓ | ✓ | ✓ | ✓ |
| create-workload | ✓ | ✓ | ✓ | — | — |
| schedule | ✓ | ✓ | ✓ | — | — |
| manage-budgets | ✓ | ✓ | — | — | — |
| manage-members | ✓ | ✓ | — | — | — |
| manage-connections | ✓ | ✓ | — | — | — |
| export | ✓ | ✓ | ✓ | ✓ | ✓ |
| view-audit | ✓ | ✓ | ✓ | ✓ | ✓ |

- **Auditor = viewer in permissions.** The role label differs so a
  procurement / audit reviewer is visibly distinct from an internal
  read-only user; it grants nothing extra.
- **Admin can manage members; only the owner is protected:** the owner's
  role cannot be changed and the owner cannot be removed
  (`removeMember` / `setMemberRole` in `src/api-security.mjs` throw 403).
  Ownership transfer is not implemented yet.
- **Unknown roles and actions fail closed** (`can()` returns false).
  A user who is not a member of a non-empty team gets 403; an account
  with no team yet treats the requesting user as the owner (bootstrap).
- **Known gap — no per-team scoping yet:** every member sees the whole
  account. Per-account/per-team scoping is roadmap, not implemented.
- **Members:** invite stores `status: "invited"` with `invitedAt`;
  email and role are validated, duplicates rejected. There is no invite
  email yet — the invite is recorded; delivery is a follow-up.

## Google sign-in

`googleSignIn(idToken)` in `src/api-security.mjs` exchanges a Google ID
token for a Firebase credential via the Identity Toolkit
`accounts:signInWithIdp` endpoint (same REST base as `src/firebase.mjs`).
Without `FIREBASE_API_KEY` it throws a clear 503 instead of pretending
to work. **Blocker:** the client-side "Sign in with Google" button still
needs a Google Cloud OAuth client (client ID), which does not exist — the
endpoint is ready, the button is not.

## Encryption

- **In transit:** TLS 1.2+ everywhere — Firebase Auth/Firestore REST
  calls, Vercel Blob, the UK Carbon Intensity and Electricity Maps APIs,
  and the app itself behind Vercel's TLS. The HSTS header
  (`max-age=31536000; includeSubDomains`) is set on every response.
- **At rest:** Firestore data is encrypted at rest by Google (AES-256);
  the Vercel Blob store is private and encrypted at rest by Vercel. Local
  dev files under `data/` are git-ignored and unencrypted — development
  only, never production data.
- **Secrets:** no secrets, keys or account IDs are in this repo. The
  external ID is a per-account secret handled like a password (shown in
  the app, passed as a deployment parameter, never committed).

## Enterprise roadmap — explicitly not claimed

| Item | Status |
| --- | --- |
| SAML / OIDC enterprise IdP (SSO) | **Not available.** Firebase Auth on the free tier has no SAML/OIDC enterprise IdP; it requires Google Cloud Identity Platform (paid). The Google sign-in endpoint above is social login, not enterprise SSO. |
| SOC 2 Type II | **Roadmap, not claimed.** No audit, no report, no Type I. Do not tell a buyer CarbonShift is SOC 2 compliant. |
| SCIM (automated user provisioning) | **Roadmap, not implemented.** Member management is manual invite/role/remove in the app. |
| Per-team RBAC scoping | **Roadmap.** All members currently see the whole account. |
| Audit-log immutability / SIEM forwarding / 7-year retention | **Roadmap.** See the audit-log tension above. |
| AWS connection verification (assume-role + Cost Explorer probe) | **Blocked.** Needs a real AWS account; none exists for this project. |
| Google OAuth client (client ID) for the sign-in button | **Blocked.** No Google Cloud OAuth client exists. |

## Known limits (stated plainly)

1. **Rate limiting is per function instance.** On Vercel, concurrent
   instances each keep their own counters, so the limits blunt bursts rather
   than enforcing an exact global count. A shared store (e.g. Vercel KV or
   Upstash) would be needed for exact global limiting.
2. **JSON-document storage.** One document per collection is right for team
   scale; it is not a high-throughput multi-tenant database. Concurrent
   writes to the same collection are last-write-wins. The AWS path
   (DynamoDB) is the scale-out route.
3. **No WAF / bot protection beyond rate limiting.** If the product faces
   the open internet at scale, put it behind Vercel's firewall / Attack
   Challenge mode or an equivalent.
4. **Blob token scope.** The Blob read/write token grants access to the whole
   store; it is held server-side only and never exposed to the browser.
