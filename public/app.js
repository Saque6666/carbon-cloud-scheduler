// CarbonShift client JS — page wiring for all server-rendered pages.
// Plain fetch against the JSON APIs; no external libraries.
// Every fetch handles the API being unavailable: the page shows the honest
// error (never fake data), and every page works with zero workloads /
// zero billing data via empty states that say what to connect next.

const page = document.body.dataset.page || "";

function toast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 3500);
}

async function api(path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method,
      headers: { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("CarbonShift API is unavailable — check your connection and try again. No data was loaded.");
  }
  let data = {};
  try { data = await res.json(); } catch { /* non-JSON */ }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function fmtDate(iso) {
  if (!iso) return "—";
  const tz = userTimezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  return new Date(iso).toLocaleString(undefined, { timeZone: tz, dateStyle: "medium", timeStyle: "short" });
}

function fmtMoney(n) {
  return "$" + Number(n || 0).toFixed(2);
}

// Normalise a breakdown to an array of rows. The APIs return arrays, but
// an object map here used to throw "rows.map is not a function" and surface
// as raw error text in the UI — never let a shape drift do that again.
function toRows(rows) {
  if (Array.isArray(rows)) return rows;
  if (rows && typeof rows === "object") {
    return Object.entries(rows).map(([name, v]) =>
      v && typeof v === "object" ? { name, ...v } : { name, cost: v });
  }
  return [];
}

function regionLabel(id) {
  return {
    "ap-south-1": "ap-south-1 · Mumbai", "eu-west-1": "eu-west-1 · Ireland",
    "us-east-1": "us-east-1 · N. Virginia", "eu-west-2": "eu-west-2 · London",
    "ap-southeast-1": "ap-southeast-1 · Singapore", "us-west-1": "us-west-1 · N. California",
    "us-west-2": "us-west-2 · Oregon", "eu-central-1": "eu-central-1 · Frankfurt",
    "ap-northeast-1": "ap-northeast-1 · Tokyo", "ap-southeast-2": "ap-southeast-2 · Sydney",
    "eu-west-3": "eu-west-3 · Paris",
  }[id] || id;
}

function apiErrorHTML(e, what = "data") {
  return `<div class="empty-state"><p><strong>Could not load ${esc(what)}.</strong></p><p>${esc(e.message)}</p><p class="muted small">Nothing here is estimated — connect the source named on this page and reload.</p></div>`;
}

// --- Timezone helpers (mirrored from src/timezone.mjs — keep in sync) ------
// The engine works in UTC; deadlines are typed as wall time in the user's
// timezone and converted here, and every date is displayed in that zone.
// DST gap (spring forward): a wall time that never occurs resolves to the
// first valid time after the gap. Overlap (fall back): first occurrence.
let userTimezone = null;
async function loadUserTimezone() {
  if (userTimezone) return userTimezone;
  try {
    const { user } = await api("/api/auth/me");
    userTimezone = user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch {
    userTimezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  return userTimezone;
}
function tzOffsetMinutes(timeZone, date) {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts = dtf.formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  let hour = get("hour");
  if (hour === 24) hour = 0;
  const asUTC = Date.UTC(get("year"), get("month") - 1, get("day"), hour, get("minute"), get("second"));
  return Math.round((asUTC - date.getTime()) / 60000);
}
function wallPartsInZone(timeZone, date) {
  const dtf = new Intl.DateTimeFormat("en-US", { timeZone, hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });
  const parts = dtf.formatToParts(date);
  const get = (t) => Number(parts.find((p) => p.type === t).value);
  let hour = get("hour");
  if (hour === 24) hour = 0;
  return { y: get("year"), mo: get("month"), d: get("day"), h: hour, mi: get("minute"), s: get("second") };
}
function parseWallTimeInZone(wallTime, timeZone) {
  const m = String(wallTime).match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?/);
  if (!m) throw new Error(`Invalid date/time: ${wallTime}`);
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]), h = Number(m[4]), mi = Number(m[5]), sec = Number(m[6] || 0);
  const naive = Date.UTC(y, mo - 1, d, h, mi, sec);
  let guess = new Date(naive - tzOffsetMinutes(timeZone, new Date(naive)) * 60000);
  guess = new Date(naive - tzOffsetMinutes(timeZone, guess) * 60000);
  const back = wallPartsInZone(timeZone, guess);
  const backAsUTC = Date.UTC(back.y, back.mo - 1, back.d, back.h, back.mi, back.s);
  const shortfallMin = Math.round((naive - backAsUTC) / 60000);
  if (shortfallMin > 0 && shortfallMin <= 180) guess = new Date(guess.getTime() + shortfallMin * 60000);
  return guess;
}
function wallTimeInputValue(date, timeZone) {
  const p = wallPartsInZone(timeZone, date instanceof Date ? date : new Date(date));
  const pad = (n) => String(n).padStart(2, "0");
  return `${p.y}-${pad(p.mo)}-${pad(p.d)}T${pad(p.h)}:${pad(p.mi)}`;
}

// --- Shared bits ------------------------------------------------------------
function sourceNoteHTML(carbon) {
  if (!carbon) return "";
  const live = Object.entries(carbon.values || {}).filter(([, v]) => v.source !== "unavailable");
  const unavailable = Object.entries(carbon.values || {}).filter(([, v]) => v.source === "unavailable").map(([r]) => regionLabel(r));
  if (carbon.liveAvailable && live.length) {
    const liveTxt = live.map(([r, v]) => `${regionLabel(r)} — ${v.intensity} gCO₂/kWh (${v.source === "live-uk" ? "live UK grid" : v.source === "live-fr" ? "live RTE éCO2mix" : "live Electricity Maps"})`).join(" · ");
    const unTxt = unavailable.length ? ` Regions without live data are not scheduled: ${unavailable.join(", ")}.` : "";
    return `Live grid data: ${liveTxt}.${unTxt} Prices are real AWS on-demand prices.`;
  }
  return "Live grid data unavailable — scheduling is paused. CarbonShift never schedules on invented numbers. Prices are real AWS on-demand prices.";
}

// Data-freshness line, rendered from the API response. Billing freshness
// comes from GET /api/billing/summary; grid freshness from the dashboard
// carbon payload. Honest "not connected" states when there is no data.
function renderFreshness(el, { billing, carbon } = {}) {
  if (!el) return;
  let billingTxt = "Billing: not connected — connect AWS billing (CUR/FOCUS) in Settings to see spend.";
  if (billing && billing.freshness && billing.freshness.lastImportAt) {
    billingTxt = `Billing: ${billing.freshness.lastSource || "CUR"} upload ${fmtDate(billing.freshness.lastImportAt)}${billing.freshness.linesCount ? ` · ${billing.freshness.linesCount} lines` : ""}`;
  } else if (billing) {
    billingTxt = "Billing: connected, no import recorded yet.";
  }
  let gridTxt = "Grid: not connected";
  if (carbon) {
    if (carbon.liveAvailable) gridTxt = "Grid: live, refreshed every 5 min";
    else gridTxt = `Grid: live data unavailable${carbon.liveErrors && carbon.liveErrors.length ? ` — ${carbon.liveErrors.join("; ")}` : ""}`;
  }
  el.innerHTML = `${esc(billingTxt)} · ${esc(gridTxt)}`;
}

async function loadFreshness(el) {
  // Best effort: billing summary may 404 (not connected yet) — that is a
  // legitimate state, not an error to toast about.
  let billing = null;
  let carbon = null;
  try { billing = await api(`/api/billing/summary?period=${new Date().toISOString().slice(0, 7)}`); } catch { billing = null; }
  try { const d = await api("/api/dashboard"); carbon = d.carbon; } catch { carbon = null; }
  renderFreshness(el, { billing, carbon });
}

const GREEN_SCORE_NOTE = "Green Score = 50% cost improvement + 50% carbon improvement vs running now. Secondary composite — headlines are $ saved, kgCO2e saved and deadline compliance.";

