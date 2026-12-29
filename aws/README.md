# CarbonShift — AWS Deployment Guide

> **No AWS resources were created by this build, and no credentials exist in
> this repo.** Everything under `aws/` is code and configuration only. You
> deploy it yourself, in your own AWS account, by following the steps below.
> Nothing here contains a secret, a key, an account ID or an ARN.

CarbonShift is the **Carbon and Cost-Aware Cloud Workload Scheduling System**
— a production carbon- and cost-aware cloud workload scheduling system. It scores every
candidate hour and region with a Green Score, then schedules deferrable
workloads where they cost least and emit least, while urgent workloads run
immediately in the cleanest available region.

## What is in this folder

| File | What it does |
| --- | --- |
| `lambda/green-score.mjs` | Cost / energy / CO2 maths for one region + hour (`POST /score`). |
| `lambda/scheduler.mjs` | The scheduling engine: Green Score ranking over all candidate windows (`POST /schedule`). |
| `lambda/deadline-checker.mjs` | Flags breached deadlines and missed windows (`POST /deadlines`, also every 15 min). |
| `lambda/carbon-fetcher.mjs` | Live UK grid carbon intensity; returns `source: "unavailable"` with no data when the API is down (`GET /carbon`). Never invents numbers. |
| `lambda/test-event.json` | A real scheduler example with verified computed numbers (see below). |
| `dynamodb/tables.json` | Definitions for the 5 DynamoDB tables. |
| `dynamodb/seed.json` | 6 real-world example workflows (nightly backup, ETL, ML training, report, log archival, sync), marked `example: true`. |
| `cognito/user-pool.json` | Cognito User Pool + Client configuration. |
| `amplify.yml` | Amplify Hosting build spec for the frontend. |
| `template.yaml` | AWS SAM template deploying everything above in one stack. |
| `ARCHITECTURE.md` | Architecture diagram, data flow, Green Score formula, region and price tables. |
| `carbonshift-readonly.yaml` | **Read-only onboarding template** — creates one IAM role (`CarbonShiftReadOnly`) CarbonShift assumes to read billing/carbon data. No write permissions. See "Read-only AWS onboarding" below. |

## Read-only AWS onboarding — connect your AWS account (5 minutes)

This is how CarbonShift reads your real AWS spend and carbon data. It is
modelled on CloudZero's 5-minute read-only CloudFormation onboarding and
CAST AI's read-only-first agent (market research report, §2
Security/compliance and §2 Onboarding): connect read-only first, prove
value on your own data, and only then — separately, explicitly, per job —
opt in to execution.

**The 5-minute connect flow:**

1. **In CarbonShift, open Settings → Connections.** CarbonShift shows your
   account's external ID (a random 32-hex-character secret, generated once
   per account) and the AWS account ID to trust. Copy both.
2. **Deploy the template in your AWS account** (payer/billing account
   first — member accounts link automatically once the payer is connected):
   ```bash
   aws cloudformation deploy \
     --template-file aws/carbonshift-readonly.yaml \
     --stack-name carbonshift-readonly \
     --capabilities CAPABILITY_NAMED_IAM \
     --parameter-overrides \
       CarbonShiftAccountId=<account ID from step 1> \
       ExternalId=<external ID from step 1> \
       CurBucketName=<your CUR bucket, or omit the parameter>
   ```
   The template creates exactly one IAM role and nothing else. Review it
   before deploying — it is intentionally short.
3. **Paste the `RoleArn` stack output into CarbonShift** (Settings →
   Connections). The connection is recorded as **pending-verification** —
   a pasted ARN alone is never reported as "connected".
4. **CarbonShift verifies the role** (assumes it and probes Cost Explorer)
   and detects your hourly CUR automatically. **Your first recommendation
   on real data appears within a day** — no manual CSV upload is the only
   path, and no data is invented while detection is pending.

**What the role can do — and what it cannot:**

- It can **read**: Cost Explorer (`ce:Get*`, `ce:Describe*`), CUR
  definitions (`cur:Get*`, `cur:Describe*`), billing views
  (`aws-portal:ViewBilling`), estimated carbon emissions
  (`sustainability:GetEstimatedCarbonEmissions`, for monthly
  reconciliation), instance types (`ec2:Describe*`, rightsizing context),
  and — only if you supply a CUR bucket name — `s3:GetObject` /
  `s3:ListBucket` on that one bucket.
