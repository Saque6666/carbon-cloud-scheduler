# CarbonShift — Deployment Guide

## Vercel (live product)

### Prerequisites

- A Vercel account with a team (the product lives in the owner's team).
- The GitHub repo pushed (`https://github.com/Saque6666/carbon-cloud-scheduler`).
- No GitHub integration is required: deployments are made from the exact
  commit's files through the Vercel API. (The Vercel GitHub App is not
  installed on this team, so pushes do not auto-deploy; redeploy after each
  push.)

### Create the project

1. Create a Vercel project named `carbonshift` (framework: **Node**,
   `vercel.json` is `{}` — zero-config; the Node preset detects
   `src/server.mjs`, which default-exports the HTTP server).
2. Disable Vercel Authentication (SSO protection) on the project so the
   product is publicly reachable; it has its own signup/login.
3. Create a **private** Vercel Blob store named `carbonshift-data` and
   connect it to the project. This creates `BLOB_READ_WRITE_TOKEN` on the
   project (production, preview, development). Without it, storage is
   ephemeral and no account or workload survives a restart — the health
   endpoint reports the storage kind, so this is visible, not silent.

### Deploy

```bash
# 1. Push to GitHub first.
git push origin main

# 2. Deploy that exact commit's files to production via the Vercel API
#    (upload files, then create a production deployment referencing them).
# 3. Confirm the deployment state is READY and the production alias is set.
```

### Verify

```bash
BASE=https://carbonshift-saquen6666-8994.vercel.app
curl -s $BASE/api/health
# {"ok":true,"version":"1.0.0","storage":"blob","carbon":{"london":"live-uk"}}
for p in / /login /signup /dashboard /workloads /schedule /budgets /alerts /history /settings /privacy /terms /contact /style.css /app.js /manifest.json; do
  echo "$p $(curl -s -o /dev/null -w '%{http_code}' $BASE$p)"
done
```

`storage` must read `blob` (not `local`) and `carbon.london` must read
`live-uk` (or `unavailable` if the UK API is down — never a made-up value).
Then run the live test: sign up with a throwaway account, create a
deferrable workload, schedule it, confirm real savings, then delete the
throwaway account.

### Environment variables

| Variable | Where | Purpose |
|---|---|---|
| `BLOB_READ_WRITE_TOKEN` | Project (auto-created by the Blob store) | Private Blob storage (sessions live here in both modes) |
| `FIREBASE_API_KEY` | Project | Firebase Auth + Firestore (project carbonshift-edc4b) |
| `FIREBASE_PROJECT_ID` | Project | `carbonshift-edc4b` |
| `ELECTRICITYMAPS_API_KEY` | Project (optional) | Live carbon data for all eleven regions |
| `NODE_ENV` | Project | Set `production` for `Secure` cookies |

### Deploy the Firestore rules (required, once)

Firebase mode does not work until the rules in `firestore.rules` are
deployed — Firestore in production mode denies everything by default:

```bash
firebase deploy --only firestore:rules
# or paste firestore.rules into the Firebase console: Firestore Database -> Rules
```

Verify: `GET /api/health` must report `"backend": "firestore"` and
`"firebase": true`. If it reports `"backend": "vercel-blob"` or `"local"`,
the Firebase env vars are missing; if Firestore calls fail with
`PERMISSION_DENIED`, the rules are not deployed.

### Custom domain (optional)

Add the domain in the Vercel project settings and point DNS at Vercel.
The production alias then follows the domain; the `*.vercel.app` alias keeps
working.

## AWS (scale-out path)

The `aws/` folder deploys the same engine as Lambda functions with DynamoDB,
Cognito and Amplify Hosting, in **your own AWS account**. No AWS resources
are created by this repo and no credentials exist in it.

### What is in `aws/`

| Path | What it is |
|---|---|
| `lambda/scheduler.mjs` | The scheduling engine as a Lambda (`POST /schedule`). Takes regions + live prices + live intensities as input; returns the best window with before/after figures. |
| `lambda/green-score.mjs` | Cost / energy / CO₂ maths for one region + hour (`POST /score`). |
| `lambda/deadline-checker.mjs` | Flags breached deadlines and missed windows (`POST /deadlines`, also every 15 min). |
| `lambda/carbon-fetcher.mjs` | Live UK grid carbon intensity. On any failure it returns `source: "unavailable"` with no data — it never invents numbers. |
| `lambda/test-event.json` | A scheduler example with verified computed numbers. |
| `dynamodb/tables.json` | Table definitions for the 5 DynamoDB tables. |
| `dynamodb/seed.json` | The 6 real-world example workflows, marked `example: true`. |
| `cognito/user-pool.json` | Cognito User Pool + Client configuration. |
| `amplify.yml` | Amplify Hosting build spec for the frontend. |
| `template.yaml` | AWS SAM template deploying everything above in one stack. |
| `ARCHITECTURE.md` | AWS architecture and data flow. |
| `README.md` | Full AWS deployment steps. |

### Steps (summary — full steps in `aws/README.md`)

1. Install AWS CLI v2 and AWS SAM CLI; `aws configure` with your own keys.
   Never paste keys into any file in this repo.
2. `cd aws && sam build && sam deploy --guided` (stack name suggested
   `carbonshift`; region suggested `ap-south-1`). Provide `AlertEmail` and,
   optionally, `ElectricityMapsApiKey`.
3. Load the example workflows (`dynamodb/seed.json`) if wanted; set their
   deadlines to future dates first.
4. Create a Cognito user and sign in through the Amplify-hosted frontend.

### Known gaps in the AWS path (stated plainly)

- `dynamodb/tables.json` and `cognito/user-pool.json` are placeholders; the
  SAM template (`aws/template.yaml`) is authoritative for the tables and the
  user pool. Fill the JSON files from the template before treating them as
  the source of truth.
- The Lambdas mirror the v1.0.0 engine. Before an AWS production deploy,
  re-sync them with the live app's engine (live-only carbon, real AWS price
  table) — the app's `src/engine.mjs` is the reference implementation.
- The AWS path has no audit-log table yet; add one mirroring the app's
  `audit` collection before using it for regulated workloads.

## Refreshing the real price table

`src/prices.json` is extracted from the public AWS Price List bulk data.
To refresh it, re-run the extraction (fetch the EC2 offer index at
`https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json`,
then the per-region files, filtering to On-Demand, Linux, shared tenancy,
no pre-installed software) and update `fetchedAt`. The app shows the fetch
date on the home page, so a stale table is visible.
