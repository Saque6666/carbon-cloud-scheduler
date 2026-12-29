// CarbonShift client JS — page wiring for all server-rendered pages.
// Plain fetch against the JSON APIs; no external libraries.

const page = document.body.dataset.page || "";

function toast(msg) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), 3500);
}

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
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

function sourceNoteHTML(carbon) {
  if (!carbon) return "";
  const live = Object.entries(carbon.values || {}).filter(([, v]) => v.source !== "unavailable");
  const unavailable = Object.entries(carbon.values || {}).filter(([, v]) => v.source === "unavailable").map(([r]) => regionLabel(r));
  if (carbon.liveAvailable && live.length) {
    const liveTxt = live.map(([r, v]) => `${regionLabel(r)} — ${v.intensity} gCO₂/kWh (${v.source === "live-uk" ? "live UK grid" : "live Electricity Maps"})`).join(" · ");
    const unTxt = unavailable.length ? ` Regions without live data are not scheduled: ${unavailable.join(", ")}.` : "";
    return `Live grid data: ${liveTxt}.${unTxt} Prices are real AWS on-demand prices.`;
  }
  return "Live grid data unavailable — scheduling is paused. CarbonShift never schedules on invented numbers. Prices are real AWS on-demand prices.";
}

function workloadCard(w, { showSchedule = true } = {}) {
  const win = w.scheduledWindow;
  const savings = (w.status === "scheduled" || w.status === "completed") && w.moneySaved !== null
    ? `<p><strong>Saved vs running now:</strong> $${Number(w.moneySaved).toFixed(2)} · ${Number(w.co2AvoidedG).toFixed(1)} g CO₂ avoided · <span class="score-pill">Green Score ${w.greenScore}</span></p>
       <p class="muted small">Green Score ${w.greenScore} = cost ${w.costScore ?? "—"}/100 · carbon ${w.carbonScore ?? "—"}/100. The cost score is the % of the run-now cost saved, the carbon score the % of the run-now CO₂ avoided — their 50/50 average is the Green Score. 0 means scheduling gains nothing over running now. Before/after is compared with running now in your default region.</p>
       <p class="muted small">Before: $${Number(w.costNow).toFixed(2)} · ${Number(w.co2NowG).toFixed(1)} g CO₂ &nbsp;→&nbsp; After: $${Number(w.costScheduled).toFixed(2)} · ${Number(w.co2ScheduledG).toFixed(1)} g CO₂</p>`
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
      toast(`Scheduled in ${regionLabel(result.region)} · Green Score ${result.greenScore} · saved $${result.moneySaved.toFixed(2)}`);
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
  const max = Math.max(0.01, ...data.map((d) => d[valueKey]));
  const W = 520, H = 180, pad = 28, bw = (W - pad * 2) / data.length;
  let bars = "";
  data.forEach((d, i) => {
    const h = Math.max(0, (d[valueKey] / max) * (H - pad * 2));
    const x = pad + i * bw + 3;
    const y = H - pad - h;
    bars += `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${(bw - 6).toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="${color}"><title>${d.date}: ${d[valueKey]}${unit}</title></rect>`;
    if (i % 3 === 0) bars += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 8}" text-anchor="middle" font-size="10" fill="#6b6b66">${d.date.slice(5)}</text>`;
  });
  el.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${label}"><line x1="${pad}" y1="${H - pad}" x2="${W - pad}" y2="${H - pad}" stroke="#0A0A0A" stroke-width="1"/>${bars}</svg>
  <p class="muted small">${label} · last 14 days · max ${max}${unit}</p>`;
}

async function initDashboard() {
  try {
    await loadUserTimezone();
    const d = await api("/api/dashboard");
    document.getElementById("stat-money").textContent = `$${d.totals.moneySaved.toFixed(2)}`;
    document.getElementById("stat-co2").textContent = `${d.totals.co2AvoidedG.toFixed(0)} g`;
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
    barChart(document.getElementById("chart-cost"), d.daily, { valueKey: "cost", label: "Scheduled cost per day", unit: " USD" });
    barChart(document.getElementById("chart-co2"), d.daily, { valueKey: "co2Avoided", label: "CO₂ avoided per day", unit: " g" });
    const box = document.getElementById("dashboard-workloads");
    if (d.workloads.length === 0) {
      box.innerHTML = `<div class="empty-state"><p>No workloads yet. Add your first one and CarbonShift will find its greenest window.</p></div>`;
    } else {
      box.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Workload</th><th>Status</th><th class="num">Money saved</th><th class="num">CO₂ avoided</th><th class="num">Green Score</th><th class="num">Cost / Carbon</th></tr></thead><tbody>
      ${d.workloads.map((w) => `<tr><td><a href="/workloads/${w.id}">${esc(w.name)}</a>${w.example ? ' <span class="tag-sample">Example</span>' : ""}</td><td>${w.status}</td><td class="num">${w.moneySaved === null ? "—" : "$" + Number(w.moneySaved).toFixed(2)}</td><td class="num">${w.co2AvoidedG === null ? "—" : Number(w.co2AvoidedG).toFixed(0) + " g"}</td><td class="num">${w.greenScore === null ? "—" : w.greenScore}</td><td class="num">${w.costScore === null ? "—" : w.costScore + " / " + w.carbonScore}</td></tr>`).join("")}
      </tbody></table></div><p class="muted small">Savings are compared with running now in your default region. Green Score = 50% cost score + 50% carbon score — the cost score is the % of the run-now cost saved, the carbon score the % of the run-now CO₂ avoided.</p>`;
    }
  } catch (e) { toast(e.message); }
}