function workloadCard(w, { showSchedule = true } = {}) {
  const win = w.scheduledWindow;
  const savings = (w.status === "scheduled" || w.status === "completed") && w.moneySaved !== null
    ? `<p><strong>Saved vs running now:</strong> ${fmtMoney(w.moneySaved)} · ${Number(w.co2AvoidedG).toFixed(1)} g CO₂ avoided</p>
       <p class="muted small">${GREEN_SCORE_NOTE} This job's Green Score ${w.greenScore} (cost ${w.costScore ?? "—"}/100 · carbon ${w.carbonScore ?? "—"}/100).</p>
       <p class="muted small">Before: ${fmtMoney(w.costNow)} · ${Number(w.co2NowG).toFixed(1)} g CO₂ &nbsp;→&nbsp; After: ${fmtMoney(w.costScheduled)} · ${Number(w.co2ScheduledG).toFixed(1)} g CO₂</p>`
    : "";
  return `<article class="workload-row">
    <h3>${esc(w.name)} ${w.example ? '<span class="tag-sample">Example</span>' : ""} <span class="status status-${w.status}">${w.status}</span></h3>
    <p class="workload-meta">${esc(w.type)} · ${esc(w.class)} · ${w.durationHours}h · ${w.computeUnits} × ${esc(w.instanceType || "t3.medium")}${w.vcpus ? ` (${w.vcpus} vCPU)` : ""} · ${w.regionPreference === "any" ? "any region" : regionLabel(w.regionPreference)} · deadline ${w.deadline ? fmtDate(w.deadline) : "none (urgent)"}</p>${w.notes ? `<p class="muted small">${esc(w.notes)}</p>` : ""}
    ${win ? `<p><strong>Scheduled:</strong> ${regionLabel(win.region)} · ${fmtDate(win.startISO)} → ${fmtDate(win.endISO)}</p>` : ""}
    ${savings}
    <div class="row-actions">
      <a class="btn btn-outline btn-sm" href="/workloads/${w.id}">Details &amp; windows</a>
      ${showSchedule && w.status !== "completed" ? `<button class="btn btn-gold btn-sm" data-schedule="${w.id}">${w.status === "scheduled" ? "Re-schedule" : "Schedule"}</button>` : ""}
      ${w.status === "scheduled" ? `<button class="btn btn-outline btn-sm" data-complete="${w.id}">Mark completed</button>` : ""}
      <button class="btn btn-ghost btn-sm" data-delete="${w.id}">Delete</button>
    </div></article>`;
}

function bindWorkloadActions(container) {
  container.querySelectorAll("[data-schedule]").forEach((b) => b.addEventListener("click", async () => {
    b.disabled = true;
    try {
      const { result } = await api(`/api/workloads/${b.dataset.schedule}/schedule`, { method: "POST" });
      toast(`Scheduled in ${regionLabel(result.region)} · Green Score ${result.greenScore} · saved ${fmtMoney(result.moneySaved)}`);
      location.reload();
    } catch (e) { toast(e.message); b.disabled = false; }
  }));
  container.querySelectorAll("[data-complete]").forEach((b) => b.addEventListener("click", async () => {
    try { await api(`/api/workloads/${b.dataset.complete}/complete`, { method: "POST" }); toast("Marked completed"); location.reload(); }
    catch (e) { toast(e.message); }
  }));
  container.querySelectorAll("[data-delete]").forEach((b) => b.addEventListener("click", async () => {
    if (!confirm("Delete this workload?")) return;
    try { await api(`/api/workloads/${b.dataset.delete}`, { method: "DELETE" }); toast("Workload deleted"); location.reload(); }
    catch (e) { toast(e.message); }
  }));
}

// Simple SVG bar chart (no external chart library).
function barChart(el, data, { valueKey, label, color = "#C9A227", unit = "" }) {
  if (!el) return;
  if (!data || data.length === 0) { el.innerHTML = `<p class="muted">No data yet — schedule a workload to see its trend here.</p>`; return; }
  const max = Math.max(0.01, ...data.map((d) => d[valueKey]));
  const W = 520, H = 180, pad = 28, bw = (W - pad * 2) / data.length;
  let bars = "";
  data.forEach((d, i) => {
    const h = Math.max(0, (d[valueKey] / max) * (H - pad * 2));
    const x = pad + i * bw + 3;
    const y = H - pad - h;
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 6).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${color}"><title>${d.date}: ${d[valueKey]}${unit}</title></rect>`;
    if (i % 3 === 0) bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#5f5e58">${d.date.slice(5)}</text>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}"><line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="#1A1A1A" stroke-width="1"/>${bars}</svg>
  <p class="muted small">${label} · last 14 days · max ${max}${unit}</p>`;
}

// --- Overview (was Dashboard) ----------------------------------------------
async function initOverview() {
  try {
    await loadUserTimezone();
    const d = await api("/api/dashboard");
    document.getElementById("stat-money").textContent = fmtMoney(d.totals.moneySaved);
    document.getElementById("stat-co2").textContent = `${Number(d.totals.co2AvoidedG).toFixed(0)} g`;
    document.getElementById("stat-scheduled").textContent = String(d.totals.scheduledCount);
    document.getElementById("stat-score").textContent = d.totals.avgGreenScore === null ? "—" : String(d.totals.avgGreenScore);
    const note = document.getElementById("carbon-source-note");
    if (note) note.textContent = sourceNoteHTML(d.carbon);
    const verifyNote = document.getElementById("verify-note");
    if (verifyNote && d.firebase && d.emailVerified === false) {
      verifyNote.hidden = false;
      document.getElementById("resend-verify-btn")?.addEventListener("click", async (e) => {
        e.target.disabled = true;
        try { await api("/api/auth/resend-verification", { method: "POST" }); toast("Verification email sent — check your inbox"); }
        catch (err) { toast(err.message); e.target.disabled = false; }
      });
    }
    const orgLine = document.getElementById("org-line");
    if (orgLine) {
      orgLine.textContent = d.org && d.org.companyName
        ? `${d.org.companyName}${d.org.department ? " · " + d.org.department : ""} workspace`
        : "";
    }
    // KPI fact boxes, computed client-side from daily[] + budgets (per the
    // API contract). No prior-month data exists in the API, so the
    // vs-last-month box honestly says so instead of inventing a number.
    const now = new Date();
    const monthPrefix = now.toISOString().slice(0, 7);
    const mtdCost = (d.daily || []).filter((x) => x.date.startsWith(monthPrefix)).reduce((s, x) => s + (x.cost || 0), 0);
    const daysInMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
    const dayOfMonth = now.getUTCDate();
    const forecast = dayOfMonth > 0 ? (mtdCost / dayOfMonth) * daysInMonth : 0;
    const set = (id, v) => { const el = document.getElementById(id); if (el) el.textContent = v; };
    set("kpi-mtd", fmtMoney(mtdCost) + " MTD");
    set("kpi-forecast", fmtMoney(forecast));
    const budget = d.budgets?.moneyBudgetUsd || 0;
    const used = d.budgets?.usage?.moneyUsed ?? 0;
    set("kpi-vs-budget", budget > 0 ? `${((used / budget) * 100).toFixed(1)}% of ${fmtMoney(budget)}` : "No budget set");
    set("kpi-vs-budget-sub", budget > 0 ? `Money budget used MTD · ${fmtMoney(used)} of ${fmtMoney(budget)}` : "Set a money budget in Budgets & Alerts to compare against.");
    set("kpi-vs-last-month", "No prior-month data");
    barChart(document.getElementById("chart-cost"), d.daily, { valueKey: "cost", label: "Scheduled cost per day", unit: " USD" });
    barChart(document.getElementById("chart-co2"), d.daily, { valueKey: "co2Avoided", label: "CO₂ avoided per day", unit: " g" });
    const box = document.getElementById("dashboard-workloads");
    if (!box) return;
    if (d.workloads.length === 0) {
      box.innerHTML = `<div class="empty-state"><p>No workloads yet. Add your first one in Explorer and CarbonShift will find its greenest window.</p></div>`;
    } else {
      box.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Workload</th><th>Status</th><th class="num">Money saved</th><th class="num">CO₂ avoided</th><th class="num">Green Score</th><th class="num">Cost / Carbon</th></tr></thead><tbody>
      ${d.workloads.map((w) => `<tr><td><a href="/workloads/${w.id}">${esc(w.name)}</a>${w.example ? ' <span class="tag-sample">Example</span>' : ""}</td><td>${w.status}</td><td class="num">${w.moneySaved === null ? "—" : fmtMoney(w.moneySaved)}</td><td class="num">${w.co2AvoidedG === null ? "—" : Number(w.co2AvoidedG).toFixed(0) + " g"}</td><td class="num">${w.greenScore === null ? "—" : w.greenScore}</td><td class="num">${w.costScore === null ? "—" : w.costScore + " / " + w.carbonScore}</td></tr>`).join("")}
      </tbody></table></div><p class="muted small">Savings are compared with running now in your default region. ${GREEN_SCORE_NOTE}</p>`;
    }
    loadFreshness(document.querySelector("[data-freshness]"));
  } catch (e) { toast(e.message); }
}