- It **cannot write anything, anywhere**: no `Put*`, `Delete*`,
  `Start*`, `Stop*` or `Modify*` permission exists in the template, and
  CarbonShift cannot start, stop, modify or delete any resource in your
  account through this role.

**The external-ID mechanism:** the role's trust policy allows only the
CarbonShift account ID you supply, and only when the caller presents your
account's external ID (`sts:ExternalId`). Without that exact value the
role cannot be assumed — this stops the confused-deputy attack where
another AWS account re-uses your role. The external ID is generated once
per CarbonShift account and re-used if you re-connect, so you never have
to re-deploy the template. Treat it like a password: it is shown in the
app and passed as a CloudFormation parameter, never committed to the repo.

**Execution is a separate, explicit opt-in — never implied by
connecting.** Connecting the read-only role authorises recommendations
only. Scheduling (executing) a job requires a separate, explicit,
per-job approval in the app, and can be revoked at any time by deleting
the CloudFormation stack (`aws cloudformation delete-stack
--stack-name carbonshift-readonly`) or by removing the connection in
CarbonShift. There is no "autopilot" mode that turns itself on.

**Current limits (stated plainly):** verification of a saved RoleArn is
not yet implemented — a saved connection stays "pending-verification"
until the verification run (STS + Cost Explorer probe) is built, which
needs a real AWS account to test against. No AWS account exists for this
project yet, so nothing here has been deployed or verified live against
AWS. The template itself is reviewed and syntactically valid YAML with
exactly the read-only actions above.

## Prerequisites

1. **An AWS account** (yours — the free tier covers this project, see Costs).
2. **AWS CLI v2** — `aws --version`; install from
   https://aws.amazon.com/cli/ and run `aws configure` with your own access
   key. Never paste keys into any file in this repo.
3. **AWS SAM CLI** — `sam --version`; install from
   https://docs.aws.amazon.com/serverless-application-model/latest/developerguide/install-sam-cli.html
4. **Node.js 20+** — `node --version` (the Lambdas run on Node 20).
5. **Git** and the CarbonShift repo cloned locally (the Amplify step needs it).

## Step 1 — Verify the code locally (no AWS needed)

```bash
cd aws/lambda
node --check green-score.mjs scheduler.mjs deadline-checker.mjs carbon-fetcher.mjs

# Run the scheduler against the shipped test event:
node -e "
import('./scheduler.mjs').then(async ({ handler }) => {
  const fs = await import('node:fs');
  const event = JSON.parse(fs.readFileSync('./test-event.json', 'utf8'));
  console.log(JSON.stringify(await handler(event), null, 2));
});"
```

Expected result (verified 2026-12-29 — these are the real computed numbers):

```json
{
  "decision": "scheduled",
  "window": { "region": "us-east-1", "startISO": "2026-12-30T01:00:00.000Z", "endISO": "2026-12-30T05:00:00.000Z" },
  "greenScore": 80,
  "costNowUSD": 0.232,
  "costScheduledUSD": 0.184,
  "co2NowGrams": 304,
  "co2ScheduledGrams": 552,
  "moneySavedUSD": 0.048,
  "co2AvoidedGrams": -248,
  "candidatesConsidered": 75
}
```

What this means: the 4-hour "Nightly ETL Batch" (deadline 2026-12-30 06:00 UTC)
was ranked across **75 candidate windows** (15 hour-starts × 5 regions) and
placed in **N. Virginia (us-east-1), 01:00–05:00 UTC, Green Score 80**.
Running now in the cleanest region (London, 190 gCO₂/kWh) would cost
**$0.232** and emit **304 g CO₂**; the scheduled window costs **$0.184**
(**$0.048 saved**) but emits **552 g CO₂** (**248 g more**). That is not a
bug — it is the 50/50 Green Score doing what the abstract specifies: the
cheapest region (N. Virginia, $0.046/h) scores 1.0 on cost, and its carbon
score (0.60) is enough to beat London 02:00, which scores 1.0 on carbon but
0 on cost (Green Score 50). If carbon mattered more than cost, the weights
in `scheduler.mjs` would change and London 02:00 (192 g CO₂) would win.
Say this out loud in the walkthrough — it shows you understand the trade-off.