async function initWorkloads() {
  const list = document.getElementById("workload-list");
  const cls = document.getElementById("wl-class");
  const deadlineField = document.getElementById("deadline-field");
  const toggleDeadline = () => { deadlineField.style.display = cls.value === "urgent" ? "none" : ""; };
  cls.addEventListener("change", toggleDeadline);
  toggleDeadline();
  // Default deadline: tomorrow, same time — shown as wall time in the user's timezone.
  const tz = await loadUserTimezone();
  const dl = document.getElementById("wl-deadline");
  if (dl && !dl.value) {
    dl.value = wallTimeInputValue(new Date(Date.now() + 24 * 3600_000), tz);
  }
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
    // The datetime-local value is wall time in the user's timezone.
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
      list.innerHTML = `<div class="empty-state"><svg class="empty-art" viewBox="0 0 200 120" role="img" aria-label="No workloads yet"><rect x="10" y="10" width="180" height="100" rx="12" fill="#111" stroke="#C9A227"/><circle cx="100" cy="52" r="26" fill="none" stroke="#D4AF37" stroke-width="2"/><path d="M100 36v16l11 7" fill="none" stroke="#D4AF37" stroke-width="2.5" stroke-linecap="round"/><text x="100" y="100" text-anchor="middle" fill="#FAF9F6" font-size="12">Nothing scheduled yet</text></svg><p>Use the form above to add your first workload.</p></div>`;
    } else {
      list.innerHTML = workloads.map((w) => workloadCard(w)).join("");
      bindWorkloadActions(list);
    }
  } catch (e) { list.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
}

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
      <p>Cost $${w.cost.toFixed(2)} · ${w.co2G.toFixed(0)} g CO₂</p>
      <p class="muted small">Green Score ${w.greenScore} (cost ${w.costScore} · carbon ${w.carbonScore})</p></div>`;
    winBox.innerHTML = `<div class="explain"><h3>The trade-off, side by side</h3>
      <p class="muted">The engine picks the best Green Score — but the cheapest window and the greenest window are not always the same. Here are all three, with their real cost and CO₂, so the choice is yours to check.</p>
      <div class="tradeoffs">${tradeoffCard("Cheapest window", cheapest)}${tradeoffCard("Greenest window", greenest)}${tradeoffCard("Chosen window · best Green Score", chosen, "chosen")}</div></div>
      <p class="muted small">Showing the top ${windows.length} of ${totalWindows} candidate windows, best first. Each Green Score is shown with its two components — cost score (% of the run-now cost saved) and carbon score (% of the run-now CO₂ avoided), 50% each — so you can see whether a window wins on price, on carbon, or on both. ${liveAvailable ? "Live grid data is in use where available." : "Live data unavailable — no windows can be shown until a live feed returns."}</p>` +
      windows.map((w, i) => `<article class="workload-row ${i === 0 ? "window-best" : ""}">
        <h3>${i === 0 ? "Best window · " : ""}${regionLabel(w.region)} <span class="score-pill">Green Score ${w.greenScore}</span></h3>
        <p class="workload-meta">${fmtDate(w.startISO)} → ${fmtDate(w.endISO)} · cost $${w.cost.toFixed(2)} · ${w.co2G.toFixed(1)} g CO₂</p>
        <p class="muted small">Cost score ${w.costScore}/100 · Carbon score ${w.carbonScore}/100 — the % of the run-now cost saved and the % of the run-now CO₂ avoided, versus running now in your default region.</p>
      </article>`).join("");
  } catch (e) {
    box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
    winBox.innerHTML = "";
  }
}

async function initSchedule() {
  await loadUserTimezone();
  const box = document.getElementById("schedule-list");
  try {
    const [{ workloads }, dash] = await Promise.all([api("/api/workloads"), api("/api/dashboard")]);
    const note = document.getElementById("carbon-source-note");
    if (note) note.textContent = sourceNoteHTML(dash.carbon);
    const deferrable = workloads.filter((w) => w.class === "deferrable");
    if (deferrable.length === 0) {
      box.innerHTML = `<div class="empty-state"><p>No deferrable workloads in the queue yet. <a href="/workloads">Add one</a> to see its candidate windows here.</p></div>`;
      return;
    }
    let html = "";
    for (const w of deferrable) {
      const { windows, totalWindows } = await api(`/api/windows?workloadId=${w.id}`);
      const top = windows.slice(0, 3);
      html += `<article class="workload-row"><h3>${esc(w.name)} ${w.example ? '<span class="tag-sample">Example</span>' : ""} <span class="status status-${w.status}">${w.status}</span></h3>
      <p class="workload-meta">${w.durationHours}h · deadline ${fmtDate(w.deadline)} · ${totalWindows} candidate windows</p>
      ${w.scheduledWindow ? `<p><strong>Currently scheduled:</strong> ${regionLabel(w.scheduledWindow.region)} · ${fmtDate(w.scheduledWindow.startISO)} · <span class="score-pill">Green Score ${w.greenScore}</span></p>` : ""}
      ${top.length ? `<div class="table-wrap"><table class="table"><thead><tr><th>Window</th><th>Region</th><th class="num">Cost</th><th class="num">CO₂</th><th class="num">Cost score</th><th class="num">Carbon score</th><th class="num">Green Score</th></tr></thead><tbody>
      ${top.map((c) => `<tr><td>${fmtDate(c.startISO)}</td><td>${regionLabel(c.region)}</td><td class="num">$${c.cost.toFixed(2)}</td><td class="num">${c.co2G.toFixed(0)} g</td><td class="num">${c.costScore}</td><td class="num">${c.carbonScore}</td><td class="num">${c.greenScore}</td></tr>`).join("")}</tbody></table></div>
      <p class="muted small">Cost score = % of the run-now cost saved · Carbon score = % of the run-now CO₂ avoided. Green Score is their 50/50 average — 0 means scheduling gains nothing over running now. Savings are compared with running now in your default region.</p>` : `<p class="form-error">No feasible window before the deadline — the allowed regions have no live carbon data right now, or the deadline leaves no room. CarbonShift never schedules on invented numbers.</p>`}
      <div class="row-actions"><a class="btn btn-outline btn-sm" href="/workloads/${w.id}">All windows</a>
      <button class="btn btn-gold btn-sm" data-schedule="${w.id}">${w.status === "scheduled" ? "Re-schedule" : "Schedule best window"}</button></div></article>`;
    }
    box.innerHTML = html;
    bindWorkloadActions(box);
  } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
}

function progressBar(pct) {
  const p = Math.min(100, Math.max(0, pct));
  return `<div class="progress"><span style="width:${p}%"></span></div>`;
}

async function initBudgets() {
  const view = document.getElementById("budget-view");
  const form = document.getElementById("budget-form");
  try {
    const d = await api("/api/budgets");
    view.innerHTML = `
    <div class="cards-3">
      <div class="card"><h3>Money budget</h3><p><strong>$${d.usage.moneyUsed.toFixed(2)}</strong> of $${d.budgets.moneyBudgetUsd.toFixed(2)} used (${d.moneyPct}%)</p>${progressBar(d.moneyPct)}</div>
      <div class="card"><h3>Carbon budget</h3><p><strong>${d.usage.carbonKgUsed.toFixed(2)} kg</strong> of ${d.budgets.carbonBudgetKg.toFixed(2)} kg used (${d.carbonPct}%)</p>${progressBar(d.carbonPct)}</div>
      <div class="card"><h3>Alerts</h3><p>Warnings fire at 80% of a budget; an “exceeded” alert fires at 100%. Rescheduling a workload always creates an alert.</p></div>
    </div>`;
    form.moneyBudgetUsd.value = d.budgets.moneyBudgetUsd;
    form.carbonBudgetKg.value = d.budgets.carbonBudgetKg;
  } catch (e) { view.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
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
}

async function initAlerts() {
  const box = document.getElementById("alert-list");
  async function load() {
    try {
      const { alerts, unread } = await api("/api/alerts");
      const badge = document.getElementById("alert-badge");
      if (badge) badge.textContent = unread;
      if (alerts.length === 0) {
        box.innerHTML = `<div class="empty-state"><p>No alerts yet. Budget warnings appear here at 80% and 100% of your budgets, and whenever a workload is rescheduled.</p></div>`;
        return;
      }
      box.innerHTML = alerts.map((a) => `<article class="alert-row ${a.read ? "" : "alert-unread"}">
        <h3>${esc(a.title)} ${a.read ? "" : '<span class="tag-sample">Unread</span>'}</h3>
        <p>${esc(a.message)}</p><p class="when">${fmtDate(a.createdAt)} · ${esc(a.type)}</p>
        ${a.read ? "" : `<button class="btn btn-outline btn-sm" data-read="${a.id}">Mark as read</button>`}
      </article>`).join("");
      box.querySelectorAll("[data-read]").forEach((b) => b.addEventListener("click", async () => {
        await api(`/api/alerts/${b.dataset.read}/read`, { method: "POST" });
        load();
      }));
    } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  }
  await load();
  document.getElementById("mark-all-read").addEventListener("click", async () => {
    const { alerts } = await api("/api/alerts");
    for (const a of alerts.filter((x) => !x.read)) await api(`/api/alerts/${a.id}/read`, { method: "POST" });
    toast("All alerts marked as read");
    load();
  });
}

async function initHistory() {
  const box = document.getElementById("history-list");
  try {
    const { workloads } = await api("/api/workloads");
    const events = [];
    for (const w of workloads) {
      for (const h of (w.history || [])) events.push({ ...h, workload: w.name, workloadId: w.id });
    }
    events.sort((a, b) => new Date(b.at) - new Date(a.at));
    if (events.length === 0) {
      box.innerHTML = `<div class="empty-state"><p>No history yet.</p></div>`;
      return;
    }
    box.innerHTML = events.map((e) => `<article class="history-row">
      <p><strong>${esc(e.action)}</strong> — <a href="/workloads/${e.workloadId}">${esc(e.workload)}</a></p>
      <p>${esc(e.detail)}</p><p class="when">${fmtDate(e.at)}</p></article>`).join("");
  } catch (e) { box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  const auditBox = document.getElementById("audit-list");
  if (auditBox) {
    try {
      const { audit } = await api("/api/audit");
      auditBox.innerHTML = audit.length === 0
        ? `<div class="empty-state"><p>No audit entries yet. Scheduling decisions will appear here.</p></div>`
        : audit.map((a) => `<article class="history-row">
        <p><strong>${esc(a.action)}</strong>${a.workloadName ? ` — ${esc(a.workloadName)}` : ""}</p>
        <p>${esc(a.detail)}</p><p class="when">${fmtDate(a.at)} · ${esc(a.userEmail)}</p></article>`).join("");
    } catch (e) { auditBox.innerHTML = `<p class="form-error">${esc(e.message)}</p>`; }
  }
}

async function initSettings() {
  try {
    const { user } = await api("/api/auth/me");
    document.getElementById("profile-name").value = user.name;
    document.getElementById("profile-region").value = user.defaultRegion;
    const tzSel = document.getElementById("profile-timezone");
    if (tzSel) tzSel.value = user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
    userTimezone = user.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  } catch (e) { toast(e.message); }
  document.getElementById("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api("/api/auth/me", { method: "PUT", body: { name: fd.get("name"), defaultRegion: fd.get("defaultRegion") } });
      toast("Profile saved");
    } catch (err) { toast(err.message); }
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
  document.getElementById("delete-account-btn").addEventListener("click", async () => {
    const password = prompt("This permanently deletes your account and all its data. Enter your password to confirm:");
    if (password === null) return;
    try {
      await api("/api/auth/delete-account", { method: "POST", body: { password } });
      location.href = "/";
    } catch (e) { toast(e.message); }
  });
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
      location.href = "/dashboard";
    } catch (err) { toast(err.message); }
  });
  const login = document.getElementById("login-form");
  if (login) login.addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(login);
    try {
      await api("/api/auth/login", { method: "POST", body: Object.fromEntries(fd.entries()) });
      location.href = "/dashboard";
    } catch (err) { toast(err.message); }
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
    await api("/api/auth/logout", { method: "POST" });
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
  }
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    if (banner && !dismissedRecently()) banner.hidden = false;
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
  initLogout();
  initInstall();
  if (page === "dashboard") initDashboard();
  if (page === "workloads") initWorkloads();
  if (page === "workload-detail") initWorkloadDetail();
  if (page === "schedule") initSchedule();
  if (page === "budgets") initBudgets();
  if (page === "alerts") initAlerts();
  if (page === "history") initHistory();
  if (page === "settings") initSettings();
});
