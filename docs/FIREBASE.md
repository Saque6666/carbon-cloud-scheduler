# CarbonShift — Firebase Backend

## Overview

Production backend: **Firebase Authentication** (email/password) + **Cloud
Firestore** (data), project **carbonshift-edc4b** (Google account
saquen6666@gmail.com, region `asia-south1`, Spark/free plan, no billing).
Console: https://console.firebase.google.com/project/carbonshift-edc4b/overview

The app uses the Firebase **REST APIs directly** (`src/firebase.mjs`) — no
SDK, no service account, zero new dependencies. The server acts with the
user's own Firebase ID token, so Firestore security rules enforce per-user
isolation: the server cannot read another user's data even if it tried.

When the Firebase env vars are absent, the app runs on the fallback backend
(scrypt auth + Vercel Blob / local files). See `docs/SECURITY.md`.

## Environment variables (Vercel project settings)

| Variable | Value | Notes |
|---|---|---|
| `FIREBASE_API_KEY` | web API key for carbonshift-edc4b | Client key — identifies the project; security comes from Auth + rules, not from keeping this secret. Still: env vars only, never in the repo. |
| `FIREBASE_PROJECT_ID` | `carbonshift-edc4b` | |

`BLOB_READ_WRITE_TOKEN` stays set: sessions live in the Blob store in both
modes (see below), and Blob is the fallback store when Firebase is off.

## How it works

### Signup / login

1. `POST /api/auth/signup` → Identity Toolkit `accounts:signUp` (email,
   password). Firebase rejects duplicate emails (`EMAIL_EXISTS`) and weak
   passwords. A verification email is sent (`accounts:sendOobCode`,
   `VERIFY_EMAIL`) — best-effort at signup; resend from Settings.
2. `POST /api/auth/login` → `accounts:signInWithPassword`, then
   `accounts:lookup` to refresh the `emailVerified` flag on the profile.
3. Both return an ID token (1 hour) + refresh token. The server mints its
   own 30-day HttpOnly session cookie and stores the Firebase tokens in the
   session record (Blob store), so later requests can act in Firestore on
   the user's behalf.
4. On each authenticated request, `loadSessionUser` refreshes the ID token
   from the stored refresh token when it is within 60 seconds of expiry
   (`securetoken.googleapis.com/v1/token`), and sets the per-request
   Firebase context (AsyncLocalStorage) used by the store layer.

### Email verification

- Scheduling is gated: `POST /api/workloads/:id/schedule` returns **403**
  while `emailVerified` is false, with instructions to verify or resend.
  Viewing windows, managing workloads, budgets and settings work unverified.
- The dashboard shows a verification notice with a resend button
  (`POST /api/auth/resend-verification`).
- `emailVerified` is re-fetched from Firebase on every login — the server
  never trusts a client-supplied claim.

### Firestore layout

| Path | Contents |
|---|---|
| `users/{uid}` | Profile: id, name, email, defaultRegion, createdAt, seeded, emailVerified |
| `users/{uid}/store/workloads` | `{items: {workloadId: workload}}` |
| `users/{uid}/store/budgets` | `{moneyBudgetUsd, carbonBudgetKg}` |
| `users/{uid}/store/alerts` | `{items: {alertId: alert}}` |
| `users/{uid}/store/org` | `{companyName, department}` |
| `users/{uid}/store/audit` | `{items: {entryId: entry}}` |
| `messages/{messageId}` | `{name, email, message, createdAt}` — contact-form inbox, create-only |

The store layer (`src/store.mjs`) keeps the same `readCollection` /
`writeCollection` interface: in Firebase mode a read returns only the
current user's slice, so the rest of the server is unchanged. Sessions stay
in Blob/local in both modes (keyed by token hash) — that breaks the
chicken-and-egg of needing a Firebase token to read the session that holds
the Firebase token.

The six example workflows are seeded into Firestore on first sign-in, from
`src/seed.mjs`, labelled `example: true` (shown as "Example" in the UI,
deletable).

### Security rules

`firestore.rules` (in the repo) — deploy before the Firebase backend works:

```bash
firebase deploy --only firestore:rules
# or paste the file into the Firebase console: Firestore Database -> Rules
```

Rules summary:

- `/users/{uid}` and everything under it: read/write only when
  `request.auth.uid == uid`. No cross-user access, no list-all-users.
- `/messages/{id}`: public **create** only (the contact form submits
  without signing in); read/update/delete are denied through the API.
- Everything else: denied by default.

> **Required step:** Firestore was created in production mode (deny-all by
> default). Until these rules are deployed, every Firestore call fails with
> `PERMISSION_DENIED` and the app's Firebase mode cannot work. Deploy the
> rules from a machine signed in to the project (Firebase CLI or console) —
> the web API key cannot deploy rules.

### Password change / account deletion

- Change password: the current password is confirmed with Firebase
  (`signInWithPassword`), then `accounts:update` sets the new password and
  returns fresh tokens, which replace the ones in the session record.
- Delete account: password confirmed with Firebase, then
  `accounts:delete` removes the Firebase account and the server deletes
  every Firestore document the user owns plus all their sessions.

## Tests

`tests/firebase.test.mjs` covers the pure parts without live credentials:
Firestore value encode/decode round-trips (including a full workload
record), ID-token expiry parsing, error mapping inputs, and
`firebaseEnabled()` being false without env vars. The live path (signup →
login → schedule against carbonshift-edc4b) is covered by the live test
against the deployment — it must report `backend: "firestore"` from
`/api/health`.

## Known limits (stated plainly)

1. **Rules must be deployed separately.** The app cannot deploy its own
   rules with a web API key; that is a console/CLI step (see above).
2. **Refresh tokens live in the session store.** The server holds each
   user's refresh token in the private Blob store so it can refresh ID
   tokens. The tokens are scoped to the user's own data by the rules, and
   are deleted with the session/account — but a Blob-store breach would
   expose them. A service-account backend (Admin SDK) would avoid storing
   user refresh tokens; it needs a service-account key, which this project
   does not use.
3. **One document per collection per user.** The same 1 MB Firestore
   document limit applies as with the Blob JSON documents; audit is capped
   at 1000 entries. High-throughput multi-tenant use still wants DynamoDB
   (see `aws/`).
4. **Spark plan (free).** Firestore free-tier quotas apply (50k reads/day,
   20k writes/day). A busy product outgrows Spark and needs the Blaze
   pay-as-you-go plan — an Ace decision, not an automatic upgrade.
5. **ID tokens are 1 hour.** The server refreshes them silently from the
   stored refresh token; a revoked refresh token (password change elsewhere,
   account disabled) ends the session with a 401 and the user logs in again.
