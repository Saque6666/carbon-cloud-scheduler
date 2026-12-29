// CarbonShift example workflows: six real-world production jobs a real team
// actually runs, with realistic parameters — real names, realistic durations,
// real instance types (vCPUs from the AWS instance family), a realistic
// region preference and a realistic deadline. These are EXAMPLE workflows:
// they are labelled "Example" in the UI, they are not the user's own jobs,
// and the user can delete them and add their own.
// Carbon intensity and prices are NOT seeded here — those always come from
// live data (UK Carbon Intensity API) and the real AWS Price List table.

import { newId } from "./auth.mjs";

// vCPUs per instance type (public AWS instance facts).
const VCPUS = { "t3.small": 2, "t3.medium": 2, "c5.large": 2, "m5.large": 2, "r5.large": 2, "g4dn.xlarge": 4 };

const SPECS = [
  {
    name: "Nightly database backup",
    type: "backup",
    durationHours: 3,
    deadlineHours: 30,
    computeUnits: 1,
    instanceType: "t3.medium",
    regionPreference: "any",
    notes: "Nightly pg_dump of the production Postgres cluster (~800 GB) plus WAL archiving to object storage. Must finish before the 08:00 analytics refresh.",
  },
  {
    name: "Daily ETL batch job",
    type: "batch",
    durationHours: 4,
    deadlineHours: 36,
    computeUnits: 2,
    instanceType: "c5.large",
    regionPreference: "any",
    notes: "Transforms yesterday's clickstream and orders into the analytics warehouse. Runs after the 02:00 data freeze; compute-heavy, so it uses compute-optimised instances.",
  },
  {
    name: "ML model training run",
    type: "ml-training",
    durationHours: 6,
    deadlineHours: 72,
    computeUnits: 1,
    instanceType: "g4dn.xlarge",
    regionPreference: "any",
    notes: "Fine-tunes the recommendation model on last week's interactions. GPU job on a g4dn instance, checkpointed every 30 minutes so it can pause and resume.",
  },
  {
    name: "Weekly analytics report",
    type: "report",
    durationHours: 2,
    deadlineHours: 48,
    computeUnits: 1,
    instanceType: "t3.medium",
    regionPreference: "any",
    notes: "Aggregates the week's revenue, signups and churn into the Monday leadership report. Deadline is Monday 09:00.",
  },
  {
    name: "Log processing and archival",
    type: "batch",
    durationHours: 2,
    deadlineHours: 24,
    computeUnits: 1,
    instanceType: "c5.large",
    regionPreference: "eu-west-1",
    notes: "Parses application logs from the Ireland region, compresses and archives them to cold storage. Pinned to eu-west-1 for data residency.",
  },
  {
    name: "Cross-region data synchronisation",
    type: "sync",
    durationHours: 1,
    deadlineHours: 20,
    computeUnits: 1,
    instanceType: "t3.small",
    regionPreference: "any",
    notes: "Replicates product-catalogue changes from the primary region to read replicas every night. Light job, small instance.",
  },
];

export function exampleWorkflows(now = new Date()) {
  const iso = (hours) => new Date(now.getTime() + hours * 3600_000).toISOString();
  return SPECS.map((s) => ({
    id: newId("wl"),
    name: s.name,
    type: s.type,
    class: "deferrable",
    durationHours: s.durationHours,
    deadline: iso(s.deadlineHours),
    computeUnits: s.computeUnits,
    instanceType: s.instanceType,
    vcpus: VCPUS[s.instanceType] * s.computeUnits,
    regionPreference: s.regionPreference,
    notes: s.notes,
    status: "queued",
    example: true,
    createdAt: now.toISOString(),
    scheduledWindow: null,
    greenScore: null,
    costScore: null,
    carbonScore: null,
    costNow: null,
    costScheduled: null,
    co2NowG: null,
    co2ScheduledG: null,
    moneySaved: null,
    co2AvoidedG: null,
  }));
}

export function defaultBudgets() {
  return { moneyBudgetUsd: 50, carbonBudgetKg: 25, updatedAt: new Date().toISOString() };
}
