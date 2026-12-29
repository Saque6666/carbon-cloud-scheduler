// CarbonShift server-rendered page templates. Black + gold only.
// Every page gets the header (with nav + alerts badge) and footer.

import { loadPriceTable, INSTANCE_TYPES, REGIONS } from "./engine.mjs";
import { TIMEZONES } from "./timezone.mjs";

// Region <option> list generated from the engine's region table, so new
// regions appear in every select automatically.
function regionOptions(selected, { anyOption = false } = {}) {
  const opts = Object.values(REGIONS).map((r) =>
    `<option value="${r.id}"${r.id === selected ? " selected" : ""}>${r.label}</option>`).join("");
  return anyOption ? `<option value="any">Any region</option>${opts}` : opts;
}
function timezoneOptions(selected) {
  return TIMEZONES.map((tz) =>
    `<option value="${tz}"${tz === selected ? " selected" : ""}>${tz}</option>`).join("");
}

// Real AWS price table section for the home page. Built from the extracted
// AWS Price List table — never hand-written numbers.
function priceTableSection() {
  try {
    const table = loadPriceTable();
    const date = new Date(table.fetchedAt).toISOString().slice(0, 10);
    const rows = INSTANCE_TYPES.map((t) => {
      const cells = Object.keys(REGIONS).map((r) => {
        const v = table.prices?.[t]?.[r];
        return `<td class="num">${typeof v === "number" ? "$" + v.toFixed(4) : "—"}</td>`;
      }).join("");
      const meta = table.instanceTypes?.[t];
      const label = meta ? `${t} · ${meta.vcpus} vCPU · ${meta.memoryGiB} GiB` : t;
      return `<tr><td>${label}</td>${cells}</tr>`;
    }).join("");
    const heads = Object.values(REGIONS).map((r) => `<th>${r.name}</th>`).join("");
    const colgroup = `<colgroup><col style="width:190px">${Object.keys(REGIONS).map(() => "<col>").join("")}</colgroup>`;
    return `<p class="muted">On-demand Linux prices (USD per instance-hour) from the AWS Price List bulk data, fetched ${date}. Carbon intensity is live grid data only — regions without a live feed are never scheduled on invented numbers.</p>
<div class="table-wrap"><table class="table">${colgroup}<thead><tr><th>Instance type</th>${heads}</tr></thead><tbody>${rows}</tbody></table></div>
<p class="muted small">Source: AWS Price List Service — https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json. Energy use: 0.4 kWh per compute-hour. Prices change; re-fetch the table to refresh them.</p>`;
  } catch {
    return `<p class="muted">The real AWS price table could not be loaded. Prices are unavailable — CarbonShift will not schedule on invented numbers.</p>`;
  }
}

export const LOGO_SVG = `<svg class="logo-mark" viewBox="0 0 48 48" role="img" aria-label="CarbonShift logo"><circle cx="24" cy="24" r="22" fill="#0A0A0A" stroke="#C9A227" stroke-width="2"/><path d="M24 10a14 14 0 1 0 14 14" fill="none" stroke="#D4AF37" stroke-width="3" stroke-linecap="round"/><path d="M24 14v10l7 5" fill="none" stroke="#D4AF37" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><path d="M31 8l3 4-5 1z" fill="#C9A227"/><path d="M14 32c3-2 6-2 9 0" fill="none" stroke="#C9A227" stroke-width="2" stroke-linecap="round"/></svg>`;

// 3D logo markup: a WebGL canvas (logo3d.js) with the flat SVG as fallback.
// The wrapper shows the SVG until WebGL starts, then swaps to the canvas.
function logo3D(size) {
  return `<span class="logo-3d logo-3d-${size}"><canvas data-logo3d aria-hidden="true"></canvas>${LOGO_SVG.replace('class="logo-mark"', 'class="logo-fallback"')}</span>`;
}

