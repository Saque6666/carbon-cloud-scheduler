// CarbonShift seed data: 5 realistic sample workloads created on a user's
// first sign-in. Clearly labelled "Sample" in the UI and deletable.
// Deadlines are relative to the seed time so they are always schedulable.

import { newId } from "./auth.mjs";

export function sampleWorkloads(now = new Date()) {
  const iso = (hours) => new Date(now.getTime() + hours * 3600_000).toISOString();
  const mk = (name, type, durationHours, deadlineHours, computeUnits, regionPreference) => ({
    id: newId("wl"),
    name,
    type,
    class: "deferrable",
    durationHours,
    deadline: iso(deadlineHours),
    computeUnits,
    regionPreference,
    status: "queued",
    sample: true,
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
  });
  return [
    mk("Nightly database backup", "backup", 3, 30, 1, "any"),
    mk("Weekly analytics report", "report", 2, 48, 1, "any"),
    mk("ML model training run", "ml-training", 6, 72, 2, "any"),
    mk("Log archive sync", "sync", 1, 20, 1, "eu-west-1"),
    mk("Monthly batch ETL job", "batch", 4, 60, 2, "any"),
  ];
}

export function defaultBudgets() {
  return { moneyBudgetUsd: 50, carbonBudgetKg: 25, updatedAt: new Date().toISOString() };
}
