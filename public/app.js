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
  return new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function regionLabel(id) {
  return { "ap-south-1": "ap-south-1 · Mumbai", "eu-west-1": "eu-west-1 · Ireland", "us-east-1": "us-east-1 · N. Virginia", "eu-west-2": "eu-west-2 · London", "ap-southeast-1": "ap-southeast-1 · Singapore" }[id] || id;
}

function sourceNoteHTML(carbon) {
  if (!carbon) return "";
  const live = Object.entries(carbon.values || {}).filter(([, v]) => v.source !== "reference");
  if (carbon.liveAvailable && live.length) {
    return `Live grid data available: ${live.map(([r, v]) => `${regionLabel(r)} — ${v.intensity} gCO₂/kWh (${v.source === "live-uk" ? "live UK grid" : "live Electricity Maps"})`).join(" · ")}. All other regions use reference data.`;
  }
  return "Live data unavailable — showing reference data. Reference carbon intensities and reference pricing are estimates, not live grid or cloud-provider quotes.";
}

function workloadCard(w, { showSchedule = true } = {}) {
  const win = w.scheduledWindow;
  const savings = (w.status === "scheduled" || w.status === "completed") && w.moneySaved !== null
    ? `<p><strong>Saved vs running now:</strong> $${Number(w.moneySaved).toFixed(2)} · ${Number(w.co2AvoidedG).toFixed(1)} g CO₂ avoided · <span class="score-pill">Green Score ${w.greenScore}</span></p>
       <p class="muted small">Green Score ${w.greenScore} = cost ${w.costScore ?? "—"}/100 · carbon ${w.carbonScore ?? "—"}/100 (50% cost + 50% carbon). Before/after is compared with running now in your default region.</p>
       <p class="muted small">Before: $${Number(w.costNow).toFixed(2)} · ${Number(w.co2NowG).toFixed(1)} g CO₂ &nbsp;→&nbsp; After: $${Number(w.costScheduled).toFixed(2)} · ${Number(w.co2ScheduledG).toFixed(1)} g CO₂</p>`
    : "";
  return `<article class="workload-row">
    <h3>${esc(w.name)} ${w.sample ? '<span class="tag-sample">Sample</span>' : ""} <span class="status status-${w.status}">${w.status}</span></h3>
    <p class="workload-meta">${esc(w.type)} · ${esc(w.class)} · ${w.durationHours}h · ${w.computeUnits} compute unit(s) · ${w.regionPreference === "any" ? "any region" : regionLabel(w.regionPreference)} · deadline ${w.deadline ? fmtDate(w.deadline) : "none (urgent)"}</p>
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
    const d = await api("/api/dashboard");
    document.getElementById("stat-money").textContent = `$${d.totals.moneySaved.toFixed(2)}`;
    document.getElementById("stat-co2").textContent = `${d.totals.co2AvoidedG.toFixed(0)} g`;
    document.getElementById("stat-scheduled").textContent = String(d.totals.scheduledCount);
    document.getElementById("stat-score").textContent = d.totals.avgGreenScore === null ? "—" : String(d.totals.avgGreenScore);
    const note = document.getElementById("carbon-source-note");
    if (note) note.textContent = sourceNoteHTML(d.carbon);
    barChart(document.getElementById("chart-cost"), d.daily, { valueKey: "cost", label: "Scheduled cost per day", unit: " USD" });
    barChart(document.getElementById("chart-co2"), d.daily, { valueKey: "co2Avoided", label: "CO₂ avoided per day", unit: " g" });
    const box = document.getElementById("dashboard-workloads");
    if (d.workloads.length === 0) {
      box.innerHTML = `<div class="empty-state"><p>No workloads yet. Add your first one and CarbonShift will find its greenest window.</p></div>`;
    } else {
      box.innerHTML = `<div class="table-wrap"><table class="table"><thead><tr><th>Workload</th><th>Status</th><th class="num">Money saved</th><th class="num">CO₂ avoided</th><th class="num">Green Score</th><th class="num">Cost / Carbon</th></tr></thead><tbody>
      ${d.workloads.map((w) => `<tr><td><a href="/workloads/${w.id}">${esc(w.name)}</a>${w.sample ? ' <span class="tag-sample">Sample</span>' : ""}</td><td>${w.status}</td><td class="num">${w.moneySaved === null ? "—" : "$" + Number(w.moneySaved).toFixed(2)}</td><td class="num">${w.co2AvoidedG === null ? "—" : Number(w.co2AvoidedG).toFixed(0) + " g"}</td><td class="num">${w.greenScore === null ? "—" : w.greenScore}</td><td class="num">${w.costScore === null ? "—" : w.costScore + " / " + w.carbonScore}</td></tr>`).join("")}
      </tbody></table></div><p class="muted small">Savings are compared with running now in your default region. Green Score = 50% cost score + 50% carbon score.</p>`;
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
  // Default deadline: tomorrow, same time.
  const dl = document.getElementById("wl-deadline");
  if (dl && !dl.value) {
    const t = new Date(Date.now() + 24 * 3600_000);
    dl.value = t.toISOString().slice(0, 16);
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
    else if (body.deadline) body.deadline = new Date(body.deadline).toISOString();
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
    winBox.innerHTML = `<p class="muted small">Showing the top ${windows.length} of ${totalWindows} candidate windows, best first. Each Green Score is shown with its two components — cost score and carbon score (50% each) — so you can see whether a window wins on price, on carbon, or on both. ${liveAvailable ? "Live grid data is in use where available." : "Live data unavailable — showing reference data."}</p>` +
      windows.map((w, i) => `<article class="workload-row ${i === 0 ? "window-best" : ""}">
        <h3>${i === 0 ? "Best window · " : ""}${regionLabel(w.region)} <span class="score-pill">Green Score ${w.greenScore}</span></h3>
        <p class="workload-meta">${fmtDate(w.startISO)} → ${fmtDate(w.endISO)} · cost $${w.cost.toFixed(2)} · ${w.co2G.toFixed(1)} g CO₂</p>
        <p class="muted small">Cost score ${w.costScore}/100 · Carbon score ${w.carbonScore}/100 — the window's cost and carbon ranked against all ${totalWindows} candidate windows.</p>
      </article>`).join("");
  } catch (e) {
    box.innerHTML = `<p class="form-error">${esc(e.message)}</p>`;
    winBox.innerHTML = "";
  }
}

async function initSchedule() {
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
      html += `<article class="workload-row"><h3>${esc(w.name)} ${w.sample ? '<span class="tag-sample">Sample</span>' : ""} <span class="status status-${w.status}">${w.status}</span></h3>
      <p class="workload-meta">${w.durationHours}h · deadline ${fmtDate(w.deadline)} · ${totalWindows} candidate windows</p>
      ${w.scheduledWindow ? `<p><strong>Currently scheduled:</strong> ${regionLabel(w.scheduledWindow.region)} · ${fmtDate(w.scheduledWindow.startISO)} · <span class="score-pill">Green Score ${w.greenScore}</span></p>` : ""}
      ${top.length ? `<table class="table"><thead><tr><th>Window</th><th>Region</th><th class="num">Cost</th><th class="num">CO₂</th><th class="num">Cost score</th><th class="num">Carbon score</th><th class="num">Green Score</th></tr></thead><tbody>
      ${top.map((c) => `<tr><td>${fmtDate(c.startISO)}</td><td>${regionLabel(c.region)}</td><td class="num">$${c.cost.toFixed(2)}</td><td class="num">${c.co2G.toFixed(0)} g</td><td class="num">${c.costScore}</td><td class="num">${c.carbonScore}</td><td class="num">${c.greenScore}</td></tr>`).join("")}</tbody></table>
      <p class="muted small">Green Score = 50% cost score + 50% carbon score. Savings are compared with running now in your default region.</p>` : `<p class="form-error">No feasible window before the deadline.</p>`}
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
}