## Step 2 — Deploy the backend with SAM

From the `aws/` folder:

```bash
sam build
sam deploy --guided
```

`--guided` asks you, once, for: stack name (suggested `carbonshift`), AWS
region (suggested `ap-south-1` — Mumbai, closest to the example data),
whether to confirm changes (yes), and values for the two parameters:

- `AlertEmail` — your email for budget/deadline alerts (can be left empty).
- `ElectricityMapsApiKey` — leave empty to use the UK API only. The carbon-fetcher
  uses the free, keyless UK Carbon Intensity API without it.

Answer "yes" to saving the answers to `samconfig.toml` so later deploys are
just `sam build && sam deploy`. On success SAM prints the stack outputs —
note **ApiEndpoint**, **UserPoolId**, **UserPoolClientId** and **TopicArn**.

### Verify Step 2

```bash
# 1. The API answers (replace <API> with the ApiEndpoint output):
curl -s "<API>/carbon"
# Expect: {"source":"live-uk", ...} with real England intensity, or
# {"source":"unavailable", "reason": ...} if the live API is unreachable.

curl -s -X POST "<API>/score" -H 'Content-Type: application/json' \
  -d '{"region":"eu-west-2","hourISO":"2026-12-30T02:00:00Z","durationHours":4,"pricePerHour":0.058,"intensityGPerKwh":120}'
# Expect: {"energyKwh":1.6,"costUSD":0.232,"co2Grams":192,...}

# 2. CloudWatch logs for each function:
sam logs -n SchedulerFunction --stack-name carbonshift --tail
```

## Step 3 — Load the example workflows (optional)

```bash
# One item at a time (seed.json is a list; use --item with each object):
aws dynamodb put-item --table-name CarbonShift-Workloads \
  --item '{"userId":{"S":"example-user-001"},"workloadId":{"S":"wl-001"}, ... }'
```

Simpler: open `dynamodb/seed.json`, copy one item, and paste it into the
DynamoDB console (Create item → JSON view). All six rows are marked
`example: true` and belong to the example user `example-user-001`. Never load
`seed.json` into a production table.

### Verify Step 3

In the DynamoDB console, table `CarbonShift-Workloads` should show 6 items;
query the `byDeadline` GSI for `example-user-001` to see them in deadline order.

## Step 4 — Create the Cognito user pool (already in the SAM stack)

`sam deploy` already created the pool (`CarbonShiftUsers`) and client
(`CarbonShiftWebClient`, no secret, SRP + refresh-token auth). You only need
to create a user to sign in with:

```bash
# Replace <POOL_ID> with the UserPoolId stack output:
aws cognito-idp sign-up --client-id <USER_POOL_CLIENT_ID> \
  --username you@example.com --password 'YourPass123' \
  --user-attributes Name=name,Value="Your Name" Name=email,Value=you@example.com
# Confirm the code emailed to you:
aws cognito-idp confirm-sign-up --client-id <USER_POOL_CLIENT_ID> \
  --username you@example.com --confirmation-code 123456
```

Or create the user in the Cognito console (User pool → Create user, email
verified). Put `UserPoolId` and `UserPoolClientId` in the frontend config —
the app signs users in with SRP, so no secret is ever needed in the browser.

### Verify Step 4

