// CarbonShift budgets + anomalies API handlers (M7, M8).
//
// Exported async handler functions for the coordinator to wire into routes
// in src/server.mjs. They use readCollection / writeCollection from
// src/store.mjs and never import server.mjs. All figures trace to stored
// workloads / budget docs / billing-derived series passed in — nothing here
// invents usage or anomalies.
//
// Endpoint contract (for the coordinator; routes live in server.mjs):
//   GET  /api/budgets/forecast        -> budgetsWithForecast(userId)
//   POST /api/anomalies/detect        -> detectAndStore(userId, { dailyCost, dimensions, windowChecks })
//   GET  /api/anomalies               -> listAnomalies(userId)
//   POST /api/anomalies/:id/acknowledge -> anomalyAction(userId, id, "acknowledge")
//   POST /api/anomalies/:id/resolve      -> anomalyAction(userId, id, "resolve")
//
// detectAndStore inputs must be built by the caller from stored data only:
//   dailyCost: [{ date, cost }] trailing 30 days, from billing lines (or
//     scheduled-workload costs) for this user.
//   dimensions: { byService: [{ key, cost, median? }],
//                 byTeam: [{ key, cost, median? }] } — latest-day cost per
//     dimension with its trailing median where known.
//   windowChecks: [{ workloadId, workloadName, windowIntensity, dayP75 }]
//     from scheduled workloads + the day's forecast curve.
// No series is synthesised here; an empty input yields no anomalies.

import { readCollection, writeCollection } from "./store.mjs";
import { defaultBudgets } from "./seed.mjs";
import { newId } from "./auth.mjs";
import {
  forecastMonthEnd,
  budgetLevels,
  teamUsage,
  perTeamBudgets,
  forecastBreach,
} from "./budget-forecast.mjs";
import { detectAnomalies } from "./anomalies.mjs";

function round2(n) {
  return Math.round(n * 100) / 100;
}

function err(status, message) {
  return Object.assign(new Error(message), { status });
}