// --- Explorer (was Workloads) ----------------------------------------------
function explorerFiltersFromUrl() {
  const q = new URLSearchParams(location.search);
  return {
    period: q.get("period") || new Date().toISOString().slice(0, 7),
    team: q.get("team") || "",
    region: q.get("region") || "",
    service: q.get("service") || "",
    limit: Number(q.get("limit") || 25),
    offset: Number(q.get("offset") || 0),
  };
}
function explorerFiltersToUrl(f) {
  const q = new URLSearchParams();
  if (f.period) q.set("period", f.period);
  if (f.team) q.set("team", f.team);
  if (f.region) q.set("region", f.region);
  if (f.service) q.set("service", f.service);
  if (f.limit && f.limit !== 25) q.set("limit", String(f.limit));
  if (f.offset) q.set("offset", String(f.offset));
  history.replaceState(null, "", `${location.pathname}?${q.toString()}`);
}

async function initExplorer() {
  const f = explorerFiltersFromUrl();
  const periodEl = document.getElementById("filter-period");
  const teamEl = document.getElementById("filter-team");
  const regionEl = document.getElementById("filter-region");
  const serviceEl = document.getElementById("filter-service");
  if (periodEl) periodEl.value = f.period;
  if (regionEl) regionEl.value = f.region;

  // Billing summary + breakdown (GET /api/billing/summary).
  const summaryBox = document.getElementById("billing-summary");
  const breakdownBox = document.getElementById("billing-breakdown");
  let billing = null;
  try {
    billing = await api(`/api/billing/summary?period=${encodeURIComponent(f.period)}`);
    const t = billing.totals || {};
    const fresh = billing.freshness || {};
    summaryBox.innerHTML = `<div class="kpi-grid">
      <div class="kpi-box"><span class="kpi-label">Billed, ${esc(billing.period || f.period)}</span><span class="kpi-value">${fmtMoney(t.billed)} </span><span class="kpi-sub">Billed cost for the period</span></div>
      <div class="kpi-box"><span class="kpi-label">Effective cost</span><span class="kpi-value">${fmtMoney(t.effective)}</span><span class="kpi-sub">After discounts / credits</span></div>
      <div class="kpi-box"><span class="kpi-label">List cost</span><span class="kpi-value">${fmtMoney(t.list)}</span><span class="kpi-sub">On-demand list price</span></div>
      <div class="kpi-box"><span class="kpi-label">Coverage</span><span class="kpi-value">${billing.coveragePct === undefined ? "—" : Number(billing.coveragePct).toFixed(1) + "%"}</span><span class="kpi-sub">Unallocated: ${billing.unallocated ? fmtMoney(billing.unallocated.cost) + " (" + Number(billing.unallocated.pct).toFixed(1) + "%)" : "—"}</span></div>
    </div>
    <p class="muted small">Invoice: ${billing.invoice ? `${fmtMoney(billing.invoice.total)} · diff ${fmtMoney(billing.invoice.diffUsd)} · ${billing.invoice.reconciled ? "reconciled" : "not reconciled"}` : "no invoice reconciliation available"} · ${fresh.lastImportAt ? `Last import ${fmtDate(fresh.lastImportAt)} (${esc(fresh.lastSource || "")} · ${fresh.linesCount || 0} lines)` : "No import recorded yet."}</p>`;
    const breakdownTable = (title, rows, key) => {
      const list = toRows(rows);
      if (list.length === 0) return `<h3>${title}</h3><p class="muted">No ${title.toLowerCase()} data for this period.</p>`;
      return `<h3>${title}</h3><div class="table-wrap"><table class="table"><thead><tr><th>${key}</th><th class="num">Cost</th><th class="num">Share</th></tr></thead><tbody>
      ${list.map((r) => `<tr><td>${esc(r.name || r.team || r.region || r.service || r.tag || "")}</td><td class="num">${fmtMoney(r.cost)}</td><td class="num">${r.pct === undefined ? "—" : Number(r.pct).toFixed(1) + "%"}</td></tr>`).join("")}</tbody></table></div>`;
    };
    breakdownBox.innerHTML = breakdownTable("By service", billing.byService, "Service")
      + breakdownTable("By region", billing.byRegion, "Region")
      + breakdownTable("By team", billing.byTeam, "Team")
      + breakdownTable("By project", billing.byProject, "Project");
    // Populate team/service filter options from the summary.
    for (const [el, rows] of [[teamEl, billing.byTeam], [serviceEl, billing.byService]]) {
      if (el && rows) {
        for (const r of rows) {
          const v = r.name || r.team || r.service;
          if (v && ![...el.options].some((o) => o.value === v)) {
            const o = document.createElement("option");
            o.value = v; o.textContent = v; el.appendChild(o);
          }
        }
      }
    }
    if (teamEl) teamEl.value = f.team;
    if (serviceEl) serviceEl.value = f.service;
  } catch (e) {
    // Never show raw error text (e.g. a JS TypeError) in the UI — the
    // summary says what to do next; the technical detail goes to the console.
    console.error("Billing summary failed:", e);
    summaryBox.innerHTML = `<div class="empty-state"><p><strong>Billing could not be loaded.</strong></p><p>Something went wrong reading your billing data. Try reloading the page; if it keeps happening, re-connect billing in Settings.</p><p class="muted small">Workloads below still work on live grid data and real AWS prices.</p></div>`;
    breakdownBox.innerHTML = `<p class="muted">No billing breakdown — billing could not be loaded.</p>`;
  }
  renderFreshness(document.querySelector("[data-freshness]"), { billing });

  // Billing lines (GET /api/billing/lines) with URL-persisted filters.
  const linesBox = document.getElementById("billing-lines");
  async function loadLines() {
    const q = new URLSearchParams({ period: f.period, limit: String(f.limit), offset: String(f.offset) });
    if (f.team) q.set("team", f.team);
    if (f.region) q.set("region", f.region);
    if (f.service) q.set("service", f.service);
    try {
      const d = await api(`/api/billing/lines?${q.toString()}`);
      const lines = d.lines || [];
      if (lines.length === 0) {
        linesBox.innerHTML = `<div class="empty-state"><p>No billing lines match these filters for ${esc(f.period)}.</p><p class="muted small">Try widening the filters, or connect billing in Settings if nothing has been imported yet.</p></div>`;
        return;
      }
      linesBox.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Date</th><th>Service</th><th>Region</th><th>Team</th><th class="num">Cost</th><th class="num">CO₂</th></tr></thead><tbody>
      ${lines.map((l) => `<tr><td>${esc(l.date || l.period || "")}</td><td>${esc(l.service || "")}</td><td>${esc(l.region || "")}</td><td>${esc(l.team || "")}</td><td class="num">${fmtMoney(l.cost)}</td><td class="num">${l.co2G === undefined ? "—" : Number(l.co2G).toFixed(0) + " g"}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted small">Showing ${lines.length} of ${d.total ?? lines.length} lines · offset ${d.offset ?? f.offset} · limit ${d.limit ?? f.limit}</p>`;
    } catch (e) {
      linesBox.innerHTML = apiErrorHTML(e, "billing lines");
    }
  }
  await loadLines();
  document.getElementById("lines-prev")?.addEventListener("click", async () => {
    f.offset = Math.max(0, f.offset - f.limit); explorerFiltersToUrl(f); await loadLines();
  });
  document.getElementById("lines-next")?.addEventListener("click", async () => {
    f.offset += f.limit; explorerFiltersToUrl(f); await loadLines();
  });
  document.getElementById("explorer-filters")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    f.period = periodEl.value || f.period;
    f.team = teamEl.value; f.region = regionEl.value; f.service = serviceEl.value; f.offset = 0;
    explorerFiltersToUrl(f); await loadLines();
    toast("Filters applied — saved in the URL.");
  });
  document.getElementById("filters-clear")?.addEventListener("click", async () => {
    f.team = ""; f.region = ""; f.service = ""; f.offset = 0;
    teamEl.value = ""; regionEl.value = ""; serviceEl.value = "";
    explorerFiltersToUrl(f); await loadLines();
  });

  // Workloads (existing APIs, unchanged).
  const list = document.getElementById("workload-list");
  const cls = document.getElementById("wl-class");
  const deadlineField = document.getElementById("deadline-field");
  const toggleDeadline = () => { if (deadlineField) deadlineField.style.display = cls.value === "urgent" ? "none" : ""; };
  if (cls) { cls.addEventListener("change", toggleDeadline); toggleDeadline(); }
  const tz = await loadUserTimezone();
  const dl = document.getElementById("wl-deadline");
  if (dl && !dl.value) dl.value = wallTimeInputValue(new Date(Date.now() + 24 * 3600_000), tz);
  const form = document.getElementById("workload-form");
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("workload-error");
    errEl.hidden = true;
    const fd = new FormData(form);
    const body = Object.fromEntries(fd.entries());
    body.durationHours = Number(body.durationHours);
    body.computeUnits = Number(body.computeUnits);
    if (body.class === "urgent") delete body.deadline;
    else if (body.deadline) body.deadline = parseWallTimeInZone(body.deadline, await loadUserTimezone()).toISOString();
    try {
      const { workload } = await api("/api/workloads", { method: "POST", body });
      toast(`Added “${workload.name}”. Schedule it to find its greenest window.`);
      location.reload();
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  });
  try {
    const { workloads } = await api("/api/workloads");
    if (workloads.length === 0) {
      list.innerHTML = `<div class="empty-state">${EMPTY_ART_SVG}<p>Use the form above to add your first workload.</p></div>`;
    } else {
      list.innerHTML = workloads.map((w) => workloadCard(w)).join("");
      bindWorkloadActions(list);
    }
  } catch (e) { list.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
}
const EMPTY_ART_SVG = `<svg class="empty-art" viewBox="0 0 200 120" role="img" aria-label="No workloads yet"><rect x="10" y="10" width="180" height="100" rx="4" fill="#FFFFFF" stroke="#C9A227"/><circle cx="100" cy="52" r="26" fill="none" stroke="#C9A227" stroke-width="2"/><path d="M100 36v16l11 7" fill="none" stroke="#C9A227" stroke-width="2.5" stroke-linecap="round"/><text x="100" y="100" text-anchor="middle" fill="#1A1A1A" font-size="12">Nothing scheduled yet</text></svg>`;

