// CarbonShift budget forecasting (M7).
//
// Pure functions only — no store access, no I/O, no invented data. Every
// figure traces to stored workloads / budget docs passed in by the caller.
// Modelled on the Harness / CloudZero pattern from the market research
// (~/workspace/research_notes/carbonshift-market-research-20261229-0908/report.md
// §2 "Budgets & alerts", §6 M7): budgets per team with 50/75/90/100%
// thresholds, plus a forecast ("will exceed by month-end") alert.
//
// Method: linear projection from the month-to-date daily rate. That is the
// only forecasting method used here; the method name is carried in every
// forecast output so the UI never presents the projection as anything else.

const THRESHOLDS = [50, 75, 90, 100];
const FORECAST_METHOD = "linear projection from month-to-date daily rate";

function round2(n) {
  return Math.round(n * 100) / 100;
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
}

// Project a month-to-date usage figure to month-end.
// usageSoFar: money (USD) or carbon (kg) used so far this month.
// dayOfMonth: 1-based day of the month the usage is measured on.
// daysInMonth: total days in the month.
// Returns { method, usageSoFar, dayOfMonth, daysInMonth, dailyRate, projected }.
export function forecastMonthEnd(usageSoFar, dayOfMonth, daysInMonth) {
  const used = num(usageSoFar);
  const day = Math.max(1, Math.floor(num(dayOfMonth)) || 1);
  const days = Math.max(day, Math.floor(num(daysInMonth)) || day);
  const dailyRate = round2(used / day);
  // Project from the unrounded daily rate; round only the final figure,
  // so e.g. $20 by day 15 of 30 projects to exactly $40, not $39.90.
  const projected = round2((used / day) * days);
  return {
    method: FORECAST_METHOD,
    usageSoFar: round2(used),
    dayOfMonth: day,
    daysInMonth: days,
    dailyRate,
    projected,
  };
}

// Highest budget threshold crossed by a usage percentage, among
// [50, 75, 90, 100] (Harness pattern). Returns 0 below 50%.
// Boundary values cross: 50 -> 50, 74.9 -> 50, 75 -> 75, 100 -> 100.
export function budgetLevels(pct) {
  const p = num(pct);
  if (!Number.isFinite(p)) return 0;
  let level = 0;
  for (const t of THRESHOLDS) {
    if (p >= t) level = t;
  }
  return level;
}

function teamOf(workload) {
  const t = (workload.team || workload.project || "").trim();
  return t || "Unassigned";
}

function workloadDate(workload) {
  if (workload.scheduledWindow && workload.scheduledWindow.startISO) {
    return new Date(workload.scheduledWindow.startISO);
  }
  return workload.createdAt ? new Date(workload.createdAt) : null;
}

// Month-to-date usage split by team, using the same scope as the server's
// budgetUsage(): only scheduled/completed workloads whose scheduled window
// (or creation date) falls in the current UTC month. Totals therefore
// reconcile exactly with the account-level budget usage.
// workloads: array or {id: workload} map. Unteamed workloads go under
// "Unassigned". Returns [{team, moneyUsed, carbonKgUsed}] sorted by
// moneyUsed descending.
export function teamUsage(workloads, userId, now = new Date()) {
  const list = Array.isArray(workloads) ? workloads : Object.values(workloads || {});
  const monthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const byTeam = new Map();
  for (const w of list) {
    if (!w || w.userId !== userId) continue;
    if (!["scheduled", "completed"].includes(w.status)) continue;
    if (!w.costScheduled && !w.co2ScheduledG) continue;
    const when = workloadDate(w);
    if (!when || Number.isNaN(when.getTime()) || when < monthStart) continue;
    const team = teamOf(w);
    const entry = byTeam.get(team) || { team, moneyUsed: 0, carbonKgUsed: 0 };
    entry.moneyUsed += num(w.costScheduled);
    entry.carbonKgUsed += num(w.co2ScheduledG) / 1000;
    byTeam.set(team, entry);
  }
  return [...byTeam.values()]
    .map((e) => ({ team: e.team, moneyUsed: round2(e.moneyUsed), carbonKgUsed: round2(e.carbonKgUsed) }))
    .sort((a, b) => b.moneyUsed - a.moneyUsed || a.team.localeCompare(b.team));
}

// Per-team budgets from a budget doc.
// Budget doc shape: { moneyBudgetUsd, carbonBudgetKg,
//   teams: { teamName: { moneyBudgetUsd, carbonBudgetKg } } }.
// Returns [{team, moneyBudgetUsd, carbonBudgetKg}] (empty when no team
// budgets are configured). Teams absent here have no cap.
export function perTeamBudgets(budgetDoc) {
  const teams = (budgetDoc && budgetDoc.teams) || {};
  return Object.entries(teams)
    .filter(([, b]) => b && typeof b === "object")
    .map(([team, b]) => ({
      team,
      moneyBudgetUsd: round2(num(b.moneyBudgetUsd)),
      carbonBudgetKg: round2(num(b.carbonBudgetKg)),
    }))
    .sort((a, b) => a.team.localeCompare(b.team));
}

// Forecast breach check: project month-to-date usage to month-end and
// compare with the budget. usage: {moneyUsed, carbonKgUsed};
// budget: {moneyBudgetUsd, carbonBudgetKg}. A budget of 0 (or missing)
// means "no cap" for that dimension and can never breach.
// Returns { breached, projectedMoney, projectedCarbon, overByMoney,
//   overByCarbon, method, message }.
export function forecastBreach(usage, budget, dayOfMonth, daysInMonth) {
  const moneyBudget = num(budget && budget.moneyBudgetUsd);
  const carbonBudget = num(budget && budget.carbonBudgetKg);
  const money = forecastMonthEnd(usage ? usage.moneyUsed : 0, dayOfMonth, daysInMonth);
  const carbon = forecastMonthEnd(usage ? usage.carbonKgUsed : 0, dayOfMonth, daysInMonth);
  const overByMoney = moneyBudget > 0 ? round2(Math.max(0, money.projected - moneyBudget)) : 0;
  const overByCarbon = carbonBudget > 0 ? round2(Math.max(0, carbon.projected - carbonBudget)) : 0;
  const breached = overByMoney > 0 || overByCarbon > 0;

  let message;
  if (!breached) {
    const parts = [];
    if (moneyBudget > 0) parts.push(`money is projected to reach $${money.projected.toFixed(2)} of the $${moneyBudget.toFixed(2)} budget`);
    if (carbonBudget > 0) parts.push(`carbon is projected to reach ${carbon.projected.toFixed(2)} kg of the ${carbonBudget.toFixed(2)} kg budget`);
    message = parts.length
      ? `On track: at the current daily rate, ${parts.join(" and ")} by month-end.`
      : "On track: no budget caps are set, so no forecast breach is possible.";
  } else {
    const parts = [];
    if (overByMoney > 0) {
      parts.push(`money is projected to reach $${money.projected.toFixed(2)}, $${overByMoney.toFixed(2)} over the $${moneyBudget.toFixed(2)} budget`);
    }
    if (overByCarbon > 0) {
      parts.push(`carbon is projected to reach ${carbon.projected.toFixed(2)} kg, ${overByCarbon.toFixed(2)} kg over the ${carbonBudget.toFixed(2)} kg budget`);
    }
    message = `Forecast breach: at the current daily rate, ${parts.join(" and ")} by month-end.`;
  }

  return {
    breached,
    projectedMoney: money.projected,
    projectedCarbon: carbon.projected,
    overByMoney,
    overByCarbon,
    method: FORECAST_METHOD,
    message,
  };
}