export const HERO_ART = `<svg class="hero-art" viewBox="0 0 520 300" role="img" aria-label="Carbon-aware scheduling illustration">
<rect x="8" y="8" width="504" height="284" rx="18" fill="#111" stroke="#C9A227" stroke-width="1.5"/>
<circle cx="130" cy="120" r="72" fill="none" stroke="#C9A227" stroke-width="2"/>
<path d="M130 60a60 60 0 0 1 52 30" fill="none" stroke="#D4AF37" stroke-width="10" stroke-linecap="round"/>
<text x="130" y="128" text-anchor="middle" fill="#D4AF37" font-size="30" font-weight="700" font-family="Georgia, serif">✓</text>
<text x="130" y="152" text-anchor="middle" fill="#FAF9F6" font-size="12" letter-spacing="2">GREEN SCORE</text>
<rect x="240" y="56" width="230" height="46" rx="8" fill="#0A0A0A" stroke="#C9A227"/>
<text x="256" y="76" fill="#FAF9F6" font-size="13">Nightly backup · 3h</text>
<text x="256" y="94" fill="#D4AF37" font-size="12" textLength="200" lengthAdjust="spacingAndGlyphs">Moved to the greenest window</text>
<rect x="240" y="118" width="230" height="46" rx="8" fill="#0A0A0A" stroke="#C9A227"/>
<text x="256" y="138" fill="#FAF9F6" font-size="13">ML training run · 6h</text>
<text x="256" y="156" fill="#D4AF37" font-size="12" textLength="200" lengthAdjust="spacingAndGlyphs">Scheduled at the cleanest hour</text>
<rect x="240" y="180" width="230" height="46" rx="8" fill="#0A0A0A" stroke="#C9A227"/>
<text x="256" y="200" fill="#FAF9F6" font-size="13">Weekly report · 2h</text>
<text x="256" y="218" fill="#D4AF37" font-size="12" textLength="200" lengthAdjust="spacingAndGlyphs">Scored on real cost and carbon</text>
<path d="M60 250h400" stroke="#C9A227" stroke-width="1.5"/>
<path d="M60 250l40-18 40 8 40-26 40 10 40-22 40 6 40-16 40 4 40-10" fill="none" stroke="#D4AF37" stroke-width="2.5"/>
<circle cx="420" cy="196" r="5" fill="#D4AF37"/>
<text x="60" y="278" fill="#8a8a8a" font-size="11" textLength="440" lengthAdjust="spacingAndGlyphs">Carbon intensity falls at midday — work moves there.</text>
</svg>`;

export const EMPTY_ART = `<svg class="empty-art" viewBox="0 0 200 120" role="img" aria-label="No workloads yet"><rect x="10" y="10" width="180" height="100" rx="12" fill="#111" stroke="#C9A227"/><circle cx="100" cy="52" r="26" fill="none" stroke="#D4AF37" stroke-width="2"/><path d="M100 36v16l11 7" fill="none" stroke="#D4AF37" stroke-width="2.5" stroke-linecap="round"/><text x="100" y="100" text-anchor="middle" fill="#FAF9F6" font-size="12">Nothing scheduled yet</text></svg>`;

function header(user, unreadCount) {
  const nav = user
    ? `<a href="/dashboard">Dashboard</a><a href="/workloads">Workloads</a><a href="/schedule">Schedule</a><a href="/budgets">Budgets</a><a href="/alerts">Alerts${unreadCount ? ` <span class="badge" id="alert-badge">${unreadCount}</span>` : ""}</a><a href="/history">History</a><a href="/settings">Settings</a><a href="#" id="logout-link">Log out</a>`
    : `<a href="/#how">How it works</a><a href="/#pricing">Real AWS pricing</a><a href="/login">Log in</a><a class="btn btn-gold" href="/signup">Get started</a>`;
  return `<header class="site-header"><div class="wrap header-inner">
<a class="brand" href="/">${logo3D("sm")}<span>Carbon<strong>Shift</strong></span></a>
<nav class="main-nav">${nav}</nav></div></header>`;
}

function footer() {
  return `<footer class="site-footer"><div class="wrap footer-inner">
<div class="footer-brand">${LOGO_SVG}<span>Carbon<strong>Shift</strong></span></div>
<nav class="footer-nav"><a href="/">Home</a><a href="/dashboard">Dashboard</a><a href="/workloads">Workloads</a><a href="/budgets">Budgets</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/contact">Contact</a></nav>
<p class="footer-note">© ${new Date().getFullYear()} CarbonShift · SAQUE · Carbon-aware cloud workload scheduling. Prices are real AWS on-demand prices from the AWS Price List; carbon intensity is live grid data where available — regions without live data are never scheduled on invented numbers.</p>
</div></footer>`;
}