Sign in through the app (or the Cognito console's "Hosted UI" test) and
confirm a token is issued; a wrong password must fail with
`NotAuthorizedException`, not a silent pass.

## Step 5 — Wire Amplify Hosting to the GitHub repo

1. AWS Console → Amplify → New app → Host web app → GitHub → authorise and
   pick the CarbonShift repo and branch.
2. Amplify detects `amplify.yml` at `aws/amplify.yml` — set the **App root**
   / build spec path to `aws/amplify.yml` if it is not picked up
   automatically (Amplify looks at the repo root by default).
3. Environment variables → add `API_BASE_URL` = the **ApiEndpoint** output
   from Step 2, and `COGNITO_USER_POOL_ID` / `COGNITO_USER_POOL_CLIENT_ID`
   from Step 4.
4. Save and deploy. Amplify builds the static frontend and serves it.

### Verify Step 5

Open the Amplify URL, sign in with the Step 4 user, submit the "Nightly ETL
Batch" workload and confirm the dashboard shows the same decision as the
local test (N. Virginia, 01:00–05:00 UTC, Green Score 80).

## Step 6 — Set the Electricity Maps key (optional)

Only if you want worldwide live intensity instead of the UK-only free API:

1. Create a free account at https://api.electricitymap.org and copy the key.
2. Update the stack parameter (never put the key in any file):
   ```bash
   sam deploy --parameter-overrides ElectricityMapsApiKey='<PASTE_KEY_HERE>'
   ```
3. `GET /carbon` should still return live data; if the key is wrong the
   function returns `source: "unavailable"` with a reason — it never fakes a
   live reading.

## Step 7 — Subscribe an email to the SNS topic

If you left `AlertEmail` empty in Step 2:

1. SNS console → Topics → `BudgetAlerts` → Create subscription →
   Protocol `Email`, Endpoint your email → Create.
2. **Confirm the subscription** by clicking the link in the email AWS sends
   ("Pending confirmation" means no alerts will arrive until you do).

### Verify Step 7

SNS console → Subscriptions → status must read `Confirmed`. Trigger a test
alert from the app (set a tiny monthly budget, schedule a workload past it)
and check the email arrives and a row appears in `CarbonShift-Alerts`.

## How the Vercel deployment relates to the AWS deployment

- **Vercel runs the live app now.** The CarbonShift frontend + Node server
  is deployed on Vercel so it can be shown immediately, with the Green
  Score computed by the same engine code that lives in `lambda/`.
- **AWS is the production-grade backend the abstract describes.** SAM
  deploys the durable pieces Vercel does not provide: DynamoDB tables,
  Cognito auth, SNS alerts, API Gateway, and Lambda functions that scale
  to zero and are billed per request.
- Both point at the same logic: the frontend calls the API Gateway
  `ApiEndpoint` when it is configured, and falls back to its built-in
  engine otherwise. Deploy AWS when you want persistence, real auth and
  alerts; the Vercel deployment keeps working either way.

## Estimated free-tier costs

All five tables are `PAY_PER_REQUEST` and all functions are small Node 20
Lambdas, so an evaluation workload stays inside the AWS free tier:

| Service | Free tier | Expected evaluation usage | Expected cost |
| --- | --- | --- | --- |
| Lambda | 1M requests + 400,000 GB-seconds / month | A few hundred invocations | $0 |
| DynamoDB (on-demand) | 25 GB storage, 25 read + 25 write capacity units | A few hundred items | $0 |
| API Gateway (HTTP API) | 1M calls / month (first 12 months) | A few thousand calls | $0 |
| Cognito | 50,000 monthly active users | 1–10 users | $0 |
| SNS | 1M publishes / month | A handful of alerts | $0 |
| Amplify Hosting | 1,000 build minutes + 15 GB served / month | A few builds | $0 |
| EventBridge | 14M events / month (scheduler rule) | ~2,900 invocations / month | $0 |

Beyond the free tier, one scheduled workload costs fractions of a cent
(1 Lambda invoke + ~4 DynamoDB writes + 1 API call). Set a billing alarm
in the AWS console (Billing → Budgets, $5) before the evaluation so there are no
surprises.

## Troubleshooting

- `sam deploy` fails on IAM: your IAM user needs `AdministratorAccess` (or
  equivalent) for the first deploy; SAM creates roles, tables and policies.
- `/carbon` returns `source: "unavailable"`: the live UK API is unreachable
  from Lambda (or timed out after 8s). Scheduling pauses until live data is back
  data and says so — check the `reason` field, then retry.
- Scheduler returns `400 deadline is too soon`: the workload cannot finish
  before its deadline — raise the deadline or shorten the duration.
- SNS emails never arrive: the subscription is still `Pending confirmation`
  — click the confirmation link (Step 7).
- Amplify build fails: check the App root / build spec path points at
  `aws/amplify.yml`, and that `API_BASE_URL` is set.

## Clean-up

```bash
sam delete --stack-name carbonshift
# Then, in the Amplify console, delete the app (its builds are separate).
```

---

*SAQUE*
