// CarbonShift enterprise-UI tests — node:test + node:assert only.
// Layout / nav / logo / KPI / methodology / recommendation-card assertions
// for the light-theme rebuild (market research §3, Strata logo).

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { layout, pages, recommendationCard, GREEN_SCORE_FORMULA } from "../src/views.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");

const USER = { name: "Test User", email: "test@example.com" };

const NAV_ITEMS = [
  "Overview", "Explorer", "Allocation", "Recommendations",
  "Budgets & Alerts", "Anomalies", "Reports/Exports", "Methodology", "Settings",
];

test("layout contains the left nav with all nine items", () => {
  const html = layout({ title: "Overview", body: pages.overview(), user: USER, page: "overview" });
  for (const item of NAV_ITEMS) {
    assert.ok(html.includes(item), `left nav is missing "${item}"`);
  }
  assert.ok(html.includes('class="side-nav"'), "layout should have a side-nav element");
  assert.ok(html.includes('href="/overview"'), "nav should link to /overview");
  assert.ok(html.includes('href="/methodology"'), "nav should link to /methodology");
});

test("layout uses the Strata logo, not the AWS-copy logo or the 3D logo", () => {
  const html = layout({ title: "Overview", body: pages.overview(), user: USER, page: "overview" });
  assert.ok(html.includes("logo-brand-strata-lockup-dark.svg"), "header should reference the Strata lockup");
  assert.ok(!html.includes("logo-aws-"), "layout must not reference the AWS-copy logos");
  assert.ok(!html.includes("logo3d.js"), "the 3D logo script must not be loaded");
  assert.ok(!html.includes("data-logo3d"), "no 3D logo canvas markup");
});

test("layout has no dark-theme page background", () => {
  const html = layout({ title: "Overview", body: pages.overview(), user: USER, page: "overview" });
  assert.ok(!html.includes("#0A0A0A"), "no #0A0A0A dark background in the page");
  assert.ok(html.includes('content="#FFFFFF"'), "theme-color meta should be #FFFFFF");
  const css = fs.readFileSync(path.join(ROOT, "public/style.css"), "utf8");
  assert.ok(!css.includes("#0A0A0A"), "style.css must not contain the old dark background");
  assert.ok(css.includes("background: var(--paper)"), "body should use the light paper background");
});

test("Overview has KPI fact boxes with honest empty states", () => {
  const html = pages.overview();
  for (const id of ["kpi-mtd", "kpi-forecast", "kpi-vs-budget", "kpi-vs-last-month"]) {
    assert.ok(html.includes(`id="${id}"`), `Overview is missing KPI box #${id}`);
  }
  assert.ok(html.includes("No prior-month data"), "vs-last-month box must state there is no prior-month data, never invent it");
  assert.ok(html.includes("MTD spend"), "Overview needs an MTD spend fact box");
  assert.ok(html.includes("Forecast month-end"), "Overview needs a forecast month-end fact box");
  assert.ok(html.includes("vs budget"), "Overview needs a vs-budget fact box");
  assert.ok(html.includes("data-freshness"), "Overview needs a data-freshness line");
  assert.ok(html.includes(GREEN_SCORE_FORMULA), "Green Score formula must be shown where the score appears");
});

test("methodology page renders the formula section", () => {
  const html = pages.methodology();
  assert.ok(html.includes('id="meth-formula"'), "methodology page needs a formula section");
  assert.ok(html.includes("Green Score = 50% cost improvement + 50% carbon improvement vs running now"),
    "methodology must state the Green Score formula");
  assert.ok(html.includes("SCI"), "methodology must cover SCI");
  assert.ok(html.includes("PUE"), "methodology must cover PUE");
  assert.ok(html.includes("Location-based vs market-based"), "methodology must cover LBM / MBM");
  assert.ok(html.includes("Embodied carbon"), "methodology must cover embodied carbon");
  assert.ok(html.includes("Restatement policy"), "methodology must cover the restatement policy");
});

