// CarbonShift anomaly detection (M8).
//
// Pure, deterministic detection functions over plain data — no store access,
// no ML, no invented data. Every figure traces to the daily cost series,
// dimension costs and window checks passed in by the caller (which the API
// handler builds from stored workloads / billing lines only).
// Modelled on the CloudZero pattern from the market research
// (~/workspace/research_notes/carbonshift-market-research-20261229-0908/report.md
// §2 "Anomaly detection", §6 M8): trailing-30-day adaptive thresholds,
// scoped by dimension, with a root-cause dimension on every finding.
//
// Rules:
//   (1) Daily cost above baseline mean + 2 standard deviations — needs
//       >= 7 days of history; with fewer days the rule is skipped and
//       reported as such in the returned rule report.
//   (2) Short series (< 7 days): daily cost above 1.5x the trailing median.
//   (3) A job whose scheduled-window intensity exceeds the 75th percentile
//       of that day's forecast curve ("high-carbon-window").
//   (4) Any dimension (service / team) whose latest-day cost is > 2x its
//       trailing median. A dimension entry may carry its own trailing
//       `median`; when it does not, the median is taken across the
//       latest-day costs of the other dimensions in the same group.

export function percentile(values, p) {
  const nums = (values || []).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (nums.length === 0) return null;
  if (nums.length === 1) return nums[0];
  const rank = (p / 100) * (nums.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return nums[lo];
  return nums[lo] + (nums[hi] - nums[lo]) * (rank - lo);
}

function round2(n) {
  return Math.round(n * 100) / 100;
}

function mean(values) {
  return values.reduce((s, v) => s + v, 0) / values.length;
}

function stddev(values, avg) {
  const variance = values.reduce((s, v) => s + (v - avg) ** 2, 0) / values.length;
  return Math.sqrt(variance);
}

function slug(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "unknown";
}

function money(n) {
  return `$${round2(n).toFixed(2)}`;
}

// detectAnomalies({ dailyCost, dailyCarbonByJob, dimensions, now })
//   dailyCost: [{ date, cost }] for the trailing 30 days (date "YYYY-MM-DD").
//   dailyCarbonByJob: [{ workloadId, workloadName, windowIntensity, dayP75 }]
//     — windowIntensity and dayP75 in gCO2/kWh.
//   dimensions: { byService: [{ key, cost, median? }],
//                 byTeam: [{ key, cost, median? }] }
//     — cost is the latest-day cost for that dimension; median, when given,
//       is that dimension's trailing median.
//   now: Date (optional, for deterministic detectedAt in tests).
// Returns { anomalies, rules } where anomalies is an array of
//   { id, type, dimension, date, detectedAt, severity, expected, actual,
//     rootCause, status: "open" }
// and rules reports each rule as { rule, applied, reason? } — rule (1) is
// reported as skipped when fewer than 7 days of history are available.
export function detectAnomalies(input = {}) {
  const { dailyCost = [], dailyCarbonByJob = [], dimensions = {}, now = new Date() } = input;
  const detectedAt = new Date(now).toISOString();
  const anomalies = [];
  const rules = [];

  const series = (dailyCost || [])
    .filter((d) => d && Number.isFinite(Number(d.cost)) && d.date)
    .map((d) => ({ date: String(d.date), cost: Number(d.cost) }))
    .sort((a, b) => a.date.localeCompare(b.date));
  const costs = series.map((d) => d.cost);

  // Rule 1: mean + 2 SD (needs >= 7 days).
  if (costs.length >= 7) {
    const avg = mean(costs);
    const sd = stddev(costs, avg);
    const threshold = avg + 2 * sd;
    rules.push({ rule: "mean-plus-2sd", applied: true, baseline: round2(avg), stddev: round2(sd), threshold: round2(threshold) });
    for (const day of series) {
      if (day.cost > threshold) {
        const critical = day.cost > avg + 3 * sd;
        anomalies.push({
          id: `an-cost-spike-${slug(day.date)}`,
          type: "cost-spike",
          dimension: "daily-cost",
          date: day.date,
          detectedAt,
          severity: critical ? "critical" : "warning",
          expected: round2(threshold),
          actual: round2(day.cost),
          rootCause: `Daily cost on ${day.date} (${money(day.cost)}) exceeded the trailing ${costs.length}-day baseline of ${money(threshold)} (mean + 2 standard deviations).`,
          status: "open",
        });
      }
    }
  } else {
    rules.push({
      rule: "mean-plus-2sd",
      applied: false,
      reason: `Skipped: only ${costs.length} day(s) of history available, at least 7 days are required.`,
    });
  }

  // Rule 2: short series — daily cost above 1.5x the trailing median.
  // Only runs when rule 1 could not (fewer than 7 days), so a day is never
  // flagged twice by the two baseline rules.
  if (costs.length > 0 && costs.length < 7) {
    const median = percentile(costs, 50);
    const threshold = median * 1.5;
    rules.push({ rule: "median-1.5x", applied: true, baseline: round2(median), threshold: round2(threshold) });
    for (const day of series) {
      if (day.cost > threshold) {
        anomalies.push({
          id: `an-cost-spike-${slug(day.date)}`,
          type: "cost-spike",
          dimension: "daily-cost",
          date: day.date,
          detectedAt,
          severity: day.cost > median * 3 ? "critical" : "warning",
          expected: round2(threshold),
          actual: round2(day.cost),
          rootCause: `Daily cost on ${day.date} (${money(day.cost)}) was more than 1.5x the trailing median of ${money(median)} (only ${costs.length} days of history, so the median rule was used instead of mean + 2 standard deviations).`,
          status: "open",
        });
      }
    }
  } else if (costs.length >= 7) {
    rules.push({ rule: "median-1.5x", applied: false, reason: "Not needed: 7 or more days of history, so the mean + 2 standard deviations rule was used instead." });
  } else {
    rules.push({ rule: "median-1.5x", applied: false, reason: "Skipped: no daily cost history available." });
  }

  // Rule 3: job scheduled in a high-carbon window (above the day's p75).
  const windowChecks = Array.isArray(dailyCarbonByJob) ? dailyCarbonByJob : [];
  rules.push({ rule: "high-carbon-window", applied: true, checked: windowChecks.length });
  for (const check of windowChecks) {
    if (!check || !Number.isFinite(Number(check.windowIntensity)) || !Number.isFinite(Number(check.dayP75))) continue;
    const intensity = Number(check.windowIntensity);
    const p75 = Number(check.dayP75);
    if (intensity > p75) {
      const name = check.workloadName || check.workloadId || "Unnamed workload";
      anomalies.push({
        id: `an-high-carbon-window-${slug(check.workloadId || name)}`,
        type: "high-carbon-window",
        dimension: String(check.workloadId || name),
        date: detectedAt.slice(0, 10),
        detectedAt,
        severity: intensity > p75 * 1.5 ? "critical" : "warning",
        expected: round2(p75),
        actual: round2(intensity),
        rootCause: `Workload "${name}" is scheduled in a window at ${round2(intensity)} gCO2/kWh, above the day's 75th percentile of ${round2(p75)} gCO2/kWh.`,
        status: "open",
        workloadId: check.workloadId || null,
        workloadName: name,
      });
    }
  }

  // Rule 4: a dimension whose latest-day cost is > 2x its trailing median.
  const groups = [
    ["byService", "service"],
    ["byTeam", "team"],
  ];
  for (const [groupKey, groupLabel] of groups) {
    const entries = Array.isArray(dimensions[groupKey]) ? dimensions[groupKey] : [];
    const valid = entries.filter((e) => e && e.key && Number.isFinite(Number(e.cost)));
    const groupMedian = percentile(valid.map((e) => Number(e.cost)), 50);
    rules.push({ rule: `dimension-spike-${groupKey}`, applied: true, checked: valid.length });
    for (const entry of valid) {
      const cost = Number(entry.cost);
      const median = Number.isFinite(Number(entry.median)) ? Number(entry.median) : groupMedian;
      if (median === null || median <= 0) continue;
      if (cost > 2 * median) {
        anomalies.push({
          id: `an-dimension-spike-${slug(groupKey)}-${slug(entry.key)}`,
          type: "dimension-spike",
          dimension: `${groupLabel}:${entry.key}`,
          date: detectedAt.slice(0, 10),
          detectedAt,
          severity: cost > 4 * median ? "critical" : "warning",
          expected: round2(2 * median),
          actual: round2(cost),
          rootCause: `Latest-day cost for ${groupLabel} "${entry.key}" (${money(cost)}) was more than 2x its trailing median of ${money(median)}.`,
          status: "open",
        });
      }
    }
  }

  return { anomalies, rules };
}