async function initWorkloadDetail() {
  await loadUserTimezone();
  const box = document.getElementById("workload-detail");
  const id = box.dataset.id;
  const winBox = document.getElementById("windows-list");
  try {
    const { workload } = await api(`/api/workloads/${id}`);
    box.innerHTML = workloadCard(workload);
    bindWorkloadActions(box);
    if (workload.class === "urgent") {
      winBox.innerHTML = `<p>Urgent workloads run immediately in the lowest-carbon region — there are no candidate windows. Use <strong>Schedule</strong> above to run it now.</p>`;
      return;
    }
    const { windows, totalWindows, liveAvailable } = await api(`/api/windows?workloadId=${id}`);
    if (!windows.length) {
      winBox.innerHTML = `<p class="form-error">No feasible window before the deadline. Extend the deadline or shorten the duration.</p>`;
      return;
    }
    const cheapest = windows.reduce((a, b) => (b.cost < a.cost ? b : a), windows[0]);
    const greenest = windows.reduce((a, b) => (b.co2G < a.co2G ? b : a), windows[0]);
    const chosen = windows[0];
    const tradeoffCard = (label, w, cls) => `<div class="tradeoff ${cls || ""}"><h4>${label}</h4>
      <p><strong>${regionLabel(w.region)}</strong> · ${fmtDate(w.startISO)}</p>
      <p>Cost ${fmtMoney(w.cost)} · ${w.co2G.toFixed(0)} g CO₂</p>
      <p class="muted small">Green Score ${w.greenScore} (cost ${w.costScore} · carbon ${w.carbonScore})</p></div>`;
    winBox.innerHTML = `<div class="explain"><h3>The trade-off, side by side</h3>
      <p class="muted">The engine picks the best Green Score — but the cheapest window and the greenest window are not always the same. Here are all three, with their real cost and CO₂, so the choice is yours to check.</p>
      <div class="tradeoffs">${tradeoffCard("Cheapest window", cheapest)}${tradeoffCard("Greenest window", greenest)}${tradeoffCard("Chosen window · best Green Score", chosen, "chosen")}</div></div>
      <p class="muted small">Showing the top ${windows.length} of ${totalWindows} candidate windows, best first. Each Green Score is shown with its two components — cost score (% of the run-now cost saved) and carbon score (% of the run-now CO₂ avoided), 50% each — so you can see whether a window wins on price, on carbon, or on both. ${liveAvailable ? "Live grid data is in use where available." : "Live data unavailable — no windows can be shown until a live feed returns."}</p>` +
      windows.map((w, i) => `<article class="workload-row ${i === 0 ? "window-best" : ""}">
        <h3>${i === 0 ? "Best window · " : ""}${regionLabel(w.region)} <span class="score-pill">Green Score ${w.greenScore}</span></h3>
        <p class="workload-meta">${fmtDate(w.startISO)} → ${fmtDate(w.endISO)} · cost ${fmtMoney(w.cost)} · ${w.co2G.toFixed(1)} g CO₂</p>
        <p class="muted small">Cost score ${w.costScore}/100 · Carbon score ${w.carbonScore}/100 — the % of the run-now cost saved and the % of the run-now CO₂ avoided, versus running now in your default region.</p>
      </article>`).join("");
    loadFreshness(document.querySelector("[data-freshness]"));
  } catch (e) {
    box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
    winBox.innerHTML = "";
  }
}

// --- Allocation ---------------------------------------------------------------
async function initAllocation() {
  const renderRows = (rows, key) => {
    const list = toRows(rows);
    if (list.length === 0) return `<p class="muted">No data — nothing attributed yet.</p>`;
    return `<div class="table-wrap"><table class="table"><thead><tr><th>${key}</th><th class="num">Cost</th><th class="num">CO₂</th><th class="num">Share</th></tr></thead><tbody>
    ${list.map((r) => `<tr><td>${esc(r.name || r.team || r.project || r.tag || "")}</td><td class="num">${fmtMoney(r.cost)}</td><td class="num">${r.co2Kg === undefined ? "—" : Number(r.co2Kg).toFixed(2) + " kg"}</td><td class="num">${r.pct === undefined ? "—" : Number(r.pct).toFixed(1) + "%"}</td></tr>`).join("")}</tbody></table></div>`;
  };
  try {
    const d = await api("/api/allocation");
    const un = d.unallocated || {};
    document.getElementById("allocation-summary").innerHTML = `<div class="kpi-grid">
      <div class="kpi-box"><span class="kpi-label">Coverage</span><span class="kpi-value">${d.coveragePct === undefined ? "—" : Number(d.coveragePct).toFixed(1) + "%"}</span><span class="kpi-sub">Of spend attributed to a team, project or tag</span></div>
      <div class="kpi-box"><span class="kpi-label">Unallocated</span><span class="kpi-value">${fmtMoney(un.cost)}</span><span class="kpi-sub">${un.pct === undefined ? "" : Number(un.pct).toFixed(1) + "% of spend — tag these resources to raise coverage"}</span></div>
      <div class="kpi-box"><span class="kpi-label">Teams</span><span class="kpi-value">${(d.byTeam || []).length}</span><span class="kpi-sub">With attributed spend</span></div>
      <div class="kpi-box"><span class="kpi-label">Projects</span><span class="kpi-value">${(d.byProject || []).length}</span><span class="kpi-sub">With attributed spend</span></div>
    </div>
    <p class="muted small">Target: over 90% allocated before chargeback is credible. Untagged spend stays visible here — it is never silently assigned.</p>`;
    document.getElementById("alloc-teams").innerHTML = renderRows(d.byTeam, "Team");
    document.getElementById("alloc-projects").innerHTML = renderRows(d.byProject, "Project");
    document.getElementById("alloc-tags").innerHTML = renderRows(d.byTag, "Tag");
  } catch (e) {
    document.getElementById("allocation-summary").innerHTML = apiErrorHTML(e, "allocation");
    for (const id of ["alloc-teams", "alloc-projects", "alloc-tags"]) {
      document.getElementById(id).innerHTML = `<p class="muted">Allocation is unavailable — connect AWS billing (CUR/FOCUS) in Settings so spend can be attributed to teams, projects and tags.</p>`;
    }
  }
  loadFreshness(document.querySelector("[data-freshness]"));
}

