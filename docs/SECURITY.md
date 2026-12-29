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
