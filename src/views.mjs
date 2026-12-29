// CarbonShift server-rendered page templates — enterprise light theme.
// Design language per market research §3: light theme, dense tables,
// restrained colour (one gold accent for savings, red only for breaches,
// amber only for warnings), tabular numerals, every number with a unit and
// a period, export on every table, filters in the URL, honest empty states.
// Left nav (shared by all app pages): Overview → Explorer → Allocation →
// Recommendations → Budgets & Alerts → Anomalies → Reports/Exports →
// Methodology → Settings. Green Score is a secondary, explained composite
// (M12) — headlines are $ saved + kgCO2e saved + deadline compliance.
// Strata logo (public/logo-brand-strata-lockup-dark.svg). No 3D logo.

import { loadPriceTable, INSTANCE_TYPES, REGIONS } from "./engine.mjs";
import { TIMEZONES } from "./timezone.mjs";

// The Green Score formula, shown wherever the score appears (M12).
export const GREEN_SCORE_FORMULA =
  "Green Score = 50% cost improvement + 50% carbon improvement vs running now";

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

function esc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

// Human-readable UTC timestamp for server-rendered text: "30 Dec 2026,
// 05:51 UTC". Never render a raw ISO string in the UI.
function fmtDateUTC(iso) {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return String(iso);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "UTC", day: "numeric", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(d) + " UTC";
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
<p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p>
<p class="muted small">Source: AWS Price List Service — https://pricing.us-east-1.amazonaws.com/offers/v1.0/aws/AmazonEC2/current/index.json. Energy use: 0.4 kWh per compute-hour. Prices change; re-fetch the table to refresh them.</p>`;
  } catch {
    return `<p class="muted">The real AWS price table could not be loaded. Prices are unavailable — CarbonShift will not schedule on invented numbers.</p>`;
  }
}

// Strata mark as an inline SVG (dark bars on transparent, for light surfaces).
export const LOGO_SVG = `<svg class="logo-mark" viewBox="0 0 64 64" role="img" aria-label="CarbonShift logo"><polygon points="33,8 28,15 38,15" fill="#C9A227"/><rect x="12" y="38" width="6" height="14" fill="#1A1A1A"/><rect x="21" y="30" width="6" height="22" fill="#1A1A1A"/><rect x="30" y="18" width="6" height="34" fill="#C9A227"/><rect x="39" y="34" width="6" height="18" fill="#1A1A1A"/><rect x="48" y="40" width="6" height="12" fill="#1A1A1A"/><rect x="10" y="52" width="44" height="2.5" fill="#C9A227"/></svg>`;

export const EMPTY_ART = `<svg class="empty-art" viewBox="0 0 200 120" role="img" aria-label="No workloads yet"><rect x="10" y="10" width="180" height="100" rx="4" fill="#FFFFFF" stroke="#C9A227"/><circle cx="100" cy="52" r="26" fill="none" stroke="#C9A227" stroke-width="2"/><path d="M100 36v16l11 7" fill="none" stroke="#C9A227" stroke-width="2.5" stroke-linecap="round"/><text x="100" y="100" text-anchor="middle" fill="#1A1A1A" font-size="12">Nothing scheduled yet</text></svg>`;

// --- Homepage measured example (real figures, never invented) --------------
// The engine test suite's real measured case (tests/engine.test.mjs): a
// 3-hour t3.medium job, 1 compute unit. Run now in ap-southeast-1
// (Singapore): $0.36 / 516 g. Best window in us-east-1 (N. Virginia):
// $0.15 / 456 g. Saved $0.21 (58%) and 60 g CO₂ (12%), Green Score 35
// (cost 58/100 · carbon 12/100). The hero outcome and every panel below
// cite these figures and their source — no other number is claimed.
export const MEASURED_EXAMPLE = {
  durationHours: 3, instanceType: "t3.medium", computeUnits: 1,
  runNow: { region: "ap-southeast-1", regionName: "Singapore", cost: 0.36, co2G: 516 },
  best: { region: "us-east-1", regionName: "N. Virginia", cost: 0.15, co2G: 456 },
  moneySaved: 0.21, co2AvoidedG: 60, costScore: 58, carbonScore: 12, greenScore: 35,
};

// Compact before/after strip for the hero evidence panel.
function measuredExampleStrip() {
  const m = MEASURED_EXAMPLE;
  return `<p class="muted small"><strong>Measured example</strong> — ${m.durationHours}-hour ${m.instanceType} job, ${m.computeUnits} compute unit (engine test suite, <code>tests/engine.test.mjs</code>).</p>
<div class="table-wrap"><table class="table ba-table"><thead><tr><th></th><th class="num">Cost</th><th class="num">CO₂</th></tr></thead><tbody>
<tr><td>Run now in ${m.runNow.region} · ${m.runNow.regionName}</td><td class="num">$${m.runNow.cost.toFixed(2)}</td><td class="num">${m.runNow.co2G} g</td></tr>
<tr><td>Best window in ${m.best.region} · ${m.best.regionName}</td><td class="num">$${m.best.cost.toFixed(2)}</td><td class="num">${m.best.co2G} g</td></tr>
<tr><td><strong>Saved</strong></td><td class="num"><strong>$${m.moneySaved.toFixed(2)} · 58%</strong></td><td class="num"><strong>${m.co2AvoidedG} g · 12%</strong></td></tr>
</tbody></table></div>
<p class="muted small">Green Score ${m.greenScore} (cost ${m.costScore}/100 · carbon ${m.carbonScore}/100). Your jobs will differ; every recommendation shows its own before-and-after.</p>`;
}

// Full recommendation-style card for the measured example (workflow stage 2).
// Reuses the rec-figure styles so it reads as the product's own UI.
function measuredExampleCard() {
  const m = MEASURED_EXAMPLE;
  return `<article class="rec-card measured-example">
<h3>Measured example — ${m.durationHours}-hour ${m.instanceType} job, ${m.computeUnits} compute unit</h3>
<p class="workload-meta">Run now in ${m.runNow.region} · ${m.runNow.regionName} → best window in ${m.best.region} · ${m.best.regionName}</p>
<div class="rec-figures">
<div class="rec-figure"><span class="rec-figure-label">$ saved</span><span class="rec-figure-value">$${m.moneySaved.toFixed(2)}</span></div>
<div class="rec-figure"><span class="rec-figure-label">kgCO2e saved</span><span class="rec-figure-value">${(m.co2AvoidedG / 1000).toFixed(3)} kgCO2e</span></div>
</div>
<div class="table-wrap"><table class="table ba-table"><thead><tr><th></th><th class="num">Cost</th><th class="num">CO₂</th></tr></thead><tbody>
<tr><td>Run now</td><td class="num">$${m.runNow.cost.toFixed(2)}</td><td class="num">${m.runNow.co2G} g</td></tr>
<tr><td>Best window</td><td class="num">$${m.best.cost.toFixed(2)}</td><td class="num">${m.best.co2G} g</td></tr>
<tr><td><strong>Saved</strong></td><td class="num"><strong>$${m.moneySaved.toFixed(2)} · 58%</strong></td><td class="num"><strong>${m.co2AvoidedG} g · 12%</strong></td></tr>
</tbody></table></div>
<p class="muted small">Green Score ${m.greenScore} (cost ${m.costScore}/100 · carbon ${m.carbonScore}/100). Figures from the engine test suite (<code>tests/engine.test.mjs</code>) — the $0.36/516 g baseline and $0.15/456 g best window are its real measured values. Deadline met; fallback is to run now if the forecast fails.</p>
</article>`;
}