async function initSettings() {
  try {
    const { user } = await api("/api/auth/me");
    document.getElementById("profile-name").value = user.name;
    document.getElementById("profile-region").value = user.defaultRegion;
  } catch (e) { toast(e.message); }
  document.getElementById("profile-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      await api("/api/auth/me", { method: "PUT", body: { name: fd.get("name"), defaultRegion: fd.get("defaultRegion") } });
      toast("Profile saved");
    } catch (err) { toast(err.message); }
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
  document.getElementById("reset-sample-btn").addEventListener("click", async () => {
    if (!confirm("Remove all sample workloads and re-seed the original five? Your own workloads are kept.")) return;
    try { await api("/api/settings/reset-sample", { method: "POST" }); toast("Sample data reset"); }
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

function initAuthForms() {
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
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferred = e;
    if (banner) banner.hidden = false;
  });
  document.getElementById("install-btn")?.addEventListener("click", async () => {
    if (!deferred) return;
    deferred.prompt();
    await deferred.userChoice;
    deferred = null;
    if (banner) banner.hidden = true;
  });
  document.getElementById("install-dismiss")?.addEventListener("click", () => { if (banner) banner.hidden = true; });
  if ("serviceWorker" in navigator) {
    navigator.serviceWorker.register("/sw.js").catch(() => {});
  }
}

document.addEventListener("DOMContentLoaded", () => {
  initAuthForms();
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
