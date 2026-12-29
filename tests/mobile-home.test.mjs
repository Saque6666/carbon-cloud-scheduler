// CarbonShift mobile + homepage-section regressions (29 Dec redesign).
// The cloud browser cannot resize, so the mobile rules are audited here by
// static inspection: the stylesheet must contain the mobile rules, and the
// rendered home page must be unable to overflow a 390px viewport by
// construction (fluid widths, scrollable tables, no fixed-width offenders).
// node:test + node:assert only; the HTTP tests spin up the real server on an
// ephemeral port with an isolated temp data dir, in fallback (local-file)
// mode — no Firebase, no network required for the assertions.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "carbonshift-mobile-home-"));
process.env.CARBONSHIFT_DATA_DIR = tmpDir;

import { layout, pages } from "../src/views.mjs";

const { createServer } = await import("../src/server.mjs");

const css = fs.readFileSync(path.join(ROOT, "public/style.css"), "utf8");
const home = pages.home("<div>snapshot</div>");
const fullHome = layout({ title: "Home", body: pages.home("<div>snapshot</div>"), page: "home", fullBleed: true });

let server;
let base;

before(async () => {
  server = createServer();
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

async function get(p) {
  const r = await fetch(base + p, { redirect: "manual" });
  return { status: r.status, type: r.headers.get("content-type") || "", text: await r.text() };
}

// --- Viewport / full-bleed layout ------------------------------------------

test("layout has the mobile viewport meta tag", () => {
  assert.ok(fullHome.includes('content="width=device-width, initial-scale=1"'),
    "layout must set width=device-width, initial-scale=1");
});

test("full-bleed home layout renders <main> without the .wrap constraint", () => {
  assert.ok(fullHome.includes("<main>"), "full-bleed layout needs a bare <main>");
  assert.ok(!fullHome.includes('<main class="wrap">'), "full-bleed home must not wrap <main> in .wrap");
  const normal = layout({ title: "Log in", body: pages.login(), page: "login" });
  assert.ok(normal.includes('<main class="wrap">'), "non-home pages keep <main class=\"wrap\">");
});

// --- Separated sections with distinct backgrounds --------------------------

test("homepage is split into separate sections, each with its own background", () => {
  for (const cls of ["home-section--white", "home-section--stone", "home-section--stone-deep", "home-section--ivory", "home-section--ivory-deep", "home-section--gold", "home-section--dark"]) {
    assert.ok(home.includes(cls), `home page is missing the ${cls} section background`);
  }
  const ids = ["top", "how", "proof", "pricing", "score", "tour", "who", "faq", "get-started"];
  let last = -1;
  for (const id of ids) {
    const i = home.indexOf(`id="${id}"`);
    assert.ok(i > last, `home section #${id} is missing or out of order`);
    last = i;
  }
  assert.ok(home.includes('class="home-section home-section--dark"'), "the conversion section must be the deep black band");
});

test("no two adjacent home sections share a background", () => {
  // The pale tints (white/stone/ivory) are nearly indistinguishable on
  // screen, so adjacency is pinned on computed background colour, not
  // class names: every neighbouring pair must resolve to a different hex.
  const backgrounds = {
    white: "#ffffff",
    stone: "#f5f5f4",
    "stone-deep": "#e8e8e4",
    ivory: "#faf7ef",
    "ivory-deep": "#f2e9d5",
    gold: "#faf3d9",
    dark: "#1a1a1a",
  };
  for (const [cls, hex] of Object.entries(backgrounds)) {
    assert.ok(css.includes(`.home-section--${cls} { background:`), `stylesheet is missing .home-section--${cls}`);
    assert.ok(css.includes(hex) || css.includes(`--${cls}: ${hex}`) || cls === "white" || cls === "dark",
      `background ${hex} for .home-section--${cls} must be defined in the stylesheet`);
  }
  const ordered = [...home.matchAll(/class="home-section home-section--([a-z-]+)/g)]
    .map((m) => m[1])
    .filter((cls) => cls in backgrounds);
  assert.equal(ordered.length, 10, `home page must have 10 background sections, found ${ordered.length}: ${ordered.join(", ")}`);
  for (let i = 1; i < ordered.length; i++) {
    assert.notEqual(backgrounds[ordered[i]], backgrounds[ordered[i - 1]],
      `adjacent sections ${ordered[i - 1]} and ${ordered[i]} (positions ${i} and ${i + 1}) share background ${backgrounds[ordered[i]]}`);
  }
});

// --- Every section has a visual --------------------------------------------

test("every home section has a real visual — generated image or data figure", () => {
  const figures = home.match(/class="section-figure"/g) || [];
  assert.ok(figures.length >= 6, `home page needs at least 6 section figures, found ${figures.length}`);
  for (const img of ["home-grid.webp", "home-globe.webp", "home-dashboard.webp", "home-night.webp"]) {
    assert.ok(home.includes(`src="/img/${img}"`), `home page is missing /img/${img}`);
    const file = path.join(ROOT, "public/img", img);
    assert.ok(fs.existsSync(file), `${img} must exist in public/img/`);
    assert.ok(fs.statSync(file).size > 10000, `${img} looks empty (${fs.statSync(file).size} bytes)`);
  }
  assert.ok(home.includes('loading="lazy"'), "below-fold section images must load lazily");
  assert.ok(home.includes("Illustrative daily pattern"), "pricing section needs the day-curve figure");
  assert.ok(home.includes("Green Score 35 = (58 + 12)"), "score section needs the Green Score diagram with real components");
  assert.ok(home.includes("Nightly database backup"), "who section needs the six example workflows figure");
  assert.ok(home.includes("SCI = (E × I + M) / R"), "FAQ section needs the methodology excerpt figure");
});

test("section images are fluid (width 100% in CSS) with explicit dimensions and alt text", () => {
  assert.ok(css.includes(".section-figure img { display: block; width: 100%; height: auto;"),
    "section images must be fluid (width: 100%, height: auto)");
  for (const m of home.matchAll(/<img src="\/img\/([^"]+)" alt="([^"]*)" width="(\d+)" height="(\d+)"/g)) {
    assert.ok(m[2].length > 10, `${m[1]} needs a descriptive alt text`);
    assert.equal(m[3], "1280", `${m[1]} must declare width 1280`);
    assert.equal(m[4], "720", `${m[1]} must declare height 720`);
  }
});

// --- Claims preserved (restructure must not drop or rewrite content) --------

test("redesign keeps every claim: hero outcome, workflow, proof, FAQ, conversion", () => {
  assert.ok(home.includes("$0.21 saved") && home.includes("60 g CO₂ avoided"), "hero measured outcome must survive");
  assert.ok(home.includes("Measured example") && home.includes("tests/engine.test.mjs"), "hero evidence citation must survive");
  for (const s of ["1 · Measure", "2 · Schedule", "3 · Verify", "4 · Report"]) {
    assert.ok(home.includes(s), `workflow stage "${s}" must survive`);
  }
  for (const f of ["GHG Protocol", "SCI", "ISO/IEC 21031:2024", "FOCUS 1.4", "NESO", "RTE éCO2mix"]) {
    assert.ok(home.includes(f), `proof framework "${f}" must survive`);
  }
  for (const q of ["What work can CarbonShift schedule?", "outside the UK and France", "auditor re-perform", "different from a carbon dashboard"]) {
    assert.ok(home.includes(q), `FAQ question "${q}" must survive`);
  }
  for (const step of ["Create a free account", "Add your first workload", "Accept the recommended window", "Verify the saving"]) {
    assert.ok(home.includes(step), `conversion step "${step}" must survive`);
  }
  assert.ok(home.includes('id="home-contact-form"'), "qualifying form must survive");
});

// --- Mobile: no 390px overflow by construction ------------------------------

test("every table on the home page sits inside a horizontal-scroll container", () => {
  const tables = (home.match(/<table/g) || []).length;
  const wrapped = (home.match(/table-wrap"><table/g) || []).length;
  assert.ok(tables > 0, "home page should have tables to check");
  assert.equal(wrapped, tables, `${tables - wrapped} table(s) are not inside a .table-wrap scroll container`);
});

test("home page has no inline fixed width wider than 390px", () => {
  const widths = [...home.matchAll(/style="width:(\d+)px/g)].map((m) => Number(m[1]));
  for (const w of widths) {
    assert.ok(w <= 390, `inline width ${w}px would overflow a 390px viewport`);
  }
  assert.ok(css.includes(".wrap { max-width: 1120px;"), ".wrap must be a max-width, never a fixed width");
});

test("long strings wrap instead of overflowing on mobile", () => {
  assert.ok(css.includes("overflow-wrap: break-word"), "CSS must break long words/URLs");
  assert.ok(css.includes("code { overflow-wrap: anywhere; }"), "code spans must break anywhere");
});

// --- Mobile: header, anchor bar, side nav, inputs, banner -------------------

test("header and anchor bar become single scrollable rows on mobile (not 5 wrapped rows)", () => {
  assert.ok(css.includes(".main-nav { flex-wrap: nowrap; overflow-x: auto;"),
    "main nav must be a single scrollable row at mobile widths");
  assert.ok(css.includes(".anchor-inner { flex-wrap: nowrap; overflow-x: auto;"),
    "anchor bar must be a single scrollable row at mobile widths");
  assert.ok(css.includes(".side-nav { flex-wrap: nowrap; overflow-x: auto;"),
    "app side nav must be a single scrollable row at mobile widths");
});

test("mobile tap targets are at least 44px", () => {
  assert.ok(css.includes(".anchor-bar a { flex: 0 0 auto; min-height: 44px; }"),
    "anchor links need 44px tap targets on mobile");
  assert.ok(css.includes("min-height: 44px; display: inline-flex; align-items: center; padding: 8px 14px;"),
    "side-nav links need 44px tap targets on mobile");
});

test("inputs stay at 16px on mobile so iOS Safari does not zoom on focus", () => {
  assert.ok(css.includes(".form-grid input, .form-grid select, .form-grid textarea,"),
    "mobile input rule must cover form inputs");
  assert.ok(css.includes("font-size: 16px;"), "mobile inputs must be 16px");
});

test("install banner cannot overlap content on mobile", () => {
  assert.ok(css.includes("body.has-install-banner { padding-bottom: 170px; }"),
    "mobile banner clearance must exceed the wrapped banner height");
  assert.ok(css.includes(".install-banner { left: 8px; right: 8px; transform: none;"),
    "mobile banner must span the viewport width");
});

test("hero type and CTAs fit 390px", () => {
  assert.ok(css.includes(".hero-centred h1 { font-size: 1.75rem; }"), "hero heading must shrink at 390px");
  assert.ok(css.includes(".hero-cta { flex-direction: column; align-items: stretch; }"),
    "hero CTAs must stack full-width at 390px");
});

// --- HTTP: home page and images serve --------------------------------------

test("GET / serves the redesigned home page with its sections and images", async () => {
  const r = await get("/");
  assert.equal(r.status, 200, `GET / should be 200, got ${r.status}`);
  for (const cls of ["home-section--white", "home-section--stone", "home-section--stone-deep", "home-section--ivory", "home-section--ivory-deep", "home-section--gold", "home-section--dark"]) {
    assert.ok(r.text.includes(cls), `served home page is missing ${cls}`);
  }
  assert.ok(r.text.includes("/img/home-grid.webp"), "served home page must reference the grid illustration");
});

test("GET /img/* serves the section illustrations as image/webp", async () => {
  for (const img of ["home-grid.webp", "home-globe.webp", "home-dashboard.webp", "home-night.webp"]) {
    const r = await get(`/img/${img}`);
    assert.equal(r.status, 200, `GET /img/${img} should be 200, got ${r.status}`);
    assert.ok(r.type.startsWith("image/webp"), `/img/${img} must serve as image/webp, got ${r.type}`);
    assert.ok(r.text.length > 10000, `/img/${img} response looks empty`);
  }
});

test("public pages still serve 200", async () => {
  for (const p of ["/login", "/signup", "/privacy", "/terms", "/contact", "/style.css", "/app.js"]) {
    const r = await get(p);
    assert.equal(r.status, 200, `GET ${p} should be 200, got ${r.status}`);
  }
});