test("recommendation cards include the curve container and separate $ / kgCO2e figures", () => {
  const rec = {
    workloadId: "wl_1",
    workloadName: "Nightly DB backup",
    window: { region: "eu-west-3", startISO: "2026-12-30T02:00:00.000Z", endISO: "2026-12-30T05:00:00.000Z" },
    chosenStart: "2026-12-30T02:00:00.000Z",
    curve: [
      { hourISO: "2026-12-30T00:00:00.000Z", intensity: 120, pricePerHour: 0.1, cost: 0.3, co2G: 48, chosen: false },
      { hourISO: "2026-12-30T02:00:00.000Z", intensity: 40, pricePerHour: 0.08, cost: 0.24, co2G: 16, chosen: true },
      { hourISO: "2026-12-30T04:00:00.000Z", intensity: 90, pricePerHour: 0.09, cost: 0.27, co2G: 36, chosen: false },
    ],
    moneySaved: 1.25,
    co2AvoidedG: 320,
    savingsBasis: "Savings vs running now in eu-west-3.",
    marginalNote: "Marginal basis (WattTime).",
    deadline: "2026-12-30T06:00:00.000Z",
    fallback: "Run now if the forecast fails.",
    confidence: "high",
    owner: "platform-team",
    status: "pending",
    statusHistory: [{ at: "2026-12-29T10:00:00.000Z", status: "created", note: "Recommendation generated" }],
  };
  const html = recommendationCard(rec);
  assert.ok(html.includes('class="rec-curve"'), "card must contain the forecast-curve container");
  assert.ok(html.includes("<svg"), "card curve must be an inline SVG chart");
  assert.ok(html.includes("$ saved"), "card must show $ saved as its own figure");
  assert.ok(html.includes("kgCO2e saved"), "card must show kgCO2e saved as its own figure");
  assert.ok(html.includes("$1.25"), "$ saved figure must be the money saving");
  assert.ok(html.includes("0.320 kgCO2e"), "kgCO2e figure must be the carbon saving, separate from $");
  assert.ok(html.includes("Deadline:"), "card must show the deadline");
  assert.ok(html.includes("Fallback:"), "card must show the fallback");
  assert.ok(html.includes("Accept") && html.includes("Dismiss") && html.includes("Snooze"), "card needs Accept / Dismiss / Snooze");
  assert.ok(html.includes("Status history"), "card needs a status history");
  // The two figures must not be merged into one combined string.
  assert.ok(!html.includes("$1.25 · 0.320"), "figures must stay separate, never conflated");
});

test("recommendations page shell has the list container and curve note", () => {
  const html = pages.recommendations();
  assert.ok(html.includes('id="recommendations-list"'), "recommendations page needs its list container");
  assert.ok(html.includes("forecast curve"), "recommendations page should describe the curve");
  assert.ok(html.includes("Export CSV"), "recommendations page needs an export button");
});

test("every app page has an export button and a freshness line", () => {
  for (const key of ["overview", "explorer", "allocation", "recommendations", "budgetsAlerts", "anomalies", "reports"]) {
    const html = pages[key]();
    assert.ok(html.includes("Export CSV"), `${key} page needs an export button`);
    assert.ok(html.includes("data-freshness"), `${key} page needs a data-freshness line`);
  }
});

test("favicon is the Strata mark and manifest theme-color is white", () => {
  const favicon = fs.readFileSync(path.join(ROOT, "public/favicon.svg"), "utf8");
  const strata = fs.readFileSync(path.join(ROOT, "public/logo-brand-strata-mark-dark.svg"), "utf8");
  assert.equal(favicon, strata, "favicon.svg must be the Strata mark");
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "public/manifest.json"), "utf8"));
  assert.equal(manifest.theme_color, "#FFFFFF", "manifest theme-color must be #FFFFFF");
  assert.equal(manifest.name, "CarbonShift", "manifest name unchanged");
  assert.equal(manifest.description, "Carbon- and cost-aware cloud workload scheduling.", "manifest description unchanged");
});

test("app.js renders recommendation curves and handles API outages honestly", () => {
  const js = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
  assert.ok(js.includes("rec-curve"), "app.js must render the curve container");
  assert.ok(js.includes("curveSVG"), "app.js must build the forecast curve SVG");
  assert.ok(js.includes("$ saved") && js.includes("kgCO2e saved"), "app.js must render separate $ and kgCO2e figures");
  assert.ok(js.includes("API is unavailable"), "app.js must show an honest error when the API is down");
  assert.ok(js.includes("/api/recommendations"), "app.js must call the recommendations API");
  assert.ok(js.includes("/api/billing/summary"), "app.js must call the billing summary API");
  assert.ok(js.includes("/api/methodology"), "app.js must call the methodology API");
  assert.ok(js.includes("/api/anomalies"), "app.js must call the anomalies API");
  assert.ok(!js.includes("logo3d"), "app.js must not reference the retired 3D logo");
});

// --- Homepage rebuild: design lessons (placement / quality only) -------------

test("public header is two-level: global nav plus a sticky anchor bar on home", () => {
  const home = layout({ title: "Home", body: pages.home("<div>snapshot</div>"), page: "home" });
  for (const item of ["Product", "Solutions", "Resources", "Company", "Log in", "Get started"]) {
    assert.ok(home.includes(item), `header is missing "${item}"`);
  }
  assert.ok(home.includes('class="anchor-bar"'), "home header needs the on-page anchor bar");
  for (const a of ["#how", "#proof", "#pricing", "#score", "#faq", "#get-started"]) {
    assert.ok(home.includes(`href="/${a}"`), `anchor bar is missing ${a}`);
  }
  assert.ok(home.includes('data-anchor="how"'), "anchor links need data-anchor for the active underline");
  const other = layout({ title: "Log in", body: pages.login(), page: "login" });
  assert.ok(!other.includes('class="anchor-bar"'), "the anchor bar belongs on the home page only");
});

