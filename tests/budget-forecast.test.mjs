// Budget forecasting tests (M7): projection math, Harness-style
// 50/75/90/100% threshold levels, per-team usage split, forecast breach.
import test from "node:test";
import assert from "node:assert/strict";
import {
  forecastMonthEnd,
  budgetLevels,
  teamUsage,
  perTeamBudgets,
  forecastBreach,
} from "../src/budget-forecast.mjs";

test("forecastMonthEnd: linear projection from the month-to-date daily rate", () => {
  const f = forecastMonthEnd(150, 15, 30);
  assert.equal(f.method, "linear projection from month-to-date daily rate");
  assert.equal(f.dailyRate, 10);
  assert.equal(f.projected, 300);
  assert.equal(f.dayOfMonth, 15);
  assert.equal(f.daysInMonth, 30);
});

test("forecastMonthEnd: day 1 projects the full month at today's rate", () => {
  const f = forecastMonthEnd(5, 1, 31);
  assert.equal(f.dailyRate, 5);
  assert.equal(f.projected, 155);
});

test("forecastMonthEnd: zero usage projects zero", () => {
  assert.equal(forecastMonthEnd(0, 10, 30).projected, 0);
});

test("budgetLevels: 50/75/90/100% thresholds at the exact boundaries", () => {
  const cases = [
    [0, 0], [49, 0], [49.99, 0], [50, 50], [51, 50], [74, 50], [74.99, 50],
    [75, 75], [76, 75], [89, 75], [89.99, 75], [90, 90], [91, 90],
    [99, 90], [99.99, 90], [100, 100], [150, 100],
  ];
  for (const [pct, level] of cases) {
    assert.equal(budgetLevels(pct), level, `pct ${pct} should give level ${level}`);
  }
});

function workload({ id, team, project, cost, co2G, status = "scheduled", daysAgo = 0 }) {
  const start = new Date();
  start.setUTCDate(start.getUTCDate() - daysAgo);
  return {
    id,
    userId: "u1",
    team,
    project,
    status,
    costScheduled: cost,
    co2ScheduledG: co2G,
    scheduledWindow: { startISO: start.toISOString() },
    createdAt: start.toISOString(),
  };
}

test("teamUsage: splits money and carbon by team, unteamed under Unassigned", () => {
  const workloads = [
    workload({ id: "w1", team: "Platform", cost: 10, co2G: 2000 }),
    workload({ id: "w2", team: "Platform", cost: 5, co2G: 1000 }),
    workload({ id: "w3", team: "Data", cost: 7.5, co2G: 500 }),
    workload({ id: "w4", cost: 2, co2G: 400 }), // no team, no project
    workload({ id: "w5", project: "ETL", cost: 3, co2G: 600 }), // project falls back to team
    workload({ id: "w6", team: " ", cost: 1, co2G: 100 }), // blank team -> Unassigned
    workload({ id: "w7", team: "Platform", cost: 99, co2G: 9999, status: "queued" }), // not counted
    workload({ id: "w8", team: "Platform", cost: 99, co2G: 9999, status: "completed", daysAgo: 40 }), // last month: not counted
    { ...workload({ id: "w9", team: "Other", cost: 50, co2G: 5000 }), userId: "u2" }, // other user: not counted
  ];
  const split = teamUsage(workloads, "u1");
  const byTeam = Object.fromEntries(split.map((t) => [t.team, t]));
  assert.equal(byTeam.Platform.moneyUsed, 15);
  assert.equal(byTeam.Platform.carbonKgUsed, 3);
  assert.equal(byTeam.Data.moneyUsed, 7.5);
  assert.equal(byTeam.Data.carbonKgUsed, 0.5);
  assert.equal(byTeam.ETL.moneyUsed, 3);
  assert.equal(byTeam.Unassigned.moneyUsed, 3);
  assert.equal(byTeam.Unassigned.carbonKgUsed, 0.5);
  assert.equal(split.some((t) => t.team === "Other"), false);
});

test("teamUsage: accepts a map as well as an array", () => {
  const map = { w1: workload({ id: "w1", team: "A", cost: 4, co2G: 1000 }) };
  assert.deepEqual(teamUsage(map, "u1"), [{ team: "A", moneyUsed: 4, carbonKgUsed: 1 }]);
});

test("perTeamBudgets: reads the teams map from the budget doc", () => {
  const doc = {
    moneyBudgetUsd: 100, carbonBudgetKg: 50,
    teams: {
      Platform: { moneyBudgetUsd: 60, carbonBudgetKg: 30 },
      Data: { moneyBudgetUsd: 40, carbonBudgetKg: 20 },
    },
  };
  assert.deepEqual(perTeamBudgets(doc), [
    { team: "Data", moneyBudgetUsd: 40, carbonBudgetKg: 20 },
    { team: "Platform", moneyBudgetUsd: 60, carbonBudgetKg: 30 },
  ]);
  assert.deepEqual(perTeamBudgets({ moneyBudgetUsd: 10, carbonBudgetKg: 5 }), []);
  assert.deepEqual(perTeamBudgets(null), []);
});

test("forecastBreach: breach on money with over-by amount and message", () => {
  // $90 used by day 15 of 30 -> $180 projected vs $100 budget.
  const b = forecastBreach({ moneyUsed: 90, carbonKgUsed: 10 }, { moneyBudgetUsd: 100, carbonBudgetKg: 50 }, 15, 30);
  assert.equal(b.breached, true);
  assert.equal(b.projectedMoney, 180);
  assert.equal(b.overByMoney, 80);
  assert.equal(b.overByCarbon, 0);
  assert.equal(b.projectedCarbon, 20);
  assert.match(b.message, /Forecast breach/);
  assert.match(b.message, /\$180\.00/);
  assert.match(b.message, /\$80\.00 over/);
});

test("forecastBreach: breach on carbon only", () => {
  const b = forecastBreach({ moneyUsed: 10, carbonKgUsed: 40 }, { moneyBudgetUsd: 100, carbonBudgetKg: 50 }, 15, 30);
  assert.equal(b.breached, true);
  assert.equal(b.projectedCarbon, 80);
  assert.equal(b.overByCarbon, 30);
  assert.equal(b.overByMoney, 0);
  assert.match(b.message, /30\.00 kg over/);
});

test("forecastBreach: on track when the projection stays under budget", () => {
  const b = forecastBreach({ moneyUsed: 20, carbonKgUsed: 10 }, { moneyBudgetUsd: 100, carbonBudgetKg: 50 }, 15, 30);
  assert.equal(b.breached, false);
  assert.equal(b.projectedMoney, 40);
  assert.equal(b.overByMoney, 0);
  assert.match(b.message, /On track/);
});

test("forecastBreach: a zero budget means no cap and can never breach", () => {
  const b = forecastBreach({ moneyUsed: 500, carbonKgUsed: 500 }, { moneyBudgetUsd: 0, carbonBudgetKg: 0 }, 15, 30);
  assert.equal(b.breached, false);
  assert.match(b.message, /no budget caps/);
});