export function layout({ title, body, user = null, unreadCount = 0, page = "", description = "" }) {
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · CarbonShift</title><meta name="description" content="${description || "CarbonShift schedules cloud workloads when electricity is cheapest and cleanest."}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="manifest" href="/manifest.json"><meta name="theme-color" content="#0A0A0A">
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"><meta name="apple-mobile-web-app-title" content="CarbonShift">
<link rel="stylesheet" href="/style.css"></head>
<body data-page="${page}">
${header(user, unreadCount)}
<main class="wrap">${body}</main>
${footer()}
<div id="install-banner" class="install-banner" hidden><span>Install CarbonShift on this device for quick access.</span><button id="install-btn" class="btn btn-gold btn-sm">Install</button><button id="install-dismiss" class="btn btn-ghost btn-sm">Not now</button></div>
<div id="toast" class="toast" role="status" aria-live="polite"></div>
<script src="/logo3d.js" defer></script>
<script src="/app.js" defer></script>
</body></html>`;
}

export const pages = {
  home: (snapshot) => `
<section class="hero"><div class="hero-copy">
${logo3D("lg")}
<p class="eyebrow">Carbon &amp; cost-aware cloud scheduling</p>
<h1>Run cloud work when the grid is <span class="gold">cleanest</span> and <span class="gold">cheapest</span>.</h1>
<p class="lede">CarbonShift scores every hour of every region on cost and carbon, then moves your deferrable workloads — backups, reports, batch jobs, ML training — into the greenest windows before their deadlines. Urgent work runs now, in the lowest-carbon region available.</p>
<div class="hero-cta"><a class="btn btn-gold" href="/signup">Start scheduling free</a><a class="btn btn-outline" href="/#how">How it works</a></div>
<div class="hero-stats" id="live-snapshot">${snapshot}</div>
</div><div class="hero-visual">${HERO_ART}</div></section>
<section id="how" class="section"><h2>How it works</h2>
<div class="cards-3">
<div class="card"><h3>1 · Add a workload</h3><p>Tell CarbonShift what the job is, how long it runs, how many compute units it needs, and its deadline. Deferrable jobs get scheduled; urgent jobs run immediately.</p></div>
<div class="card"><h3>2 · Score every window</h3><p>For every hour until the deadline, in every region you allow, the engine computes real cost from AWS on-demand pricing and real CO₂ from live grid intensity — including the live UK 48-hour forecast for London — and combines them into a Green Score from 0 to 100. Regions with no live grid feed are excluded, never estimated.</p></div>
<div class="card"><h3>3 · Run greener, spend less</h3><p>The best window wins. You see the before-and-after cost and CO₂ for every job — always compared with running now in your default region — plus the cost and carbon components of its Green Score, monthly budgets, and alerts when you approach your limits.</p></div>
</div></section>
<section id="pricing" class="section"><h2>Real AWS pricing &amp; live carbon data</h2>
${priceTableSection()}
<p class="muted small">Carbon intensity varies through the day — it dips around midday with solar generation and peaks in the evening — so the same job can cost very different amounts of CO₂ depending on when it runs. CarbonShift reads that live, every five minutes, from the UK Carbon Intensity API for London (and from Electricity Maps for other regions when a key is configured).</p></section>
<section id="score" class="section"><h2>How the Green Score works</h2>
<div class="explain"><h3>One score, fully explainable</h3>
<p>Every candidate window gets a Green Score from 0 to 100 — <strong>50% cost score + 50% carbon score</strong>. The cost score is the percentage of the run-now cost that window saves; the carbon score is the percentage of the run-now CO₂ it avoids. So a score of 0 means scheduling gains nothing over running the job now, and a score of 100 would mean free and zero-carbon (the theoretical maximum — never reached in practice). The score and the savings shown next to it always agree, because they measure the same thing against the same baseline: running the job now in your default region (or, when that region has no live grid data, in the live region where running now is cheapest). Ties break to the lower cost, then the lower CO₂, then the earliest start. Every workload page shows the two components next to the score, so no number is a black box.</p>
<p><strong>Cost</strong> = duration × compute units × the real AWS on-demand price for the instance type in that region (AWS Price List — fetch date shown in the table above). <strong>CO₂</strong> = duration × compute units × 0.4 kWh per compute-hour × the live grid carbon intensity at that hour (UK Carbon Intensity API 48-hour forecast for London; Electricity Maps elsewhere when a key is set). <strong>Before/after</strong> compares the chosen window with running the job now in your default region — or, when that region has no live data, in the live region where running now is cheapest. The full formula and the trade-offs are in <a href="/schedule">Schedule</a> and in the repo's <code>docs/ALGORITHM.md</code>.</p></div></section>
<section id="tour" class="section"><h2>Take the two-minute tour</h2>
<div class="cards-3">
<div class="card"><h3>1 · Create an account</h3><p>Sign up in seconds — no card required. Six realistic example workflows (nightly backup, ETL batch, ML training, weekly report, log processing, data sync) are already there, labelled “Example”, ready to schedule or delete.</p></div>
<div class="card"><h3>2 · Pick a workload</h3><p>Open any workload to see every feasible window before its deadline, ranked by Green Score — with the cheapest window, the greenest window, and the chosen window shown side by side, each with its real cost and CO₂.</p></div>
<div class="card"><h3>3 · Schedule and verify</h3><p>Schedule it and the dashboard shows the before-and-after cost and CO₂, the daily cost and carbon-avoided charts, your budget usage, and an audit entry for the decision. Everything traces to the live data source named on the page.</p></div>
</div></section>
<section class="section cta-band"><h2>Stop paying peak prices for work that can wait.</h2><p>Create an account, add your first workload, and see its greenest window in seconds.</p><a class="btn btn-gold" href="/signup">Create a free account</a></section>`,

  signup: (error = "") => `
<section class="auth-page"><div class="auth-card">
<div class="auth-logo">${logo3D("md")}<span>Carbon<strong>Shift</strong></span></div>
<h1>Create your account</h1><p class="muted">Free. No card required. Your workloads stay private to your account.</p>
${error ? `<p class="form-error">${error}</p>` : ""}
<form id="signup-form" method="post" action="/api/auth/signup" novalidate>
<label>Name<input type="text" name="name" required autocomplete="name" placeholder="Your name"></label>
<label>Email<input type="email" name="email" required autocomplete="email" placeholder="you@example.com"></label>
<label>Password<input type="password" name="password" required minlength="12" autocomplete="new-password" placeholder="At least 12 characters, with an uppercase letter, a lowercase letter and a number"></label>
<label>Default region<select name="defaultRegion">${regionOptions("ap-southeast-1")}</select></label>
<label>Timezone<select name="timezone" id="signup-timezone">${timezoneOptions("UTC")}</select></label>
<button class="btn btn-gold btn-block" type="submit">Create account</button></form>
<p class="muted small">Already have an account? <a href="/login">Log in</a></p>
<p class="muted small">By creating an account you agree to the <a href="/terms">Terms</a> and <a href="/privacy">Privacy Policy</a>.</p>
</div></section>`,

  login: (error = "") => `
<section class="auth-page"><div class="auth-card">
<div class="auth-logo">${logo3D("md")}<span>Carbon<strong>Shift</strong></span></div>
<h1>Welcome back</h1><p class="muted">Log in to your CarbonShift account.</p>
${error ? `<p class="form-error">${error}</p>` : ""}
<form id="login-form" method="post" action="/api/auth/login" novalidate>
<label>Email<input type="email" name="email" required autocomplete="email" placeholder="you@example.com"></label>
<label>Password<input type="password" name="password" required autocomplete="current-password" placeholder="Your password"></label>
<button class="btn btn-gold btn-block" type="submit">Log in</button></form>
<p class="muted small"><a href="/forgot-password">Forgot your password?</a></p>
<p class="muted small">No account yet? <a href="/signup">Create one</a></p>
</div></section>`,

  forgotPassword: () => `
<section class="auth-page"><div class="auth-card">
<div class="auth-logo">${logo3D("md")}<span>Carbon<strong>Shift</strong></span></div>
<h1>Reset your password</h1><p class="muted">Enter the email address for your account and we'll send you a link to choose a new password.</p>
<form id="forgot-form" method="post" action="/api/auth/forgot-password" novalidate>
<label>Email<input type="email" name="email" required autocomplete="email" placeholder="you@example.com"></label>
<button class="btn btn-gold btn-block" type="submit">Send reset link</button></form>
<p class="form-error" id="forgot-error" hidden></p>
<div id="forgot-done" hidden><p class="form-ok">Check your inbox — if an account exists for that email, we've sent a password-reset link. Open the link in the email to choose a new password, then log in with it.</p><p class="muted small">No email after a few minutes? Check your spam folder, or <a href="/forgot-password">try again</a>.</p></div>
<p class="muted small">Remembered your password? <a href="/login">Log in</a></p>
</div></section>`,

  dashboard: () => `
<section class="page-head"><h1>Dashboard</h1><p class="muted">Your savings, your workloads, your greenest windows — at a glance.</p>
<p class="muted" id="org-line"></p>
<p id="verify-note" class="source-note" hidden>Your email is not verified yet — scheduling is paused until you verify. Check your inbox for the verification link, or <button class="btn btn-gold btn-sm" id="resend-verify-btn" type="button">resend the verification email</button></p>
<p class="muted small">All savings below are compared with running now in your default region — or, when that region has no live grid data, in the region the job was scheduled in.</p></section>
<section class="stat-grid" id="dashboard-stats"><div class="stat-card"><span class="stat-label">Money saved</span><span class="stat-value" id="stat-money">—</span></div>
<div class="stat-card"><span class="stat-label">CO₂ avoided</span><span class="stat-value" id="stat-co2">—</span></div>
<div class="stat-card"><span class="stat-label">Workloads scheduled</span><span class="stat-value" id="stat-scheduled">—</span></div>
<div class="stat-card"><span class="stat-label">Average Green Score</span><span class="stat-value" id="stat-score">—</span></div></section>
<p id="carbon-source-note" class="source-note"></p>
<section class="section"><h2>Cost trend &amp; carbon avoided</h2>
<div class="charts"><div class="chart-card"><h3>Cost per day (USD)</h3><div id="chart-cost" class="chart"></div></div>
<div class="chart-card"><h3>CO₂ avoided per day (g)</h3><div id="chart-co2" class="chart"></div></div></div></section>
<section class="section"><h2>Your workloads</h2>
<div id="dashboard-workloads"><p class="muted">Loading…</p></div>
<p><a class="btn btn-gold" href="/workloads">Add a workload</a></p></section>`,

  workloads: () => `
<section class="page-head"><h1>Workloads</h1><p class="muted">Everything you have queued, scheduled, or completed. Example workflows are labelled “Example” — they are realistic production jobs, not your own, and can be deleted.</p></section>
<section class="section"><h2>Add a workload</h2>
<form id="workload-form" class="form-grid">
<label>Name<input type="text" name="name" required placeholder="e.g. Nightly database backup"></label>
<label>Type<select name="type"><option value="backup">Backup</option><option value="batch">Batch</option><option value="report">Report</option><option value="sync">Sync</option><option value="ml-training">ML training</option><option value="other">Other</option></select></label>
<label>Class<select name="class" id="wl-class"><option value="deferrable">Deferrable — schedule in the greenest window</option><option value="urgent">Urgent — run now in the lowest-carbon region</option></select></label>
<label>Duration (hours)<input type="number" name="durationHours" required min="0.5" max="72" step="0.5" value="2"></label>
<label id="deadline-field">Deadline<input type="datetime-local" name="deadline" id="wl-deadline"></label>
<label>Compute units<input type="number" name="computeUnits" min="1" max="64" step="1" value="1"></label>
<label>Instance type<select name="instanceType"><option value="t3.small">t3.small · 2 vCPU · 2 GiB</option><option value="t3.medium" selected>t3.medium · 2 vCPU · 4 GiB</option><option value="c5.large">c5.large · 2 vCPU · 4 GiB</option><option value="m5.large">m5.large · 2 vCPU · 8 GiB</option><option value="r5.large">r5.large · 2 vCPU · 16 GiB</option><option value="g4dn.xlarge">g4dn.xlarge · 4 vCPU · 16 GiB · GPU</option></select></label>
<label>Notes (optional)<input type="text" name="notes" placeholder="e.g. Must finish before the 08:00 refresh"></label>
<label>Region preference<select name="regionPreference">${regionOptions("any", { anyOption: true })}</select></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Add workload</button></div>
<p class="form-error" id="workload-error" hidden></p>
</form></section>
<section class="section"><h2>All workloads</h2><div id="workload-list"><p class="muted">Loading…</p></div></section>`,

  workloadDetail: (id) => `
<section class="page-head"><h1>Workload</h1><p class="muted"><a href="/workloads">← Back to workloads</a></p></section>
<div id="workload-detail" data-id="${id}"><p class="muted">Loading…</p></div>
<section class="section"><h2>Candidate windows</h2><p class="muted">Every feasible window before the deadline, scored by the engine. The best window is highlighted.</p><div id="windows-list"><p class="muted">Loading…</p></div></section>`,

  schedule: () => `
<section class="page-head"><h1>Schedule / Queue</h1><p class="muted">Candidate windows for each deferrable workload, with Green Scores. Pick a window or let the engine choose the best. Savings are compared with running now in your default region.</p></section>
<p id="carbon-source-note" class="source-note"></p>
<div id="schedule-list"><p class="muted">Loading…</p></div>`,

  budgets: () => `
<section class="page-head"><h1>Budgets</h1><p class="muted">Monthly money and carbon budgets. Usage is computed from your scheduled and completed workloads. Alerts fire at 80% (warning) and 100% (exceeded).</p></section>
<section class="section"><div id="budget-view"><p class="muted">Loading…</p></div></section>
<section class="section"><h2>Edit budgets</h2>
<form id="budget-form" class="form-grid">
<label>Monthly money budget (USD)<input type="number" name="moneyBudgetUsd" min="0" step="1" required></label>
<label>Monthly carbon budget (kg CO₂)<input type="number" name="carbonBudgetKg" min="0" step="1" required></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Save budgets</button></div>
<p class="form-error" id="budget-error" hidden></p></form></section>`,

  alerts: () => `
<section class="page-head"><h1>Alerts</h1><p class="muted">Budget warnings, budget exceeded notices, and rescheduling notices.</p>
<p><button class="btn btn-outline btn-sm" id="mark-all-read">Mark all as read</button></p></section>
<div id="alert-list"><p class="muted">Loading…</p></div>`,

  history: () => `
<section class="page-head"><h1>History</h1><p class="muted">Every workload and scheduling event on your account, newest first.</p></section>
<div id="history-list"><p class="muted">Loading…</p></div>
<section class="section"><h2>Audit log</h2><p class="muted">Every scheduling decision CarbonShift made on your behalf — who, what and when. Audit entries are kept with your account and deleted if you delete it.</p>
<p><a class="btn btn-outline btn-sm" href="/api/export.csv">Download savings report (CSV)</a></p>
<div id="audit-list"><p class="muted">Loading…</p></div></section>`,

  settings: () => `
<section class="page-head"><h1>Settings</h1><p class="muted">Your profile, password, data, and account.</p></section>
<section class="section"><h2>Profile</h2>
<form id="profile-form" class="form-grid">
<label>Name<input type="text" name="name" id="profile-name" required></label>
<label>Default region<select name="defaultRegion" id="profile-region">${regionOptions("ap-southeast-1")}</select></label>
<label>Timezone<select name="timezone" id="profile-timezone">${timezoneOptions("UTC")}</select></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Save profile</button></div></form></section>
<section class="section"><h2>Organisation</h2>
<p class="muted">Your company and team. The company name appears on your dashboard and in exported reports.</p>
<form id="org-form" class="form-grid">
<label>Company name<input type="text" name="companyName" id="org-company" maxlength="120" placeholder="e.g. Acme Corp"></label>
<label>Department / team<input type="text" name="department" id="org-department" maxlength="120" placeholder="e.g. Platform Engineering"></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Save organisation</button></div>
<p class="form-error" id="org-error" hidden></p></form></section>
<section class="section"><h2>Change password</h2>
<form id="password-form" class="form-grid">
<label>Current password<input type="password" name="currentPassword" required autocomplete="current-password"></label>
<label>New password<input type="password" name="newPassword" required minlength="12" autocomplete="new-password" placeholder="At least 12 characters, with an uppercase letter, a lowercase letter and a number"></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Change password</button></div>
<p class="form-error" id="password-error" hidden></p></form></section>
<section class="section"><h2>Your data</h2>
<p><button class="btn btn-outline" id="export-btn">Download my data (JSON)</button>
<button class="btn btn-outline" id="export-csv-btn">Download savings report (CSV)</button>
<button class="btn btn-outline" id="reset-sample-btn">Reset example workflows</button></p>
<p class="muted small">Export downloads all of your workloads, budgets, alerts, and history as JSON. Reset example workflows removes all example workflows and re-seeds the original six. Your own workloads are kept.</p></section>
<section class="section danger-zone"><h2>Delete account</h2>
<p>This permanently deletes your account, all workloads, budgets, and alerts. This cannot be undone.</p>
<button class="btn btn-danger" id="delete-account-btn">Delete my account</button></section>`,

  privacy: () => `
<section class="page-head"><h1>Privacy Policy</h1><p class="muted">Last updated: 29 December 2026</p></section>
<section class="prose">
<p>CarbonShift is a carbon- and cost-aware cloud workload scheduling service. This policy explains what we collect and why.</p>
<h2>What we collect</h2><p>When you create an account we collect your name, email address, and a password. Passwords are never stored in plain text — they are hashed with scrypt before storage. We also store the workloads you create (names, types, durations, deadlines, regions), the schedules the engine produces for them, your monthly budgets, and the alerts generated for your account.</p>
<h2>How we use it</h2><p>Your data is used only to operate CarbonShift for you: to authenticate you, to schedule your workloads, to compute your budget usage, and to show you alerts and history. Your workloads and schedules are visible only to your account — other users cannot see them.</p>
<h2>Cookies</h2><p>We use a single HttpOnly session cookie to keep you logged in for up to 30 days. It contains only a random session token. No advertising or tracking cookies are used.</p>
<h2>Third-party services</h2><p>CarbonShift fetches public grid carbon intensity from the UK Carbon Intensity API (for London) and, when configured, from Electricity Maps. Those requests contain no personal data. Workload data is stored in a private Vercel Blob store (or, in local development only, in local JSON files).</p>
<h2>Your rights</h2><p>You can export all of your data as JSON from Settings, reset your example workflows, or delete your account entirely from Settings. Deleting your account removes your user record, workloads, budgets, and alerts.</p>
<h2>Contact</h2><p>Questions about this policy: use the <a href="/contact">Contact page</a>.</p></section>`,

  terms: () => `
<section class="page-head"><h1>Terms of Service</h1><p class="muted">Last updated: 29 December 2026</p></section>
<section class="prose">
<p>By using CarbonShift you agree to these terms.</p>
<h2>The service</h2><p>CarbonShift schedules cloud workloads into windows that the engine scores on cost and carbon intensity. Scheduling recommendations are based on real AWS on-demand prices from the AWS Price List and live grid carbon intensity (labelled as live in the app). Prices and grid data are indicative, not a quote from any cloud provider, and actual cloud costs and emissions depend on your own cloud account and usage.</p>
<h2>Your account</h2><p>You are responsible for keeping your password secret and for the workloads you create. You must not use the service to schedule work you do not have the right to run, or to interfere with other users.</p>
<h2>Availability</h2><p>CarbonShift is provided as-is. Live carbon data depends on third-party public APIs and may be temporarily unavailable; when it is, the app says so and pauses scheduling rather than scheduling on invented numbers.</p>
<h2>Liability</h2><p>To the maximum extent permitted by law, CarbonShift is not liable for cloud charges, missed deadlines, or any other loss arising from scheduling decisions. Always confirm a schedule against your own cloud billing and deadlines.</p>
<h2>Changes</h2><p>These terms may change; the date above shows the latest version.</p></section>`,

  contact: () => `
<section class="page-head"><h1>Contact &amp; About</h1></section>
<section class="prose">
<p>CarbonShift is a carbon- and cost-aware cloud workload scheduling system for teams that run cloud workloads at scale. It scores every hour of every region on cost and carbon, and moves deferrable cloud work — backups, reports, batch jobs, ML training — into the greenest windows before their deadlines.</p>
<h2>What it does</h2><p>Real scheduling engine with real AWS on-demand prices for eleven cloud regions, live UK grid data (current + 48-hour forecast) for London and live RTE éCO2mix data for Paris, monthly money and carbon budgets with alerts, per-user accounts with scrypt-hashed passwords, and persistent storage. Regions without live grid data are never scheduled on invented numbers.</p>
<h2>Get in touch</h2>
<form id="contact-form" class="form-grid">
<label>Name<input type="text" name="name" required></label>
<label>Email<input type="email" name="email" required></label>
<label>Message<textarea name="message" rows="5" required placeholder="How can we help?"></textarea></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Send message</button></div>
<p class="form-ok" id="contact-ok" hidden>Thanks — your message has been noted. We will get back to you by email.</p></form>
</section>`,
};