test("hero leads with one measured outcome and real scheduler evidence", () => {
  const html = pages.home("<div>snapshot</div>");
  assert.ok(html.includes("$0.21 saved"), "hero must lead with the measured $ saving");
  assert.ok(html.includes("60 g CO₂ avoided"), "hero must lead with the measured CO₂ saving");
  assert.ok(html.includes("Measured example"), "hero outcome must be labelled a measured example");
  assert.ok(html.includes("tests/engine.test.mjs"), "measured example must cite its source");
  assert.ok(html.includes('id="live-snapshot"'), "hero must render the live snapshot data");
  assert.ok(html.includes("Run now in"), "hero evidence must show the run-now baseline");
  assert.ok(html.includes("$0.36") && html.includes("$0.15"), "hero evidence must show the real before/after cost");
  assert.ok(html.includes("516 g") && html.includes("456 g"), "hero evidence must show the real before/after CO₂");
  assert.ok(html.includes("See how it works"), "hero needs a quiet secondary link, not a second button");
  assert.ok(!html.includes("Gartner") && !html.includes("Forrester"), "no invented analyst citations");
});

test("trust strip names standards and data sources, with no customer logos", () => {
  const html = pages.home("");
  for (const badge of ["GHG Protocol", "ISO/IEC 21031:2024", "FOCUS 1.4", "NESO", "RTE"]) {
    assert.ok(html.includes(badge), `trust strip is missing "${badge}"`);
  }
  assert.ok(!html.toLowerCase().includes("trusted by"), "no invented customer-logo strip");
});

test("capabilities are a four-stage workflow with a real panel per stage", () => {
  const html = pages.home("");
  const stages = ["1 · Measure", "2 · Schedule", "3 · Verify", "4 · Report"];
  let last = -1;
  for (const s of stages) {
    const i = html.indexOf(s);
    assert.ok(i > last, `workflow stage "${s}" must appear in order`);
    last = i;
  }
  assert.ok(html.includes("NESO Carbon Intensity API"), "Measure stage needs its real data source");
  assert.ok(html.includes("Audit trail"), "Report stage needs the audit panel");
  assert.ok(html.includes("No audit entries yet"), "audit panel must be honest when empty, never invented");
  assert.ok(html.includes("Cost — run now"), "Verify stage needs the real before/after chart");
});

test("proof section names frameworks and shows real quantified coverage", () => {
  const html = pages.home("");
  for (const f of ["GHG Protocol", "SCI", "ISO/IEC 21031:2024", "FOCUS 1.4", "NESO", "RTE éCO2mix"]) {
    assert.ok(html.includes(f), `proof section is missing "${f}"`);
  }
  assert.ok(html.includes("11"), "proof must state the real region count");
  assert.ok(html.includes("48 h"), "proof must state the real London forecast horizon");
  assert.ok(html.includes("Methodology"), "proof must cite the methodology");
});

test("FAQ is a details/summary accordion covering scope, global, audit and differentiation", () => {
  const html = pages.home("");
  assert.ok(html.includes("<details"), "FAQ must use <details>");
  assert.ok(html.includes("<summary>"), "FAQ must use <summary>");
  for (const q of ["What work can CarbonShift schedule?", "outside the UK and France", "auditor re-perform", "different from a carbon dashboard"]) {
    assert.ok(html.includes(q), `FAQ is missing "${q}"`);
  }
  assert.ok(html.includes('id="who"'), "page must say which teams CarbonShift is for");
});

test("conversion section sets expectations and qualifies with a form to /api/contact", () => {
  const html = pages.home("");
  assert.ok(html.includes('id="get-started"'), "page needs the get-started section");
  for (const step of ["Create a free account", "Add your first workload", "Accept the recommended window", "Verify the saving"]) {
    assert.ok(html.includes(step), `next-steps is missing "${step}"`);
  }
  assert.ok(html.includes('id="home-contact-form"'), "page needs the qualifying form");
  assert.ok(html.includes('name="company"') && html.includes('name="role"'), "form must ask for company and role");
  assert.ok(html.includes('name="email"') && html.includes("Work email"), "form must ask for a work email");
  const js = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
  assert.ok(js.includes("home-contact-form"), "app.js must wire the home form");
  assert.ok(js.includes("/api/contact"), "home form must post to the existing /api/contact endpoint");
  assert.ok(js.includes("Company:"), "app.js must compose company/role into the contact message");
});

test("footer is a four-column sitemap linking every real page", () => {
  const html = layout({ title: "Home", body: pages.home(""), page: "home" });
  assert.ok(html.includes('class="footer-grid"'), "footer needs the sitemap grid");
  for (const href of ["/overview", "/explorer", "/allocation", "/recommendations", "/budgets", "/anomalies", "/reports", "/methodology", "/settings", "/privacy", "/terms", "/contact", "/login", "/signup"]) {
    assert.ok(html.includes(`href="${href}"`), `footer sitemap is missing ${href}`);
  }
});

test("app.js wires the anchor-bar active state without breaking navigation", () => {
  const js = fs.readFileSync(path.join(ROOT, "public/app.js"), "utf8");
  assert.ok(js.includes("anchor-bar"), "app.js must handle the anchor bar");
  assert.ok(js.includes("IntersectionObserver"), "active section should use IntersectionObserver");
  assert.ok(js.includes("initHomeContact"), "app.js must init the home contact form");
  assert.ok(!js.includes("logo3d"), "app.js must not reference the retired 3D logo");
});
