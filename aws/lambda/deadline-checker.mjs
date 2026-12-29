// CarbonShift — deadline-checker Lambda
// Node.js 20, zero dependencies.
// Purpose: the watchdog behind POST /deadlines (and the EventBridge schedule
// in template.yaml). It scans the queued workloads passed in the event —
// DynamoDB-style items as stored in the Workloads table — and sorts them
// into three buckets:
//
//   breached        — the deadline has already passed and the workload has
//                     not finished. Needs an alert (SNS) and a human decision.
//   needsReschedule — the deadline is still in the future, but the scheduled
//                     window has already passed (or the workload was never
//                     scheduled), so it must be re-run through the scheduler.
//   ok              — scheduled inside its window, or queued with a deadline
//                     still ahead of now + duration.
//
// Nothing here writes to DynamoDB or sends SNS messages; the caller (API
// Gateway route, or the EventBridge-triggered invocation in production)
// decides what to do with each bucket. Keeping the checker read-only makes
// it safe to run on a schedule every 15 minutes.
//
// Input event:
//   {
//     "nowISO": "2026-12-29T12:00:00Z",   // optional; defaults to now
//     "workloads": [                      // DynamoDB-style items (plain JSON)
//       {
//         "userId": "demo-user-001", "workloadId": "wl-001",
//         "name": "Nightly ETL Batch", "class": "deferrable",
//         "status": "scheduled",           // queued | scheduled | running | done
//         "durationHours": 4,
//         "deadlineISO": "2026-12-30T06:00:00Z",
//         "windowStartISO": "2026-12-30T02:00:00Z",   // when scheduled
//         "windowEndISO": "2026-12-30T06:00:00Z"
//       }
//     ]
//   }
//
// Success response:
//   { "checkedAt", "breached": [...], "needsReschedule": [...], "ok": [...],
//     "summary": { "checked", "breached", "needsReschedule", "ok" } }
// Each entry in a bucket carries { workloadId, name, status, reason } plus
// the deadline / window fields that were present on the item.
// Error response (bad input): { "statusCode": 400, "error": "<reason>" }

function badInput(message) {
  return { statusCode: 400, error: message };
}

function summarise(item, reason) {
  return {
    workloadId: item.workloadId ?? null,
    userId: item.userId ?? null,
    name: item.name ?? null,
    status: item.status ?? null,
    class: item.class ?? null,
    deadlineISO: item.deadlineISO ?? null,
    windowStartISO: item.windowStartISO ?? null,
    windowEndISO: item.windowEndISO ?? null,
    reason,
  };
}

export const handler = async (event = {}) => {
  const { workloads, nowISO } = event ?? {};

  if (!Array.isArray(workloads)) {
    return badInput('workloads must be an array of workload items.');
  }

  const now = nowISO ? new Date(nowISO) : new Date();
  if (Number.isNaN(now.getTime())) {
    return badInput('nowISO must be a valid ISO 8601 date-time.');
  }

  const breached = [];
  const needsReschedule = [];
  const ok = [];

  for (const item of workloads) {
    if (!item || typeof item !== 'object' || !item.workloadId) {
      breached.push(
        summarise(item ?? {}, 'item is missing a workloadId; cannot be tracked.'),
      );
      continue;
    }

    const deadline = new Date(item.deadlineISO);
    const windowStart = item.windowStartISO
      ? new Date(item.windowStartISO)
      : null;
    const windowEnd = item.windowEndISO ? new Date(item.windowEndISO) : null;
    const status = item.status ?? 'queued';

    // Finished work is never a problem, whatever its timestamps say.
    if (status === 'done' || status === 'completed') {
      ok.push(summarise(item, 'completed.'));
      continue;
    }

    // A running workload past its window end is still executing; flag it
    // only once its deadline has passed.
    if (status === 'running') {
      if (!Number.isNaN(deadline.getTime()) && deadline <= now) {
        breached.push(
          summarise(item, 'still running after its deadline passed.'),
        );
      } else {
        ok.push(summarise(item, 'running within its deadline.'));
      }
      continue;
    }

    if (Number.isNaN(deadline.getTime())) {
      breached.push(
        summarise(item, 'deadlineISO is missing or invalid; cannot be tracked.'),
      );
      continue;
    }

    // 1. Deadline already passed and the work is not done -> breached.
    if (deadline <= now) {
      breached.push(
        summarise(
          item,
          `deadline ${deadline.toISOString()} has passed without completion.`,
        ),
      );
      continue;
    }

    // 2. Deadline still ahead, but the scheduled window is gone -> re-plan.
    //    (Also covers "queued" items that were never scheduled: their
    //    window is missing while the deadline approaches within one
    //    duration — the scheduler must be given a chance to place them.)
    const windowGone =
      windowEnd && !Number.isNaN(windowEnd.getTime()) && windowEnd <= now;
    const windowStartedAndMissed =
      windowStart &&
      !Number.isNaN(windowStart.getTime()) &&
      windowStart <= now &&
      status === 'queued';
    if (windowGone || windowStartedAndMissed) {
      needsReschedule.push(
        summarise(
          item,
          windowGone
            ? `scheduled window ended ${windowEnd.toISOString()} before the workload ran.`
            : `scheduled window started ${windowStart.toISOString()} but the workload never started.`,
        ),
      );
      continue;
    }

    // 3. Queued with no window at all and not enough time left to run it
    //    before the deadline -> needs scheduling now, before it breaches.
    const durationMs = (Number(item.durationHours) || 0) * 60 * 60 * 1000;
    if (!windowStart && deadline.getTime() - now.getTime() <= durationMs) {
      needsReschedule.push(
        summarise(
          item,
          'never scheduled and the remaining time to the deadline is less than its duration.',
        ),
      );
      continue;
    }

    ok.push(
      summarise(
        item,
        windowStart
          ? 'scheduled inside its window with the deadline still ahead.'
          : 'queued with enough time left before its deadline.',
      ),
    );
  }

  return {
    checkedAt: now.toISOString(),
    breached,
    needsReschedule,
    ok,
    summary: {
      checked: workloads.length,
      breached: breached.length,
      needsReschedule: needsReschedule.length,
      ok: ok.length,
    },
  };
};