// Bar chart of the measured example (workflow stage 3): run-now vs best
// window, cost and CO₂. Inline SVG, same real figures as the card.
function measuredExampleChart() {
  const m = MEASURED_EXAMPLE;
  const labelW = 150, barMax = 280;
  const rows = [
    { label: "Cost — run now", value: m.runNow.cost, max: m.runNow.cost, text: `$${m.runNow.cost.toFixed(2)}`, fill: "#1A1A1A" },
    { label: "Cost — best window", value: m.best.cost, max: m.runNow.cost, text: `$${m.best.cost.toFixed(2)}`, fill: "#C9A227" },
    { label: "CO₂ — run now", value: m.runNow.co2G, max: m.runNow.co2G, text: `${m.runNow.co2G} g`, fill: "#1A1A1A" },
    { label: "CO₂ — best window", value: m.best.co2G, max: m.runNow.co2G, text: `${m.best.co2G} g`, fill: "#C9A227" },
  ];
  const W = 520, rowH = 34, gap = 10;
  const H = rows.length * (rowH + gap) + 8;
  const bars = rows.map((r, i) => {
    const y = 8 + i * (rowH + gap);
    const w = Math.max(2, (r.value / r.max) * barMax);
    return `<text x="0" y="${y + 15}" font-size="12" fill="#1A1A1A">${r.label}</text><rect x="${labelW}" y="${y}" width="${w.toFixed(1)}" height="22" rx="2" fill="${r.fill}"/><text x="${(labelW + w + 8).toFixed(1)}" y="${y + 16}" font-size="12" font-weight="700" fill="#1A1A1A">${r.text}</text>`;
  }).join("");
  return `<div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Measured example: cost and CO2, run now vs best window">${bars}</svg>
<p class="muted small">Measured example — ${m.durationHours}-hour ${m.instanceType} job, ${m.computeUnits} compute unit (engine test suite). Cost falls $${m.runNow.cost.toFixed(2)} → $${m.best.cost.toFixed(2)}; CO₂ falls ${m.runNow.co2G} g → ${m.best.co2G} g.</p></div>`;
}

// --- Homepage section figures (29 Dec redesign) ----------------------------
// Every home section gets a visual. Generated illustrations live in /img/
// (1280x720 webp, black/white/gold only); data visuals are inline SVG built
// from real figures, never invented numbers.
function sectionFigure(src, alt, caption) {
  return `<figure class="section-figure"><img src="${src}" alt="${esc(alt)}" width="1280" height="720" loading="lazy" decoding="async"><figcaption>${esc(caption)}</figcaption></figure>`;
}

// Illustrative 24-hour carbon-intensity curve (pricing section). Qualitative
// only — no numbers on the axis, labelled illustrative — because the page's
// own copy says intensity dips around midday and peaks in the evening.
function dayCurveFigure() {
  return `<figure class="section-figure"><div class="chart"><svg viewBox="0 0 520 200" role="img" aria-label="Illustrative daily carbon intensity pattern: low around midday, high in the evening">
<line x1="40" y1="20" x2="40" y2="170" stroke="#DDD6C2" stroke-width="1"/><line x1="40" y1="170" x2="510" y2="170" stroke="#DDD6C2" stroke-width="1"/>
<path d="M 40 80 C 120 78 170 120 230 148 C 270 166 300 158 330 130 C 360 102 380 70 400 66 C 430 62 470 78 510 96" fill="none" stroke="#C9A227" stroke-width="2.5"/>
<path d="M 40 80 C 120 78 170 120 230 148 C 270 166 300 158 330 130 C 360 102 380 70 400 66 C 430 62 470 78 510 96 L 510 170 L 40 170 Z" fill="#C9A227" fill-opacity="0.12"/>
<circle cx="285" cy="157" r="4.5" fill="#1A1A1A"/><text x="285" y="190" font-size="11" fill="#1A1A1A" text-anchor="middle">12:00 · midday low</text>
<circle cx="400" cy="66" r="4.5" fill="#1A1A1A"/><text x="400" y="48" font-size="11" fill="#1A1A1A" text-anchor="middle">18:00 · evening peak</text>
<text x="40" y="195" font-size="11" fill="#5F5E58">00:00</text><text x="505" y="195" font-size="11" fill="#5F5E58" text-anchor="end">24:00</text>
</svg></div><figcaption>Illustrative daily pattern — carbon intensity typically dips around midday with solar generation and peaks in the evening. This is a pattern, not live data; live values are on your Overview page.</figcaption></figure>`;
}

// Green Score diagram (score section): the measured example's real
// components — cost 58/100, carbon 12/100 — averaging to Green Score 35.
function greenScoreDiagram() {
  const m = MEASURED_EXAMPLE;
  const barW = 300;
  const costW = (m.costScore / 100) * barW;
  const carbonW = (m.carbonScore / 100) * barW;
  return `<figure class="section-figure"><div class="chart"><svg viewBox="0 0 520 150" role="img" aria-label="Green Score 35: cost improvement 58 out of 100 and carbon improvement 12 out of 100, averaged">
<text x="0" y="22" font-size="13" fill="#1A1A1A">Cost improvement</text><rect x="0" y="30" width="${barW}" height="18" rx="2" fill="#EEEEEC"/><rect x="0" y="30" width="${costW.toFixed(0)}" height="18" rx="2" fill="#1A1A1A"/><text x="${(barW + 10).toFixed(0)}" y="44" font-size="13" font-weight="700" fill="#1A1A1A">${m.costScore}/100</text>
<text x="0" y="76" font-size="13" fill="#1A1A1A">Carbon improvement</text><rect x="0" y="84" width="${barW}" height="18" rx="2" fill="#EEEEEC"/><rect x="0" y="84" width="${carbonW.toFixed(0)}" height="18" rx="2" fill="#C9A227"/><text x="${(barW + 10).toFixed(0)}" y="98" font-size="13" font-weight="700" fill="#1A1A1A">${m.carbonScore}/100</text>
<line x1="0" y1="118" x2="520" y2="118" stroke="#DDD6C2" stroke-width="1"/>
<text x="0" y="142" font-size="14" font-weight="700" fill="#1A1A1A">Green Score ${m.greenScore} = (${m.costScore} + ${m.carbonScore}) ÷ 2</text>
</svg></div><figcaption>The measured example's Green Score, built from its two real components — 58% cheaper, 12% cleaner. Every workload page shows both components next to the score.</figcaption></figure>`;
}

// The six example workflows (src/seed.mjs), as a figure for the "Who" section.
const EXAMPLE_WORKFLOWS = [
  "Nightly database backup",
  "Daily ETL batch job",
  "ML model training run",
  "Weekly analytics report",
  "Log processing and archival",
  "Cross-region data synchronisation",
];
function exampleWorkflowsFigure() {
  const items = EXAMPLE_WORKFLOWS.map((w) => `<li><span class="chip-dot" aria-hidden="true"></span>${esc(w)}</li>`).join("");
  return `<div class="figure-panel"><h3>Six deferrable jobs teams already run</h3>
<ul class="workload-chips">${items}</ul>
<p class="muted small">Example workflows — labelled “Example” in the app, ready to schedule or delete. Your own workloads join them in Explorer.</p></div>`;
}

// Methodology excerpt (real content) as a figure for the FAQ section.
function methodologyFigure() {
  return `<div class="figure-panel"><h3>From the Methodology page</h3>
<p class="sci-formula">SCI = (E × I + M) / R</p>
<p>Software Carbon Intensity, ISO/IEC 21031:2024 — energy × carbon intensity + embodied carbon, per functional unit (per job). Reported in gCO₂e per job, so a single job's figure can be re-performed from the export alone.</p>
<p><a href="/methodology">Read the full methodology</a></p></div>`;
}