// --- Recommendations (M5) -----------------------------------------------------
function curveSVG(curve) {
  if (!curve || curve.length === 0) return `<p class="muted small">No forecast curve available for this recommendation.</p>`;
  const maxI = Math.max(1, ...curve.map((c) => Number(c.intensity) || 0));
  const W = 320, H = 90, pad = 6;
  const pts = curve.map((c, i) => {
    const x = curve.length > 1 ? pad + (i / (curve.length - 1)) * (W - pad * 2) : W / 2;
    const y = H - pad - ((Number(c.intensity) || 0) / maxI) * (H - pad * 2);
    return { x, y, chosen: !!c.chosen, hour: c.hourISO };
  });
  const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const chosenPt = pts.find((p) => p.chosen);
  return `<svg class="rec-curve-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast carbon intensity curve, chosen slot highlighted"><polyline points="${line}" fill="none" stroke="#1A1A1A" stroke-width="1.5"/>${pts.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.chosen ? 5 : 2.5}" fill="${p.chosen ? "#C9A227" : "#8A8A8A"}"><title>${esc(fmtDate(p.hour))}</title></circle>`).join("")}${chosenPt ? `<line x1="${chosenPt.x.toFixed(1)}" y1="${pad}" x2="${chosenPt.x.toFixed(1)}" y2="${H - pad}" stroke="#C9A227" stroke-width="1.5" stroke-dasharray="3 3"/>` : ""}</svg>`;
}

function recommendationCardHTML(r) {
  const w = r.window || {};
  // Every timestamp on the card is human-readable in the user's timezone —
  // never a raw ISO string like "2027-01-01T09:44:34.147Z".
  const history = Array.isArray(r.statusHistory) && r.statusHistory.length
    ? `<ul class="status-history">${r.statusHistory.map((h) => `<li>${esc(fmtDate(h.at))} — ${esc(h.status || h.action || "")}${h.note ? ` — ${esc(h.note)}` : ""}</li>`).join("")}</ul>`
    : `<p class="muted small">No status history yet.</p>`;
  // A zero saving and a flat curve are real answers, not missing data:
  // explain them instead of showing $0.00 / 0 kg and a meaningless flat
  // row of dots with no context.
  const zeroNote = r.zeroSavingReason
    ? `<p class="rec-note">${esc(r.zeroSavingReason)}</p>` : "";
  const curveNote = r.curveFlat && r.curveBasis
    ? `<p class="muted small">${esc(r.curveBasis)}</p>` : "";
  return `<article class="rec-card" data-workload-id="${esc(r.workloadId || "")}">