// Month-to-date usage, same scope as server.mjs budgetUsage(): only
// scheduled/completed workloads whose scheduled window (or creation date)
// falls in the current UTC month. Re-implemented here because server.mjs
// must not be imported.
function monthUsage(workloads, userId, now) {
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  let moneyUsed = 0;
  let carbonKgUsed = 0;
  for (const w of Object.values(workloads || {})) {
    if (!w || w.userId !== userId) continue;
    if (!["scheduled", "completed"].includes(w.status)) continue;
    if (!w.costScheduled && !w.co2ScheduledG) continue;
    const when = w.scheduledWindow ? new Date(w.scheduledWindow.startISO) : new Date(w.createdAt);
    if (Number.isNaN(when.getTime()) || when < monthStart) continue;
    moneyUsed += w.costScheduled || 0;
    carbonKgUsed += (w.co2ScheduledG || 0) / 1000;
  }
  return { moneyUsed: round2(moneyUsed), carbonKgUsed: round2(carbonKgUsed) };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

// Current budgets + usage + per-team usage + forecast projection +
// threshold levels + forecast breach warnings.
// Returns:
// {
//   userId, asOf, dayOfMonth, daysInMonth,
//   budgets: { moneyBudgetUsd, carbonBudgetKg },
//   usage: { moneyUsed, carbonKgUsed },
//   moneyPct, carbonPct, moneyLevel, carbonLevel,   // levels in {0,50,75,90,100}
//   forecast: { method, projectedMoney, projectedCarbon,
//               dailyRateMoney, dailyRateCarbon },
//   breach: { breached, projectedMoney, projectedCarbon,
//             overByMoney, overByCarbon, method, message },
//   teams: [{ team, moneyBudgetUsd|null, carbonBudgetKg|null,
//             moneyUsed, carbonKgUsed, moneyPct, carbonPct,
//             moneyLevel, carbonLevel,
//             forecast: { breached, projectedMoney, projectedCarbon,
//                         overByMoney, overByCarbon, method, message } }]
// }
// teams covers every team with usage and every team with a configured
// budget (budgeted-but-unused teams appear with zero usage). A team with
// no configured budget has null budget fields and no forecast breach.
export async function budgetsWithForecast(userId, now = new Date()) {
  const [budgets, workloads] = await Promise.all([
    readCollection("budgets"),
    readCollection("workloads"),
  ]);
  const budget = budgets[userId] || defaultBudgets();
  const usage = monthUsage(workloads, userId, now);
  const dayOfMonth = now.getUTCDate();
  const days = daysInMonth(now.getUTCFullYear(), now.getUTCMonth());

  const moneyPct = budget.moneyBudgetUsd > 0 ? round2((usage.moneyUsed / budget.moneyBudgetUsd) * 100) : 0;
  const carbonPct = budget.carbonBudgetKg > 0 ? round2((usage.carbonKgUsed / budget.carbonBudgetKg) * 100) : 0;
  const moneyForecast = forecastMonthEnd(usage.moneyUsed, dayOfMonth, days);
  const carbonForecast = forecastMonthEnd(usage.carbonKgUsed, dayOfMonth, days);
  const breach = forecastBreach(usage, budget, dayOfMonth, days);

  const usageByTeam = teamUsage(workloads, userId, now);
  const teamBudgets = perTeamBudgets(budget);
  const budgetByTeam = new Map(teamBudgets.map((t) => [t.team, t]));
  const usageMap = new Map(usageByTeam.map((t) => [t.team, t]));
  const teamNames = [...new Set([...usageMap.keys(), ...budgetByTeam.keys()])].sort();

  const teams = teamNames.map((team) => {
    const tb = budgetByTeam.get(team);
    const tu = usageMap.get(team) || { moneyUsed: 0, carbonKgUsed: 0 };
    const tMoneyPct = tb && tb.moneyBudgetUsd > 0 ? round2((tu.moneyUsed / tb.moneyBudgetUsd) * 100) : 0;
    const tCarbonPct = tb && tb.carbonBudgetKg > 0 ? round2((tu.carbonKgUsed / tb.carbonBudgetKg) * 100) : 0;
    return {
      team,
      moneyBudgetUsd: tb ? tb.moneyBudgetUsd : null,
      carbonBudgetKg: tb ? tb.carbonBudgetKg : null,
      moneyUsed: tu.moneyUsed,
      carbonKgUsed: tu.carbonKgUsed,
      moneyPct: tMoneyPct,
      carbonPct: tCarbonPct,
      moneyLevel: budgetLevels(tMoneyPct),
      carbonLevel: budgetLevels(tCarbonPct),
      forecast: tb
        ? forecastBreach(tu, tb, dayOfMonth, days)
        : { breached: false, projectedMoney: moneyForecast.projected, projectedCarbon: carbonForecast.projected, overByMoney: 0, overByCarbon: 0, method: moneyForecast.method, message: "No team budget is configured, so no forecast breach is possible." },
    };
  });

  return {
    userId,
    asOf: now.toISOString(),
    dayOfMonth,
    daysInMonth: days,
    budgets: { moneyBudgetUsd: budget.moneyBudgetUsd, carbonBudgetKg: budget.carbonBudgetKg },
    usage,
    moneyPct,
    carbonPct,
    moneyLevel: budgetLevels(moneyPct),
    carbonLevel: budgetLevels(carbonPct),
    forecast: {
      method: moneyForecast.method,
      projectedMoney: moneyForecast.projected,
      projectedCarbon: carbonForecast.projected,
      dailyRateMoney: moneyForecast.dailyRate,
      dailyRateCarbon: carbonForecast.dailyRate,
    },
    breach,
    teams,
  };
}

// Run anomaly detection over caller-supplied series and store new open
// anomalies. Dedupe: an anomaly with the same type + dimension + date as
// one already stored is not created again (regardless of status).
// Returns { created, anomalies, rules } where anomalies are the newly
// created records and rules is the detection rule report from
// detectAnomalies (including any skipped rule).
export async function detectAndStore(userId, input = {}) {
  const { anomalies, rules } = detectAnomalies({
    dailyCost: input.dailyCost || [],
    dailyCarbonByJob: input.windowChecks || input.dailyCarbonByJob || [],
    dimensions: input.dimensions || {},
    now: input.now,
  });
  const stored = await readCollection("anomalies");
  const mine = Object.values(stored).filter((a) => a && a.userId === userId);
  const seen = new Set(mine.map((a) => `${a.type}|${a.dimension}|${a.date || (a.detectedAt || "").slice(0, 10)}`));
  const created = [];
  for (const anomaly of anomalies) {
    const key = `${anomaly.type}|${anomaly.dimension}|${anomaly.date}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const record = { ...anomaly, id: anomaly.id || newId("an"), userId };
    stored[record.id] = record;
    created.push(record);
  }
  if (created.length > 0) await writeCollection("anomalies", stored);
  return { created: created.length, anomalies: created, rules };
}

// All anomalies for the user: open first, then newest first within each
// status group.
export async function listAnomalies(userId) {
  const stored = await readCollection("anomalies");
  const mine = Object.values(stored).filter((a) => a && a.userId === userId);
  const rank = (a) => (a.status === "open" ? 0 : a.status === "acknowledged" ? 1 : 2);
  return mine.sort(
    (a, b) => rank(a) - rank(b) || String(b.detectedAt || "").localeCompare(String(a.detectedAt || "")),
  );
}

// acknowledge | resolve an anomaly. acknowledge: open -> acknowledged.
// resolve: open | acknowledged -> resolved. Records a timestamp for the
// transition. Throws an Error with .status 404 (not found / not yours)
// or 400 (invalid action / invalid transition).
export async function anomalyAction(userId, id, action) {
  if (action !== "acknowledge" && action !== "resolve") {
    throw err(400, `Unknown anomaly action: ${action}. Use "acknowledge" or "resolve".`);
  }
  const stored = await readCollection("anomalies");
  const anomaly = stored[id];
  if (!anomaly || anomaly.userId !== userId) throw err(404, `Anomaly not found: ${id}`);
  const now = new Date().toISOString();
  if (action === "acknowledge") {
    if (anomaly.status !== "open") throw err(400, `Cannot acknowledge an anomaly with status "${anomaly.status}".`);
    anomaly.status = "acknowledged";
    anomaly.acknowledgedAt = now;
  } else {
    if (anomaly.status === "resolved") throw err(400, "Anomaly is already resolved.");
    anomaly.status = "resolved";
    anomaly.resolvedAt = now;
  }
  stored[id] = anomaly;
  await writeCollection("anomalies", stored);
  return anomaly;
}