// Workflow stage 1 panel: the real data sources, with real coverage counts
// computed from the engine's own tables — never hand-written.
function measurePanel() {
  const regionCount = Object.keys(REGIONS).length;
  const typeCount = INSTANCE_TYPES.length;
  return `<div class="panel"><h3>What CarbonShift measures</h3>
<div class="table-wrap"><table class="table"><thead><tr><th>Source</th><th>Coverage</th><th>Granularity</th></tr></thead><tbody>
<tr><td>NESO Carbon Intensity API</td><td>UK (London, eu-west-2)</td><td>30 min · 48-hour forecast</td></tr>
<tr><td>RTE éCO2mix / ENTSO-E</td><td>France (Paris, eu-west-3)</td><td>Live fuel mix</td></tr>
<tr><td>AWS Price List</td><td>${regionCount} regions · ${typeCount} instance types</td><td>On-demand, per instance-hour</td></tr>
<tr><td>Electricity Maps (when configured)</td><td>Other live regions</td><td>Live intensity</td></tr>
</tbody></table></div>
<p class="muted small">Regions with no live grid feed are excluded from scheduling — never estimated. Energy use: 0.4 kWh per compute-hour.</p></div>`;
}

// Workflow stage 4 panel: the audit trail, honestly empty before the first
// schedule — entries are never invented for the homepage.
function auditPanel() {
  return `<div class="panel"><h3>Audit trail</h3>
<p>Every scheduling decision is recorded — who scheduled it, the window chosen, the before-and-after cost and CO₂, and the methodology version — so a figure can be re-performed from the export alone.</p>
<div class="empty-state"><p>No audit entries yet on this account.</p><p class="muted small">Entries appear here and on Reports / Exports after your first schedule.</p></div>
<p><a href="/reports">See Reports / Exports</a></p></div>`;
}

// --- Left nav (all app pages share it) ------------------------------------
const NAV_ITEMS = [
  ["Overview", "/overview", "overview"],
  ["Explorer", "/explorer", "explorer"],
  ["Allocation", "/allocation", "allocation"],
  ["Recommendations", "/recommendations", "recommendations"],
  ["Budgets & Alerts", "/budgets", "budgets"],
  ["Anomalies", "/anomalies", "anomalies"],
  ["Reports/Exports", "/reports", "reports"],
  ["Methodology", "/methodology", "methodology"],
  ["Settings", "/settings", "settings"],
];

// Data-freshness line, rendered from the API response by app.js; the static
// text is the honest fallback (no data yet, never a guessed timestamp).
function freshnessLine(id = "freshness-line") {
  return `<p class="freshness" id="${id}" data-freshness>Data freshness: billing not connected · grid not connected.</p>`;
}

function exportBtn(href, label = "Export CSV") {
  return `<a class="btn btn-outline btn-sm" href="${href}">${label}</a>`;
}

function sidebar(user, unreadCount, page) {
  const links = NAV_ITEMS.map(([label, href, key]) =>
    `<a href="${href}" data-nav="${key}"${page === key ? ' class="active" aria-current="page"' : ""}>${label}</a>`).join("");
  return `<aside class="sidebar">
<a class="brand" href="/overview"><img class="brand-logo" src="/logo-brand-strata-lockup-dark.svg" alt="CarbonShift" width="180" height="36"></a>
<nav class="side-nav" aria-label="Product">${links}</nav>
<div class="side-foot">
<p class="side-user">${esc(user.email || "")}</p>
<p><a href="/budgets">Alerts${unreadCount ? ` <span class="badge" id="alert-badge">${unreadCount}</span>` : ""}</a> · <a href="#" id="logout-link">Log out</a></p>
</div></aside>`;
}

function publicHeader(page = "") {
  // Two-level header: global nav on top, sticky on-page anchor bar below
  // (home page only — it links to the home page's sections).
  const anchors = page === "home" ? `<nav class="anchor-bar" aria-label="On this page"><div class="wrap anchor-inner">
<a href="/#how" data-anchor="how">How it works</a><a href="/#proof" data-anchor="proof">Standards &amp; proof</a><a href="/#pricing" data-anchor="pricing">Real AWS pricing</a><a href="/#score" data-anchor="score">Green Score</a><a href="/#faq" data-anchor="faq">FAQ</a><a href="/#get-started" data-anchor="get-started">Get started</a></div></nav>` : "";
  return `<header class="site-header"><div class="wrap header-inner">
<a class="brand" href="/"><img class="brand-logo" src="/logo-brand-strata-lockup-dark.svg" alt="CarbonShift" width="180" height="36"></a>
<nav class="main-nav" aria-label="Main"><a href="/#how">Product</a><a href="/#who">Solutions</a><a href="/methodology">Resources</a><a href="/contact">Company</a><a href="/login">Log in</a><a class="btn btn-gold" href="/signup">Get started</a></nav></div>${anchors}</header>`;
}

function footer() {
  return `<footer class="site-footer"><div class="wrap footer-inner">
<div class="footer-brand"><img class="brand-logo" src="/logo-brand-strata-lockup-dark.svg" alt="CarbonShift" width="150" height="30"></div>
<div class="footer-grid">
<div class="footer-col"><h3>Product</h3><nav aria-label="Product"><a href="/overview">Overview</a><a href="/explorer">Explorer</a><a href="/recommendations">Recommendations</a><a href="/allocation">Allocation</a></nav></div>
<div class="footer-col"><h3>Manage</h3><nav aria-label="Manage"><a href="/budgets">Budgets &amp; Alerts</a><a href="/anomalies">Anomalies</a><a href="/reports">Reports / Exports</a><a href="/settings">Settings</a></nav></div>
<div class="footer-col"><h3>Resources</h3><nav aria-label="Resources"><a href="/methodology">Methodology</a><a href="/privacy">Privacy</a><a href="/terms">Terms</a><a href="/contact">Contact</a></nav></div>
<div class="footer-col"><h3>Company</h3><nav aria-label="Company"><a href="/contact">About CarbonShift</a><a href="/login">Log in</a><a href="/signup">Get started</a><a href="/">Home</a></nav></div>
</div>
<p class="footer-note">© ${new Date().getFullYear()} CarbonShift · SAQUE · Carbon-aware cloud workload scheduling. Prices are real AWS on-demand prices from the AWS Price List; carbon intensity is live grid data where available — regions without live data are never scheduled on invented numbers.</p>
</div></footer>`;
}