<h3>${esc(r.workloadName || r.workloadId || "Workload")}</h3>
<p class="workload-meta">${esc(w.region || "")} · ${esc(fmtDate(r.chosenStart || w.startISO))}${w.endISO ? ` → ${esc(fmtDate(w.endISO))}` : ""}</p>
<div class="rec-curve" data-curve>${curveSVG(r.curve)}</div>
${curveNote}
<div class="rec-figures">
<div class="rec-figure"><span class="rec-figure-label">$ saved</span><span class="rec-figure-value" data-money-saved>${typeof r.moneySaved === "number" ? fmtMoney(r.moneySaved) : "—"}</span></div>
<div class="rec-figure"><span class="rec-figure-label">kgCO2e saved</span><span class="rec-figure-value" data-co2-saved>${typeof r.co2AvoidedG === "number" ? (r.co2AvoidedG / 1000).toFixed(3) + " kgCO2e" : "—"}</span></div>
</div>
${zeroNote}
<p class="muted small">${esc(r.savingsBasis || "Savings vs running now.")}${r.marginalNote ? ` ${esc(r.marginalNote)}` : ""}</p>
<p><strong>Deadline:</strong> ${esc(fmtDate(r.deadline))} · <strong>Fallback:</strong> ${esc(r.fallback || "Run now if the forecast fails.")}</p>
<p class="muted small">Confidence: ${esc(r.confidence || "—")} · Owner: ${esc(r.owner || "—")} · Status: ${esc(r.status || "pending")}</p>
<div class="row-actions">
<button class="btn btn-gold btn-sm" data-rec-accept="${esc(r.workloadId || "")}">Accept</button>
<button class="btn btn-outline btn-sm" data-rec-dismiss="${esc(r.workloadId || "")}">Dismiss</button>
<button class="btn btn-outline btn-sm" data-rec-snooze="${esc(r.workloadId || "")}">Snooze</button>
</div>
<details class="status-history-wrap"><summary>Status history</summary>${history}</details>
</article>`;
}

async function initRecommendations() {
  await loadUserTimezone();
  const box = document.getElementById("recommendations-list");
  try {
    const d = await api("/api/recommendations");
    const recs = d.recommendations || [];
    if (recs.length === 0) {
      box.innerHTML = `<div class="empty-state"><p>No recommendations yet.</p><p class="muted small">Add a deferrable workload in Explorer — CarbonShift will score every window before its deadline and recommend the cheapest, lowest-carbon start time here.</p></div>`;
      return;
    }
    box.innerHTML = recs.map(recommendationCardHTML).join("");
    // Snooze — in-page date dialog, not a native prompt().
    const snoozeModal = document.getElementById("snooze-modal");
    const snoozeForm = document.getElementById("snooze-form");
    const snoozeErr = document.getElementById("snooze-error");
    let snoozeWorkloadId = null;
    const closeSnoozeModal = () => { if (snoozeModal) snoozeModal.hidden = true; snoozeWorkloadId = null; };
    document.getElementById("snooze-cancel")?.addEventListener("click", closeSnoozeModal);
    snoozeModal?.addEventListener("click", (e) => { if (e.target === snoozeModal) closeSnoozeModal(); });
    snoozeForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      const until = new FormData(e.target).get("until");
      if (!snoozeWorkloadId || !until) return;
      try {
        await api(`/api/recommendations/${encodeURIComponent(snoozeWorkloadId)}/snooze`, { method: "POST", body: { until } });
        toast(`Snoozed until ${until}`);
        closeSnoozeModal();
        location.reload();
      } catch (err) {
        if (snoozeErr) { snoozeErr.textContent = err.message; snoozeErr.hidden = false; }
        else toast(err.message);
      }
    });
    const openSnoozeModal = (workloadId) => {
      snoozeWorkloadId = workloadId;
      if (snoozeErr) snoozeErr.hidden = true;
      if (snoozeForm) snoozeForm.reset();
      const untilInput = document.getElementById("snooze-until");
      if (untilInput) untilInput.min = new Date().toISOString().slice(0, 10);
      if (snoozeModal) { snoozeModal.hidden = false; untilInput?.focus(); }
    };
    const reload = () => location.reload();
    box.querySelectorAll("[data-rec-accept]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await api(`/api/recommendations/${encodeURIComponent(b.dataset.recAccept)}/accept`, { method: "POST" }); toast("Recommendation accepted"); reload(); }
      catch (e) { toast(e.message); b.disabled = false; }
    }));
    box.querySelectorAll("[data-rec-dismiss]").forEach((b) => b.addEventListener("click", async () => {
      b.disabled = true;
      try { await api(`/api/recommendations/${encodeURIComponent(b.dataset.recDismiss)}/dismiss`, { method: "POST" }); toast("Recommendation dismissed"); reload(); }
      catch (e) { toast(e.message); b.disabled = false; }
    }));
    box.querySelectorAll("[data-rec-snooze]").forEach((b) => b.addEventListener("click", () => {
      openSnoozeModal(b.dataset.recSnooze);
    }));
  } catch (e) {
    box.innerHTML = apiErrorHTML(e, "recommendations");
  }
  loadFreshness(document.querySelector("[data-freshness]"));
}

// --- Budgets & Alerts ---------------------------------------------------------
function progressBar(pct) {
  const p = Math.min(100, Math.max(0, pct));
  const cls = p >= 100 ? "bar-breach" : p >= 80 ? "bar-warn" : "";
  return `<div class="progress"><span class="${cls}" style="width:${p}%"></span></div>`;
}
function pctChip(pct) {
  if (pct >= 100) return `<span class="chip chip-breach">Breached · ${pct}%</span>`;
  if (pct >= 90) return `<span class="chip chip-warn">90% threshold · ${pct}%</span>`;
  if (pct >= 75) return `<span class="chip chip-warn">75% threshold · ${pct}%</span>`;
  if (pct >= 50) return `<span class="chip">50% threshold · ${pct}%</span>`;
  return `<span class="chip chip-ok">${pct}% used</span>`;
}

async function initBudgetsAlerts() {
  const view = document.getElementById("budget-view");
  const form = document.getElementById("budget-form");
  try {
    const d = await api("/api/budgets");
    const b = d.budgets || {};
    // Contract shape: {usage, moneyPct, carbonPct, forecast, teamsUsage[]};
    // the current server returns usage {moneyUsed, carbonKgUsed} without
    // forecast/teams — both are handled, missing forecast is stated.
    const moneyUsed = d.usage?.moneyUsed ?? 0;
    const carbonUsed = d.usage?.carbonKgUsed ?? 0;
    const moneyPct = d.moneyPct ?? (b.moneyBudgetUsd ? (moneyUsed / b.moneyBudgetUsd) * 100 : 0);
    const carbonPct = d.carbonPct ?? (b.carbonBudgetKg ? (carbonUsed / b.carbonBudgetKg) * 100 : 0);
    const fc = d.forecast || {};
    const forecastTxt = fc.projectedMoney !== undefined
      ? `Forecast month-end: ${fmtMoney(fc.projectedMoney)} · ${Number(fc.projectedCarbon || 0).toFixed(2)} kg CO₂ · ${fc.breach ? "forecast breach — will exceed budget" : "within budget on current pace"}`
      : "Forecast month-end: not available — the budget API does not return a forecast yet.";
    const teamsRows = (d.teamsUsage || []).map((t) => `<tr><td>${esc(t.team || t.name || "")}</td><td class="num">${fmtMoney(t.moneyUsed)}</td><td class="num">${Number(t.carbonKgUsed || 0).toFixed(2)} kg</td><td class="num">${t.moneyPct === undefined ? "—" : Number(t.moneyPct).toFixed(1) + "%"}</td></tr>`).join("");
    view.innerHTML = `
    <div class="cards-3">
      <div class="card"><h3>Money budget</h3><p><strong>${fmtMoney(moneyUsed)}</strong> of ${fmtMoney(b.moneyBudgetUsd)} used ${pctChip(Number(moneyPct.toFixed(1)))}</p>${progressBar(moneyPct)}</div>
      <div class="card"><h3>Carbon budget</h3><p><strong>${Number(carbonUsed).toFixed(2)} kg</strong> of ${Number(b.carbonBudgetKg).toFixed(2)} kg used ${pctChip(Number(carbonPct.toFixed(1)))}</p>${progressBar(carbonPct)}</div>
      <div class="card"><h3>Forecast</h3><p>${esc(forecastTxt)}</p><p class="muted small">Alerts fire at 50/75/90/100% of each budget. Rescheduling a workload always creates an alert.</p></div>
    </div>
    ${teamsRows ? `<div class="table-wrap"><table class="table"><thead><tr><th>Team</th><th class="num">Money used</th><th class="num">Carbon used</th><th class="num">% of team budget</th></tr></thead><tbody>${teamsRows}</tbody></table></div><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p>` : `<p class="muted small">No per-team budget usage yet — set team budgets in Settings to see them here.</p>`}`;
    form.moneyBudgetUsd.value = b.moneyBudgetUsd ?? "";
    form.carbonBudgetKg.value = b.carbonBudgetKg ?? "";
  } catch (e) { view.innerHTML = apiErrorHTML(e, "budgets"); }
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("budget-error");
    errEl.hidden = true;
    try {
      await api("/api/budgets", { method: "PUT", body: { moneyBudgetUsd: Number(form.moneyBudgetUsd.value), carbonBudgetKg: Number(form.carbonBudgetKg.value) } });
      toast("Budgets saved");
      location.reload();
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  });
  // Alerts (GET /api/alerts, existing).
  const box = document.getElementById("alert-list");
  async function loadAlerts() {
    try {
      const { alerts, unread } = await api("/api/alerts");
      const badge = document.getElementById("alert-badge");
      if (badge) badge.textContent = unread;
      if (alerts.length === 0) {
        box.innerHTML = `<div class="empty-state"><p>No alerts yet. Budget warnings appear here at 50/75/90/100% of your budgets, and whenever a workload is rescheduled.</p></div>`;
        return;
      }
      box.innerHTML = alerts.map((a) => {
        const breach = /exceeded|breach/i.test(a.type || a.title || "");
        const warn = /warning|80%|75%|90%/i.test(a.type || a.title || "");
        return `<article class="alert-row ${a.read ? "" : "alert-unread"} ${breach ? "alert-breach" : warn ? "alert-warn" : ""}">
        <h3>${esc(a.title)} ${a.read ? "" : '<span class="tag-sample">Unread</span>'}</h3>
        <p>${esc(a.message)}</p><p class="when">${fmtDate(a.createdAt)} · ${esc(a.type)}</p>
        ${a.read ? "" : `<button class="btn btn-outline btn-sm" data-read="${a.id}">Mark as read</button>`}
      </article>`;
      }).join("");
      box.querySelectorAll("[data-read]").forEach((b) => b.addEventListener("click", async () => {
        await api(`/api/alerts/${b.dataset.read}/read`, { method: "POST" });
        loadAlerts();
      }));
    } catch (e) { box.innerHTML = apiErrorHTML(e, "alerts"); }
  }
  await loadAlerts();
  document.getElementById("mark-all-read")?.addEventListener("click", async () => {
    try {
      const { alerts } = await api("/api/alerts");
      for (const a of alerts.filter((x) => !x.read)) await api(`/api/alerts/${a.id}/read`, { method: "POST" });
      toast("All alerts marked as read");
      loadAlerts();
    } catch (e) { toast(e.message); }
  });
  loadFreshness(document.querySelector("[data-freshness]"));
}

// --- Anomalies ------------------------------------------------------------------
async function initAnomalies() {
  const box = document.getElementById("anomalies-list");
  async function load() {
    try {
      const d = await api("/api/anomalies");
      const list = d.anomalies || [];
      if (list.length === 0) {
        box.innerHTML = `<div class="empty-state"><p>No anomalies detected.</p><p class="muted small">Anomaly detection compares cost and carbon against a trailing-30-day baseline, by dimension. Run it above, or wait for the scheduled run.</p></div>`;
        return;
      }
      box.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Anomaly</th><th>Dimension</th><th>Detected</th><th>Severity</th><th>Status</th><th></th></tr></thead><tbody>
      ${list.map((a) => `<tr><td>${esc(a.title || a.description || a.id)}<span class="muted small"><br>${esc(a.detail || a.rootCause || "")}</span></td><td>${esc(a.dimension || a.scope || "")}</td><td>${fmtDate(a.detectedAt || a.createdAt)}</td><td>${esc(a.severity || "")}</td><td>${esc(a.status || "open")}</td>
      <td class="num">${a.status !== "acknowledged" && a.status !== "resolved" ? `<button class="btn btn-outline btn-sm" data-ack="${a.id}">Acknowledge</button> ` : ""}${a.status !== "resolved" ? `<button class="btn btn-gold btn-sm" data-resolve="${a.id}">Resolve</button>` : ""}</td></tr>`).join("")}
      </tbody></table></div><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p>`;
      box.querySelectorAll("[data-ack]").forEach((b) => b.addEventListener("click", async () => {
        try { await api(`/api/anomalies/${b.dataset.ack}/acknowledge`, { method: "POST" }); toast("Anomaly acknowledged"); load(); }
        catch (e) { toast(e.message); }
      }));
      box.querySelectorAll("[data-resolve]").forEach((b) => b.addEventListener("click", async () => {
        try { await api(`/api/anomalies/${b.dataset.resolve}/resolve`, { method: "POST" }); toast("Anomaly resolved"); load(); }
        catch (e) { toast(e.message); }
      }));
    } catch (e) { box.innerHTML = apiErrorHTML(e, "anomalies"); }
  }
  await load();
  document.getElementById("detect-anomalies-btn")?.addEventListener("click", async (e) => {
    e.target.disabled = true;
    try { await api("/api/anomalies/detect", { method: "POST" }); toast("Anomaly detection run complete"); await load(); }
    catch (err) { toast(err.message); }
    e.target.disabled = false;
  });
  loadFreshness(document.querySelector("[data-freshness]"));
}

