// CarbonShift published methodology — version 2.0.0.
//
// This is the single source of truth for how every carbon and cost figure
// CarbonShift reports is calculated. The document form lives in
// docs/METHODOLOGY.md; the two must agree. An auditor must be able to
// re-perform any one job's figure from the export alone (inputs + factors +
// version), per the market-research build list (M2).
//
// The formulae below describe src/engine.mjs exactly as implemented —
// including its limits. Where the engine does something simpler than the
// textbook formula (no separate PUE multiplier, user-declared utilisation,
// average-only grid intensity, embodied carbon excluded), that is stated
// here as a limitation, not hidden.

export const METHODOLOGY_VERSION = "2.0.0";
export const METHODOLOGY_DATE = "2026-12-29";

export const METHODOLOGY = {
  name: "CarbonShift carbon and cost methodology",
  version: METHODOLOGY_VERSION,
  date: METHODOLOGY_DATE,
  status: "published",
  // Every figure CarbonShift reports carries this version, so a figure can
  // always be traced to the method that produced it (see restatementPolicy).
  scope:
    "Carbon and cost of running deferrable cloud workloads (backups, ETL, " +
    "ML training, reports, sync) on AWS on-demand compute, scheduled into " +
    "cheaper, lower-carbon time windows. Cloud emissions reported here sit " +
    "in the customer's Scope 3 inventory (purchased goods and services / " +
    "upstream leased assets) under the GHG Protocol; CarbonShift does not " +
    "report the customer's Scope 1 or Scope 2. Offsets are never netted " +
    "against reported emissions.",

  // --- The formulae, exactly as implemented in src/engine.mjs --------------
  formula: {
    cost: {
      formula: "costUsd = durationHours × computeUnits × pricePerHour(instanceType, region)",
      description:
        "Duration in hours multiplied by the number of compute units " +
        "multiplied by the real AWS on-demand price (USD per instance-hour) " +
        "for that instance type in that region, from the extracted AWS Price " +
        "List table (src/prices.json). The table is extracted from the public " +
        "AWS Price List bulk data — On-Demand, Linux, shared tenancy, no " +
        "pre-installed software, capacitystatus Used — never hand-written. " +
        "A missing price is never invented: the engine throws and scheduling " +
        "refuses. Prices are on-demand list prices; Savings Plans, Reserved " +
        "Instances and spot discounts are NOT applied, so a shifted job's " +
        "$ saving is the on-demand saving, not necessarily the cash saving " +
        "on a commitment-covered account.",
      units: "USD",
      source: "AWS Price List bulk data (src/prices.json; source and fetch date recorded in the file)",
    },
    energy: {
      formula: "energyKwh = durationHours × computeUnits × 0.4 kWh per compute-hour",
      description:
        "Energy is duration × compute units × ENERGY_KWH_PER_COMPUTE_HOUR " +
        "(0.4 kWh per compute-hour), the single energy factor in " +
        "src/engine.mjs. It is a fixed planning factor per compute unit, " +
        "not a measured value: CarbonShift does not meter instance power " +
        "draw and does not use SPECpower per-CPU-family wattages.",
      units: "kWh",
      kwhPerComputeHour: 0.4,
    },
    operationalCo2e: {
      formula: "co2G = energyKwh × gridIntensityGPerKwh",
      description:
        "Operational CO2e is energy multiplied by the live grid carbon " +
        "intensity (gCO2/kWh) for the region at the run's start hour. For " +
        "London the hourly value comes from the live 48-hour forecast curve; " +
        "for every other live region the current reading is used flat for " +
        "the whole run. The intensity is the intensity at the scheduled " +
        "start hour — the run is not integrated hour-by-hour against a " +
        "forecast curve beyond that single start-hour value.",
      units: "gCO2e",
    },
  },

  // --- PUE: stated honestly -------------------------------------------------
  pue: {
    applied: false,
    multiplier: null,
    statement:
      "No separate PUE (Power Usage Effectiveness) multiplier is applied. " +
      "The 0.4 kWh per compute-hour factor in the energy formula is the " +
      "whole energy model: it is a single planning factor per compute unit " +
      "that stands in for server power draw, and no data-centre overhead " +
      "factor is multiplied on top of it.",
    limitation:
      "Because no PUE is applied, the reported energy — and therefore the " +
      "reported CO2e — does not include data-centre cooling, power " +
      "distribution and other facility overhead. Figures are therefore " +
      "understated relative to a full facility-energy accounting such as " +
      "Cloud Carbon Footprint's (energy × PUE) model. This is a known, " +
      "stated limitation of methodology v2.0.0.",
  },

  // --- Utilisation: stated honestly -----------------------------------------
  utilisation: {
    source: "user-declared compute units",
    statement:
      "Utilisation is NOT measured. The workload's compute units are " +
      "declared by the user when the workload is created (1–64, validated " +
      "by the engine), and the energy and cost formulae scale linearly " +
      "with that declared number. CarbonShift does not read CPU/memory " +
      "utilisation from CloudWatch or any other source, and it does not " +
      "apply a utilisation fallback (such as the 50% fallback used by " +
      "Cloud Carbon Footprint). A job that declares 4 compute units but " +
      "uses 1 is reported as if it used 4.",
    limitation:
      "Reported energy and CO2e scale with declared, not actual, " +
      "utilisation. Over-declared units overstate the footprint; " +
      "under-declared units understate it.",
  },

  // --- Grid intensity sources ----------------------------------------------
  gridSources: [
    {
      region: "eu-west-2",
      name: "London",
      provider: "NESO (National Energy System Operator) Carbon Intensity API",
      endpoint: "https://api.carbonintensity.org.uk",
      detail:
        "Free, no key. Current half-hour intensity for England plus a " +
        "48-hour forecast (half-hourly slots, aggregated to an hourly " +
        "curve). This is the only source that supplies a forecast curve, " +
        "so it is the only region where time-shifting is driven by a " +
        "forward-looking intensity curve.",
      granularity: "30 minutes (current), hourly curve (forecast, 48 h)",
      licence: "CC BY 4.0",
    },
    {
      region: "eu-west-3",
      name: "Paris",
      provider: "RTE éCO2mix open data (ODRÉ)",
      endpoint: "https://opendata.reseaux-energies.fr",
      detail:
        "Free, no key. Latest real-time 15-minute row (taux_co2, gCO2/kWh). " +
        "RTE publishes no CO2 forecast, so the engine uses the current " +
        "value flat for the whole run. A reading older than 2 hours (or " +
        "dated more than 1 hour in the future) is rejected and the region " +
        "is marked unavailable. France's grid is structurally clean " +
        "(nuclear; ~22 gCO2/kWh in 2024 vs ~124 gCO2/kWh for the UK), so " +
        "within-France time-shifting saves far less than UK shifting — " +
        "CarbonShift shows this honestly rather than inflating the saving.",
      granularity: "15 minutes (real-time only, no forecast)",
      licence: "Open data (ODRÉ)",
    },
    {
      region: "all regions",
      name: "Electricity Maps (optional)",
      provider: "Electricity Maps",
      endpoint: "https://api.electricitymap.org/v3/carbon-intensity/latest",
      detail:
        "Used ONLY when ELECTRICITYMAPS_API_KEY is configured. Live " +
        "current intensity (flow-traced, lifecycle, gCO2eq/kWh) for all 11 " +
        "regions. Without a key, regions other than London and Paris are " +
        "unavailable and are never scheduled. A live Electricity Maps " +
        "reading replaces the NESO value for London too.",
      granularity: "Live current reading",
      licence: "Commercial (key required)",
    },
  ],
  gridSourceNote:
    "A region with no live data is never scheduled. Scheduling refuses " +
    "with a clear error rather than falling back to an invented or stale " +
    "intensity. There is no built-in reference dataset and no day-profile.",

  // --- Location-based vs market-based ---------------------------------------
  locationVsMarketBased: {
    reported: "location-based (LBM) only",
    marketBasedReported: false,
    statement:
      "Every CarbonShift figure is location-based: the average grid " +
      "intensity where the electricity is consumed. Market-based figures " +
      "are NOT reported. No renewable-energy certificates, guarantees of " +
      "origin, power-purchase agreements or residual-mix adjustments are " +
      "accounted for. The GHG Protocol requires Scope 2 to be reported " +
      "both ways; CarbonShift reports one way (LBM) and states that, so " +
      "its figures must not be presented as a dual-method Scope 2 " +
      "disclosure. Reconciliation against AWS uses AWS's " +
      "TOTAL_LBM_CARBON_EMISSIONS for the same reason — LBM against LBM.",
  },

  // --- Embodied carbon -------------------------------------------------------
  embodiedCarbon: {
    included: false,
    statement:
      "Embodied carbon is EXCLUDED. Manufacturing, transport and " +
      "end-of-life emissions of servers, networking and data-centre " +
      "buildings are not counted in any CarbonShift figure. The SCI " +
      "embodied term M is therefore 0 (see sci below). AWS's own " +
      "Sustainability figures DO include Scope 3 (which covers embodied " +
      "emissions), so this exclusion is one of the known causes of " +
      "variance in the monthly reconciliation.",
  },

  // --- Average vs marginal ---------------------------------------------------
  averageVsMarginal: {
    schedulingBasis: "average grid intensity",
    marginalAvailable: false,
    statement:
      "Scheduling savings are computed on AVERAGE grid intensity (NESO / " +
      "RTE / Electricity Maps consumption intensity). The consequential, " +
      "marginal-emissions saving — what generator actually turns on or " +
      "off if the job runs now versus later — is NOT available: the " +
      "marginal signal (WattTime) requires a paid Pro plan, and " +
      "CarbonShift has no WattTime key. Reported CO2e avoided is therefore " +
      "an average-intensity saving, suitable for inventory-style reporting, " +
      "and must not be presented as a marginal/consequential saving. " +
      "Average is used for the reported inventory and for the scheduling " +
      "decision alike, and both are labelled as average.",
  },

  // --- SCI (Software Carbon Intensity, ISO/IEC 21031:2024) -------------------
  sci: {
    standard: "ISO/IEC 21031:2024 (Green Software Foundation SCI)",
    formula: "SCI = (E × I + M) / R",
    perJob: {
      unit: "gCO2e per job",
      definition:
        "SCI per job is the job's operational CO2e in grams, with R = 1 " +
        "job: sciPerJob(co2G) = co2G. M (embodied carbon) is 0 because " +
        "embodied carbon is excluded (see embodiedCarbon).",
    },
    perComputeHour: {
      unit: "gCO2e per compute-hour",
      definition:
        "SCI per compute-hour is the job's operational CO2e divided by " +
        "its compute-hours: sciPerComputeHour(co2G, durationHours, " +
        "computeUnits) = co2G / (durationHours × computeUnits). With the " +
        "v2.0.0 energy model this equals 0.4 × grid intensity " +
        "(gCO2/kWh) for the run's start hour.",
    },
  },

  // --- Green Score -----------------------------------------------------------
  greenScore: {
    definition:
      "Baseline-anchored improvement over running the job NOW, not a " +
      "ranking against other candidate windows.",
    formula:
      "costScore = round(100 × max(0, costNow − cost) / costNow); " +
      "carbonScore = round(100 × max(0, co2Now − co2) / co2Now); " +
      "greenScore = round(100 × (0.5 × costScore/100 + 0.5 × carbonScore/100))",
    weights: { cost: 0.5, carbon: 0.5 },
    baseline:
      "Running the job now in the user's default region (when it has live " +
      "carbon data and a real price), otherwise the cheapest live region. " +
      "The baseline region is always named alongside the score, so " +
      "'saved vs what?' has one answer everywhere the score appears.",
    interpretation:
      "0 means scheduling gains nothing over running now; 100 would mean " +
      "free and zero-carbon (the theoretical maximum, never reached in " +
      "practice). The score and the $ / gCO2e savings shown next to it " +
      "measure the same thing against the same baseline and can never " +
      "disagree. This replaced an earlier min-max normalisation across " +
      "the candidate set, under which the best of a bad set scored 100 " +
      "while saving nothing.",
    status:
      "Secondary, explained composite. Per the market-research build list " +
      "(M12), the Green Score is not the headline: the headline figures " +
      "are $ saved, kgCO2e saved and deadline compliance, with the score " +
      "and its formula shown beside them.",
  },

  // --- Restatement policy ----------------------------------------------------
  restatementPolicy: {
    versioned: true,
    statement:
      "The methodology is versioned. Every reported figure carries the " +
      "methodology version that produced it. On a version change, " +
      "historical figures are recomputed under the new version and the " +
      "change is noted (what changed, why, and the version pair), so a " +
      "year-on-year comparison is never silently comparing two different " +
      "methods. A version change that alters a factor (for example adding " +
      "a PUE multiplier or switching to measured utilisation) restates all " +
      "affected historical figures; the restatement is recorded in the " +
      "audit log and disclosed on the methodology page.",
  },

  // --- Data freshness ----------------------------------------------------------
  dataFreshness: {
    ukCurrent: "Live; server-side cache 5 minutes; fetch timeout 8 seconds.",
    ukForecast: "Live 48-hour forecast; server-side cache 5 minutes.",
    franceCurrent: "Live real-time; readings older than 2 hours rejected.",
    electricityMaps: "Live current reading; server-side cache 5 minutes.",
    awsPrices:
      "Extracted at build time from the public AWS Price List bulk data; " +
      "the fetch date is shown in the product. Re-run " +
      "scripts/fetch-prices.mjs to refresh. A stale table is visible, " +
      "not silent.",
    awsSustainability:
      "Monthly estimates, ~15–21 days latency: the AWS-reported figure " +
      "for a month is not final until well into the following month. " +
      "Reconciliation therefore compares CarbonShift's scheduled-workload " +
      "total for a month against the AWS figure once AWS has published it, " +
      "and the comparison is labelled with both figures' as-of dates.",
    cacheNote:
      "Reconciled AWS monthly totals are cached per period (billingmeta " +
      "awsCarbon) and re-fetched when stale or missing; the cache never " +
      "substitutes for a live AWS figure in a new period.",
  },

  // --- Reconciliation (M3) -----------------------------------------------------
  reconciliation: {
    source: "AWS Sustainability API — GetEstimatedCarbonEmissions",
    endpoint: "POST https://sustainability.{region}.amazonaws.com/v1/estimated-carbon-emissions",
    emissionsType: "TOTAL_LBM_CARBON_EMISSIONS",
    unit: "MTCO2e (converted to kg: × 1,000)",
    granularity: "MONTHLY",
    statement:
      "Once a month, CarbonShift pulls the AWS-reported total (location-" +
      "based, monthly granularity) for the account and compares it with " +
      "CarbonShift's own estimate for the same period: the sum of " +
      "completed/scheduled workload CO2 for the period, plus " +
      "billing-derived carbon where available. The variance and its " +
      "explained causes are shown, not hidden. The comparison is LBM " +
      "against LBM.",
    knownVarianceCauses: [
      "CarbonShift covers scheduled workloads only; AWS covers the whole account (all services, regions and untracked usage).",
      "CarbonShift uses live average grid intensity at schedule time; AWS reports monthly modelled estimates (methodology v3.0.x) with ~15–21 days latency.",
      "Embodied carbon is excluded from CarbonShift and included in AWS Scope 3.",
      "CarbonShift prices and scores on-demand list prices; AWS emissions are independent of pricing, so price/commitment differences do not affect the carbon variance — but any workload CarbonShift never saw (manual runs, other tools) appears only on the AWS side.",
      "CarbonShift intensity is the start-hour value held flat for the run; AWS allocates hourly machine power against hourly grid factors.",
    ],
    notConnected:
      "Without a connected AWS account there is nothing to reconcile " +
      "against. The reconciliation endpoint returns connected: false and " +
      "says so plainly instead of inventing an AWS figure.",
  },

  // --- What this methodology does not claim ------------------------------------
  limitations: [
    "No separate PUE multiplier is applied (see pue).",
    "Utilisation is user-declared, not measured (see utilisation).",
    "Market-based (MBM) figures are not reported (see locationVsMarketBased).",
    "Embodied carbon is excluded (see embodiedCarbon).",
    "Marginal-emissions savings are not available; savings are average-intensity savings (see averageVsMarginal).",
    "Grid intensity is the start-hour value held flat for the run, except for London where the hourly forecast curve supplies the start-hour value.",
    "Cost is on-demand list price; Savings Plans, Reserved Instances and spot discounts are not applied.",
    "Figures are estimates for scheduling decisions, not a verified GHG inventory. They have not been independently verified; AWS's methodology (v3.0.x) is the independently verified reference used for reconciliation.",
  ],

  references: [
    "GHG Protocol — Corporate Standard; Scope 2 Guidance (2015); Scope 3 Standard (15 categories).",
    "ISO/IEC 21031:2024 — Software Carbon Intensity (SCI) specification (Green Software Foundation).",
    "Green Software Foundation — Carbon Aware SDK; SCI = (E × I + M) / R.",
    "AWS Sustainability console and API — GetEstimatedCarbonEmissions; methodology v3.0.x; CCFT deprecated 30 Jun 2026.",
    "Cloud Carbon Footprint — open-source methodology (energy × PUE × grid factors + embodied).",
    "NESO Carbon Intensity API (api.carbonintensity.org.uk); RTE éCO2mix open data; Electricity Maps; WattTime (marginal signal, paid).",
    "CarbonShift market & industry research, 29 Dec 2026 — §4 (standards) and §6 M2/M3.",
  ],
};

// SCI (ISO/IEC 21031:2024): SCI = (E × I + M) / R, with M = 0 (embodied
// carbon excluded — see METHODOLOGY.embodiedCarbon).
//
// sciPerJob: R = 1 job, so SCI is the job's operational CO2e in gCO2e.
// sciPerComputeHour: R = durationHours × computeUnits compute-hours.
export function sciPerJob(co2G) {
  if (!Number.isFinite(co2G) || co2G < 0) {
    throw new Error("co2G must be a finite number >= 0");
  }
  return co2G;
}

export function sciPerComputeHour(co2G, durationHours, computeUnits = 1) {
  if (!Number.isFinite(co2G) || co2G < 0) {
    throw new Error("co2G must be a finite number >= 0");
  }
  if (!Number.isFinite(durationHours) || durationHours <= 0) {
    throw new Error("durationHours must be a finite number > 0");
  }
  if (!Number.isFinite(computeUnits) || computeUnits <= 0) {
    throw new Error("computeUnits must be a finite number > 0");
  }
  return co2G / (durationHours * computeUnits);
}