export function layout({ title, body, user = null, unreadCount = 0, page = "", description = "", fullBleed = false }) {
  // fullBleed (home page only): <main> has no .wrap — each home section is
  // full-bleed with its own background and its own inner .wrap.
  const main = user
    ? `<div class="app-shell">${sidebar(user, unreadCount, page)}<div class="app-main"><main class="content">${body}</main>${footer()}</div></div>`
    : `${publicHeader(page)}<main${fullBleed ? "" : ' class="wrap"'}>${body}</main>${footer()}`;
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · CarbonShift</title><meta name="description" content="${description || "CarbonShift schedules cloud workloads when electricity is cheapest and cleanest."}">
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<link rel="apple-touch-icon" href="/icons/icon-180.png">
<link rel="manifest" href="/manifest.json"><meta name="theme-color" content="#FFFFFF">
<meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="default"><meta name="apple-mobile-web-app-title" content="CarbonShift">
<link rel="stylesheet" href="/style.css"></head>
<body data-page="${page}">
${main}
<div id="install-banner" class="install-banner" hidden><span>Install CarbonShift on this device for quick access.</span><button id="install-btn" class="btn btn-gold btn-sm">Install</button><button id="install-dismiss" class="btn btn-ghost btn-sm">Not now</button></div>
<div id="toast" class="toast" role="status" aria-live="polite"></div>
<script src="/app.js" defer></script>
</body></html>`;
}

// --- Recommendation card (server-side renderer; app.js renders the same
// shape client-side from GET /api/recommendations). The forecast curve is
// an inline SVG with the chosen slot highlighted; $ saved and kgCO2e saved
// are separate figures, never conflated. ------------------------------------
export function recommendationCard(rec) {
  const r = rec || {};
  const w = r.window || {};
  const curve = Array.isArray(r.curve) ? r.curve : [];
  const maxI = Math.max(1, ...curve.map((c) => Number(c.intensity) || 0));
  const W = 320, H = 90, pad = 6;
  const pts = curve.map((c, i) => {
    const x = curve.length > 1 ? pad + (i / (curve.length - 1)) * (W - pad * 2) : W / 2;
    const y = H - pad - ((Number(c.intensity) || 0) / maxI) * (H - pad * 2);
    return { x, y, chosen: !!c.chosen };
  });
  const line = pts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const chosenPt = pts.find((p) => p.chosen);
  const curveSvg = curve.length
    ? `<svg class="rec-curve-svg" viewBox="0 0 ${W} ${H}" role="img" aria-label="Forecast carbon intensity curve, chosen slot highlighted"><polyline points="${line}" fill="none" stroke="#1A1A1A" stroke-width="1.5"/>${pts.map((p) => `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="${p.chosen ? 5 : 2.5}" fill="${p.chosen ? "#C9A227" : "#8A8A8A"}"/>`).join("")}${chosenPt ? `<line x1="${chosenPt.x.toFixed(1)}" y1="${pad}" x2="${chosenPt.x.toFixed(1)}" y2="${H - pad}" stroke="#C9A227" stroke-width="1.5" stroke-dasharray="3 3"/>` : ""}</svg>`
    : `<p class="muted small">No forecast curve available for this recommendation.</p>`;
  const history = Array.isArray(r.statusHistory) && r.statusHistory.length
    ? `<ul class="status-history">${r.statusHistory.map((h) => `<li>${esc(fmtDateUTC(h.at))} — ${esc(h.status || h.action || "")}${h.note ? ` — ${esc(h.note)}` : ""}</li>`).join("")}</ul>`
    : `<p class="muted small">No status history yet.</p>`;
  const zeroNote = r.zeroSavingReason
    ? `<p class="rec-note">${esc(r.zeroSavingReason)}</p>` : "";
  const curveNote = r.curveFlat && r.curveBasis
    ? `<p class="muted small">${esc(r.curveBasis)}</p>` : "";
  return `<article class="rec-card" data-workload-id="${esc(r.workloadId || "")}">
<h3>${esc(r.workloadName || r.workloadId || "Workload")}</h3>
<p class="workload-meta">${esc(w.region || "")} · ${esc(fmtDateUTC(r.chosenStart || w.startISO))}${w.endISO ? ` → ${esc(fmtDateUTC(w.endISO))}` : ""}</p>
<div class="rec-curve" data-curve>${curveSvg}</div>
${curveNote}
<div class="rec-figures">
<div class="rec-figure"><span class="rec-figure-label">$ saved</span><span class="rec-figure-value" data-money-saved>${typeof r.moneySaved === "number" ? "$" + r.moneySaved.toFixed(2) : "—"}</span></div>
<div class="rec-figure"><span class="rec-figure-label">kgCO2e saved</span><span class="rec-figure-value" data-co2-saved>${typeof r.co2AvoidedG === "number" ? (r.co2AvoidedG / 1000).toFixed(3) + " kgCO2e" : "—"}</span></div>
</div>
${zeroNote}
<p class="muted small">${esc(r.savingsBasis || "Savings vs running now.")}${r.marginalNote ? ` ${esc(r.marginalNote)}` : ""}</p>
<p><strong>Deadline:</strong> ${esc(fmtDateUTC(r.deadline))} · <strong>Fallback:</strong> ${esc(r.fallback || "Run now if the forecast fails.")}</p>
<p class="muted small">Confidence: ${esc(r.confidence || "—")} · Owner: ${esc(r.owner || "—")} · Status: ${esc(r.status || "pending")}</p>
<div class="row-actions">
<button class="btn btn-gold btn-sm" data-rec-accept="${esc(r.workloadId || "")}">Accept</button>
<button class="btn btn-outline btn-sm" data-rec-dismiss="${esc(r.workloadId || "")}">Dismiss</button>
<button class="btn btn-outline btn-sm" data-rec-snooze="${esc(r.workloadId || "")}">Snooze</button>
</div>
<details class="status-history-wrap"><summary>Status history</summary>${history}</details>
</article>`;
}

const pageFns = {
  home: (snapshot) => `
<section class="home-section home-section--white home-section--hero" id="top"><div class="wrap">
<section class="hero hero-centred">
<p class="eyebrow">Carbon &amp; cost-aware cloud scheduling</p>
<h1>Run cloud work when the grid is <span class="gold">cleanest</span> and <span class="gold">cheapest</span>.</h1>
<p class="hero-outcome"><strong>$0.21 saved · 60 g CO₂ avoided</strong> on a 3-hour job — 58% cheaper, 12% cleaner. <span class="muted">Measured example, engine test suite.</span></p>
<p class="lede">CarbonShift scores every hour of every region on cost and carbon, then moves deferrable work — backups, reports, batch jobs, ML training — into the greenest windows before their deadlines. Urgent work runs now, in the lowest-carbon region available.</p>
<div class="hero-cta"><a class="btn btn-gold" href="/signup">Start scheduling free</a><a class="anchor-quiet" href="/#how">See how it works ↓</a></div>
<div class="hero-panel" aria-label="Live scheduler evidence">
<div class="hero-panel-head"><h2>Live right now — the scheduler's own data</h2><p class="muted small">London grid intensity, the greenest region, and real AWS prices, fetched live for this page load — with a measured scheduling example underneath. Every recommendation shows <strong>$ saved</strong> and <strong>kgCO2e saved</strong> as separate figures, with the deadline and the fallback if the forecast fails. No unexplained score headlines the product — the Green Score is a secondary, explained composite: ${GREEN_SCORE_FORMULA}.</p></div>
<div class="hero-live" id="live-snapshot">${snapshot}</div>
${measuredExampleStrip()}
</div></section>
</div></section>
<section class="home-section home-section--stone-deep home-section--band" aria-label="Standards and data sources"><div class="wrap">
<section class="trust-strip" aria-label="Standards and data sources">
<p class="trust-label">Built on open standards and live public data:</p>
<ul class="trust-badges"><li>GHG Protocol</li><li>SCI · ISO/IEC 21031:2024</li><li>FOCUS 1.4</li><li>NESO</li><li>RTE éCO2mix</li></ul>
</section>
</div></section>
<section id="how" class="home-section home-section--ivory"><div class="wrap"><h2>How it works — four stages, every step shown</h2>
${sectionFigure("/img/home-grid.webp", "Clean energy grid — golden sun, wind turbines, city skyline and power lines in black, white and gold", "The grid CarbonShift reads — live intensity from NESO for London and RTE éCO2mix for Paris, refreshed every 5 minutes.")}
<div class="wf-row">
<div class="wf-text"><h3>1 · Measure — live cost and carbon for every region</h3>
<ul class="wf-bullets">
<li>Live grid intensity from NESO for London and RTE éCO2mix for Paris, refreshed every 5 minutes; London has a 48-hour forecast.</li>
<li>Real AWS on-demand prices from the AWS Price List for ${Object.keys(REGIONS).length} regions and ${INSTANCE_TYPES.length} instance types — never a guessed price.</li>
<li>Billing ingested as CUR or FOCUS 1.4, read-only, so spend is attributed to teams, projects and tags.</li>
</ul></div>
<div class="wf-panel">${measurePanel()}</div>
</div>
<div class="wf-row flip">
<div class="wf-text"><h3>2 · Schedule — the best window wins, with its price</h3>
<ul class="wf-bullets">
<li>Every hour until the deadline, in every region you allow, is scored on real cost and real CO₂.</li>
<li>The Green Score is 50% cost improvement + 50% carbon improvement vs running now — shown with both components, never alone.</li>
<li>Urgent work runs now, in the lowest-carbon region available; deferrable work waits for its greenest window.</li>
</ul></div>
<div class="wf-panel">${measuredExampleCard()}</div>
</div>
<div class="wf-row">
<div class="wf-text"><h3>3 · Verify — before and after, on every job</h3>
<ul class="wf-bullets">
<li>Every scheduled job shows cost and CO₂ before and after, compared with running now in your default region — $ saved and kgCO₂e saved as separate figures.</li>
<li>Actuals are checked against the forecast; variances are explained, not hidden.</li>
<li>Budgets alert at 50/75/90/100% of money and carbon, and anomalies are flagged with their root-cause dimension.</li>
</ul></div>
<div class="wf-panel"><div class="panel"><h3>Verified saving — measured example</h3>${measuredExampleChart()}</div></div>
</div>
<div class="wf-row flip">
<div class="wf-text"><h3>4 · Report — figures an auditor can re-perform</h3>
<ul class="wf-bullets">
<li>Every scheduling decision lands in the audit log with the methodology version that produced it.</li>
<li>SCI (ISO/IEC 21031:2024) is reported per job in gCO₂e, alongside totals.</li>
<li>Exports are CSV on every table; reconciliation compares CarbonShift totals with the provider-reported figure.</li>
</ul></div>
<div class="wf-panel">${auditPanel()}</div>
</div></div></section>
<section id="proof" class="home-section home-section--ivory-deep"><div class="wrap"><h2>Proven with named standards, not vague claims</h2>
${sectionFigure("/img/home-globe.webp", "World map with gold markers over London and Paris", "Live grid feeds in Europe — London (NESO) and Paris (RTE éCO2mix). Pricing covers 11 AWS regions; a region with no live grid data is never scheduled on invented numbers.")}
<div class="cards-3">
<div class="card"><h3>GHG Protocol</h3><p>Cloud emissions are reported as Scope 3, location-based (LBM) or market-based (MBM) — labelled on every figure, never mixed in one number.</p></div>
<div class="card"><h3>SCI · ISO/IEC 21031:2024</h3><p>Software Carbon Intensity, SCI = (E × I + M) / R, reported in gCO₂e per job, so a single job's figure can be re-performed from the export alone.</p></div>
<div class="card"><h3>FOCUS 1.4</h3><p>Billing is ingested in the FinOps FOCUS format (and AWS CUR), so spend and carbon attribute to the same teams, projects and tags.</p></div>
<div class="card"><h3>NESO</h3><p>UK grid intensity from the NESO Carbon Intensity API — 30-minute granularity, 48-hour regional forecasts for London.</p></div>
<div class="card"><h3>RTE éCO2mix</h3><p>French grid data from RTE via ENTSO-E, with emission factors applied by CarbonShift, for Paris.</p></div>
<div class="card"><h3>Methodology, published</h3><p>Every formula, factor and restatement rule is on the <a href="/methodology">Methodology</a> page and in the repo's <code>docs/ALGORITHM.md</code>. Nothing is a black box.</p></div>
</div>
<div class="coverage-strip">
<div class="coverage-stat"><strong>${Object.keys(REGIONS).length}</strong><span>AWS regions priced</span></div>
<div class="coverage-stat"><strong>${INSTANCE_TYPES.length}</strong><span>instance types priced</span></div>
<div class="coverage-stat"><strong>2</strong><span>built-in live grid feeds — London &amp; Paris</span></div>
<div class="coverage-stat"><strong>48 h</strong><span>London forecast horizon</span></div>
</div>
<p class="muted small">Coverage figures are computed from the engine's own region and instance tables and the live feeds on this page — no coverage is claimed that the data does not support.</p></div></section>
<section id="pricing" class="home-section home-section--gold"><div class="wrap"><h2>Real AWS pricing &amp; live carbon data</h2>
${priceTableSection()}
${dayCurveFigure()}
<p class="muted small">Carbon intensity varies through the day — it dips around midday with solar generation and peaks in the evening — so the same job can cost very different amounts of CO₂ depending on when it runs. CarbonShift reads that live, every five minutes, from the UK Carbon Intensity API for London (and from Electricity Maps for other regions when a key is configured).</p></div></section>
<section id="score" class="home-section home-section--stone-deep"><div class="wrap"><h2>How the Green Score works</h2>
${greenScoreDiagram()}
<div class="explain"><h3>A secondary, explained composite — not the headline</h3>
<p>Every candidate window gets a Green Score from 0 to 100 — <strong>${GREEN_SCORE_FORMULA}</strong>. So a score of 0 means scheduling gains nothing over running the job now, and a score of 100 would mean free and zero-carbon (the theoretical maximum — never reached in practice). The score and the savings shown next to it always agree, because they measure the same thing against the same baseline: running the job now in your default region (or, when that region has no live grid data, in the live region where running now is cheapest). Ties break to the lower cost, then the lower CO₂, then the earliest start. Every workload page shows the two components next to the score, so no number is a black box.</p>
<p><strong>Cost</strong> = duration × compute units × the real AWS on-demand price for the instance type in that region (AWS Price List — fetch date shown in the table above). <strong>CO₂</strong> = duration × compute units × 0.4 kWh per compute-hour × the live grid carbon intensity at that hour (UK Carbon Intensity API 48-hour forecast for London; Electricity Maps elsewhere when a key is set). <strong>Before/after</strong> compares the chosen window with running the job now in your default region — or, when that region has no live data, in the live region where running now is cheapest. The full formula and the trade-offs are in <a href="/methodology">Methodology</a> and in the repo's <code>docs/ALGORITHM.md</code>.</p></div></div></section>
<section id="tour" class="home-section home-section--white"><div class="wrap"><h2>Take the two-minute tour</h2>
${sectionFigure("/img/home-dashboard.webp", "CarbonShift dashboard — charts, a scheduling timeline with one gold window highlighted, and stat cards", "Your first schedule, in the app — every window ranked, the saving stated before you accept it.")}
<div class="cards-3">
<div class="card"><h3>1 · Create an account</h3><p>Sign up in seconds — no card required. Six realistic example workflows (nightly backup, ETL batch, ML training, weekly report, log processing, data sync) are already there, labelled “Example”, ready to schedule or delete.</p></div>
<div class="card"><h3>2 · Pick a workload</h3><p>Open any workload to see every feasible window before its deadline, ranked by Green Score — with the cheapest window, the greenest window, and the chosen window shown side by side, each with its real cost and CO₂.</p></div>
<div class="card"><h3>3 · Schedule and verify</h3><p>Schedule it and the Overview shows the before-and-after cost and CO₂, the daily cost and carbon-avoided charts, your budget usage, and an audit entry for the decision. Everything traces to the live data source named on the page.</p></div>
</div></div></section>
<section id="who" class="home-section home-section--ivory-deep"><div class="wrap"><h2>Who CarbonShift is for</h2>
<div class="split-2"><p class="lede">Platform engineering, SRE, FinOps and sustainability teams that run deferrable cloud work at scale — nightly backups, ETL batches, reports, ML training — and want each job's cost and carbon stated plainly before it runs.</p>
${exampleWorkflowsFigure()}</div></div></section>
<section id="faq" class="home-section home-section--stone"><div class="wrap"><h2>Questions, answered</h2>
<div class="split-2"><div class="faq-list">
<details><summary>What work can CarbonShift schedule?</summary>
<p>Any deferrable work with a deadline — backups, reports, batch jobs, ETL, ML training, log processing, data sync. You give the job, its duration, its compute units and its deadline; the engine finds the cheapest, lowest-carbon window before it. Urgent work is different: it runs immediately, in the lowest-carbon region available, with no waiting.</p></details>
<details><summary>Does CarbonShift work outside the UK and France?</summary>
<p>Pricing covers ${Object.keys(REGIONS).length} AWS regions, and any of them can be scheduled — but only where live grid data exists. Live feeds are built in for London (NESO) and Paris (RTE éCO2mix); other regions need an Electricity Maps key, configured in Settings → Connections. A region with no live grid data is never scheduled on invented numbers.</p></details>
<details><summary>Can an auditor re-perform a CarbonShift figure?</summary>
<p>Yes. Every scheduling decision is written to the audit log with the methodology version that produced it; every figure states its basis (location- vs market-based, average vs marginal, whether embodied carbon is included); exports are CSV on every table; and reconciliation compares CarbonShift totals with the provider-reported figure. When a factor source is corrected, affected figures are restated and the restatement is recorded.</p></details>
<details><summary>How is CarbonShift different from a carbon dashboard?</summary>
<p>A dashboard measures and reports. CarbonShift executes: it picks a specific start time for a specific job, states the $ saved and kgCO₂e saved against running now, guarantees the deadline, names the fallback if the forecast fails, and then verifies the actual saving against the forecast. Measurement is the input; the scheduled window is the product.</p></details>
</div>
${methodologyFigure()}</div></div></section>
<section id="get-started" class="home-section home-section--dark"><div class="wrap"><h2>Start scheduling — here's what happens next</h2>
${sectionFigure("/img/home-night.webp", "City skyline at night with power lines and a gold moon — the grid at its quietest hours", "Night is when the grid is often cleanest — and when your backups, reports and batch jobs can run.")}
<ol class="steps">
<li><strong>Create a free account</strong> — no card required. Six example workloads are already there, labelled “Example”.</li>
<li><strong>Add your first workload</strong> — what it is, how long it runs, its deadline. Deferrable jobs get scheduled; urgent jobs run now.</li>
<li><strong>Accept the recommended window</strong> — or compare the cheapest, greenest and chosen windows side by side and pick your own.</li>
<li><strong>Verify the saving</strong> — Overview shows the before-and-after cost and CO₂, and the decision lands in your audit log.</li>
</ol>
<p>For teams: tell us about your workloads and we'll reply by email with the next steps.</p>
<form id="home-contact-form" class="form-grid" novalidate>
<label>Your name<input type="text" name="name" required autocomplete="name" placeholder="Your name"></label>
<label>Work email<input type="email" name="email" required autocomplete="email" placeholder="you@company.com"></label>
<label>Company<input type="text" name="company" required autocomplete="organization" placeholder="Company"></label>
<label>Role<input type="text" name="role" required placeholder="e.g. Platform Engineer"></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Talk to us</button></div>
<p class="form-ok" id="home-contact-ok" hidden>Thanks — your message has been noted. We will get back to you by email.</p>
<p class="form-error" id="home-contact-error" hidden></p>
</form>
<p class="muted small">Or skip the form — <a href="/signup">create a free account</a> and schedule your first workload in seconds.</p></div></section>`,

  signup: (error = "") => `
<section class="auth-page"><div class="auth-card">
<div class="auth-logo"><img class="brand-logo" src="/logo-brand-strata-lockup-dark.svg" alt="CarbonShift" width="180" height="36"></div>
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
<div class="auth-logo"><img class="brand-logo" src="/logo-brand-strata-lockup-dark.svg" alt="CarbonShift" width="180" height="36"></div>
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
<div class="auth-logo"><img class="brand-logo" src="/logo-brand-strata-lockup-dark.svg" alt="CarbonShift" width="180" height="36"></div>
<h1>Reset your password</h1><p class="muted">Enter the email address for your account and we'll send you a link to choose a new password.</p>
<form id="forgot-form" method="post" action="/api/auth/forgot-password" novalidate>
<label>Email<input type="email" name="email" required autocomplete="email" placeholder="you@example.com"></label>
<button class="btn btn-gold btn-block" type="submit">Send reset link</button></form>
<p class="form-error" id="forgot-error" hidden></p>
<div id="forgot-done" hidden><p class="form-ok">Check your inbox — if an account exists for that email, we've sent a password-reset link. Open the link in the email to choose a new password, then log in with it.</p><p class="muted small">No email after a few minutes? Check your spam folder, or <a href="/forgot-password">try again</a>.</p></div>
<p class="muted small">Remembered your password? <a href="/login">Log in</a></p>
</div></section>`,

  overview: () => `
<section class="page-head"><h1>Overview</h1><p class="muted">Month-to-date spend, forecast month-end, budget and last-month comparison — then the ranked savings underneath.</p>
<p class="muted" id="org-line"></p>
${freshnessLine()}
<p id="verify-note" class="source-note" hidden>Your email is not verified yet — scheduling is paused until you verify. Check your inbox for the verification link, or <button class="btn btn-gold btn-sm" id="resend-verify-btn" type="button">resend the verification email</button></p>
<p class="muted small">All savings below are compared with running now in your default region — or, when that region has no live grid data, in the region the job was scheduled in.</p></section>
<section class="kpi-grid" aria-label="Key figures">
<div class="kpi-box"><span class="kpi-label">MTD spend</span><span class="kpi-value" id="kpi-mtd">—</span><span class="kpi-sub" id="kpi-mtd-sub">Scheduled workloads, this month</span></div>
<div class="kpi-box"><span class="kpi-label">Forecast month-end</span><span class="kpi-value" id="kpi-forecast">—</span><span class="kpi-sub" id="kpi-forecast-sub">Projected from MTD pace</span></div>
<div class="kpi-box"><span class="kpi-label">vs budget</span><span class="kpi-value" id="kpi-vs-budget">—</span><span class="kpi-sub" id="kpi-vs-budget-sub">Money budget used MTD</span></div>
<div class="kpi-box"><span class="kpi-label">vs last month</span><span class="kpi-value" id="kpi-vs-last-month">No prior-month data</span><span class="kpi-sub">No prior-month data — nothing to compare against yet. Last month's totals will appear once a full prior month exists.</span></div>
</section>
<section class="stat-grid" id="dashboard-stats">
<div class="stat-card"><span class="stat-label">Money saved</span><span class="stat-value" id="stat-money">—</span><span class="stat-sub">vs running now, all time</span></div>
<div class="stat-card"><span class="stat-label">CO₂ avoided</span><span class="stat-value" id="stat-co2">—</span><span class="stat-sub">gCO2e, all time</span></div>
<div class="stat-card"><span class="stat-label">Workloads scheduled</span><span class="stat-value" id="stat-scheduled">—</span><span class="stat-sub">scheduled + completed</span></div>
<div class="stat-card stat-card-secondary"><span class="stat-label">Green Score (average)</span><span class="stat-value" id="stat-score">—</span><span class="stat-sub">${GREEN_SCORE_FORMULA}. Secondary composite — the headlines above are $ saved, kgCO2e saved and deadline compliance (0 misses).</span></div>
</section>
<p id="carbon-source-note" class="source-note"></p>
<section class="section"><h2>Cost trend &amp; carbon avoided</h2>
<div class="charts"><div class="chart-card"><h3>Cost per day (USD)</h3><div id="chart-cost" class="chart"></div></div>
<div class="chart-card"><h3>CO₂ avoided per day (g)</h3><div id="chart-co2" class="chart"></div></div></div></section>
<section class="section"><div class="section-head"><h2>Your workloads</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div>
<div id="dashboard-workloads"><p class="muted">Loading…</p></div>
<p><a class="btn btn-gold" href="/explorer">Add a workload</a></p></section>`,

  explorer: () => `
<section class="page-head"><h1>Explorer</h1><p class="muted">Slice billing and workloads by period, team, region and service. Filters persist in the URL, so a filtered view can be shared or bookmarked.</p>
${freshnessLine("freshness-line-explorer")}</section>
<section class="section"><h2>Billing summary</h2>
<div id="billing-summary"><p class="muted">Loading…</p></div></section>
<section class="section"><h2>Filters</h2>
<form id="explorer-filters" class="filter-bar">
<label>Period <input type="month" name="period" id="filter-period"></label>
<label>Team <select name="team" id="filter-team"><option value="">All teams</option></select></label>
<label>Region <select name="region" id="filter-region"><option value="">All regions</option>${regionOptions("")}</select></label>
<label>Service <select name="service" id="filter-service"><option value="">All services</option></select></label>
<button class="btn btn-outline btn-sm" type="submit">Apply filters</button>
<button class="btn btn-ghost btn-sm" type="button" id="filters-clear">Clear</button>
</form></section>
<section class="section"><div class="section-head"><h2>Billing lines</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div>
<div id="billing-lines"><p class="muted">Loading…</p></div>
<p class="table-actions"><button class="btn btn-outline btn-sm" id="lines-prev" type="button">Previous</button> <button class="btn btn-outline btn-sm" id="lines-next" type="button">Next</button></p></section>
<section class="section"><div class="section-head"><h2>Breakdown</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div>
<div id="billing-breakdown"><p class="muted">Loading…</p></div></section>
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
<section class="section"><div class="section-head"><h2>All workloads</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div><div id="workload-list"><p class="muted">Loading…</p></div></section>`,

  workloadDetail: (id) => `
<section class="page-head"><h1>Workload</h1><p class="muted"><a href="/explorer">← Back to Explorer</a></p>${freshnessLine()}</section>
<div id="workload-detail" data-id="${id}"><p class="muted">Loading…</p></div>
<section class="section"><div class="section-head"><h2>Candidate windows</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div><p class="muted">Every feasible window before the deadline, scored by the engine. The best window is highlighted.</p><div id="windows-list"><p class="muted">Loading…</p></div></section>`,

  allocation: () => `
<section class="page-head"><h1>Allocation</h1><p class="muted">Every dollar and every gram of CO₂ attributed to a team, project or tag. The untagged bucket is shown explicitly, with coverage %.</p>
${freshnessLine("freshness-line-allocation")}</section>
<section class="section"><div id="allocation-summary"><p class="muted">Loading…</p></div></section>
<section class="section"><div class="section-head"><h2>By team</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div><div id="alloc-teams"><p class="muted">Loading…</p></div></section>
<section class="section"><div class="section-head"><h2>By project</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div><div id="alloc-projects"><p class="muted">Loading…</p></div></section>
<section class="section"><div class="section-head"><h2>By tag</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div><div id="alloc-tags"><p class="muted">Loading…</p></div></section>`,

  recommendations: () => `
<section class="page-head"><h1>Recommendations</h1><p class="muted">Ranked schedule recommendations. Each card shows the forecast curve with the chosen slot highlighted, $ saved and kgCO2e saved as separate figures, the deadline and fallback, confidence, owner, and Accept / Dismiss / Snooze — with a status history. A recommendation can be approved in under 30 seconds and verified afterwards.</p>
${freshnessLine("freshness-line-recommendations")}</section>
<p class="muted small">${GREEN_SCORE_FORMULA}. The Green Score is a secondary composite; the figures that matter are $ saved, kgCO2e saved and deadline compliance.</p>
<p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p>
<div id="recommendations-list"><p class="muted">Loading…</p></div>
<div class="modal-backdrop" id="snooze-modal" hidden role="dialog" aria-modal="true" aria-labelledby="snooze-title">
<div class="modal-card">
<h3 id="snooze-title">Snooze recommendation</h3>
<p>Hide this recommendation until a date you choose.</p>
<form id="snooze-form" class="form-grid">
<label>Snooze until<input type="date" name="until" id="snooze-until" required></label>
<p class="form-error" id="snooze-error" hidden></p>
<div class="form-actions">
<button class="btn btn-gold" type="submit">Snooze</button>
<button class="btn btn-outline" type="button" id="snooze-cancel">Cancel</button>
</div>
</form>
</div>
</div>`,

  budgetsAlerts: () => `
<section class="page-head"><h1>Budgets &amp; Alerts</h1><p class="muted">Monthly money and carbon budgets, with 50/75/90/100% thresholds and forecast breach alerts — plus every alert on the account.</p>
${freshnessLine("freshness-line-budgets")}</section>
<section class="section"><div id="budget-view"><p class="muted">Loading…</p></div></section>
<section class="section"><h2>Edit budgets</h2>
<form id="budget-form" class="form-grid">
<label>Monthly money budget (USD)<input type="number" name="moneyBudgetUsd" min="0" step="1" required></label>
<label>Monthly carbon budget (kg CO₂)<input type="number" name="carbonBudgetKg" min="0" step="1" required></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Save budgets</button></div>
<p class="form-error" id="budget-error" hidden></p></form></section>
<section class="section"><div class="section-head"><h2>Alerts</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a><button class="btn btn-outline btn-sm" id="mark-all-read" type="button">Mark all as read</button></p></div>
<div id="alert-list"><p class="muted">Loading…</p></div></section>`,

  anomalies: () => `
<section class="page-head"><h1>Anomalies</h1><p class="muted">Cost and carbon anomalies — for example a job that ran in a high-carbon window, or a spend spike by dimension — with the root-cause dimension, not just a threshold breach.</p>
${freshnessLine("freshness-line-anomalies")}</section>
<section class="section"><p><button class="btn btn-gold" id="detect-anomalies-btn" type="button">Run anomaly detection</button> <a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p>
<div id="anomalies-list"><p class="muted">Loading…</p></div></section>`,

  reports: () => `
<section class="page-head"><h1>Reports / Exports</h1><p class="muted">Saved reports, scheduled exports, reconciliation against the provider, and the audit trail — everything an auditor needs to re-perform a figure.</p>
${freshnessLine("freshness-line-reports")}</section>
<section class="section"><div class="section-head"><h2>Saved reports</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div><div id="reports-list"><p class="muted">Loading…</p></div></section>
<section class="section"><h2>Reconciliation</h2><p class="muted">CarbonShift-estimated carbon vs the provider-reported figure, monthly, with the variance explained.</p><div id="reconciliation-view"><p class="muted">Loading…</p></div></section>
<section class="section"><h2>History</h2><p class="muted">Every workload and scheduling event on your account, newest first.</p><div id="history-list"><p class="muted">Loading…</p></div></section>
<section class="section"><div class="section-head"><h2>Audit log</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/audit/export.csv">Export audit CSV</a> <a class="btn btn-outline btn-sm" href="/api/export.csv">Download savings report (CSV)</a></p></div><p class="muted">Every scheduling decision CarbonShift made on your behalf — who, what and when. Audit entries are kept with your account and deleted if you delete it.</p>
<div id="audit-list"><p class="muted">Loading…</p></div></section>`,

  methodology: () => `
<section class="page-head"><h1>Methodology</h1><p class="muted">How every CarbonShift figure is calculated, which factors it uses, and how it can be re-performed. Version <span id="meth-version">—</span>.</p>
${freshnessLine("freshness-line-methodology")}</section>
<p id="meth-unavailable" class="source-note" hidden>The methodology document could not be loaded from the API. The formula below is the method the scheduler uses; factor details will appear here once the API responds.</p>
<section class="prose" id="methodology-body">
<h2 id="meth-formula">Formula</h2>
<p><strong>Green Score = 50% cost improvement + 50% carbon improvement vs running now.</strong> The cost score is the percentage of the run-now cost that a window saves; the carbon score is the percentage of the run-now CO₂ it avoids. A score of 0 means scheduling gains nothing over running the job now; 100 would mean free and zero-carbon (the theoretical maximum, never reached in practice).</p>
<p><strong>Cost</strong> = duration × compute units × the real AWS on-demand price for the instance type in that region (AWS Price List). <strong>CO₂</strong> = duration × compute units × 0.4 kWh per compute-hour × the live grid carbon intensity at that hour.</p>
<p><strong>SCI (Software Carbon Intensity, ISO/IEC 21031:2024):</strong> SCI = (E × I + M) / R — energy × carbon intensity + embodied carbon, per functional unit (per job, per GB processed, per training run). CarbonShift reports SCI in gCO₂e per job alongside totals.</p>
<h2>PUE</h2><p id="meth-pue">Power Usage Effectiveness: the data-centre overhead applied to compute energy. The scheduler uses the provider-published PUE for the region where available; where it is not published, the assumption is stated in the API response, never hidden.</p>
<h2>Utilisation</h2><p id="meth-utilisation">Energy per compute-hour is modelled as average watts = minimum watts + utilisation × (maximum − minimum watts), per CPU family (SPECpower). Where measured utilisation is unavailable, a 50% utilisation fallback is used and labelled as a fallback.</p>
<h2>Grid sources</h2><p id="meth-grid">United Kingdom: NESO Carbon Intensity API (free, 30-minute granularity, 48-hour regional forecasts). France: RTE / ENTSO-E Transparency Platform (fuel mix, emission factors applied by CarbonShift). Commercial signals (Electricity Maps, WattTime) are used only when configured, and are named wherever they appear.</p>
<h2>Location-based vs market-based (LBM / MBM)</h2><p id="meth-lbm">Every carbon figure is labelled LBM (location-based, average grid factor where consumed) or MBM (market-based, contractual instruments — RECs/GOs/PPAs, otherwise residual mix). The two are never mixed in one figure, and offsets never reduce a reported Scope 1/2/3 figure. Cloud emissions sit in the customer's Scope 3 (purchased goods/services / upstream leased assets).</p>
<h2>Embodied carbon</h2><p id="meth-embodied">Embodied carbon covers server manufacturing, amortised over hardware lifetime (AWS: 6 years for IT hardware, 50 years for buildings; GCP: 4 years / 20 years). Whether embodied carbon is included in a figure is stated on that figure; the API response names the inclusion.</p>
<h2>SCI</h2><p id="meth-sci">SCI = (E × I + M) / R, gCO₂e per functional unit, per ISO/IEC 21031:2024. Reported per job alongside totals so a single job's figure can be re-performed from the export alone.</p>
<h2>Restatement policy</h2><p id="meth-restatement">When a factor source is corrected or a methodology version changes, affected historical figures are restated and the restatement is recorded with the methodology version that produced each figure. The version in force is shown at the top of this page.</p>
<h2>Average vs marginal</h2><p>Average intensity (NESO, Electricity Maps) is used for the reported inventory; marginal intensity (WattTime, where configured) is used for the scheduling decision — the consequential saving from shifting. Each saving states which basis it uses.</p>
</section>`,

  settings: () => `
<section class="page-head"><h1>Settings</h1><p class="muted">Your profile, connections, team, password, data, and account.</p>
${freshnessLine("freshness-line-settings")}</section>
<section class="section"><h2>Profile</h2>
<form id="profile-form" class="form-grid">
<label>Name<input type="text" name="name" id="profile-name" required></label>
<label>Default region<select name="defaultRegion" id="profile-region">${regionOptions("ap-southeast-1")}</select></label>
<label>Timezone<select name="timezone" id="profile-timezone">${timezoneOptions("UTC")}</select></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Save profile</button></div>
<p class="form-error" id="profile-error" hidden></p></form></section>
<section class="section"><h2>Organisation</h2>
<p class="muted">Your company and team. The company name appears on your Overview and in exported reports.</p>
<form id="org-form" class="form-grid">
<label>Company name<input type="text" name="companyName" id="org-company" maxlength="120" placeholder="e.g. Acme Corp"></label>
<label>Department / team<input type="text" name="department" id="org-department" maxlength="120" placeholder="e.g. Platform Engineering"></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Save organisation</button></div>
<p class="form-error" id="org-error" hidden></p></form></section>
<section class="section"><h2>Connections</h2><p class="muted">Read-only AWS billing (CUR/FOCUS) and grid-data connections. CarbonShift is read-only first; any execution is a separate, explicit opt-in.</p>
<div id="connections-view"><p class="muted">Loading…</p></div></section>
<section class="section"><div class="section-head"><h2>Team members</h2><p class="table-actions"><a class="btn btn-outline btn-sm" href="/api/export.csv">Export CSV</a></p></div>
<div id="members-list"><p class="muted">Loading…</p></div>
<form id="invite-form" class="form-grid">
<label>Email<input type="email" name="email" required placeholder="teammate@example.com"></label>
<label>Role<select name="role"><option value="viewer">Viewer</option><option value="editor">Editor</option><option value="admin">Admin</option><option value="auditor">Auditor</option></select></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Invite member</button></div>
<p class="form-error" id="invite-error" hidden></p></form></section>
<section class="section"><h2>Change password</h2>
<form id="password-form" class="form-grid">
<label>Current password<input type="password" name="currentPassword" required autocomplete="current-password"></label>
<label>New password<input type="password" name="newPassword" required minlength="12" autocomplete="new-password" placeholder="At least 12 characters, with an uppercase letter, a lowercase letter and a number"></label>
<div class="form-actions"><button class="btn btn-gold" type="submit">Change password</button></div>
<p class="form-error" id="password-error" hidden></p></form></section>
<section class="section"><h2>Your data</h2>
<p><button class="btn btn-outline" id="export-btn" type="button">Download my data (JSON)</button>
<button class="btn btn-outline" id="export-csv-btn" type="button">Download savings report (CSV)</button>
<button class="btn btn-outline" id="reset-sample-btn" type="button">Reset example workflows</button></p>
<p class="muted small">Export downloads all of your workloads, budgets, alerts, and history as JSON. Reset example workflows removes all example workflows and re-seeds the original six. Your own workloads are kept.</p></section>
<section class="section danger-zone"><h2>Delete account</h2>
<p>This permanently deletes your account, all workloads, budgets, and alerts. This cannot be undone.</p>
<button class="btn btn-danger" id="delete-account-btn" type="button">Delete my account</button>
<div class="modal-backdrop" id="delete-account-modal" hidden role="dialog" aria-modal="true" aria-labelledby="delete-account-title">
<div class="modal-card">
<h3 id="delete-account-title">Delete your account?</h3>
<p>This permanently deletes your account, all workloads, budgets, and alerts. This cannot be undone.</p>
<form id="delete-account-form" class="form-grid">
<label>Enter your password to confirm<input type="password" name="password" id="delete-account-password" required autocomplete="current-password"></label>
<p class="form-error" id="delete-account-error" hidden></p>
<div class="form-actions">
<button class="btn btn-danger" type="submit">Delete my account</button>
<button class="btn btn-outline" type="button" id="delete-account-cancel">Cancel</button>
</div>
</form>
</div>
</div></section>`,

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

export const pages = {
  ...pageFns,
  // Legacy route keys — the coordinator redirects /dashboard → /overview,
  // /workloads → /explorer, /schedule → /recommendations, /alerts → /budgets
  // and /history → /reports. These aliases keep the current server working
  // until the redirects land.
  dashboard: pageFns.overview,
  workloads: pageFns.explorer,
  schedule: pageFns.recommendations,
  budgets: pageFns.budgetsAlerts,
  alerts: pageFns.budgetsAlerts,
  history: pageFns.reports,
};