// --- Reports / Exports ------------------------------------------------------------
async function initReports() {
  const reportsBox = document.getElementById("reports-list");
  try {
    const d = await api("/api/reports");
    const list = d.reports || [];
    if (list.length === 0) {
      reportsBox.innerHTML = `<div class="empty-state"><p>No saved reports yet.</p><p class="muted small">Exports below are always available — the savings report and the audit log can be downloaded as CSV right now.</p></div>`;
    } else {
      reportsBox.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Report</th><th>Kind</th><th>Period</th><th>Created</th><th>Status</th></tr></thead><tbody>
      ${list.map((r) => `<tr><td>${esc(r.name)}</td><td>${esc(r.kind || "")}</td><td>${esc(r.period || "")}</td><td>${fmtDate(r.createdAt)}</td><td>${esc(r.status || "")}</td></tr>`).join("")}</tbody></table></div>`;
    }
  } catch (e) { reportsBox.innerHTML = apiErrorHTML(e, "reports"); }

  const recBox = document.getElementById("reconciliation-view");
  try {
    const r = await api("/api/reconciliation");
    if (!r.connected) {
      recBox.innerHTML = `<div class="empty-state"><p><strong>Reconciliation is not connected.</strong></p><p>${esc(r.note || "The AWS Sustainability API has not been connected, so CarbonShift totals cannot be reconciled against provider-reported carbon yet.")}</p><p class="muted small">Connect it in Settings — until then, CarbonShift figures are labelled as estimated from billing + grid data, not provider-reconciled.</p></div>`;
    } else {
      recBox.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Period</th><th class="num">CarbonShift</th><th class="num">AWS reported</th><th class="num">Variance</th><th>Explained</th></tr></thead><tbody>
      <tr><td>${esc(r.period || "")}</td><td class="num">${Number(r.carbonshiftKg).toFixed(2)} kg</td><td class="num">${Number(r.awsKg).toFixed(2)} kg</td><td class="num">${Number(r.varianceKg).toFixed(2)} kg (${Number(r.variancePct).toFixed(1)}%)</td><td>${esc(r.varianceExplained || "")}</td></tr></tbody></table></div>
      <p class="muted small">Source: ${esc(r.source || "AWS Sustainability API")} · As of ${fmtDate(r.asOf)} · ${esc(r.note || "")}</p>`;
    }
  } catch (e) { recBox.innerHTML = apiErrorHTML(e, "reconciliation"); }

  // History + audit (existing APIs).
  const box = document.getElementById("history-list");
  try {
    const { workloads } = await api("/api/workloads");
    const events = [];
    for (const w of workloads) {
      for (const h of (w.history || [])) events.push({ ...h, workload: w.name, workloadId: w.id });
    }
    events.sort((a, b) => new Date(b.at) - new Date(a.at));
    box.innerHTML = events.length === 0
      ? `<div class="empty-state"><p>No history yet.</p></div>`
      : events.map((e) => `<article class="history-row">
      <p><strong>${esc(e.action)}</strong> — <a href="/workloads/${e.workloadId}">${esc(e.workload)}</a></p>
      <p>${esc(e.detail)}</p><p class="when">${fmtDate(e.at)}</p></article>`).join("");
  } catch (e) { box.innerHTML = apiErrorHTML(e, "history"); }
  const auditBox = document.getElementById("audit-list");
  if (auditBox) {
    try {
      const { audit } = await api("/api/audit");
      auditBox.innerHTML = audit.length === 0
        ? `<div class="empty-state"><p>No audit entries yet. Scheduling decisions will appear here.</p></div>`
        : audit.map((a) => `<article class="history-row">
        <p><strong>${esc(a.action)}</strong>${a.workloadName ? ` — ${esc(a.workloadName)}` : ""}</p>
        <p>${esc(a.detail)}</p><p class="when">${fmtDate(a.at)} · ${esc(a.userEmail)}</p></article>`).join("");
    } catch (e) { auditBox.innerHTML = apiErrorHTML(e, "audit log"); }
  }
  loadFreshness(document.querySelector("[data-freshness]"));
}

// --- Methodology ------------------------------------------------------------------
async function initMethodology() {
  try {
    const m = await api("/api/methodology");
    const set = (id, v) => { const el = document.getElementById(id); if (el && v !== undefined && v !== null && v !== "") el.textContent = v; };
    set("meth-version", m.version || m.methodologyVersion);
    set("meth-pue", m.pue);
    set("meth-utilisation", m.utilisation);
    set("meth-grid", m.gridSources ? (Array.isArray(m.gridSources) ? m.gridSources.join("; ") : m.gridSources) : undefined);
    set("meth-lbm", m.lbm || m.marketBased);
    set("meth-embodied", m.embodied);
    set("meth-sci", m.sci);
    set("meth-restatement", m.restatementPolicy);
    if (m.formula) {
      const f = document.getElementById("meth-formula");
      if (f) f.nextElementSibling.textContent = m.formula;
    }
  } catch (e) {
    const note = document.getElementById("meth-unavailable");
    if (note) note.hidden = false;
    // The static formula section above still stands — it is the method the
    // scheduler uses, not data fetched from the API.
  }
  loadFreshness(document.querySelector("[data-freshness]"));
}

// --- Settings -----------------------------------------------------------------------
async function initSettings() {
  // Load the profile; retry once, then say so in the form itself — a silent
  // failure used to leave the Name field empty and the timezone on UTC with
  // no sign anything had gone wrong.
  const profileErr = document.getElementById("profile-error");
  let me = null;
  for (let attempt = 0; attempt < 2 && !me; attempt++) {
    try {
      ({ user: me } = await api("/api/auth/me"));
    } catch (e) {
      if (attempt === 1) {
        if (profileErr) { profileErr.textContent = `Could not load your profile: ${e.message} — reload the page to try again.`; profileErr.hidden = false; }
        toast(e.message);
      }
    }
  }
  if (me) {
    document.getElementById("profile-name").value = me.name || "";
    document.getElementById("profile-region").value = me.defaultRegion || "ap-southeast-1";
    const tzSel = document.getElementById("profile-timezone");
    if (tzSel) tzSel.value = me.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    userTimezone = me.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  }
  document.getElementById("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("profile-error");
    if (errEl) errEl.hidden = true;
    const fd = new FormData(e.target);
    try {
      // The timezone select has a name="timezone" field — it must be sent,
      // or the saved timezone can never change from Settings.
      await api("/api/auth/me", { method: "PUT", body: { name: fd.get("name"), defaultRegion: fd.get("defaultRegion"), timezone: fd.get("timezone") } });
      userTimezone = fd.get("timezone") || userTimezone;
      toast("Profile saved");
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
      else toast(err.message);
    }
  });
  try {
    const { org } = await api("/api/org");
    document.getElementById("org-company").value = org.companyName || "";
    document.getElementById("org-department").value = org.department || "";
  } catch (e) { /* org loads with the page; a failure shows on save */ }
  document.getElementById("org-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("org-error");
    errEl.hidden = true;
    const fd = new FormData(e.target);
    try {
      await api("/api/org", { method: "PUT", body: { companyName: fd.get("companyName"), department: fd.get("department") } });
      toast("Organisation saved");
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  });

  // Connections (GET /api/connections).
  const connBox = document.getElementById("connections-view");
  try {
    const c = await api("/api/connections");
    const aws = c.aws || {};
    const em = c.electricityMaps || {};
    connBox.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Connection</th><th>Status</th><th>Detail</th></tr></thead><tbody>
    <tr><td>AWS billing (CUR/FOCUS)</td><td>${esc(aws.status || "not connected")}</td><td>${esc(aws.note || "")}${aws.roleArn ? `<br>Role: ${esc(aws.roleArn)}` : ""}${aws.externalId ? `<br>External ID set` : ""}${aws.curDetected ? `<br>CUR detected` : ""}${aws.lastSyncAt ? `<br>Last sync ${fmtDate(aws.lastSyncAt)}` : ""}</td></tr>
    <tr><td>Electricity Maps</td><td>${em.configured ? "configured" : "not configured"}</td><td>${em.configured ? "Grid intensity for regions beyond the free UK/France feeds." : "Not configured — UK uses the free NESO API and France uses RTE/ENTSO-E."}</td></tr>
    </tbody></table></div>`;
  } catch (e) {
    connBox.innerHTML = `<div class="empty-state"><p><strong>Connections could not be loaded.</strong></p><p>${esc(e.message)}</p><p class="muted small">AWS billing is read-only by design. Until the connection API responds, billing stays “not connected” rather than guessed.</p></div>`;
  }

  // Members (GET /api/members, POST /api/members/invite).
  const membersBox = document.getElementById("members-list");
  async function loadMembers() {
    try {
      const d = await api("/api/members");
      const list = d.members || [];
      membersBox.innerHTML = list.length === 0
        ? `<div class="empty-state"><p>No team members yet — invite the first one below.</p></div>`
        : `<div class="table-wrap"><table class="table"><thead><tr><th>Email</th><th>Role</th><th>Status</th></tr></thead><tbody>
        ${list.map((m) => `<tr><td>${esc(m.email)}</td><td>${esc(m.role)}</td><td>${esc(m.status)}</td></tr>`).join("")}</tbody></table></div>`;
    } catch (e) { membersBox.innerHTML = apiErrorHTML(e, "team members"); }
  }
  await loadMembers();
  document.getElementById("invite-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("invite-error");
    errEl.hidden = true;
    const fd = new FormData(e.target);
    try {
      await api("/api/members/invite", { method: "POST", body: { email: fd.get("email"), role: fd.get("role") } });
      toast("Invite sent");
      e.target.reset();
      loadMembers();
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  });

  document.getElementById("password-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("password-error");
    errEl.hidden = true;
    const fd = new FormData(e.target);
    try {
      await api("/api/auth/change-password", { method: "POST", body: { currentPassword: fd.get("currentPassword"), newPassword: fd.get("newPassword") } });
      toast("Password changed");
      e.target.reset();
    } catch (err) { errEl.textContent = err.message; errEl.hidden = false; }
  });
  document.getElementById("export-btn").addEventListener("click", async () => {
    try {
      const data = await api("/api/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "carbonshift-export.json";
      a.click();
      URL.revokeObjectURL(a.href);
    } catch (e) { toast(e.message); }
  });
  document.getElementById("export-csv-btn").addEventListener("click", async () => {
    try {
      const res = await fetch("/api/export.csv");
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || `Request failed (${res.status})`);
      const blob = await res.blob();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `carbonshift-report-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
      URL.revokeObjectURL(a.href);
      toast("Savings report downloaded");
    } catch (e) { toast(e.message); }
  });
  document.getElementById("reset-sample-btn").addEventListener("click", async () => {
    if (!confirm("Remove all example workflows and re-seed the original six? Your own workloads are kept.")) return;
    try { await api("/api/settings/reset-sample", { method: "POST" }); toast("Example workflows reset"); }
    catch (e) { toast(e.message); }
  });
  // Delete account — in-page password-confirmation dialog, not a native
  // prompt() (some browsers and test harnesses cannot type into one).
  const deleteModal = document.getElementById("delete-account-modal");
  const deleteForm = document.getElementById("delete-account-form");
  const deleteErr = document.getElementById("delete-account-error");
  const closeDeleteModal = () => { if (deleteModal) deleteModal.hidden = true; };
  document.getElementById("delete-account-btn").addEventListener("click", () => {
    if (deleteErr) deleteErr.hidden = true;
    if (deleteForm) deleteForm.reset();
    if (deleteModal) {
      deleteModal.hidden = false;
      document.getElementById("delete-account-password")?.focus();
    }
  });
  document.getElementById("delete-account-cancel")?.addEventListener("click", closeDeleteModal);
  deleteModal?.addEventListener("click", (e) => { if (e.target === deleteModal) closeDeleteModal(); });
  deleteForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const password = new FormData(e.target).get("password");
    try {
      await api("/api/auth/delete-account", { method: "POST", body: { password } });
      location.href = "/";
    } catch (err) {
      if (deleteErr) { deleteErr.textContent = err.message; deleteErr.hidden = false; }
      else toast(err.message);
    }
  });
  loadFreshness(document.querySelector("[data-freshness]"));
}

function initForgotPassword() {
  const form = document.getElementById("forgot-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = document.getElementById("forgot-error");
    const doneEl = document.getElementById("forgot-done");
    errEl.hidden = true;
    const fd = new FormData(form);
    try {
      await api("/api/auth/forgot-password", { method: "POST", body: { email: fd.get("email") } });
      form.hidden = true;
      doneEl.hidden = false;
    } catch (err) {
      errEl.textContent = err.message;
      errEl.hidden = false;
    }
  });
}

function initAuthForms() {
  const tzSel = document.getElementById("signup-timezone");
  if (tzSel) tzSel.value = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const signup = document.getElementById("signup-form");
  if (signup) signup.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(signup);
    try {
      await api("/api/auth/signup", { method: "POST", body: Object.fromEntries(fd.entries()) });
      location.href = "/overview";
    } catch (err) { toast(err.message); }
  });
  const login = document.getElementById("login-form");
  if (login) login.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(login);
    try {
      await api("/api/auth/login", { method: "POST", body: Object.fromEntries(fd.entries()) });
      location.href = "/overview";
    } catch (err) { toast(err.message); }
  });
}

// --- Homepage: sticky anchor bar (active section underlined) ----------------
// Progressive enhancement: without JS the anchor links still work; the
// underline is only a visual cue, never required for navigation.
function initHomeAnchorBar() {
  const bar = document.querySelector(".anchor-bar");
  if (!bar || !("IntersectionObserver" in window)) return;
  const links = [...bar.querySelectorAll("[data-anchor]")];
  if (!links.length) return;
  const setActive = (id) => {
    links.forEach((a) => a.classList.toggle("active", a.dataset.anchor === id));
  };
  const observer = new IntersectionObserver((entries) => {
    for (const e of entries) {
      if (e.isIntersecting) setActive(e.target.id);
    }
  }, { rootMargin: "-30% 0px -60% 0px" });
  for (const a of links) {
    const section = document.getElementById(a.dataset.anchor);
    if (section) observer.observe(section);
  }
}

// --- Homepage: qualifying form → existing POST /api/contact -----------------
// /api/contact requires name, a valid email and a message, so the company
// and role fields are composed into the message on submit.
function initHomeContact() {
  const form = document.getElementById("home-contact-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const okEl = document.getElementById("home-contact-ok");
    const errEl = document.getElementById("home-contact-error");
    if (okEl) okEl.hidden = true;
    if (errEl) errEl.hidden = true;
    const fd = new FormData(form);
    const name = String(fd.get("name") || "").trim();
    const email = String(fd.get("email") || "").trim();
    const company = String(fd.get("company") || "").trim();
    const role = String(fd.get("role") || "").trim();
    const message = `Team enquiry — Company: ${company || "not given"} · Role: ${role || "not given"}. Wants to talk about CarbonShift for their workloads.`;
    try {
      await api("/api/contact", { method: "POST", body: { name, email, message } });
      if (okEl) okEl.hidden = false;
      form.reset();
    } catch (err) {
      if (errEl) { errEl.textContent = err.message; errEl.hidden = false; }
      else toast(err.message);
    }
  });
}

function initContact() {
  const form = document.getElementById("contact-form");
  if (!form) return;
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(form);
    try {
      await api("/api/contact", { method: "POST", body: Object.fromEntries(fd.entries()) });
      document.getElementById("contact-ok").hidden = false;
      form.reset();
    } catch (err) { toast(err.message); }
  });
}

function initLogout() {
  const link = document.getElementById("logout-link");
  if (!link) return;
  link.addEventListener("click", async (e) => {
    e.preventDefault();
    try { await api("/api/auth/logout", { method: "POST" }); } catch { /* already logged out */ }
    location.href = "/";
  });
}

function initInstall() {
  let deferred = null;
  const banner = document.getElementById("install-banner");
  // A dismissal sticks for 30 days — the banner must not reappear on every
  // page load after the user said "Not now".
  const DISMISSED_KEY = "carbonshift-install-dismissed";
  const DISMISS_DAYS = 30;
  function dismissedRecently() {
    try {
      const at = Number(localStorage.getItem(DISMISSED_KEY) || 0);
      return at > 0 && Date.now() - at < DISMISS_DAYS * 24 * 3600_000;
    } catch { return false; }
  }
  function dismiss() {
    try { localStorage.setItem(DISMISSED_KEY, String(Date.now())); } catch { /* private mode */ }
    if (banner) banner.hidden = true;
    document.body.classList.remove("has-install-banner");
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    if (banner && !dismissedRecently()) {
      banner.hidden = false;
      document.body.classList.add("has-install-banner");
    }
  });
  document.getElementById("install-btn")?.addEventListener("click", async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    dismiss();
  });
  document.getElementById("install-dismiss")?.addEventListener("click", dismiss);
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initAuthForms();
  initForgotPassword();
  initContact();
  initHomeAnchorBar();
  initHomeContact();
  initLogout();
  initInstall();
  // New page keys, plus legacy keys (the coordinator redirects the legacy
  // URLs, but the old pages still render through the same inits).
  if (page === "overview" || page === "dashboard") initOverview();
  if (page === "explorer" || page === "workloads") initExplorer();
  if (page === "allocation") initAllocation();
  if (page === "workload-detail") initWorkloadDetail();
  if (page === "recommendations" || page === "schedule") initRecommendations();
  if (page === "budgets" || page === "alerts") initBudgetsAlerts();
  if (page === "anomalies") initAnomalies();
  if (page === "reports" || page === "history") initReports();
  if (page === "methodology") initMethodology();
  if (page === "settings") initSettings();
});
