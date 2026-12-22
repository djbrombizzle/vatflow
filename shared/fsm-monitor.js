/**
 * FSM (fsm.html) monitor components, modelled on the FSM User's Guide v13.0 (Chapters 3, 5 and 6):
 *
 *   timeLine      Time Line (Section 3.5) and, in GDT mode, the GDT Time Line (Section 3.12)
 *   barGraph      Bar Graph (Section 3.4) and, in GDT mode, the GDT Bar Graph (Section 3.9)
 *   flightList    Flight List (Chapter 6): columns, sort, group, filter, export; GDT columns in GDT mode
 *   flightInfo    Flight Info window (Figure 6-37)
 *   flightDetail  Flight Detail window (Figure 6-38) plus the flight's event history and route
 *   search        Search By Callsign (Figure 6-34)
 *
 * The pure helpers (colour schemes, binning, legend counts, axis scaling, flow rate, wildcards,
 * CSV) are exported for scripts/test-fsm-monitor.mjs. Nothing here touches the DOM at import
 * time, so the module also loads in node; the UI kit comes from the shell's app object.
 */
import * as F from "./fsm-core.js";
import * as DF from "./demand-forecast.js";
import * as X from "./fsm-flight-extra.js";

const MIN = 60e3, HOUR = 3600e3;
const TAXI_MIN = 10;

/* ================================================================ pure helpers (exported) */

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bare = (apt) => String(apt || "").replace(/^K(?=[A-Z0-9]{3}$)/, "");
const dd = (t) => (t == null || !isFinite(t) ? "" : F.ddSlashHhmm(t));
const ddOr = (t, pre = "") => (t == null || !isFinite(t) ? "-" : pre + F.ddSlashHhmm(t));
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/** The 20-colour palette of the colour menus (Table 3-6 order). */
export const PALETTE20 = ["#FF0000", "#0000FF", "#00FF00", "#00FFFF", "#FFFF00", "#FFC800", "#FF00FF", "#FFFFFF", "#FFAFAF", "#000080",
  "#800000", "#004000", "#663300", "#660066", "#CCFFFF", "#999933", "#666666", "#D2C8A0", "#00FF80", "#FF0066"];

/** Named colours of Table 3-4 / Table 6-1. */
export const COLORS = {
  lime: "#00FF00", red: "#FF0000", black: "#000000", brown: "#996600", dkgreen: "#008000", yellow: "#FFFF00", cyan: "#00FFFF",
  blue: "#0000FF", pink: "#FFAFAF", magenta: "#FF00FF", white: "#FFFFFF", orange: "#FFC800", gray: "#808080", maroon: "#800000",
  ltblue: "#ADD8E6", sand: "#D2B48C", purple: "#800080", navy: "#000080", salmon: "#FA8072", grey: "#C0C0C0",
};
/** Colour of a category whose legend box is unchecked: the flights stay, greyed out (Table 6-1 note). */
export const GREY = "__grey";

/** The 16 colour tabs (Color Schemes Selection order) and the 8 shown by default. */
export const ALL_TABS = ["status", "arrdep", "category", "class", "carrier", "afix", "dfix", "exemption", "user", "alarm", "centers", "distance", "subs", "cdm", "delay", "ctlType"];
export const DEFAULT_TABS = ["status", "arrdep", "category", "carrier", "afix", "dfix", "centers", "ctlType"];
export const TAB_LABEL = {
  status: "Status", arrdep: "Arr/Dep Status", category: "Aircraft Category", class: "Aircraft Class", carrier: "Carrier", afix: "Afix",
  dfix: "Dfix", exemption: "Exemption", user: "User", alarm: "Alarm Status", centers: "Centers", distance: "Distance",
  subs: "Substitution Status", cdm: "CDM Participation", delay: "Program Delay", ctlType: "Control Type",
};

/**
 * Static carriers (Table 6-4, US list) adapted to the airlines VATSIM pilots fly today: the slots of
 * carriers that no longer exist (COA, NWA, USA) hold SKW, ENY and RPA with the same colours.
 */
export const STATIC_CARRIERS = [["AAL", "#0000FF"], ["ASA", "#008000"], ["SKW", "#FF00FF"], ["DAL", "#00FF00"], ["DHL", "#FFAFAF"], ["FDX", "#FFA500"],
  ["JBU", "#000080"], ["ENY", "#996633"], ["SWA", "#FFC864"], ["UAL", "#FF0000"], ["UPS", "#00FFFF"], ["RPA", "#FFFF00"]];
/** Dynamic Top Carriers D1-D4 (Table 6-5). */
export const DYN_COLORS = ["#808080", "#800000", "#ADD8E6", "#D2B48C"];
/** Centers listed by the Centers tab (Table 3-7). */
export const CENTER_LIST = [...F.US_CENTERS, "ZZZ"];
const DIST_STEPS = [200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400];

const STATUS_ITEMS = [
  { id: "priority", label: "Priority", color: COLORS.magenta, opt: true },
  { id: "removed", label: "Removed", color: COLORS.blue, opt: true },
  { id: "cnx", label: "Cancelled", color: COLORS.cyan, top: 1 },
  { id: "gs", label: "Ground Stopped", color: COLORS.yellow },
  { id: "past", label: "Dep (Past ETD)", color: COLORS.dkgreen },
  { id: "noctd", label: "Dep (No CTD)", color: COLORS.lime },
  { id: "ctd", label: "Dep (CTD Issued)", color: COLORS.brown },
  { id: "ctdx", label: "Dep (CTD Other Element)", color: COLORS.orange },
  { id: "act", label: "Flight Active", color: COLORS.red },
  { id: "arr", label: "Arrived", color: COLORS.black },
  { id: "unas", label: "Unassigned Slots", color: COLORS.white, top: 2 },
];
const DELAY_ITEMS = [
  { id: "nc", label: "Not Controlled", color: COLORS.white }, { id: "oth", label: "Controlled Other Element", color: COLORS.orange },
  { id: "d0", label: "0-29 Minutes", color: COLORS.lime }, { id: "d30", label: "30-59 Minutes", color: COLORS.blue },
  { id: "d60", label: "60-89 Minutes", color: COLORS.cyan }, { id: "d90", label: "90-119 Minutes", color: COLORS.gray },
  { id: "d120", label: "120-149 Minutes", color: COLORS.pink }, { id: "d150", label: "150-179 Minutes", color: COLORS.yellow },
  { id: "d180", label: "180-209 Minutes", color: COLORS.maroon }, { id: "d210", label: "210-239 Minutes", color: COLORS.magenta },
  { id: "d240", label: "More than 240 Minutes", color: COLORS.red },
];
const CTL_ITEMS = [
  { id: "other", label: "Controlled by another Element", color: COLORS.orange }, { id: "bridge", label: "Bridge", color: COLORS.purple },
  { id: "gaap", label: "GAAP", color: COLORS.pink }, { id: "none", label: "Not Controlled", color: COLORS.lime },
  { id: "faa", label: "FAA", color: COLORS.dkgreen }, { id: "act", label: "Flight Active", color: COLORS.red },
  { id: "gs", label: "Ground Stop (GS)", color: COLORS.yellow }, { id: "prog", label: "Program (GDP, AFP, etc.)", color: COLORS.brown },
  { id: "nas", label: "NAS User (SUB)", color: COLORS.ltblue }, { id: "arr", label: "Arrived", color: COLORS.black },
  { id: "cnx", label: "Cancelled", color: COLORS.cyan, top: 1 },
];

/**
 * Legend items of a colour tab, in menu order (top to bottom, Figure 3-30). ctx holds the per-window
 * lists: carriers {stat, dyn, single}, fixes {afix, dfix}, centersExtra.
 */
export function schemeItems(tab, ctx = {}) {
  switch (tab) {
    case "status": return STATUS_ITEMS;
    case "arrdep": return [{ id: "arr", label: "Arriving", color: COLORS.lime }, { id: "dep", label: "Departing", color: COLORS.blue }];
    case "category": return [{ id: "T", label: "Turbo", color: COLORS.lime }, { id: "J", label: "Jet", color: COLORS.red }, { id: "P", label: "Propeller", color: COLORS.black }, { id: "U", label: "Unknown", color: COLORS.yellow }];
    case "class": return [{ id: "S", label: "Small", color: COLORS.black }, { id: "L", label: "Large", color: COLORS.lime }, { id: "H", label: "Heavy", color: COLORS.red }, { id: "J", label: "Super", color: COLORS.yellow }, { id: "U", label: "Unknown", color: COLORS.white }];
    case "carrier": {
      const c = ctx.carriers || { stat: STATIC_CARRIERS, dyn: [], single: [] };
      return [
        ...(c.single || []).map((code, i) => (code ? { id: "s:" + code, label: `${code} (Airline ${i + 1})`, color: COLORS.white } : null)).filter(Boolean),
        ...c.stat.map(([code, color]) => ({ id: code, label: code, color })),
        ...(c.dyn || []).map((code, i) => ({ id: code, label: `${code} - D${i + 1}`, color: DYN_COLORS[i] })),
        { id: "other", label: "All Other Carriers", color: COLORS.black },
      ];
    }
    case "afix": case "dfix": {
      const list = (ctx.fixes && ctx.fixes[tab]) || [];
      return [...list.map((x) => ({ id: x.fix, label: x.fix, color: x.color })), { id: "other", label: "Other", color: COLORS.black }];
    }
    case "exemption": return [{ id: "exc", label: "Flts Excluded", color: COLORS.black }, { id: "exm", label: "Flts Exempted", color: COLORS.lime }, { id: "non", label: "Flts Not Exempted", color: COLORS.red }];
    case "user": return [{ id: "F", label: "Air Cargo", color: COLORS.blue }, { id: "C", label: "Carrier", color: COLORS.magenta }, { id: "G", label: "General Aviation", color: COLORS.lime },
      { id: "M", label: "Military", color: COLORS.brown }, { id: "T", label: "Air Taxi", color: COLORS.orange }, { id: "O", label: "Other", color: COLORS.cyan }, { id: "U", label: "Unknown", color: COLORS.red }];
    case "alarm": return [{ id: "alarm", label: "Flights with alarm set", color: COLORS.red }, { id: "none", label: "Other flights", color: COLORS.black }];
    case "centers": return [...CENTER_LIST, ...(ctx.centersExtra || [])].map((c) => ({ id: c, label: c, color: COLORS.red }));
    case "distance": return [...DIST_STEPS.map((d, i) => ({ id: "<" + d, label: "<" + d, color: PALETTE20[i] })), { id: ">=2400", label: ">=2400", color: PALETTE20[12] }, { id: "unk", label: "Unknown", color: COLORS.grey }];
    case "subs": return [{ id: "sub", label: "Subbing Flights", color: COLORS.lime }, { id: "non", label: "Non-Subbing Flights", color: COLORS.red }];
    case "cdm": return [{ id: "Y", label: "Participant", color: COLORS.lime }, { id: "N", label: "Non-participant", color: COLORS.red }];
    case "delay": return DELAY_ITEMS;
    case "ctlType": return CTL_ITEMS;
    default: return [];
  }
}

/** Legend entries hidden by default (Status: Priority and Removed are optional overrides, unchecked). */
export function defaultHidden(tab) { return tab === "status" ? ["priority", "removed"] : []; }

/** Stacking order of a bar, bottom to top: the menu order reversed, Cancelled and Unassigned Slots on top. */
export function stackOrder(tab, ctx = {}) {
  const items = schemeItems(tab, ctx);
  const base = items.filter((i) => !i.top).reverse();
  const top = items.filter((i) => i.top).sort((a, b) => a.top - b.top);
  return [...base, ...top].map((i) => i.id);
}

/** Program Delay bucket (Table 6-11). */
export function delayBucket(min) {
  const m = Math.max(0, Math.round(min || 0));
  if (m >= 240) return "d240";
  return "d" + Math.floor(m / 30) * 30;
}
/** Distance bucket (Table 3-7): <200 … <2400, >=2400. */
export function distanceBucket(nm) {
  if (nm == null || !isFinite(nm)) return "unk";
  for (const d of DIST_STEPS) if (nm < d) return "<" + d;
  return ">=2400";
}

/**
 * The category of a record in a colour tab (before legend greying). Records: fsm-data records, or
 * modeled rows ({...record, _model}) in GDT mode, or unassigned-slot placeholders ({slot: true}).
 */
export function classify(tab, r, ctx = {}) {
  const hidden = ctx.hidden || new Set();
  if (r.slot) return "unas";
  switch (tab) {
    case "status": {
      if (r.status === "CNX") return "cnx";
      if (!hidden.has("priority") && r.priority && !r.active && r.status !== "ARR") return "priority";
      return { ARR: "arr", ACT: "act", GS: "gs", CTD: "ctd", CTDX: "ctdx", PAST: "past", NOCTD: "noctd" }[r.status] || (r.active ? "act" : "noctd");
    }
    case "arrdep": return r.kind === "dep" ? "dep" : "arr";
    case "category": return r.type ? (r.cat || "J") : "U";
    case "class": return r.cls || "U";
    case "carrier": {
      const c = ctx.carriers || { stat: STATIC_CARRIERS, dyn: [], single: [] };
      const code = r.major || r.carrier || "";
      if ((c.single || []).includes(code) && code) return "s:" + code;
      if (c.stat.some(([x]) => x === code)) return code;
      if ((c.dyn || []).includes(code)) return code;
      return "other";
    }
    case "afix": case "dfix": {
      if (tab === "afix" && r.kind === "dep") return "other";
      const v = r[tab];
      const list = (ctx.fixes && ctx.fixes[tab]) || [];
      return v && v !== "OTHER" && list.some((x) => x.fix === v) ? v : "other";
    }
    case "exemption": {
      const m = r._model || ctx.gdt?.byCs?.get(r.cs);
      if (m) return m.exempt ? "exm" : "non";
      if (ctx.gdt) return "exc";
      if (r.ctd) return "non";
      const p = ctx.prog;
      return p && r.eta != null && r.eta >= p.start && r.eta < p.end ? "exm" : "exc";
    }
    case "user": return r.user || "U";
    case "alarm": return r.active && r.ctd && r.etd != null && Math.abs(r.etd - r.ctd) > 5 * MIN ? "alarm" : "none";
    case "centers": {
      const c = r.depCenter || "ZZZ";
      return CENTER_LIST.includes(c) || (ctx.centersExtra || []).includes(c) ? c : "ZZZ";
    }
    case "distance": return distanceBucket(r.gcd);
    case "subs": return !ctx.subsOff && r.cdm === "Y" ? "sub" : "non";
    case "cdm": return r.cdm === "Y" ? "Y" : "N";
    case "delay": {
      const m = r._model;
      if (m) return m.exempt ? "nc" : delayBucket(m.delayMin);
      if (!r.ctd) return "nc";
      if (r.ctlElement && r.ctlElement !== r.apt) return "oth";
      return delayBucket(r.edctDelay ?? r.progDelay);
    }
    case "ctlType": {
      if (r.status === "ARR") return "arr";
      if (r.status === "CNX") return "cnx";
      if (r.active) return "act";
      const m = r._model;
      if (m) return m.exempt ? "none" : m.control === "GS" ? "gs" : m.control === "RSLOT" ? "gaap" : "prog";
      if (r.gs) return "gs";
      if (r.ctd) {
        if (r.ctlElement && r.ctlElement !== r.apt) return "other";
        const t = String(r.ctlType || "");
        if (/GAAP|RSLOT/.test(t)) return "gaap";
        if (/ECR|UPD/.test(t)) return "faa";
        if (/SUB|SCS/.test(t)) return "nas";
        if (/BRG/.test(t)) return "bridge";
        return "prog";
      }
      return "none";
    }
    default: return "other";
  }
}
/** Category after the legend: unchecked (hidden) categories become GREY. Optional items never grey. */
export function catFor(tab, r, ctx = {}) {
  const c = classify(tab, r, ctx);
  return ctx.hidden && ctx.hidden.has(c) ? GREY : c;
}
export function colorOf(tab, cat, ctx = {}) {
  if (cat === GREY) return COLORS.grey;
  const it = schemeItems(tab, ctx).find((i) => i.id === cat);
  return it ? it.color : COLORS.black;
}

/**
 * Bin records by time: bins of binMs from start. Returns [{t, total, cats: Map(cat → [records])}].
 * Records with no time or outside the range are skipped.
 */
export function binRows(rows, { start, binMs, nBins, timeOf, catOf }) {
  const bins = Array.from({ length: nBins }, (_, i) => ({ t: start + i * binMs, total: 0, cats: new Map() }));
  for (const r of rows) {
    const t = timeOf(r);
    if (t == null || !isFinite(t)) continue;
    const i = Math.floor((t - start) / binMs);
    if (i < 0 || i >= nBins) continue;
    const c = catOf(r);
    const b = bins[i];
    b.total++;
    let a = b.cats.get(c);
    if (!a) b.cats.set(c, (a = []));
    a.push(r);
  }
  return bins;
}

/** Flights per legend category: Map(cat → n). */
export function legendCounts(rows, catOf) {
  const m = new Map();
  for (const r of rows) { const c = catOf(r); m.set(c, (m.get(c) || 0) + 1); }
  return m;
}

/** "Nice" Y axis: six major divisions (Figure 3-29: 0-24 by 4). Returns {max, step}. */
export function niceAxis(v) {
  const steps = [1, 2, 4, 5, 10, 20, 25, 40, 50, 100, 200, 250, 400, 500, 1000];
  const need = Math.max(0, +v || 0);
  for (const s of steps) if (s * 6 >= need) return { max: s * 6, step: s };
  const s = Math.ceil(need / 6000) * 1000;
  return { max: s * 6, step: s };
}

/**
 * Continuous flow rate (View > Arrival/Departure Flow Rate): at every stepMin from t0 to t1, the number
 * of times within ±30 minutes (an hourly rate), scaled to the bin. Returns [{t, v}].
 */
export function flowRate(times, t0, t1, stepMin = 5, binMin = 60) {
  const ts = times.filter((t) => t != null && isFinite(t)).sort((a, b) => a - b);
  const out = [];
  let lo = 0, hi = 0;
  for (let t = t0; t <= t1; t += stepMin * MIN) {
    while (lo < ts.length && ts[lo] < t - 30 * MIN) lo++;
    while (hi < ts.length && ts[hi] < t + 30 * MIN) hi++;
    out.push({ t, v: ((hi - lo) * binMin) / 60 });
  }
  return out;
}

/** The time a record is placed by under each Display choice (Section 3.4 Display menu). */
export function timeOfFor(display, taxiMin = TAXI_MIN) {
  switch (display) {
    case "BETA": return (r) => r.beta ?? r.eta;
    case "IGTA - Taxi": return (r) => (r.igta != null ? r.igta - taxiMin * MIN : r.eta);
    case "OCTA": return (r) => r.octa ?? r.cta ?? r.oeta ?? r.eta;
    // VATSIM has no fix crossing estimates: the arrival fix is taken as 12 minutes before the ETA.
    case "EAFT": return (r) => (r.eta != null && r.afix && r.afix !== "OTHER" ? r.eta - 12 * MIN : r.eta);
    case "CTA": return (r) => r.cta ?? r.eta;
    default: return (r) => r.eta;
  }
}
export const DISPLAYS = ["ETA", "BETA", "IGTA - Taxi", "OCTA", "EAFT", "CTA", "ENTRY", "BENTRY", "OENTRY"];

/** Search By Callsign wildcards: ? one character, * any number (Figure 6-36). */
export function matchWild(pattern, text) {
  const p = String(pattern || "").trim().toUpperCase();
  if (!p) return true;
  const re = new RegExp("^" + p.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\?/g, ".").replace(/\*/g, ".*") + "$");
  return re.test(String(text || "").toUpperCase());
}

/** Dynamic Top Carriers (Table 6-5): the busiest non-static carriers with at least `min` flights, at most 4. */
export function dynamicCarriers(rows, staticCodes, min = 3, n = 4) {
  const st = new Set(staticCodes);
  const m = new Map();
  for (const r of rows) {
    const c = r.major || r.carrier;
    if (!c || c === "GA" || st.has(c)) continue;
    m.set(c, (m.get(c) || 0) + 1);
  }
  return [...m.entries()].filter(([, k]) => k >= min).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, n).map(([c]) => c);
}
/** Fix order for the Afix/Dfix tabs: fixes by flight count, coloured red, blue, green, … (Figure 3-36). */
export function fixOrder(rows, key, max = 12) {
  const m = new Map();
  for (const r of rows) {
    if (key === "afix" && r.kind === "dep") continue;
    const v = r[key];
    if (!v || v === "OTHER") continue;
    m.set(v, (m.get(v) || 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, max).map(([fix], i) => ({ fix, color: PALETTE20[i % 20] }));
}

/** SID and STAR with their transitions from a filed route (Flight Detail: DP / DTRSN / STAR / STRSN). */
export function procedures(route) {
  const toks = String(route || "").toUpperCase().split(/\s+/).flatMap((t) => t.split(".")).map((t) => t.replace(/\/.*$/, "")).filter((t) => t && t !== "DCT");
  const proc = /^[A-Z]{3,5}\d[A-Z]?$/;
  const out = { dp: null, dtrsn: null, star: null, strsn: null };
  if (toks.length && proc.test(toks[0])) { out.dp = toks[0]; out.dtrsn = toks[1] && !proc.test(toks[1]) ? toks[1] : null; }
  const n = toks.length;
  if (n > 1 && proc.test(toks[n - 1]) && toks[n - 1] !== out.dp) { out.star = toks[n - 1]; out.strsn = toks[n - 2] && !proc.test(toks[n - 2]) ? toks[n - 2] : null; }
  return out;
}

/**
 * Delay and cancel flags of Flight Info / Flight Detail: {delay: {ALD, GDP, AFP, DAS, GSD, TOD, CTOP},
 * cancel: {UX, FX, RZ, RS, TO, DV, RM}, todMin, toMin, do}. A value true means highlighted.
 */
export function flightFlags(r, now = Date.now()) {
  const ctl = String(r.ctlType || "");
  const tod = r.delayStatus === "TOD";
  return {
    delay: { ALD: false, GDP: !!r.ctd && !/DAS|GS/.test(ctl), AFP: false, DAS: /DAS/.test(ctl) || r.delayStatus === "DAS", GSD: !!r.gs || r.delayStatus === "GSD", TOD: tod, CTOP: false },
    cancel: { UX: false, FX: false, RZ: false, RS: false, TO: r.cnx === "TO", DV: r.cnx === "DV", RM: false },
    todMin: tod && r.oetd ? Math.max(0, Math.round((now - r.oetd) / MIN)) : null,
    toMin: r.cnx === "TO" && r.cnxAt && r.eta ? Math.max(0, Math.round((r.cnxAt - r.eta) / MIN)) : null,
    do: !!r.drop,
  };
}

/** Flight List CSV (Figure 6-33): element/date/time line, blank line, headers; prefixed times split in two columns. */
export function csvFor(cols, rows, headLine = []) {
  const q = (v) => { const s = String(v ?? ""); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const head = [];
  for (const c of cols) { if (c.pre) head.push(c.label + "prefix"); head.push(c.label); }
  const lines = [headLine.map(q).join(","), "", head.map(q).join(",")];
  for (const r of rows) {
    const cells = [];
    for (const c of cols) {
      if (c.pre) { const t = c.getT(r); cells.push(t == null ? "" : c.pre(r) || ""); cells.push(t == null ? "-" : dd(t)); }
      else cells.push(c.fmt(r));
    }
    lines.push(cells.map(q).join(","));
  }
  return lines.join("\n");
}

/** Multi-level sort ([{id, dir}], up to three levels); blanks first when ascending (Figure 6-31). */
export function multiSort(rows, sorts, fieldOf) {
  const keys = sorts.map((s) => ({ f: fieldOf(s.id), dir: s.dir || 1 })).filter((k) => k.f);
  if (!keys.length) return rows;
  const val = (f, r) => { const v = f.sort ? f.sort(r) : f.fmt(r); return v === "-" || v === "" ? null : v; };
  return rows.map((r) => ({ r, k: keys.map((k) => val(k.f, r)) })).sort((a, b) => {
    for (let i = 0; i < keys.length; i++) {
      const x = a.k[i], y = b.k[i];
      let c = 0;
      if (x == null && y == null) c = 0;
      else if (x == null) c = -1;
      else if (y == null) c = 1;
      else c = typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y), "en", { numeric: true });
      if (c) return c * keys[i].dir;
    }
    return 0;
  }).map((x) => x.r);
}

/* ================================================================ Flight List fields */

const tfield = (id, desc, getT, pre) => ({ id, label: id, desc, time: true, getT, pre, sort: (r) => getT(r) ?? null, fmt: (r) => ddOr(getT(r), pre ? pre(r) || "" : "") });
const field = (id, desc, fmt, sort) => ({ id, label: id, desc, fmt: (r) => { const v = fmt(r); return v == null || v === "" ? "-" : String(v); }, sort });
const mdl = (r) => r._model || null;

/** By Field columns (Add/Remove Columns), alphabetical as in Figure 6-25. */
export const FIELDS = [
  field("AbsDelay", "Absolute Delay (Max(0, ETA - (IGTA - Taxi)))", (r) => r.absDelay ?? 0, (r) => r.absDelay ?? 0),
  field("AC", "Carrier (major)", (r) => (r.major && r.major !== "GA" ? r.major : "")),
  field("AC_CAT", "Aircraft Category (Jet;Turbo;Prop)", (r) => ({ J: "Jet", T: "Turbo", P: "Prop" })[r.cat] || ""),
  field("ACENTR", "Arrival Center", (r) => r.arrCenter || ""),
  field("ACID", "NAS Aircraft ID", (r) => r.acid || r.cs),
  field("Active", "true if the flight is airborne", (r) => (r.active ? "true" : "false")),
  field("AFIX", "Arrival Fix", (r) => (r.afix && r.afix !== "OTHER" ? r.afix : "")),
  field("ALT", "Filed Altitude (hundreds of feet)", (r) => (r.alt ? Math.round(r.alt / 100) : ""), (r) => r.alt || 0),
  tfield("BETA", "Base Estimated Time of Arrival", (r) => r.beta),
  tfield("BETD", "Base Estimated Time of Departure", (r) => r.betd),
  field("CDM", "CDM Participant (Y/N)", (r) => r.cdm),
  field("CLASS", "Aircraft Weight Class", (r) => ({ S: "Small", L: "Large", H: "Heavy", J: "Super", U: "Unknown" })[r.cls] || ""),
  field("CNX", "Cancelled (cancel type)", (r) => (r.status === "CNX" ? r.cnx || "Y" : "")),
  tfield("CTA", "Controlled Time of Arrival", (r) => (mdl(r) ? (mdl(r).exempt ? null : mdl(r).cta) : r.cta)),
  tfield("CTD", "Controlled Time of Departure (EDCT)", (r) => (mdl(r) ? mdl(r).edct : r.ctd)),
  field("CTL_ELEM", "Control Element", (r) => (mdl(r) && !mdl(r).exempt ? bare(r.apt) : r.ctlElement ? bare(r.ctlElement) : "")),
  field("CTL_PRGM", "Control Program", (r) => (mdl(r) && !mdl(r).exempt ? bare(r.apt) : r.ctlElement ? bare(r.ctlElement) : "")),
  field("CTL_TYPE", "Control Type", (r) => (mdl(r) ? mdl(r).control : r.ctlType || "")),
  field("DCENTR", "Departure Center", (r) => (r.depCenter && r.depCenter !== "ZZZ" && r.depCenter !== "UNKN" ? r.depCenter : "")),
  field("DELAY", "Delay minutes (modeled in GDT, EDCT delay in LIVE)", (r) => (mdl(r) ? mdl(r).delayMin : r.ctd ? r.edctDelay : ""), (r) => (mdl(r) ? mdl(r).delayMin : r.edctDelay || 0)),
  field("DEST", "Destination Airport", (r) => bare(r.dest)),
  field("DFIX", "Departure Fix", (r) => (r.dfix && r.dfix !== "OTHER" ? r.dfix : "")),
  field("DLA_STATUS", "Delay Status (GDP DAS GSD TOD)", (r) => r.delayStatus || ""),
  field("DO", "Dropped Out (Y)", (r) => (r.drop ? "Y" : "")),
  field("DV", "Diverted (Y)", (r) => (r.cnx === "DV" ? "Y" : "")),
  field("EXEMPT", "Exempt from the modeled program (GDT)", (r) => (mdl(r) ? (mdl(r).exempt ? "Y" : "N") : "")),
  field("EXMPT_RSN", "Exemption Reason (GDT)", (r) => (mdl(r) ? mdl(r).reason : "")),
  tfield("ETA", "Estimated Time of Arrival", (r) => r.eta, (r) => r.etaPre || "E"),
  tfield("ETD", "Estimated Time of Departure", (r) => r.etd, (r) => r.etdPre || "P"),
  field("ETE", "Estimated Time En Route (minutes)", (r) => r.ete ?? "", (r) => r.ete ?? null),
  field("GCD", "Great Circle Distance (nm)", (r) => r.gcd ?? "", (r) => r.gcd ?? null),
  field("GS_KT", "Groundspeed (knots, VATSIM)", (r) => (r.f && r.f.gs ? r.f.gs : ""), (r) => r.f?.gs || 0),
  tfield("IGTA", "Initial Gate Time of Arrival", (r) => r.igta),
  tfield("IGTD", "Initial Gate Time of Departure", (r) => r.igtd),
  field("KIND", "Arrival or Departure", (r) => (r.kind === "dep" ? "DEP" : "ARR")),
  tfield("OETA", "Original Estimated Time of Arrival", (r) => r.oeta),
  tfield("OETD", "Original Estimated Time of Departure", (r) => r.oetd),
  field("ORIG", "Origin Airport", (r) => bare(r.orig)),
  field("PILOT", "Pilot name (VATSIM)", (r) => r.pilot || ""),
  field("PRIORITY", "Priority flight (LFG)", (r) => (r.priority ? "LFG" : "")),
  field("ProgDelay", "Program Delay (Max(0, CTA - BETA))", (r) => r.progDelay ?? 0, (r) => r.progDelay ?? 0),
  field("ROUTE", "Filed Route", (r) => r.route || ""),
  field("RULES", "Flight Rules", (r) => r.rules || ""),
  field("SLOT", "Arrival Slot (GDT)", (r) => (mdl(r) && mdl(r).slot >= 0 && !mdl(r).exempt ? `${bare(r.apt)}.${F.ddhhmm(mdl(r).cta)}A` : "")),
  field("STATUS", "Flight Status", (r) => r.status || ""),
  field("TYPE", "Aircraft Type", (r) => r.type || ""),
  field("USER", "User Class (C F T M G O U)", (r) => r.user || ""),
];
const FIELD_MAP = new Map(FIELDS.map((f) => [f.id, f]));
const CALC_TIMES = ["ETD", "ETA", "CTD", "CTA", "IGTD", "IGTA", "OETD", "OETA", "BETD", "BETA"];
/** A field by id, including FSM Calculated columns ("calc:ETA-IGTA" → minutes). */
export function fieldOf(id) {
  if (FIELD_MAP.has(id)) return FIELD_MAP.get(id);
  const m = /^calc:([A-Z]+)-([A-Z]+)$/.exec(id || "");
  if (m && FIELD_MAP.get(m[1])?.time && FIELD_MAP.get(m[2])?.time) {
    const a = FIELD_MAP.get(m[1]), b = FIELD_MAP.get(m[2]);
    const v = (r) => { const x = a.getT(r), y = b.getT(r); return x != null && y != null ? Math.round((x - y) / MIN) : null; };
    return { id, label: `${m[1]} - ${m[2]}`, desc: "FSM Calculated (minutes)", fmt: (r) => (v(r) == null ? "-" : String(v(r))), sort: v };
  }
  return null;
}
export const DEFAULT_COLS = ["ACID", "ETD", "ETA", "DCENTR", "ORIG", "AFIX", "DFIX", "DEST"];
export const GDT_COLS = ["ACID", "ETD", "ETA", "CTD", "CTA", "DELAY", "CTL_TYPE", "EXMPT_RSN", "ORIG", "DCENTR", "AFIX", "DEST"];

/** Apply Filter choices (Figure 6-32). */
export const STATUS_FILTERS = [
  ["Priority", (r) => !!r.priority], ["Removed", () => false], ["Cancelled", (r) => r.status === "CNX" && !r.drop], ["DO_not_CNX", (r) => !!r.drop],
  ["Arrived", (r) => r.status === "ARR"], ["Active", (r) => r.status === "ACT"], ["Ground_Stopped", (r) => r.status === "GS"],
  ["Departing-PastETD", (r) => r.status === "PAST"], ["Departing-NoCTD", (r) => r.status === "NOCTD"], ["Departing-CTDIssued", (r) => r.status === "CTD"],
  ["Departing-CTDOtherElement", (r) => r.status === "CTDX"], ["Controlled", (r) => !!r.ctd || !!(r._model && !r._model.exempt)],
  ["Exempt", (r) => !!(r._model && r._model.exempt)], ["Priority_Not_Active", (r) => !!r.priority && !r.active],
];

/* ================================================================ module state */

let app = null, UI = null, Dm = null;
const swatchLabels = new Map();     // menu label (after a zero-width marker) → colour, for colour lines in menus
const HIST = new Map();             // cs → {last, ev: [{t, text}], seen}
let listSeq = 0;

const p2 = (n) => String(n).padStart(2, "0");
function adlDate(t) { const d = new Date(t); return `${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}/${d.getUTCFullYear()}`; }
function adlTime(t) { const d = new Date(t); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}Z`; }

/* ---------------------------------------------------------------- shared chrome */

/** Component header: "ATL  01/19/2010  16:10Z  ETA"; the date and time red when the ADL is stale (Figure 3-39). */
function headerHtml(apt, mode, display) {
  const t = app.adl();
  const stale = mode === "LIVE" && app.stale();
  const red = (s) => `<span style="color:#f00">${esc(s)}</span>`;
  const dt = stale ? `${red(adlDate(t))}\u2003${red(adlTime(t))}` : `${esc(adlDate(t))}\u2003${esc(adlTime(t))}`;
  const head = mode === "GDT" ? `GDT\u2003${esc(bare(apt))} Model` : esc(bare(apt));
  const disp = display ? `\u2003${display === "ETA" ? esc(display) : red(display)}` : "";
  return `<div class="hdrBig fm-hdr">${head}\u2003${dt}${disp}</div>`;
}

/** Window geometry from opts (openDataSet passes x, y, w, h). */
const geo = (opts, w, h) => ({ x: opts.x, y: opts.y, w: opts.w || w, h: opts.h || h });

/** Options object of a kind, filled with its defaults (persisted by the shell). */
function opts(key, def) {
  const o = app.comp(key);
  for (const k in def) if (o[k] === undefined) o[k] = Array.isArray(def[k]) ? [...def[k]] : def[k];
  return o;
}

/** Colour line in front of a menu label (Figure 3-30): labels carry a zero-width marker, coloured after the menu opens. */
function swatchLabel(label, color) { swatchLabels.set(label, color); return "\u200B" + label; }
function decorateMenus(root) {
  for (const lb of root.querySelectorAll(".jlb")) {
    const t = lb.textContent;
    if (t[0] !== "\u200B" || lb.dataset.sw) continue;
    const c = swatchLabels.get(t.slice(1));
    if (!c) continue;
    lb.dataset.sw = "1";
    lb.insertAdjacentHTML("afterbegin", `<span class="fm-mline" style="background:${c}"></span>`);
  }
}

/** The 20-swatch colour popup (Figure 3-37). */
function colorPopup(x, y, onPick) {
  document.querySelector(".fm-cpop")?.remove();
  const el = document.createElement("div");
  el.className = "fm-cpop";
  el.innerHTML = PALETTE20.map((c) => `<div class="fm-cpi" data-c="${c}"><span style="background:${c}"></span></div>`).join("");
  document.body.appendChild(el);
  el.style.left = Math.min(x, innerWidth - 60) + "px";
  el.style.top = Math.max(0, Math.min(y, innerHeight - el.offsetHeight - 4)) + "px";
  const close = () => { el.remove(); document.removeEventListener("mousedown", out, true); };
  const out = (e) => { if (!el.contains(e.target)) close(); };
  setTimeout(() => document.addEventListener("mousedown", out, true), 0);
  el.onclick = (e) => { const i = e.target.closest("[data-c]"); if (i) { close(); onPick(i.dataset.c); } };
}

async function renameWindow(win, st, def) {
  const n = await UI.inputBox("Please enter a name for the window:", st.name || def, "Rename Window");
  if (n != null && n.trim()) { st.name = n.trim(); win.render(); }
}

function helpBox(title, html) {
  UI.dialog({ title: `FSM Help: ${title}`, w: 620, html: `<div style="max-height:60vh;overflow:auto;font:12px Tahoma,Arial;line-height:1.45">${html}</div>`, buttons: [{ label: "Close", def: true }] });
}

/** Save the contents of an SVG element as a PNG (File > Save As; the FSM writes JPG). */
function saveSvgPng(svg, name) {
  try {
    const xml = new XMLSerializer().serializeToString(svg);
    const img = new Image();
    const w = svg.width.baseVal.value, h = svg.height.baseVal.value;
    img.onload = () => {
      const c = document.createElement("canvas");
      c.width = w; c.height = h;
      const g = c.getContext("2d");
      g.fillStyle = "#d4d0c8"; g.fillRect(0, 0, w, h);
      g.drawImage(img, 0, 0);
      c.toBlob((b) => { if (!b) return; const a = document.createElement("a"); a.href = URL.createObjectURL(b); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000); }, "image/png");
    };
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(xml);
  } catch (e) { UI.infoBox("The graph could not be saved: " + e.message, "FSM Error", "error"); }
}

/* ---------------------------------------------------------------- records */

/** The record of a flight for an element: from the element's rows, else from its own destination's. */
function recordFor(cs, apt, mode) {
  cs = String(cs || "").toUpperCase();
  let r = apt ? app.rows(apt).find((x) => x.cs === cs) : null;
  if (!r) {
    const f = app.flight(cs);
    if (f) {
      const dest = app.norm(f.arr);
      if (dest) r = app.rows(dest).find((x) => x.cs === cs) || null;
      if (!r && f.dep) r = app.rows(app.norm(f.dep)).find((x) => x.cs === cs) || null;
      if (!r) r = bareRecord(f);
    }
  }
  if (r && mode === "GDT") { const m = app.gdtView(apt)?.byCs.get(cs); if (m) r = { ...r, _model: m }; }
  return r;
}
/** A minimal record for a flight that is in no data set (fields VATSIM gives directly). */
function bareRecord(f) {
  return { cs: f.cs, acid: f.cs, f, apt: app.norm(f.arr), kind: "arr", orig: f.dep, dest: f.arr, type: f.type || "", major: /^[A-Z]{3}\d/.test(f.cs) ? f.cs.slice(0, 3) : "GA",
    cat: F.engineClass(f.type), cls: "U", user: "U", active: !!f.air, status: f.air ? "ACT" : "NOCTD", etd: null, eta: null, etdPre: f.air ? "A" : "P", etaPre: "E",
    route: f.route, alt: f.fpAlt, rules: f.rules, pilot: f.name || "", remarks: f.remarks || "", depCenter: Dm.artccOf(f.dep) || "ZZZ", arrCenter: Dm.artccOf(f.arr) };
}
/** GDT rows: each arrival with its modeled row (_model) when the model has it. */
function withModel(rows, apt) {
  const v = app.gdtView(apt);
  if (!v) return rows;
  return rows.map((r) => (r._model ? r : v.byCs.has(r.cs) ? { ...r, _model: v.byCs.get(r.cs) } : r));
}
/** A modeled row for the GDT Bar Graph / Time Line: placed at its modeled CTA, with its modeled status. */
function modeledRow(r, m) {
  // Airborne Holding delays nobody on the ground: the flight shows at its pseudo slot (ASLOT) with its own status.
  if (m.control === "HOLD") return { ...r, eta: m.cta, _model: m, _orig: r };
  const status = r.status === "ARR" || r.status === "CNX" || r.active || m.exempt ? r.status : m.control === "GS" ? "GS" : "CTD";
  return { ...r, eta: m.cta, cta: m.exempt ? r.cta : m.cta, ctd: m.exempt ? r.ctd : m.edct, status, _model: m, _orig: r };
}

/* ---------------------------------------------------------------- event history (Flight Detail) */

const STATUS_TEXT = { ARR: "Arrived", ACT: "Departed (flight active)", GS: "Ground stopped", CTD: "Controlled (CTD issued)", CTDX: "Controlled by another element", PAST: "Past ETD, still on the ground", NOCTD: "Scheduled (no CTD)", CNX: "Cancelled" };
function pushEv(h, t, text) { h.ev.push({ t, text }); if (h.ev.length > 60) h.ev.splice(0, h.ev.length - 60); }
/** Record what changed for every flight of the open data sets (status, EDCT, ETA, route) on each ADL. */
function trackEvents() {
  const apts = new Set((app.S.shortcuts || []).map((s) => s.apt));
  for (const w of UI.windows()) if (w.data && w.data.apt) apts.add(w.data.apt);
  const t = app.adl();
  for (const apt of apts) {
    let rows;
    try { rows = app.rows(apt); } catch (_) { continue; }
    for (const r of rows) {
      let h = HIST.get(r.cs);
      const snap = { status: r.status, ctd: r.ctd || null, eta: r.eta ? Math.round(r.eta / MIN) : null, route: r.route || "", dest: r.dest, cnx: r.cnx || null };
      if (!h) {
        h = { ev: [], last: snap, seen: t };
        HIST.set(r.cs, h);
        pushEv(h, t, `First seen in the ADL: ${bare(r.orig) || "----"}-${bare(r.dest) || "----"} ${r.type || ""}, ${STATUS_TEXT[r.status] || r.status}${r.eta ? `, ETA ${dd(r.eta)}` : ""}`);
        if (r.ctd) pushEv(h, t, `CTD ${dd(r.ctd)} (${r.ctlType || "GDP"} ${bare(r.ctlElement || apt)})`);
        continue;
      }
      h.seen = t;
      const l = h.last;
      if (snap.status !== l.status) pushEv(h, t, `${STATUS_TEXT[snap.status] || snap.status}${snap.status === "CNX" && r.cnx ? ` (${r.cnx === "DV" ? "DV: rerouted/diverted" : "TO: timed out"})` : ""}`);
      if (snap.ctd !== l.ctd) pushEv(h, t, snap.ctd ? (l.ctd ? `CTD revised ${dd(l.ctd)} → ${dd(snap.ctd)}` : `CTD issued ${dd(snap.ctd)} (${r.ctlType || "GDP"} ${bare(r.ctlElement || apt)})`) : `CTD removed (was ${dd(l.ctd)})`);
      if (snap.eta && l.eta && Math.abs(snap.eta - l.eta) >= 5 && snap.status !== "ARR") pushEv(h, t, `ETA revised ${dd(l.eta * MIN)} → ${dd(snap.eta * MIN)}`);
      if (snap.route !== l.route && l.route) pushEv(h, t, "Route amended");
      if (snap.dest !== l.dest && l.dest) pushEv(h, t, `Destination changed ${bare(l.dest)} → ${bare(snap.dest)}`);
      h.last = snap;
    }
  }
  for (const [cs, h] of HIST) if (t - h.seen > 12 * HOUR) HIST.delete(cs);
}

/* ---------------------------------------------------------------- flight menu (Time Line, Flight List) */

/** EDCT Check (Figure 6-7): the EDCT Check component when it exists, else the flight's EDCT from the hub. */
function edctCheck(cs, apt) {
  if (app.comps.has("edctCheck")) { app.openComponent("edctCheck", apt, "LIVE", { cs }); return; }
  const r = recordFor(cs, apt, "LIVE") || { cs };
  UI.dialog({ title: "EDCT Check", w: 360, html: `<div class="fm-form">
    <label>Aircraft ID:</label><input class="jin" readonly value="${esc(cs)}">
    <label>Origin Airport:</label><input class="jin" readonly value="${esc(bare(r.orig))}">
    <label>Destination Airport:</label><input class="jin" readonly value="${esc(bare(r.dest))}"></div>
    <pre class="fm-out" id="ecOut"></pre>`,
  buttons: [{ label: "Send", def: true, act: (d) => {
    const e = Dm.edctFor(cs);
    d.body.querySelector("#ecOut").textContent = e ? `${cs} ${bare(r.orig)} ${bare(r.dest)} CTD ${dd(e.t)}Z${e.apt ? " " + bare(e.apt) : ""}` : `${cs} NOT CONTROLLED`;
    return false;
  } }, { label: "Cancel" }, { label: "Help", act: () => { helpBox("EDCT Check", "<p>EDCT Check asks the VATFLOW hub for the flight's EDCT (CTD) and the program that issued it.</p>"); return false; } }] });
}
function flightMenu(ev, cs, apt, mode) {
  ev.preventDefault();
  UI.showMenu(ev.clientX, ev.clientY, [
    { label: "Flight Info...", act: () => app.openComponent("flightInfo", apt, mode, { cs }) },
    { label: "Flight Detail...", act: () => app.openComponent("flightDetail", apt, mode, { cs }) },
    { label: "EDCT Check...", act: () => edctCheck(cs, apt) },
    { label: "EDCT Update...", act: () => app.openComponent("ecr", apt, "LIVE", { cs }) },
    { label: "ECR...", act: () => app.openComponent("ecr", apt, "LIVE", { cs }) },
  ]);
}

/* ---------------------------------------------------------------- colour context shared by Bar Graph and Time Line */

function initColorState(st, rows) {
  st.hidden = {};
  for (const t of ALL_TABS) st.hidden[t] = new Set(defaultHidden(t));
  st.carriers = { stat: STATIC_CARRIERS, dyn: dynamicCarriers(rows, STATIC_CARRIERS.map((c) => c[0])), single: ["", "", "", ""] };
  st.fixes = { afix: fixOrder(rows, "afix"), dfix: fixOrder(rows, "dfix") };
  st.centersExtra = [];
  st.tier = "All";
}
/** Dynamic carriers and fix orders are computed once, from the first data the window sees (Table 6-5). */
function ensureColorLists(st) {
  if (st.colorInit) return;
  const rows = app.rows(st.apt);
  if (!rows.length) return;
  st.colorInit = true;
  st.carriers.dyn = dynamicCarriers(rows, STATIC_CARRIERS.map((c) => c[0]));
  st.fixes = { afix: fixOrder(rows, "afix"), dfix: fixOrder(rows, "dfix") };
}
function colorCtx(st) {
  ensureColorLists(st);
  const prog = app.programs(st.apt).find((p) => p.kind === "gdp" && !p.proposed) || null;
  return { apt: st.apt, mode: st.mode, hidden: st.hidden[st.tab], carriers: st.carriers, fixes: st.fixes, centersExtra: st.centersExtra,
    gdt: st.mode === "GDT" ? app.gdtView(st.apt) : null, prog, subsOff: !!app.S.subsOff?.[st.apt] };
}
function visibleTabs(st) {
  const set = new Set(st.tabs || DEFAULT_TABS);
  set.add("status");
  return ALL_TABS.filter((t) => set.has(t));
}
const offTab = (st, t) => st.mode === "GDT" && t === "arrdep";

function tabsBar(st) {
  return UI.tabsHtml(visibleTabs(st).map((t) => ({ id: t, label: TAB_LABEL[t], off: offTab(st, t) })), st.tab, "fm-tabs");
}

/** Color Schemes Selection (Figure 3-35): which tabs a Bar Graph / Time Line shows. */
function colorSchemesDialog(st, win, prefKey) {
  const cur = new Set(st.tabs || DEFAULT_TABS);
  const isDef = (s) => DEFAULT_TABS.length === s.size && DEFAULT_TABS.every((t) => s.has(t));
  const html = () => `<div class="jrow" style="justify-content:center;gap:24px"><label><input type="checkbox" id="csAll"${cur.size === ALL_TABS.length ? " checked" : ""}> All</label><label><input type="checkbox" id="csDef"${isDef(cur) ? " checked" : ""}> Default</label></div>
    <fieldset class="jgrp"><legend>Color Schemes</legend><div style="display:grid;grid-template-columns:1fr 1fr;gap:2px 16px">${ALL_TABS.map((t) => `<label class="${t === "status" ? "dis" : ""}"><input type="checkbox" data-cs="${t}"${cur.has(t) || t === "status" ? " checked" : ""}${t === "status" ? " disabled" : ""}> ${TAB_LABEL[t]}</label>`).join("")}</div></fieldset>`;
  const apply = () => {
    st.tabs = ALL_TABS.filter((t) => cur.has(t) || t === "status");
    if (!st.tabs.includes(st.tab)) st.tab = "status";
    win.render();
  };
  const bind = (d) => {
    const sync = () => { d.body.innerHTML = html(); bind(d); };
    d.body.querySelector("#csAll").onchange = (e) => { cur.clear(); if (e.target.checked) ALL_TABS.forEach((t) => cur.add(t)); cur.add("status"); sync(); };
    d.body.querySelector("#csDef").onchange = (e) => { if (e.target.checked) { cur.clear(); DEFAULT_TABS.forEach((t) => cur.add(t)); } sync(); };
    for (const c of d.body.querySelectorAll("[data-cs]")) c.onchange = () => { if (c.checked) cur.add(c.dataset.cs); else cur.delete(c.dataset.cs); sync(); };
  };
  UI.dialog({ title: "Color Schemes Selection", w: 440, html: html(), onOpen: bind, buttons: [
    { label: "Set Global Preference", act: () => {
      const list = ALL_TABS.filter((t) => cur.has(t) || t === "status");
      const o = app.comp(prefKey); o.tabs = list; app.save();
      UI.dialog({ title: "FSM Information", w: 440, html: `<div class="jmsg"><span class="jmsgIcon">&#8505;</span><div>Global preference set to [${esc(list.map((t) => TAB_LABEL[t]).join(", "))}].<br>These changes will not take effect until OK is clicked in the Color Scheme Selection window.</div></div>`, buttons: [{ label: "Continue", def: true }] });
      return false;
    } },
    { label: "Apply", act: () => { apply(); return false; } },
    { label: "OK", def: true, act: apply },
    { label: "Cancel" },
  ] });
}

/** Fix Order (Figure 3-36): colour and order of the Afix/Dfix legend, this window only. */
function fixOrderDialog(st, win, key) {
  let list = st.fixes[key].map((x) => ({ ...x }));
  let sel = 0;
  const html = () => `<div style="display:flex;gap:8px"><fieldset class="jgrp" style="flex:1"><legend>Fix Order</legend><div class="fm-fixl">${list.length ? list.map((x, i) => `<div class="fm-fixr${i === sel ? " sel" : ""}" data-i="${i}"><button class="fm-swb" data-sw="${i}" style="background:${x.color}"></button><span>${esc(x.fix)}</span></div>`).join("") : '<div class="note" style="padding:4px">No fixes in the data set.</div>'}</div></fieldset>
    <div style="display:flex;flex-direction:column;gap:6px;justify-content:center"><button class="jbtn" id="fxUp">Up</button><button class="jbtn" id="fxDn">Down</button></div></div>`;
  const bind = (d) => {
    const re = () => { d.body.innerHTML = html(); bind(d); };
    for (const r of d.body.querySelectorAll("[data-i]")) r.onclick = () => { sel = +r.dataset.i; re(); };
    for (const b of d.body.querySelectorAll("[data-sw]")) b.onclick = (e) => { e.stopPropagation(); const i = +b.dataset.sw; const rc = b.getBoundingClientRect(); colorPopup(rc.left, rc.bottom, (c) => { list[i].color = c; re(); }); };
    d.body.querySelector("#fxUp").onclick = () => { if (sel > 0) { [list[sel - 1], list[sel]] = [list[sel], list[sel - 1]]; sel--; re(); } };
    d.body.querySelector("#fxDn").onclick = () => { if (sel < list.length - 1) { [list[sel + 1], list[sel]] = [list[sel], list[sel + 1]]; sel++; re(); } };
  };
  UI.dialog({ title: "Fix Order", w: 300, html: html(), onOpen: bind, buttons: [
    { label: "Default", act: (d) => { list = fixOrder(app.rows(st.apt), key); sel = 0; d.body.innerHTML = html(); bind(d); return false; } },
    { label: "OK", def: true, act: () => { st.fixes[key] = list; win.render(); } },
    { label: "Cancel" },
  ] });
}

/** Legend contents (Bar Graph: 4-column grid under the graph; Time Line: a vertical list at the right). */
function legendHtml(st, counts) {
  const tab = st.tab;
  const ctx = colorCtx(st);
  const items = schemeItems(tab, ctx);
  const hid = st.hidden[tab];
  const allOn = items.every((i) => !hid.has(i.id));
  const defSet = new Set(defaultHidden(tab));
  const isDef = hid.size === defSet.size && [...hid].every((x) => defSet.has(x));
  let h = `<label><input type="checkbox" data-lg="__all"${allOn ? " checked" : ""}> All</label>`;
  if (tab === "status") h += `<label><input type="checkbox" data-lg="__def"${isDef ? " checked" : ""}> Default</label>`;
  if (tab === "centers") h += `<label>Tier <select data-tier>${["All", "Internal", "1stTier", "2ndTier", "Manual"].map((t) => `<option${st.tier === t ? " selected" : ""}>${t}</option>`).join("")}</select></label>`;
  for (const it of items) {
    const n = counts?.get(it.id) || 0;
    h += `<label title="${esc(it.label)}: ${n} flight${n === 1 ? "" : "s"}" data-lgi="${esc(it.id)}"><input type="checkbox" data-lg="${esc(it.id)}"${hid.has(it.id) ? "" : " checked"}><span class="fm-sw" style="background:${it.color}"></span><span class="fm-lt">${esc(it.label)}</span></label>`;
  }
  if (tab === "carrier") {
    for (let i = 0; i < 4; i++) h += `<label>Airline ${i + 1} <span class="fm-sw" style="background:#fff"></span><input class="jin fm-air" data-air="${i}" value="${esc(st.carriers.single[i] || "")}" maxlength="3"></label>`;
    h += `<button class="jbtn sm" data-lgb="recalc">Recalculate</button>`;
  }
  if (tab === "afix" || tab === "dfix") h += `<button class="jbtn sm" data-lgb="fixcfg">Fix Configuration</button>`;
  if (tab === "centers") h += `<label>Manual <input class="jin fm-air" data-manual placeholder="ZXX" maxlength="4"></label>`;
  return h;
}
/** Legend events (delegated, bound once on the window body). */
function bindLegend(win, st) {
  win.body.addEventListener("change", (e) => {
    const t = e.target;
    const hid = st.hidden[st.tab];
    if (t.dataset.lg) {
      const items = schemeItems(st.tab, colorCtx(st));
      if (t.dataset.lg === "__all") { hid.clear(); if (!t.checked) items.forEach((i) => hid.add(i.id)); }
      else if (t.dataset.lg === "__def") { hid.clear(); defaultHidden(st.tab).forEach((x) => hid.add(x)); }
      else if (t.checked) hid.delete(t.dataset.lg); else hid.add(t.dataset.lg);
      if (st.tab === "centers") st.tier = "Manual";
      win.render();
    } else if (t.dataset.tier !== undefined && t.matches("select")) {
      st.tier = t.value;
      hid.clear();
      if (t.value !== "All" && t.value !== "Manual") {
        const ctr = Dm.artccOf(st.apt) || "ZTL";
        const keep = new Set(F.tierScope(t.value, ctr, app.D.neighbors || {}).centers);
        for (const c of [...CENTER_LIST, ...st.centersExtra]) if (!keep.has(c)) hid.add(c);
      }
      win.render();
    } else if (t.dataset.air !== undefined) {
      st.carriers.single[+t.dataset.air] = t.value.toUpperCase().trim();
    } else if (t.dataset.manual !== undefined) {
      const c = t.value.toUpperCase().trim();
      if (/^[A-Z]{3,4}$/.test(c) && !CENTER_LIST.includes(c) && !st.centersExtra.includes(c)) st.centersExtra.push(c);
      win.render();
    }
  });
  win.body.addEventListener("click", (e) => {
    const b = e.target.closest("[data-lgb]");
    if (!b) return;
    if (b.dataset.lgb === "recalc") {
      for (const i of win.body.querySelectorAll("[data-air]")) st.carriers.single[+i.dataset.air] = i.value.toUpperCase().trim();
      st.carriers.dyn = dynamicCarriers(app.rows(st.apt), STATIC_CARRIERS.map((c) => c[0]));
      win.render();
    } else if (b.dataset.lgb === "fixcfg") fixOrderDialog(st, win, st.tab);
  });
  win.body.addEventListener("contextmenu", (e) => {
    const it = e.target.closest("[data-lgi]");
    if (!it || (st.tab !== "afix" && st.tab !== "dfix")) return;
    e.preventDefault();
    const fx = st.fixes[st.tab].find((x) => x.fix === it.dataset.lgi);
    if (!fx) return;
    colorPopup(e.clientX, e.clientY, (c) => { fx.color = c; win.render(); });
  });
}

/* ================================================================ Bar Graph */

const BG_DEF = { bin: 60, hours: 10, arr: true, dep: false, stack: false, cnx: false, unas: true, legend: false, timeInd: true, cumInd: true, evtInd: true,
  gsInd: true, arrFlow: false, depFlow: false, aarLine: true, adrLine: false, modelLine: true, track: true, cur: true, display: "ETA", expected: true };
const HOURS_SHOWN = [2, 3, 4, 5, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 36];
const BROWN = "#A0642D";

function openBarGraph(apt, mode, op = {}) {
  apt = app.norm(apt);
  const gdt = mode === "GDT";
  const key = gdt ? "barGraphGDT" : "barGraph";
  const o = opts(key, BG_DEF);
  const st = { apt, mode, o, tab: "status", tabs: app.comp(key).tabs || null, display: o.display, start: null, name: null };
  initColorState(st, app.rows(apt));
  const win = UI.openWindow({
    id: `barGraph|${apt}|${mode}`, icon: "&#128202;", ...geo(op, 680, 420), data: { kind: "barGraph", apt, mode },
    menus: bgMenus(st, () => win), render: (w) => renderBarGraph(w, st),
  });
  return win;
}

function bgMenus(st, W) {
  const o = st.o;
  const gdt = st.mode === "GDT";
  const chk = (label, k, extra = {}) => ({ label, chk: !!o[k], act: () => { o[k] = !o[k]; app.save(); W().render(); }, ...extra });
  return [
    { label: "File", items: () => [
      { label: "Save As", act: () => { const s = W().body.querySelector("svg.fm-bg"); if (s) saveSvgPng(s, `bargraph_${bare(st.apt)}_${F.ddhhmm(app.adl())}.png`); } },
      { label: "Print", act: () => bgPrint(W(), st) },
      gdt ? null : { label: "Close Group", act: () => app.removeDataSet(st.apt, st.mode) },
      { label: "Close", act: () => W().close() },
    ] },
    { label: "View", items: () => [
      { label: "Rename Window", key: "Ctrl+W", act: () => renameWindow(W(), st, "Bar Graph") },
      { label: "Set Tabs Displayed", act: () => colorSchemesDialog(st, W(), gdt ? "barGraphGDT" : "barGraph") },
      "-",
      ...(gdt ? [chk("Current Data", "cur")] : [chk("Arrival Data", "arr"), chk("Departure Data", "dep"), chk("Stack Departures", "stack", { off: !o.dep || !o.arr })]),
      "-",
      chk("Show Cancellations", "cnx"), chk("Show Unassigned Slots", "unas"), chk("Show Expected (not connected yet)", "expected"), { ...chk("Show Legend", "legend"), key: "Ctrl+L" },
      "-",
      chk("Time Indicator", "timeInd"), chk("Cumulative GDP/AFP Indicators", "cumInd"), chk("Event GDP/AFP Indicators", "evtInd"), chk("GS Indicators", "gsInd"),
      "-",
      chk("Arrival Flow Rate", "arrFlow"), ...(gdt ? [] : [chk("Departure Flow Rate", "depFlow")]),
      "-",
      chk("ADL AAR Line", "aarLine"), ...(gdt ? [] : [chk("ADL ADR Line", "adrLine", { off: !o.dep })]), chk("Model Program Rate", "modelLine"),
      "-",
      { label: "Time Increment", sub: [15, 30, 60].map((b) => ({ label: `${b} Minutes`, radio: true, chk: o.bin === b, act: () => { o.bin = b; app.save(); W().render(); } })) },
      { label: "Hours Shown", sub: HOURS_SHOWN.map((h) => ({ label: `${h} Hours`, radio: true, chk: o.hours === h, act: () => { o.hours = h; app.save(); W().render(); } })) },
    ] },
    { label: "Bar Graph", items: () => [
      { label: "Track Time", chk: !!o.track, act: () => { o.track = !o.track; st.lastNowBin = null; app.save(); W().render(); } },
      { label: "Set Time...", off: true, title: "Historical mode only" },
      { label: "Model Program Rate", off: gdt, sub: [
        { label: "Specify...", act: () => specifyModelRate(st.apt) },
        { label: "Reset", act: () => { delete app.S.modelRate[st.apt]; app.save(); app.emit("model"); } },
      ] },
    ] },
    { label: "Display", items: () => DISPLAYS.map((d) => ({ label: d, radio: true, chk: st.display === d, off: /ENTRY/.test(d), act: () => { st.display = d; o.display = d; app.save(); W().render(); } })) },
    { label: "Help", items: () => [{ label: "Bar Graph", act: bgHelp }] },
  ];
}

function bgHelp() {
  helpBox("Bar Graph", `<p>The Bar Graph shows the demand at the airport in 15, 30 or 60 minute bins, coloured by the selected tab. Arrivals are solid bars; with View &gt; Departure Data, departures are hatched bars beside them (or on top with Stack Departures). In GDT mode, solid bars are the current demand and hatched bars the modeled demand.</p>
  <ul><li>White line: ADL AAR (program rate when a GDP is in effect). Dashed white: Model Program Rate (drag it up or down: the part right of the pointer moves). Cyan: ADL ADR.</li>
  <li>Orange line: current time. Brown lines: GDP start and end. Yellow lines: ground stop start and end. Grey/cyan thin lines: arrival/departure flow rate.</li>
  <li>Point at a segment for its count, at the top of a bar for the total, at the AAR line for the rate. Double-click a bar for its flight list; right-click for Open Flight List For a colour.</li>
  <li>Legend (Ctrl+L): uncheck a colour to grey those flights out. Track Time keeps the current bin second.</li></ul>`);
}

/** Data sources of the bars: series (one bar position each) of parts (stacked; hatched or solid). */
function bgSources(st) {
  const { apt, mode, o } = st;
  const ctx = colorCtx(st);
  const tOf = timeOfFor(st.display);
  const all = app.rows(apt);
  const arr = all.filter((r) => r.kind === "arr" && (o.cnx || r.status !== "CNX"));
  const slotRows = (list) => (o.unas && st.tab === "status" ? list.map((t) => ({ slot: true, eta: t, cs: "", kind: "arr", status: "UNAS" })) : []);
  const series = [];
  if (mode === "GDT") {
    const v = ctx.gdt;
    if (!v) { series.push([{ rows: arr, timeOf: tOf, hatch: false, label: "Current" }]); return { ctx, series, tOf, noModel: true }; }
    const modeled = arr.map((r) => { const m = v.byCs.get(r.cs); return m ? modeledRow(r, m) : r; });
    if (o.cur) series.push([{ rows: arr, timeOf: tOf, hatch: false, label: "Current" }]);
    series.push([{ rows: [...modeled, ...slotRows(v.model.unassigned || [])], timeOf: tOf, hatch: true, label: "Modeled" }]);
    return { ctx, series, tOf };
  }
  const prog = ctx.prog;
  const liveSlots = slotRows((prog && prog.adv?.gdt?.unassigned) || []);
  const arrPart = o.arr ? { rows: [...arr, ...liveSlots], timeOf: tOf, hatch: false, label: "Arrivals" } : null;
  const depPart = o.dep ? { rows: all.filter((r) => r.kind === "dep"), timeOf: (r) => r.etd, hatch: true, label: "Departures" } : null;
  if (arrPart && depPart && o.stack) series.push([arrPart, depPart]);
  else { if (arrPart) series.push([arrPart]); if (depPart) series.push([depPart]); }
  return { ctx, series, tOf };
}

/** Records of one bin (and optionally one category), for the bin flight lists. */
function bgBinRows(st, t0, t1, cat) {
  const src = bgSources(st);
  const out = [];
  for (const parts of src.series) for (const p of parts) for (const r of p.rows) {
    if (r.slot) continue;
    const t = p.timeOf(r);
    if (t == null || t < t0 || t >= t1) continue;
    if (cat && catFor(st.tab, r, src.ctx) !== cat) continue;
    out.push(r._orig || r);
  }
  const seen = new Set();
  return out.filter((r) => { const k = r.cs + r.kind; if (seen.has(k)) return false; seen.add(k); return true; });
}

function bgToolbar(st) {
  const o = st.o;
  const I = UI.ICON;
  const txt = (b) => `<button class="jtb fm-txt${o.bin === b ? " on" : ""}" data-tb="bin${b}" title="${b}-minute increments">${b}</button>`;
  let h = UI.toolBtn("save", I.save, "Save As") + UI.toolBtn("print", I.print, "Print") + '<span class="jtbSep"></span>' + txt(15) + txt(30) + txt(60) + '<span class="jtbSep"></span>' +
    UI.toolBtn("legend", '<span class="fm-ic-leg"></span>', "Show Legend", o.legend) + UI.toolBtn("flow", '<span class="fm-ic-flow"></span>', "Arrival Flow Rate", o.arrFlow) + '<span class="jtbSep"></span>' +
    UI.toolBtn("cnx", '<span class="fm-ic-cnx"></span>', "Show Cancellations", o.cnx);
  if (st.mode === "GDT") h += `<span class="jtbSep"></span><button class="jtb fm-txt on" title="Model element">${esc(bare(st.apt))}</button>`;
  return h;
}

function renderBarGraph(win, st) {
  const { apt, mode, o } = st;
  win.setTitle(st.name || app.title("Bar Graph", apt, mode));
  if (!visibleTabs(st).includes(st.tab) || offTab(st, st.tab)) st.tab = "status";
  win.setToolbar(bgToolbar(st));
  for (const b of win.toolbar.querySelectorAll("[data-tb]")) b.onclick = () => {
    const k = b.dataset.tb;
    if (k === "save") { const s = win.body.querySelector("svg.fm-bg"); if (s) saveSvgPng(s, `bargraph_${bare(apt)}_${F.ddhhmm(app.adl())}.png`); }
    else if (k === "print") bgPrint(win, st);
    else if (k.startsWith("bin")) { o.bin = +k.slice(3); app.save(); win.render(); }
    else if (k === "legend") { o.legend = !o.legend; app.save(); win.render(); }
    else if (k === "flow") { o.arrFlow = !o.arrFlow; app.save(); win.render(); }
    else if (k === "cnx") { o.cnx = !o.cnx; app.save(); win.render(); }
  };
  const src = bgSources(st);
  const note = src.noModel ? `<div class="fm-note">No modeled program yet: the graph shows the current demand. Set the parameters in GDT Setup and click Model.</div>` : "";
  win.body.innerHTML = `<div class="fill fm-bgw">${tabsBar(st)}${headerHtml(apt, mode, st.display)}${note}<div class="fm-plot"></div><div class="fm-scroll"><div></div></div>${o.legend ? `<div class="fm-leg"></div>` : ""}</div>`;
  // The legend first: it takes its height from the plot.
  if (o.legend) {
    const lg = win.body.querySelector(".fm-leg");
    const rows = src.series.flatMap((p) => p.flatMap((x) => x.rows));
    lg.innerHTML = legendHtml(st, legendCounts(rows, (r) => classify(st.tab, r, src.ctx)));
  }
  const plot = win.body.querySelector(".fm-plot");
  const W = Math.max(200, plot.clientWidth), H = Math.max(140, plot.clientHeight);
  const g = bgCompute(st, src);
  plot.innerHTML = bgSvg(st, g, W, H);
  // Scroll bar: 12 hours back to 34 hours ahead of now.
  const sc = win.body.querySelector(".fm-scroll");
  const span0 = Math.floor((Date.now() - 12 * HOUR) / g.binMs) * g.binMs, span1 = Date.now() + 34 * HOUR;
  const vis = g.nBins * g.binMs;
  sc.firstElementChild.style.width = Math.round(sc.clientWidth * Math.max(1, (span1 - span0) / vis)) + "px";
  const maxSl = sc.scrollWidth - sc.clientWidth;
  const sl = clamp(((st.start - span0) / Math.max(1, span1 - span0 - vis)) * maxSl, 0, maxSl);
  st.ignoreScroll = Math.round(sl);
  sc.scrollLeft = sl;
  sc.onscroll = () => {
    // A redraw replaces the scroll bar, and the browser still sends a scroll event for the old one, which reads 0:
    // taken as a scroll, it threw the graph 12 hours back. Only the bar on screen, with room to scroll, counts.
    if (!sc.isConnected || maxSl <= 0) return;
    if (Math.abs(sc.scrollLeft - st.ignoreScroll) <= 1) return;
    const t = span0 + (sc.scrollLeft / Math.max(1, maxSl)) * (span1 - span0 - vis);
    const ns = Math.round(t / g.binMs) * g.binMs;
    if (ns !== st.start) { st.start = ns; clearTimeout(st.scrollT); st.scrollT = setTimeout(() => win.render(), 40); }
  };
  for (const t of win.body.querySelectorAll(".jtab")) t.onclick = () => { if (t.classList.contains("off")) return; st.tab = t.dataset.tab; win.render(); };
  if (!st.bound) { st.bound = true; bindBarGraph(win, st); bindLegend(win, st); }
  st.g = g;
}

function bgCompute(st, src) {
  const { apt, mode, o } = st;
  const binMs = o.bin * MIN, nBins = Math.max(1, Math.round((o.hours * 60) / o.bin));
  const now = Date.now();
  const nowBin = Math.floor(now / binMs) * binMs;
  if (st.start == null || (o.track && st.lastNowBin !== nowBin) || st.lastBin !== o.bin) { st.start = nowBin - binMs; st.lastNowBin = nowBin; st.lastBin = o.bin; }
  st.start = Math.floor(st.start / binMs) * binMs;
  const start = st.start, end = start + nBins * binMs;
  const catOf = (r) => catFor(st.tab, r, src.ctx);
  const series = src.series.map((parts) => parts.map((p) => ({ ...p, bins: binRows(p.rows, { start, binMs, nBins, timeOf: p.timeOf, catOf }) })));
  // Arrivals the feed doesn't show yet (pilots not connected), from past events: outlined on top of the arrival bar.
  const expected = mode !== "GDT" && o.arr && o.expected
    ? DF.expectedUnseen(app.rows(apt).filter((r) => r.kind === "arr" && r.status !== "CNX" && !r.arrived).map((r) => ({ t: src.tOf(r), connected: !r.f?.prefile })), { now: Date.now(), start, binMin: o.bin, nBins })
    : null;
  let maxV = 0;
  for (const parts of series) for (let i = 0; i < nBins; i++) maxV = Math.max(maxV, parts.reduce((s, p) => s + p.bins[i].total, 0) + (expected ? expected.expected[i] : 0));
  const scale = o.bin / 60;
  const hourOf = (t) => Math.floor(t / HOUR) * HOUR;
  const binT = (i) => start + i * binMs;
  const aar = o.aarLine ? Array.from({ length: nBins }, (_, i) => (app.aar(apt, hourOf(binT(i))) || 0) * scale) : null;
  const adr = mode !== "GDT" && o.dep && o.adrLine ? Array.from({ length: nBins }, () => (app.adr(apt) || 0) * scale) : null;
  let model = null;
  if (o.modelLine) {
    if (mode === "GDT") {
      const p = gdtParams(apt);
      if (p && p.rates && p.type !== "GS") {
        const h0 = hourOf(p.start);
        model = Array.from({ length: nBins }, (_, i) => { const t = binT(i); if (t + binMs <= p.start || t >= p.end) return null; const k = Math.floor((hourOf(t) - h0) / HOUR); return p.rates[k] != null ? +p.rates[k] * scale : null; });
      }
    } else model = Array.from({ length: nBins }, (_, i) => { const h = hourOf(binT(i)); const m = app.modelRate(apt, h); return (m ?? app.aar(apt, h) ?? 0) * scale; });
  }
  const flows = [];
  if (o.arrFlow) {
    const times = src.series.flatMap((parts) => parts.filter((p) => !p.hatch || mode === "GDT").flatMap((p) => p.rows.filter((r) => !r.slot && r.kind === "arr").map((r) => p.timeOf(r))));
    flows.push({ color: "#9a9a9a", pts: flowRate(mode === "GDT" ? src.series[src.series.length - 1].flatMap((p) => p.rows.filter((r) => !r.slot).map((r) => p.timeOf(r))) : times, start, end, 5, o.bin) });
  }
  if (o.depFlow && mode !== "GDT") flows.push({ color: COLORS.cyan, pts: flowRate(app.rows(apt).filter((r) => r.kind === "dep").map((r) => r.etd), start, end, 5, o.bin) });
  for (const a of [aar, adr, model]) if (a) for (const v of a) if (v != null) maxV = Math.max(maxV, v);
  for (const f of flows) for (const p of f.pts) maxV = Math.max(maxV, p.v);
  const ax = niceAxis(maxV * 1.04);
  // Vertical indicator lines.
  const vlines = [];
  if (mode === "GDT") {
    const p = gdtParams(apt);
    if (p && p.start && p.end) {
      const c = p.type === "GS" ? COLORS.yellow : BROWN;
      if (p.type === "GS" ? o.gsInd : o.cumInd || o.evtInd) { vlines.push({ t: p.start, c, dash: !o.cumInd, tip: `Program start ${dd(p.start)}` }); vlines.push({ t: p.end, c, dash: !o.cumInd, tip: `Program end ${dd(p.end)}` }); }
    }
  } else {
    for (const p of app.programs(apt)) {
      if (p.proposed) continue;
      if (p.kind === "gs" && o.gsInd) { vlines.push({ t: p.start, c: COLORS.yellow, tip: `GS start ${dd(p.start)}` }); vlines.push({ t: p.end, c: COLORS.yellow, tip: `GS end ${dd(p.end)}` }); }
      if (p.kind === "gdp") {
        // Cumulative lines (solid) span the whole program since its first issue (gdt.cumStart); event lines
        // (dashed) mark the current issue. Where they coincide the solid line wins.
        const cum = +(p.adv?.gdt?.cumStart || p.start);
        if (o.cumInd) { vlines.push({ t: cum, c: BROWN, tip: `GDP start ${dd(cum)}` }); vlines.push({ t: p.end, c: BROWN, tip: `GDP end ${dd(p.end)}` }); }
        if (o.evtInd && (!o.cumInd || cum !== p.start)) vlines.push({ t: p.start, c: BROWN, dash: true, tip: `GDP event start ${dd(p.start)}` });
        if (o.evtInd && !o.cumInd) vlines.push({ t: p.end, c: BROWN, dash: true, tip: `GDP event end ${dd(p.end)}` });
      }
    }
  }
  return { binMs, nBins, start, end, series, ax, aar, adr, model, flows, vlines, now, ctx: src.ctx, expected };
}

/** GDT program parameters: the modeled ones (with rates per hour) when the session has been modeled. */
function gdtParams(apt) {
  const s = app.gdt[apt];
  if (!s) return null;
  const p = s.modelP || s.params;
  if (!p) return null;
  return { ...p, type: s.params?.type || p.type };
}

function shade(hex, f) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, gg = (n >> 8) & 255, b = n & 255;
  if (r + gg + b < 60) return "#777777";
  const s = (v) => Math.round(v * f).toString(16).padStart(2, "0");
  return "#" + s(r) + s(gg) + s(b);
}

function bgSvg(st, g, W, H) {
  const { o } = st;
  const ml = 46, mr = 34, mt = 8, mb = 64;
  const pw = W - ml - mr, ph = H - mt - mb;
  const y = (v) => mt + ph - (Math.min(v, g.ax.max) / g.ax.max) * ph;
  const bw = pw / g.nBins;
  const xT = (t) => ml + ((t - g.start) / g.binMs) * bw;
  const ctx = g.ctx;
  const order = [...stackOrder(st.tab, ctx), GREY];
  const pats = new Map();
  const fillOf = (c, hatch) => {
    if (!hatch) return c;
    const id = "fmh" + c.slice(1);
    if (!pats.has(id)) pats.set(id, `<pattern id="${id}" patternUnits="userSpaceOnUse" width="5" height="5" patternTransform="rotate(45)"><rect width="5" height="5" fill="${c}"/><line x1="1" y1="0" x2="1" y2="5" stroke="${shade(c, 0.45)}" stroke-width="1.6"/></pattern>`);
    return `url(#${id})`;
  };
  const items = new Map(schemeItems(st.tab, ctx).map((i) => [i.id, i]));
  let s = "";
  // Plot background and grid.
  s += `<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="#000"/>`;
  for (let v = 0; v <= g.ax.max + 1e-9; v += g.ax.step / 2) {
    const yy = y(v).toFixed(1), major = Math.abs(v / g.ax.step - Math.round(v / g.ax.step)) < 1e-6;
    if (major && v > 0) s += `<line x1="${ml}" x2="${ml + pw}" y1="${yy}" y2="${yy}" stroke="#4a4a4a"/>`;
    s += `<line x1="${ml - (major ? 5 : 3)}" x2="${ml}" y1="${yy}" y2="${yy}" stroke="#000"/><line x1="${ml + pw}" x2="${ml + pw + (major ? 5 : 3)}" y1="${yy}" y2="${yy}" stroke="#000"/>`;
    if (major) s += `<text x="${ml - 7}" y="${+yy + 3.5}" text-anchor="end" class="fm-ax">${v}</text><text x="${ml + pw + 7}" y="${+yy + 3.5}" class="fm-ax">${v}</text>`;
  }
  const lblEvery = Math.max(1, Math.ceil(13 / bw));
  for (let i = 0; i <= g.nBins; i++) {
    const xx = (ml + i * bw).toFixed(1);
    if (i > 0 && i < g.nBins) s += `<line x1="${xx}" x2="${xx}" y1="${mt}" y2="${mt + ph}" stroke="#4a4a4a"/>`;
    if (i < g.nBins && i % lblEvery === 0) s += `<text transform="translate(${+xx + 4},${mt + ph + 6}) rotate(-90)" text-anchor="end" class="fm-ax">${F.hhmm(g.start + i * g.binMs)}</text>`;
  }
  s += `<text transform="translate(13,${mt + ph / 2}) rotate(-90)" text-anchor="middle" class="fm-axt">Demand</text>`;
  s += `<text x="${ml + pw / 2}" y="${H - 6}" text-anchor="middle" class="fm-axt">Time${st.mode === "GDT" ? ` (${esc(st.display)})` : ""} in ${o.bin}-Minute Increments</text>`;
  // Bin hit areas (double-click / right-click anywhere in the bin).
  for (let i = 0; i < g.nBins; i++) s += `<rect x="${(ml + i * bw).toFixed(1)}" y="${mt}" width="${bw.toFixed(1)}" height="${ph}" fill="transparent" data-bin="${i}"/>`;
  // Bars.
  const nS = g.series.length;
  const barW = nS === 1 ? bw * 0.8 : (bw * 0.8) / nS;
  for (let si = 0; si < nS; si++) {
    const parts = g.series[si];
    for (let i = 0; i < g.nBins; i++) {
      const x0 = ml + i * bw + bw * 0.1 + si * barW;
      let acc = 0;
      const total = parts.reduce((a, p) => a + p.bins[i].total, 0);
      const ex = si === 0 && g.expected ? g.expected.expected[i] : 0;
      if (!total && ex < 0.5) continue;
      for (const p of parts) {
        const b = p.bins[i];
        for (const c of order) {
          const n = b.cats.get(c)?.length || 0;
          if (!n) continue;
          const y1 = y(acc + n), y0 = y(acc);
          const col = c === GREY ? COLORS.grey : items.get(c)?.color || COLORS.black;
          const lab = c === GREY ? "Unselected" : items.get(c)?.label || c;
          const tip = `${lab}${nS > 1 || parts.length > 1 ? ` (${p.label})` : ""}: ${n}`;
          s += `<rect x="${x0.toFixed(1)}" y="${y1.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0.5, y0 - y1).toFixed(1)}" fill="${fillOf(col, p.hatch)}" stroke="#9a9a9a" stroke-width="0.7" data-bin="${i}" data-tip="${esc(tip)}"/>`;
          acc += n;
        }
      }
      const yt = y(acc);
      if (ex >= 0.5) {
        const fl = g.expected.floorFrom >= 0 && i >= g.expected.floorFrom;
        s += `<rect x="${x0.toFixed(1)}" y="${y(acc + ex).toFixed(1)}" width="${barW.toFixed(1)}" height="${(yt - y(acc + ex)).toFixed(1)}" fill="none" stroke="#6fa8ff" stroke-width="1.2" stroke-dasharray="${fl ? "1 2" : "4 2"}" data-bin="${i}" data-tip="${esc(DF.expectedTip(ex, fl))}"/>`;
      }
      if (total) s += `<rect x="${x0.toFixed(1)}" y="${(yt - 4).toFixed(1)}" width="${barW.toFixed(1)}" height="7" fill="transparent" data-bin="${i}" data-tip="Total: ${total}"/>`;
    }
  }
  // Rate lines: the dashed model rate first, so an equal AAR hides it.
  const step = (arr, color, extra, tipLabel, attr = "") => {
    let d = "", prev = null;
    for (let i = 0; i < g.nBins; i++) {
      const v = arr[i];
      if (v == null) { prev = null; continue; }
      const x1 = ml + i * bw, x2 = x1 + bw, yy = y(v).toFixed(1);
      d += prev == null ? `M${x1.toFixed(1)} ${yy}` : `L${x1.toFixed(1)} ${yy}`;
      d += `L${x2.toFixed(1)} ${yy}`;
      prev = v;
    }
    if (!d) return "";
    const tipV = arr.find((v) => v != null);
    return `<path d="${d}" fill="none" stroke="${color}" ${extra}/><path d="${d}" fill="none" stroke="transparent" stroke-width="9" data-tip="${esc(tipLabel)}: ${Math.round(tipV * 10) / 10}" ${attr}/>`;
  };
  if (g.model) s += step(g.model, "#fff", 'stroke-width="2" stroke-dasharray="7 5"', st.mode === "GDT" ? "Program Rate" : "Model Program Rate", st.mode === "GDT" ? "" : 'data-mrl="1" style="cursor:ns-resize"');
  if (g.aar && g.aar.some((v) => v > 0)) s += step(g.aar, "#fff", 'stroke-width="2"', "AAR");
  if (g.adr) s += step(g.adr, COLORS.cyan, 'stroke-width="2"', "ADR");
  for (const f of g.flows) s += `<polyline points="${f.pts.map((p) => `${xT(p.t).toFixed(1)},${y(p.v).toFixed(1)}`).join(" ")}" fill="none" stroke="${f.color}" stroke-width="1.2"/>`;
  // Indicator lines.
  for (const v of g.vlines) {
    if (v.t < g.start || v.t > g.end) continue;
    const xx = xT(v.t).toFixed(1);
    s += `<line x1="${xx}" x2="${xx}" y1="${mt}" y2="${mt + ph}" stroke="${v.c}" stroke-width="3"${v.dash ? ' stroke-dasharray="8 5"' : v.dot ? ' stroke-dasharray="2 3"' : ""}/><line x1="${xx}" x2="${xx}" y1="${mt}" y2="${mt + ph}" stroke="transparent" stroke-width="8" data-tip="${esc(v.tip)}"/>`;
  }
  if (o.timeInd && g.now >= g.start && g.now <= g.end) s += `<line x1="${xT(g.now).toFixed(1)}" x2="${xT(g.now).toFixed(1)}" y1="${mt}" y2="${mt + ph}" stroke="#FFB400" stroke-width="3" data-tip="${F.hhmm(g.now)}Z"/>`;
  s += `<rect x="${ml}" y="${mt}" width="${pw}" height="${ph}" fill="none" stroke="#000"/>`;
  return `<svg class="fm-bg" width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg"><defs>${[...pats.values()].join("")}</defs><style>.fm-ax{font:bold 10px Tahoma,Arial,sans-serif}.fm-axt{font:bold 11px Tahoma,Arial,sans-serif}</style>${s}</svg>`;
}

function bindBarGraph(win, st) {
  const body = win.body;
  body.addEventListener("mousemove", (e) => {
    const t = e.target.closest?.("svg.fm-bg [data-tip]");
    app.tip(t ? t.getAttribute("data-tip") : null, e);
  });
  body.addEventListener("mouseleave", () => app.tip(null));
  const binTimes = (i) => { const g = st.g; const t0 = g.start + i * g.binMs; return [t0, t0 + g.binMs]; };
  const what = () => (st.mode === "GDT" ? "Arrivals" : [st.o.arr ? "Arrivals" : "", st.o.dep ? "Departures" : ""].filter(Boolean).join(", "));
  body.addEventListener("dblclick", (e) => {
    const b = e.target.closest?.("svg.fm-bg [data-bin]");
    if (!b) return;
    const [t0, t1] = binTimes(+b.dataset.bin);
    const items = schemeItems(st.tab, colorCtx(st)).filter((i) => !st.hidden[st.tab].has(i.id) && !i.opt);
    app.openComponent("flightList", st.apt, st.mode, { rows: () => bgBinRows(st, t0, t1), data: what(), times: [t0, t1], display: st.display,
      filterText: `${items.map((i) => i.label).join(" OR ")} AND ${st.display} between ${dd(t0)} and ${dd(t1 - MIN)}` });
  });
  body.addEventListener("contextmenu", (e) => {
    const b = e.target.closest?.("svg.fm-bg [data-bin]");
    if (!b) return;
    e.preventDefault();
    const [t0, t1] = binTimes(+b.dataset.bin);
    const items = schemeItems(st.tab, colorCtx(st)).filter((i) => !st.hidden[st.tab].has(i.id) && (i.id !== "unas"));
    UI.showMenu(e.clientX, e.clientY, [{ label: "Open Flight List For:", bold: true, sub: items.map((it) => ({ label: swatchLabel(it.label, it.color), act: () =>
      app.openComponent("flightList", st.apt, st.mode, { rows: () => bgBinRows(st, t0, t1, it.id), data: what(), times: [t0, t1], display: st.display,
        filterText: `${it.label} AND ${st.display} between ${dd(t0)} and ${dd(t1 - MIN)}` }) })) }]);
  });
  // Drag the dashed Model Program Rate line: the part right of the pointer moves (Section 5, Changing the Program Rate).
  body.addEventListener("mousedown", (e) => {
    const ln = e.target.closest?.("svg.fm-bg [data-mrl]");
    if (!ln || e.button !== 0) return;
    e.preventDefault();
    const svg = ln.ownerSVGElement, g = st.g;
    const rc = svg.getBoundingClientRect();
    const ml = 46, mr = 34, mt = 8, mb = 64;
    const pw = rc.width - ml - mr, ph = rc.height - mt - mb;
    const bw = pw / g.nBins;
    const iFrom = clamp(Math.floor((e.clientX - rc.left - ml) / bw), 0, g.nBins - 1);
    const ghost = document.createElementNS("http://www.w3.org/2000/svg", "line");
    ghost.setAttribute("stroke", "#fff"); ghost.setAttribute("stroke-width", "2"); ghost.setAttribute("stroke-dasharray", "4 3");
    svg.appendChild(ghost);
    let val = null;
    const mm = (ev) => {
      const yy = clamp(ev.clientY - rc.top, mt, mt + ph);
      val = Math.max(0, ((mt + ph - yy) / ph) * g.ax.max);
      for (const [k, v] of [["x1", ml + iFrom * bw], ["x2", ml + pw], ["y1", yy], ["y2", yy]]) ghost.setAttribute(k, v);
      app.tip(`Model Program Rate: ${Math.round((val * 60) / st.o.bin)}/hr`, ev);
    };
    const mu = () => {
      document.removeEventListener("mousemove", mm); document.removeEventListener("mouseup", mu);
      ghost.remove(); app.tip(null);
      if (val == null) return;
      const rate = Math.round((val * 60) / st.o.bin);
      const m = (app.S.modelRate[st.apt] = app.S.modelRate[st.apt] || {});
      delete m.all;
      for (let i = iFrom; i < g.nBins; i++) m[Math.floor((g.start + i * g.binMs) / HOUR) * HOUR] = rate;
      app.save();
      app.emit("model");
    };
    document.addEventListener("mousemove", mm);
    document.addEventListener("mouseup", mu);
    mm(e);
  });
}

function bgPrint(win, st) {
  const svg = win.body.querySelector("svg.fm-bg");
  const leg = win.body.querySelector(".fm-leg");
  const legTxt = leg ? `<p>${schemeItems(st.tab, colorCtx(st)).filter((i) => !st.hidden[st.tab].has(i.id)).map((i) => `<span style="display:inline-block;width:10px;height:10px;border:1px solid #000;background:${i.color}"></span> ${esc(i.label)}`).join(" &nbsp; ")}</p>` : "";
  UI.printHtml(win.title, `<div style="font:bold 14px Arial;margin-bottom:4px">${esc(bare(st.apt))} ${adlDate(app.adl())} ${adlTime(app.adl())} ${esc(st.display)} &mdash; ${esc(TAB_LABEL[st.tab])}</div>${svg ? svg.outerHTML : ""}${legTxt}`);
}

/** Specify Model Program Rate (Figure 5-6), compact: Program Rate per hour, Fill, Load ADL AAR. */
function specifyModelRate(apt) {
  const h0 = Math.floor(Date.now() / HOUR) * HOUR - HOUR;
  const hours = Array.from({ length: 24 }, (_, i) => h0 + i * HOUR);
  const cur = app.S.modelRate[apt] || {};
  const prog = app.actualProgram(apt);
  const inProg = (t) => prog && t + HOUR > prog.start && t < prog.end;
  const val = (t) => cur[t] ?? cur.all ?? app.aar(apt, t);
  const html = `<fieldset class="jgrp"><legend>${esc(bare(apt))} Model Program Rate</legend>
    <div class="jrow">Fill <select disabled><option>Program Rate</option></select> With <input class="jin" id="mrWith" style="width:46px" value="${app.aar(apt, h0 + HOUR)}">
      From Hour <select id="mrFrom">${hours.map((t, i) => `<option value="${i}">${F.hhmm(t).slice(0, 2)}</option>`).join("")}</select>
      Through Hour <select id="mrTo">${hours.map((t, i) => `<option value="${i}"${i === hours.length - 1 ? " selected" : ""}>${F.hhmm(t).slice(0, 2)}</option>`).join("")}</select>
      <button class="jbtn sm" id="mrFill">Fill</button><span style="flex:1"></span><button class="jbtn sm" id="mrLoad">Load ADL AAR</button></div>
    <div style="overflow:auto"><table class="jtable fm-mr"><tbody><tr><th>Hour</th>${hours.map((t) => `<th>${F.hhmm(t).slice(0, 2)}</th>`).join("")}</tr>
    <tr><th>PR</th>${hours.map((t) => `<td${inProg(t) ? ' style="background:#0ff"' : ""}><input class="jin" data-h="${t}" value="${val(t)}"></td>`).join("")}</tr></tbody></table></div></fieldset>
    <div class="note" style="padding:2px 4px">Hours in cyan are in the current program. View &gt; Model Program Rate shows the dashed line; you can also drag it on the Bar Graph.</div>`;
  UI.dialog({ title: "Specify Model Program Rate", w: 760, html, onOpen: (d) => {
    const ins = [...d.body.querySelectorAll("[data-h]")];
    d.body.querySelector("#mrFill").onclick = () => {
      const a = +d.body.querySelector("#mrFrom").value, b = +d.body.querySelector("#mrTo").value, v = d.body.querySelector("#mrWith").value;
      for (let i = Math.min(a, b); i <= Math.max(a, b); i++) ins[i].value = v;
    };
    d.body.querySelector("#mrLoad").onclick = () => { for (const i of ins) i.value = app.aar(apt, +i.dataset.h); };
  }, buttons: [
    { label: "OK", def: true, act: (d) => {
      const m = {};
      for (const i of d.body.querySelectorAll("[data-h]")) if (i.value !== "" && +i.value >= 0) m[i.dataset.h] = +i.value;
      app.S.modelRate[apt] = m; app.save(); app.emit("model");
    } },
    { label: "Cancel" },
    { label: "Help", act: () => { helpBox("Model Program Rate", "<p>Enter the rate to model for each hour (arrivals per hour). The Bar Graph draws it as a dashed white line, scaled to the time increment. Load ADL AAR restores the current AAR; Bar Graph &gt; Model Program Rate &gt; Reset clears the model.</p>"); return false; } },
  ] });
}

/* ================================================================ Time Line */

const TL_DEF = { arr: true, dep: false, cnxCol: true, legend: false, carrierSlots: true, unas: true, autoIcons: true, track: true, display: "ETA" };

function openTimeLine(apt, mode, op = {}) {
  apt = app.norm(apt);
  const gdt = mode === "GDT";
  const key = gdt ? "timeLineGDT" : "timeLine";
  const o = opts(key, TL_DEF);
  const st = { apt, mode, o, tab: "status", tabs: app.comp(key).tabs || null, display: o.display, name: null, sel: null, found: null, c0: null, range: null, scroll: null };
  initColorState(st, app.rows(apt));
  const win = UI.openWindow({
    id: `timeLine|${apt}|${mode}`, icon: "&#9992;", ...geo(op, 560, 720), data: { kind: "timeLine", apt, mode },
    menus: tlMenus(st, () => win), render: (w) => renderTimeLine(w, st),
  });
  return win;
}

function tlMenus(st, W) {
  const o = st.o;
  const gdt = st.mode === "GDT";
  const chk = (label, k, extra = {}) => ({ label, chk: !!o[k], act: () => { o[k] = !o[k]; app.save(); W().render(); }, ...extra });
  return [
    { label: "File", items: () => [
      { label: "Save As", act: () => tlSave(st) },
      { label: "Print", act: () => tlPrint(W(), st) },
      gdt ? null : { label: "Close Group", act: () => app.removeDataSet(st.apt, st.mode) },
      { label: "Close", act: () => W().close() },
    ] },
    { label: "View", items: () => [
      { label: "Rename Window", key: "Ctrl+W", act: () => renameWindow(W(), st, "Time Line") },
      { label: "Set Tabs Displayed", act: () => colorSchemesDialog(st, W(), gdt ? "timeLineGDT" : "timeLine") },
      "-",
      chk("Arrival Data", "arr", { off: gdt }), ...(gdt ? [] : [chk("Departure Data", "dep")]),
      chk("Show CNX/DO", "cnxCol"), chk("Show Legend", "legend"), chk("Open Slots in Carrier Color", "carrierSlots"), chk("Show Unassigned Slots", "unas"), chk("Auto Icons", "autoIcons"),
      "-",
      { label: "Flight Info", off: !st.sel, act: () => app.openComponent("flightInfo", st.apt, st.mode, { cs: st.sel }) },
      { label: "Flight Detail", off: !st.sel, act: () => app.openComponent("flightDetail", st.apt, st.mode, { cs: st.sel }) },
      { label: "Flight List", act: () => app.openComponent("flightList", st.apt, st.mode) },
    ] },
    { label: "Time Line", items: () => [
      { label: "Track Time", chk: !!o.track, act: () => { o.track = !o.track; st.lastHour = null; app.save(); W().render(); } },
      { label: "Set Time...", off: true, title: "Historical mode only" },
      { label: "Search By Callsign...", act: () => app.openComponent("search", st.apt, st.mode, { onPick: (cs) => { st.found = cs; st.sel = cs; st.scrollFound = true; W().focus(); W().render(); } }) },
    ] },
    { label: "Display", items: () => DISPLAYS.map((d) => ({ label: d, radio: true, chk: st.display === d, off: /ENTRY/.test(d), act: () => { st.display = d; o.display = d; app.save(); W().render(); } })) },
    { label: "Help", items: () => [{ label: "Time Line", act: tlHelp }, { label: "Legend", act: tlLegendHelp }] },
  ];
}

function tlHelp() {
  helpBox("Time Line", `<p>One column per hour, one row per minute. Each column header shows the hour (DD/HHMM) and AAR/Demand (with departure data, ADR/Demand in brackets). The orange row is the last ADL update.</p>
  <ul><li>Arrivals point left at their ETA (or the Display time); departures point right at their ETD.</li>
  <li>Point at a flight for ACID ORIG DEST ETD ETA. Click to select it (yellow box); double-click for Flight Info; right-click for Flight Info, Flight Detail, EDCT Check, EDCT Update and ECR.</li>
  <li>Flight count: click a minute number, then Ctrl+click another: the count and the equivalent hourly AAR.</li>
  <li>Flight list: click a flight, then Shift+click another: a Flight List of the flights between them.</li>
  <li>The CNX &amp; DO Flts column lists cancelled (cyan) and dropped-out (salmon) flights: ARR (DEP) [DO].</li></ul>`);
}
function tlLegendHelp() {
  helpBox("Time Line Legend", `<table class="jtable"><tbody>
  <tr><td style="background:#FFC800">00 ◄</td><td>Latest ADL update time</td></tr>
  <tr><td>${iconSvg("tlA", "#f00", 12, 10)}</td><td>Arriving flight (by ETA), coloured by the current tab</td></tr>
  <tr><td>${iconSvg("tlD", "#f00", 12, 10)}</td><td>Departing flight (by ETD)</td></tr>
  <tr><td>${iconSvg("tlSq", "#000", 10, 10)}</td><td>Open slot from a cancelled flight in a GDP (at its slot time)</td></tr>
  <tr><td>${iconSvg("tlSqO", "#000", 10, 10, true)}</td><td>Open slot from a cancelled flight not in a GDP (at IGTA - taxi)</td></tr>
  <tr><td>${iconSvg("tlTr", "#00f", 10, 10)}</td><td>Open slot from a delayed flight in the GDP (at its slot time)</td></tr>
  <tr><td>${iconSvg("tlTrO", "#00f", 10, 10, true)}</td><td>Open slot from a delayed flight not in a GDP (at IGTA - taxi)</td></tr>
  <tr><td>${iconSvg("tlDi", "#fff", 10, 10, true)}</td><td>Unassigned slot (GAAP / modeled program)</td></tr></tbody></table>`);
}

const iconSvg = (sym, color, w, h, hollow = false, cls = "", attrs = "") =>
  `<svg class="tl-i${cls}" width="${w}" height="${h}" viewBox="0 0 12 10" ${attrs}><use href="#${sym}" fill="${hollow ? "none" : color}" stroke="${hollow ? (color === "#fff" || color === "#FFFFFF" ? "#000" : color) : "#000"}" stroke-width="${hollow ? 1.2 : 0.6}"/></svg>`;
/** Icon symbol of a flight: one uniform icon with Auto Icons; TSD shapes by weight class without (Table 3-6). */
function planeSym(r, dir, auto) {
  if (auto) return dir === "r" ? "tlD" : "tlA";
  const k = r.cls === "J" ? "Ju" : r.cls === "H" ? "He" : r.cat === "P" || r.cat === "T" || r.cls === "S" ? "Pr" : "Je";
  return `tl${k}${dir === "r" ? "R" : ""}`;
}

/** What the Time Line places: [{t (minute), r, kind: f|sq|sqo|tr|tro|ua, dir}]. */
function tlItems(st) {
  const { apt, mode, o } = st;
  const ctx = colorCtx(st);
  const tOf = timeOfFor(st.display);
  const all = app.rows(apt);
  const items = [];
  const minute = (t) => Math.floor(t / MIN) * MIN;
  const v = mode === "GDT" ? ctx.gdt : null;
  const prog = ctx.prog;
  const inProg = (t) => prog && t >= prog.start && t < prog.end;
  if (o.arr || mode === "GDT") {
    for (const r of all) {
      if (r.kind !== "arr" || r.status === "CNX") continue;
      const m = v?.byCs.get(r.cs);
      const rr = m ? modeledRow(r, m) : r;
      const t = tOf(rr);
      if (t == null) continue;
      items.push({ t: minute(t), r: rr, kind: "f", dir: "l" });
      // Open slot of a delayed flight: at its original time; filled when the program controls it.
      if (mode !== "GDT" && r.status !== "ARR") {
        if (r.ctd && r.progDelay >= 1 && r.beta) items.push({ t: minute(r.beta), r, kind: "tr" });
        else if (!r.ctd && r.absDelay >= 15 && r.igta) items.push({ t: minute(r.igta - TAXI_MIN * MIN), r, kind: "tro" });
      } else if (m && !m.exempt && m.delayMin >= 1 && r.eta) items.push({ t: minute(r.eta), r: rr, kind: "tr" });
    }
    // Cancelled flights leave an open slot: filled in a program (at the slot time), hollow otherwise (at IGTA - taxi).
    for (const r of all) {
      if (r.kind !== "arr" || r.status !== "CNX" || r.drop) continue;
      if (inProg(r.eta)) items.push({ t: minute(r.eta), r, kind: "sq" });
      else { const t = r.igta ? r.igta - TAXI_MIN * MIN : r.eta; if (t) items.push({ t: minute(t), r, kind: "sqo" }); }
    }
  }
  if (o.dep && mode !== "GDT") for (const r of all) if (r.kind === "dep" && r.etd != null) items.push({ t: minute(r.etd), r, kind: "f", dir: "r" });
  if (o.unas) {
    const ua = v ? v.model.unassigned || [] : (prog && prog.adv?.gdt?.unassigned) || [];
    for (const t of ua) items.push({ t: minute(t), r: null, kind: "ua" });
  }
  return { items, ctx, tOf };
}

function renderTimeLine(win, st) {
  const { apt, mode, o } = st;
  win.setTitle(st.name || app.title("Time Line", apt, mode));
  if (!visibleTabs(st).includes(st.tab) || offTab(st, st.tab)) st.tab = "status";
  const I = UI.ICON;
  win.setToolbar(UI.toolBtn("save", I.save, "Save As") + UI.toolBtn("print", I.print, "Print") + '<span class="jtbSep"></span>' + UI.toolBtn("legend", '<span class="fm-ic-leg"></span>', "Show Legend", o.legend));
  for (const b of win.toolbar.querySelectorAll("[data-tb]")) b.onclick = () => {
    if (b.dataset.tb === "save") tlSave(st);
    else if (b.dataset.tb === "print") tlPrint(win, st);
    else { o.legend = !o.legend; app.save(); win.render(); }
  };
  // Keep the scroll position across renders.
  const oldCols = win.body.querySelector(".tl-cols");
  if (oldCols) st.scroll = { l: oldCols.scrollLeft, t: oldCols.scrollTop };
  const oldCnx = win.body.querySelector(".tl-cl");
  const cnxScroll = oldCnx ? oldCnx.scrollTop : 0;
  const { items, ctx, tOf } = tlItems(st);
  const all = app.rows(apt);
  const cnxRows = all.filter((r) => r.kind === "arr" && r.status === "CNX").sort((a, b) => (a.eta || 0) - (b.eta || 0));
  const counts = legendCounts(items.filter((x) => x.kind === "f").map((x) => x.r), (r) => classify(st.tab, r, ctx));
  win.body.innerHTML = `<div class="fill">${headerHtml(apt, mode, st.display)}${tabsBar(st)}
    <div class="tl-main"><div class="tl-cols"></div>
    ${o.cnxCol ? `<div class="tl-cnx"><div class="tl-ch">CNX &amp; DO Flts<br>ARR (DEP) [DO]<br>${cnxRows.filter((r) => !r.drop).length} (0) [${cnxRows.filter((r) => r.drop).length}]</div><div class="tl-cl"></div></div>` : ""}
    ${o.legend ? `<div class="tl-leg">${legendHtml(st, counts)}</div>` : ""}</div></div>`;
  const cols = win.body.querySelector(".tl-cols");
  const avail = cols.clientHeight - 34 - 16;
  const rh = clamp(Math.floor(avail / 60), 6, 16);
  const ih = Math.min(rh - 1, 10), iw = Math.round(ih * 1.25);
  const now = Date.now(), adl = app.adl();
  const curHour = Math.floor(now / HOUR) * HOUR;
  // Columns: three hours back, up to 34 hours ahead (at least ten), as far as the data goes.
  let last = curHour + 10 * HOUR;
  for (const it of items) if (it.t > last) last = it.t;
  const h0 = curHour - 3 * HOUR, h1 = Math.min(Math.floor(last / HOUR) * HOUR, curHour + 34 * HOUR);
  const byMin = new Map();
  for (const it of items) {
    if (it.t < h0 || it.t >= h1 + HOUR) continue;
    let a = byMin.get(it.t);
    if (!a) byMin.set(it.t, (a = []));
    a.push(it);
  }
  const catOf = (r) => catFor(st.tab, r, ctx);
  const carrierCtx = { ...ctx, hidden: new Set() };
  const slotColor = (r, def) => (o.carrierSlots && r ? colorOf("carrier", classify("carrier", r, carrierCtx), carrierCtx) : def);
  const rng = st.range;
  let html = "";
  for (let h = h0; h <= h1; h += HOUR) {
    let maxN = 0, demand = 0, depDemand = 0;
    for (let m = 0; m < 60; m++) {
      const a = byMin.get(h + m * MIN);
      if (!a) continue;
      maxN = Math.max(maxN, a.length);
      for (const it of a) if (it.kind === "f") { if (it.dir === "r") depDemand++; else demand++; }
    }
    const w = clamp(22 + maxN * (iw + 1), 80, 380);
    const aar = Math.round(app.aar(apt, h) || 0);
    let col = `<div class="tl-col" style="width:${w}px" data-h="${h}"><div class="tl-ch">${dd(h)}<br>${aar}/${demand}${o.dep && mode !== "GDT" ? ` (${Math.round(app.adr(apt) || 0)}/${depDemand})` : ""}</div>`;
    for (let m = 0; m < 60; m++) {
      const t = h + m * MIN;
      const a = byMin.get(t) || [];
      const isNow = t === Math.floor(adl / MIN) * MIN;
      const inR = rng && t >= rng[0] && t <= rng[1];
      let icons = "";
      for (const it of a) {
        const r = it.r;
        if (it.kind === "f") {
          const c = colorOf(st.tab, catOf(r), ctx);
          const cls = (st.sel === r.cs ? " sel" : "") + (st.found === r.cs ? " fnd" : "");
          icons += iconSvg(planeSym(r, it.dir, o.autoIcons), c, iw, ih, false, cls, `data-cs="${esc(r.cs)}" data-k="${it.dir === "r" ? "dep" : "arr"}" data-t="${t}"`);
        } else if (it.kind === "ua") icons += iconSvg("tlDi", "#fff", iw, ih, true, "", `data-tip="Unassigned slot ${dd(t)}"`);
        else {
          const sym = { sq: "tlSq", sqo: "tlSqO", tr: "tlTr", tro: "tlTrO" }[it.kind];
          const hollow = it.kind === "sqo" || it.kind === "tro";
          const c = slotColor(r, it.kind.startsWith("sq") ? "#000" : "#0000FF");
          icons += iconSvg(sym, c, iw, ih, hollow, st.sel === r.cs ? " sel" : "", `data-slot="${esc(r.cs)}" data-tip="${esc(`Open slot ${dd(t)}: ${r.cs} ${it.kind.startsWith("sq") ? "cancelled" : "delayed"}`)}"`);
        }
      }
      col += `<div class="tl-r${isNow ? " now" : ""}${inR ? " rng" : ""}" style="height:${rh}px"><span class="tl-m${st.c0 === t ? " c0" : ""}" data-m="${t}">${m % 5 ? "-" : p2(m)}</span>${icons}</div>`;
    }
    html += col + "</div>";
  }
  cols.innerHTML = `<div class="tl-in" style="font-size:${rh < 9 ? 8 : 9}px">${html}</div>`;
  if (o.cnxCol) {
    const cl = win.body.querySelector(".tl-cl");
    cl.innerHTML = cnxRows.map((r) => `<div class="tl-cr">${iconSvg(planeSym(r, "l", o.autoIcons), r.drop ? COLORS.salmon : COLORS.cyan, 12, 10, false, st.sel === r.cs ? " sel" : "", `data-cs="${esc(r.cs)}" data-k="cnx" data-t="${r.eta || ""}"`)}<span>${esc(r.cs)}</span></div>`).join("");
    cl.scrollTop = cnxScroll;
  }
  // Track Time: when the hour turns, the first column is the previous hour (Figure 3-38).
  if (o.track && st.lastHour !== curHour) {
    st.lastHour = curHour;
    const c = cols.querySelector(`[data-h="${curHour - HOUR}"]`);
    cols.scrollLeft = c ? c.offsetLeft : 0;
    cols.scrollTop = st.scroll ? st.scroll.t : 0;
  } else if (st.scroll) { cols.scrollLeft = st.scroll.l; cols.scrollTop = st.scroll.t; }
  if (st.scrollFound) {
    st.scrollFound = false;
    const el = cols.querySelector(".tl-i.fnd") || win.body.querySelector(`.tl-cl [data-cs="${CSS.escape(st.found || "")}"]`);
    if (el) el.scrollIntoView({ block: "center", inline: "center" });
    else UI.infoBox(`${st.found} is not on this Time Line.`);
  }
  for (const t of win.body.querySelectorAll(".jtab")) t.onclick = () => { if (t.classList.contains("off")) return; st.tab = t.dataset.tab; win.render(); };
  st.tOf = tOf;
  st.items = items;
  if (!st.bound) { st.bound = true; bindTimeLine(win, st); bindLegend(win, st); }
}

function tlTip(r, t) {
  return `${r.acid || r.cs} ${bare(r.orig) || "----"} ${bare(r.dest) || "----"} ${dd(r.etd) || "--/----"} ${dd(t ?? r.eta) || "--/----"}`;
}

function bindTimeLine(win, st) {
  const body = win.body;
  const recOf = (cs) => app.rows(st.apt).find((r) => r.cs === cs) || recordFor(cs, st.apt, st.mode);
  // Tooltip: ACID ORIG DEST ETD ETA (Figure 3-40), the last time being where the flight is placed.
  const tipFor = (el) => {
    if (el.dataset.cs) {
      const cs = el.dataset.cs;
      const it = st.items.find((x) => x.kind === "f" && x.r.cs === cs);
      const r = it ? it.r : recOf(cs);
      return r ? tlTip(r, it ? st.tOf(r) : r.eta) : cs;
    }
    return el.getAttribute("data-tip");
  };
  body.addEventListener("mousemove", (e) => {
    const el = e.target.closest?.(".tl-i[data-cs], [data-tip]");
    app.tip(el ? tipFor(el) : null, e);
  });
  body.addEventListener("mouseleave", () => app.tip(null));
  body.addEventListener("click", (e) => {
    const m = e.target.closest?.(".tl-m[data-m]");
    if (m) {
      const t = +m.dataset.m;
      if ((e.ctrlKey || e.metaKey) && st.c0 != null) {
        const a = Math.min(st.c0, t), b = Math.max(st.c0, t);
        const mins = Math.round((b - a) / MIN) + 1;
        st.range = [a, b];
        win.render();
        if (mins < 2) { UI.infoBox("Select at least 2 minutes.", "Count"); return; }
        const ctx = colorCtx(st);
        const n = st.items.filter((x) => x.kind === "f" && x.dir !== "r" && x.t >= a && x.t <= b && catFor(st.tab, x.r, ctx) !== GREY).length;
        UI.infoBox(`There are ${n} flights\nfrom ${dd(a)} to ${dd(b)}.\n\nEquivalent Hourly AAR = ${Math.round((n / mins) * 60)}.`, "Count");
      } else { st.c0 = t; st.range = null; win.render(); }
      return;
    }
    const i = e.target.closest?.(".tl-i[data-cs]");
    if (i) {
      const cs = i.dataset.cs, t = +i.dataset.t || null;
      if (e.shiftKey && st.sel0 != null && t != null) {
        const a = Math.min(st.sel0, t), b = Math.max(st.sel0, t);
        st.range = [a, b];
        win.render();
        if (Math.round((b - a) / MIN) + 1 < 2) { UI.infoBox("Select at least 2 minutes.", "Flight List"); return; }
        const ctx = colorCtx(st);
        const items = schemeItems(st.tab, ctx).filter((x) => !st.hidden[st.tab].has(x.id) && !x.opt);
        app.openComponent("flightList", st.apt, st.mode, {
          rows: () => tlItems(st).items.filter((x) => x.kind === "f" && x.t >= a && x.t <= b && catFor(st.tab, x.r, colorCtx(st)) !== GREY).map((x) => x.r._orig || x.r),
          data: st.o.dep ? "Arrivals, Departures" : "Arrivals", times: [a, b + MIN], display: st.display,
          filterText: `${items.map((x) => x.label).join(" OR ")} AND ${st.display} between ${dd(a)} and ${dd(b)}`,
        });
        return;
      }
      st.sel = cs; st.sel0 = t; st.found = null;
      win.render();
      return;
    }
    const s = e.target.closest?.("[data-slot]");
    if (s) { st.sel = s.dataset.slot; win.render(); }
  });
  body.addEventListener("dblclick", (e) => {
    const i = e.target.closest?.(".tl-i[data-cs]");
    if (i) app.openComponent("flightInfo", st.apt, st.mode, { cs: i.dataset.cs });
  });
  body.addEventListener("contextmenu", (e) => {
    const i = e.target.closest?.(".tl-i[data-cs]");
    if (!i) return;
    st.sel = i.dataset.cs;
    flightMenu(e, i.dataset.cs, st.apt, st.mode);
    for (const x of body.querySelectorAll(".tl-i.sel")) x.classList.remove("sel");
    i.classList.add("sel");
  });
}

function tlSave(st) {
  const ctx = colorCtx(st);
  const { items } = tlItems(st);
  const lines = [`${bare(st.apt)} ${adlDate(app.adl())} ${adlTime(app.adl())} ${st.display} Time Line (${TAB_LABEL[st.tab]})`, "", "TIME,ACID,ORIG,DEST,ETD,ETA,DIR,CATEGORY"];
  for (const it of items.filter((x) => x.kind === "f").sort((a, b) => a.t - b.t)) {
    const r = it.r;
    const c = catFor(st.tab, r, ctx);
    lines.push([dd(it.t), r.cs, bare(r.orig), bare(r.dest), dd(r.etd), dd(r.eta), it.dir === "r" ? "DEP" : "ARR", c === GREY ? "(unselected)" : schemeItems(st.tab, ctx).find((i) => i.id === c)?.label || c].join(","));
  }
  UI.download(`timeline_${bare(st.apt)}_${F.ddhhmm(app.adl())}.csv`, lines.join("\n"), "text/csv");
}
function tlPrint(win, st) {
  const ctx = colorCtx(st);
  const { items } = tlItems(st);
  const by = new Map();
  for (const it of items.filter((x) => x.kind === "f")) { const h = Math.floor(it.t / HOUR) * HOUR; if (!by.has(h)) by.set(h, []); by.get(h).push(it); }
  let html = `<div style="font:bold 14px Arial">${esc(bare(st.apt))} ${adlDate(app.adl())} ${adlTime(app.adl())} ${esc(st.display)}</div>`;
  for (const [h, list] of [...by.entries()].sort((a, b) => a[0] - b[0])) {
    html += `<h4 style="margin:8px 0 2px">${dd(h)} &nbsp; ${Math.round(app.aar(st.apt, h) || 0)}/${list.filter((x) => x.dir !== "r").length}</h4><table><tr><th>Min</th><th>Flights</th></tr>`;
    const bm = new Map();
    for (const it of list) { if (!bm.has(it.t)) bm.set(it.t, []); bm.get(it.t).push(it); }
    for (const [t, l] of [...bm.entries()].sort((a, b) => a[0] - b[0])) html += `<tr><td>${F.hhmm(t).slice(2)}</td><td>${l.map((x) => `<span style="color:${colorOf(st.tab, catFor(st.tab, x.r, ctx), ctx) === "#FFFFFF" ? "#888" : colorOf(st.tab, catFor(st.tab, x.r, ctx), ctx)}">${x.dir === "r" ? "&#9654;" : "&#9664;"}</span>${esc(x.r.cs)}`).join(" ")}</td></tr>`;
    html += "</table>";
  }
  UI.printHtml(win.title, html);
}

/* ================================================================ Flight List */

const FL_DEF = { showInfo: true };

function openFlightList(apt, mode, op = {}) {
  apt = app.norm(apt);
  const custom = !!(op.rows || op.filter || op.times || op.title);
  const id = custom ? `flightList|${apt}|${mode}|${++listSeq}` : `flightList|${apt}|${mode}`;
  const o = opts("flightList", FL_DEF);
  const gdt = mode === "GDT";
  const st = {
    apt, mode, op, name: null, frozen: null, sel: null, group: [], gsel: [], gexp: new Set([""]),
    cols: [...(gdt ? GDT_COLS : o.globalCols || DEFAULT_COLS)], sort: [{ id: op.sortBy || (op.display === "CTA" ? "CTA" : "ETA"), dir: 1 }], filt: null, showInfo: o.showInfo,
  };
  const win = UI.openWindow({
    id, icon: "&#9776;", ...geo(op, 720, 440), data: { kind: "flightList", apt, mode },
    menus: flMenus(st, () => win), render: (w) => renderFlightList(w, st),
  });
  return win;
}

function flMenus(st, W) {
  const gdt = st.mode === "GDT";
  return [
    { label: "File", items: () => [
      { label: "Save As", act: () => flSave(st) },
      { label: "Print", act: () => flPrint(W(), st) },
      gdt || st.op.rows ? null : { label: "Close Group", act: () => app.removeDataSet(st.apt, st.mode) },
      { label: "Close", act: () => W().close() },
    ] },
    { label: "View", items: () => [
      { label: "Rename Window", key: "Ctrl+W", act: () => renameWindow(W(), st, "Flight List") },
      { label: "Add/Remove Columns", act: () => columnsDialog(st, W()) },
      { label: "Group Flights", act: () => groupDialog(st, W()) },
      { label: "Sort Flights", act: () => sortDialog(st, W()) },
      { label: "Apply Filter", act: () => filterDialog(st, W()) },
      { label: "Clear Filter", off: !st.filt, act: () => { st.filt = null; W().render(); } },
      "-",
      { label: "Flight Info", off: !st.sel, act: () => app.openComponent("flightInfo", st.apt, st.mode, { cs: st.sel }) },
      { label: "Flight Detail", off: !st.sel, act: () => app.openComponent("flightDetail", st.apt, st.mode, { cs: st.sel }) },
    ] },
    { label: "Flight List", items: () => [
      { label: "Freeze Data", chk: !!st.frozen, act: () => { st.frozen = st.frozen ? null : flSource(st); W().render(); } },
      { label: "Data/Filter Display", chk: st.showInfo, act: () => { st.showInfo = !st.showInfo; const o = app.comp("flightList"); o.showInfo = st.showInfo; app.save(); W().render(); } },
      { label: "Set Time", off: true, title: "Historical mode only" },
      { label: "Search By Callsign", act: () => app.openComponent("search", st.apt, st.mode) },
    ] },
    { label: "Help", items: () => [{ label: "Flight List", act: flHelp }] },
  ];
}
function flHelp() {
  helpBox("Flight List", `<p>Click a column header to sort by it (again to reverse); Ctrl+click adds a second and third sort level. Double-click a flight for Flight Info; right-click for Flight Info, Flight Detail, EDCT Check, EDCT Update and ECR.</p>
  <p>View &gt; Add/Remove Columns chooses the columns (Set Global Default keeps them for new lists). View &gt; Group Flights groups the list in a tree; View &gt; Apply Filter narrows it by status, carrier, center, airport, type or time. Flight List &gt; Freeze Data stops the updates. File &gt; Save As writes a CSV spreadsheet (prefixed times in two columns).</p>
  <p>Time prefixes: P proposed, T taxiing, A actual, E estimated, C controlled.</p>`);
}

/** Rows before the user filter: the opts rows, else the data set's arrivals (and departures). */
function flSource(st) {
  const { op, apt, mode } = st;
  let rows;
  if (op.rows) rows = typeof op.rows === "function" ? op.rows() : op.rows;
  else {
    const want = op.data && /Departures/.test(op.data) ? (/Arrivals/.test(op.data) ? "both" : "dep") : "arr";
    rows = app.rows(apt).filter((r) => want === "both" || r.kind === want);
  }
  if (mode === "GDT") rows = withModel(rows, apt);
  if (op.filter) rows = rows.filter(op.filter);
  else if (op.times && !op.rows) { const tOf = timeOfFor(op.display || "ETA"); rows = rows.filter((r) => { const t = r.kind === "dep" ? r.etd : tOf(r); return t != null && t >= op.times[0] && t < op.times[1]; }); }
  return rows;
}
function flFilterFn(f) {
  if (!f) return () => true;
  const st = STATUS_FILTERS.filter(([n]) => f.status.includes(n)).map(([, fn]) => fn);
  const up = (s) => String(s || "").toUpperCase();
  return (r) => {
    if (st.length && !st.some((fn) => fn(r))) return false;
    if (f.carrier && !f.carrier.split(/[\s,]+/).includes(up(r.major))) return false;
    if (f.center && !f.center.split(/[\s,]+/).includes(up(r.depCenter))) return false;
    if (f.orig && !f.orig.split(/[\s,]+/).some((x) => matchWild(x, r.orig) || matchWild(x, bare(r.orig)))) return false;
    if (f.afix && !f.afix.split(/[\s,]+/).includes(up(r.afix))) return false;
    if (f.type && !f.type.split(/[\s,]+/).some((x) => matchWild(x, r.type))) return false;
    if (f.from != null || f.to != null) {
      const t = r.kind === "dep" ? r.etd : r.eta;
      if (t == null || (f.from != null && t < f.from) || (f.to != null && t > f.to)) return false;
    }
    return true;
  };
}
function flFilterText(st) {
  const op = st.op;
  let base = op.filterText;
  if (!base) base = op.rows ? "<anonymous>" : [...STATUS_ITEMS.filter((i) => !i.opt && i.id !== "unas" && i.id !== "cnx").map((i) => i.label), "Cancelled"].join(" OR ");
  const f = st.filt;
  if (!f) return base;
  const parts = [];
  if (f.status.length) parts.push(f.status.join(" OR "));
  if (f.carrier) parts.push(`AC = ${f.carrier}`);
  if (f.center) parts.push(`DCENTR = ${f.center}`);
  if (f.orig) parts.push(`ORIG = ${f.orig}`);
  if (f.afix) parts.push(`AFIX = ${f.afix}`);
  if (f.type) parts.push(`TYPE = ${f.type}`);
  if (f.from != null || f.to != null) parts.push(`ETA between ${f.from != null ? dd(f.from) : "--"} and ${f.to != null ? dd(f.to) : "--"}`);
  return [base, ...parts].join(" AND ");
}
function flRows(st) {
  const rows = (st.frozen || flSource(st)).filter(flFilterFn(st.filt));
  const sorts = [...st.group.map((g) => ({ id: g.id, dir: g.dir })), ...st.sort];
  return multiSort(rows, sorts, fieldOf);
}
const flCols = (st) => st.cols.map(fieldOf).filter(Boolean);
/** The value a group key takes: time fields are binned by 15/30/60 minutes. */
function groupKey(g, r) {
  const f = fieldOf(g.id);
  if (!f) return "-";
  if (f.time) { const t = f.getT(r); if (t == null) return "-"; const b = (g.bin || 60) * MIN; return dd(Math.floor(t / b) * b); }
  return f.fmt(r);
}

function renderFlightList(win, st) {
  const { apt, mode, op } = st;
  win.setTitle(st.name || (op.title ? op.title : app.title("Flight List", apt, mode)));
  const I = UI.ICON;
  win.setToolbar(UI.toolBtn("save", I.save, "Save As") + UI.toolBtn("print", I.print, "Print") + UI.toolBtn("cols", '<span class="fm-ic-cols"></span>', "Add/Remove Columns"));
  for (const b of win.toolbar.querySelectorAll("[data-tb]")) b.onclick = () => { if (b.dataset.tb === "save") flSave(st); else if (b.dataset.tb === "print") flPrint(win, st); else columnsDialog(st, win); };
  const old = win.body.querySelector(".fl-grid");
  const sc = old ? { l: old.scrollLeft, t: old.scrollTop } : null;
  const oldTree = win.body.querySelector(".fl-tree");
  const tsc = oldTree ? oldTree.scrollTop : 0;
  let rows = flRows(st);
  const totalAll = rows.length;
  // Group tree: the selected group narrows the table.
  let tree = "";
  if (st.group.length) {
    const node = (list, depth, path) => {
      if (depth >= st.group.length) return "";
      const by = new Map();
      for (const r of list) { const k = groupKey(st.group[depth], r); if (!by.has(k)) by.set(k, []); by.get(k).push(r); }
      let h = "";
      for (const [k, l] of by) {
        const p = [...path, k], ps = p.join("\u0001");
        const open = st.gexp.has(ps);
        const sel = st.gsel.join("\u0001") === ps;
        h += `<div class="tn${sel ? " sel" : ""}" style="--lv:${depth + 1}" data-gp="${esc(ps)}"><span class="tg" data-gx="${esc(ps)}">${depth + 1 < st.group.length ? (open ? "&#9662;" : "&#9656;") : ""}</span>&#128193; ${esc(k)} (${l.length})</div>`;
        if (open) h += node(l, depth + 1, p);
      }
      return h;
    };
    tree = `<div class="tn${st.gsel.length ? "" : " sel"}" data-gp="">&#128194; "ALL" (${rows.length})</div>` + node(rows, 0, []);
    if (st.gsel.length) rows = rows.filter((r) => st.gsel.every((k, i) => groupKey(st.group[i], r) === k));
  }
  const cols = flCols(st);
  const sortIdx = new Map(st.sort.map((s, i) => [s.id, i]));
  const head = `<th class="num">#</th>` + cols.map((c) => { const i = sortIdx.get(c.id); const g = st.group.some((x) => x.id === c.id); const ar = i == null ? "" : (st.sort[i].dir < 0 ? "&#9660;" : "&#9650;").repeat(i + 1); return `<th data-col="${esc(c.id)}" title="${esc(c.desc)}" class="${i != null ? "sorted" : ""}${i > 0 ? " sub" : ""}">${esc(c.label)}${g ? " &#9650;" : ""}${ar ? " " + ar : ""}</th>`; }).join("");
  const LIMIT = 2500;
  const shown = rows.slice(0, LIMIT);
  const bodyRows = shown.map((r, i) => `<tr data-cs="${esc(r.cs)}" class="${st.sel === r.cs ? "sel" : ""}${r.status === "CNX" ? " fl-cnx" : ""}"><td class="num">${i + 1}</td>${cols.map((c) => `<td>${esc(c.fmt(r))}</td>`).join("")}</tr>`).join("");
  const data = op.data || (mode === "GDT" ? "Arrivals (modeled)" : "Arrivals");
  const info = st.showInfo ? `<fieldset class="jgrp fl-info"><legend>Current Info</legend><div><b>Data:</b> ${esc(data)}</div><div class="fl-ft"><b>Filter(s):</b> ${esc(flFilterText(st))}</div></fieldset>` : "";
  const crumbs = st.group.length ? `<div class="fl-crumbs">${st.group.map((g, i) => `<span style="margin-left:${i * 18}px">${esc(fieldOf(g.id)?.label || g.id)}${fieldOf(g.id)?.time ? ` (${g.bin || 60})` : ""}</span>`).join("")}</div>` : "";
  const table = `<div class="fl-grid grow"><table class="jtable"><thead><tr>${head}</tr></thead><tbody>${bodyRows}</tbody></table>${rows.length > LIMIT ? `<div class="note" style="padding:4px">First ${LIMIT} of ${rows.length} flights shown: narrow the list with a filter.</div>` : ""}</div>`;
  win.body.innerHTML = `<div class="fill">${headerHtml(apt, mode, "")}${info}${crumbs}
    ${st.group.length ? `<div style="flex:1;min-height:0;display:flex"><div class="tree fl-tree" style="width:210px;flex:none">${tree}</div><div style="flex:1;min-width:0;display:flex;flex-direction:column">${table}</div></div>` : table}
    <div class="foot"><span class="fl-tot">Total flights: ${st.group.length && st.gsel.length ? `${rows.length} of ${totalAll}` : rows.length}</span>${st.frozen ? ' &nbsp; <span style="color:#c00">FROZEN</span>' : ""}</div></div>`;
  const grid = win.body.querySelector(".fl-grid");
  if (sc) { grid.scrollLeft = sc.l; grid.scrollTop = sc.t; }
  const tr = win.body.querySelector(".fl-tree");
  if (tr) tr.scrollTop = tsc;
  if (!st.bound) { st.bound = true; bindFlightList(win, st); }
}

function bindFlightList(win, st) {
  const body = win.body;
  body.addEventListener("click", (e) => {
    const th = e.target.closest?.(".fl-grid th[data-col]");
    if (th) {
      const id = th.dataset.col;
      const i = st.sort.findIndex((s) => s.id === id);
      if (e.ctrlKey || e.metaKey) {
        if (i >= 0) st.sort[i].dir *= -1; else if (st.sort.length < 3) st.sort.push({ id, dir: 1 });
      } else st.sort = [{ id, dir: i === 0 && st.sort.length === 1 ? -st.sort[0].dir : 1 }];
      win.render();
      return;
    }
    const gx = e.target.closest?.("[data-gx]");
    if (gx) { const p = gx.dataset.gx; if (st.gexp.has(p)) st.gexp.delete(p); else st.gexp.add(p); win.render(); return; }
    const gp = e.target.closest?.("[data-gp]");
    if (gp) { st.gsel = gp.dataset.gp ? gp.dataset.gp.split("\u0001") : []; win.render(); return; }
    const row = e.target.closest?.(".fl-grid tr[data-cs]");
    if (row) { st.sel = row.dataset.cs; for (const r of body.querySelectorAll(".fl-grid tr.sel")) r.classList.remove("sel"); row.classList.add("sel"); }
  });
  body.addEventListener("dblclick", (e) => {
    const gp = e.target.closest?.("[data-gp]");
    if (gp && gp.dataset.gp) { const p = gp.dataset.gp; if (st.gexp.has(p)) st.gexp.delete(p); else st.gexp.add(p); win.render(); return; }
    const row = e.target.closest?.(".fl-grid tr[data-cs]");
    if (row) app.openComponent("flightInfo", st.apt, st.mode, { cs: row.dataset.cs });
  });
  body.addEventListener("contextmenu", (e) => {
    const row = e.target.closest?.(".fl-grid tr[data-cs]");
    if (!row) return;
    st.sel = row.dataset.cs;
    for (const r of body.querySelectorAll(".fl-grid tr.sel")) r.classList.remove("sel");
    row.classList.add("sel");
    flightMenu(e, row.dataset.cs, st.apt, st.mode);
  });
}

function flSave(st) {
  const cols = flCols(st);
  const t = app.adl(), d = new Date(t);
  const csv = csvFor(cols, flRows(st), [bare(st.apt), `${d.getUTCMonth() + 1}/${d.getUTCDate()}/${d.getUTCFullYear()}`, `${d.getUTCHours()}:${p2(d.getUTCMinutes())}`]);
  UI.download(`flight_list_${bare(st.apt)}_${F.ddhhmm(t)}.csv`, csv, "text/csv");
}
function flPrint(win, st) {
  const cols = flCols(st);
  const rows = flRows(st);
  UI.printHtml(win.title, `<div style="font:bold 14px Arial">${esc(bare(st.apt))} ${adlDate(app.adl())} ${adlTime(app.adl())}</div><p>Filter(s): ${esc(flFilterText(st))}</p><table><tr><th>#</th>${cols.map((c) => `<th>${esc(c.label)}</th>`).join("")}</tr>${rows.map((r, i) => `<tr><td>${i + 1}</td>${cols.map((c) => `<td>${esc(c.fmt(r))}</td>`).join("")}</tr>`).join("")}</table><p>Total flights: ${rows.length}</p>`);
}

/** Add/Remove Columns (Figure 6-25): By Field, FSM Calculated, Fields Displayed with Up/Down, global default. */
function columnsDialog(st, win) {
  let cols = [...st.cols];
  let selL = null, selR = null;
  const o = app.comp("flightList");
  const same = (a, b) => a && a.length === b.length && a.every((x, i) => x === b[i]);
  const curDef = () => (same(cols, DEFAULT_COLS) && !o.globalCols ? "SYSTEM" : same(cols, o.globalCols) ? "GLOBAL" : same(cols, DEFAULT_COLS) ? "SYSTEM" : "MANUAL");
  const html = () => `<div style="display:flex;gap:8px;align-items:stretch">
    <div style="flex:1;display:flex;flex-direction:column;min-width:0">
      <fieldset class="jgrp" style="margin:0 0 4px"><legend>By Field</legend><div class="fm-lst" style="height:230px">${FIELDS.map((f) => `<div class="fm-li${selL === f.id ? " sel" : ""}${cols.includes(f.id) ? " dis" : ""}" data-l="${f.id}"><b>${esc(f.id)}</b><span>${esc(f.desc)}</span></div>`).join("")}</div></fieldset>
      <fieldset class="jgrp" style="margin:0 0 4px"><legend>FSM Calculated</legend><div class="jrow"><select id="cA"><option value="">Select Time</option>${CALC_TIMES.map((t) => `<option>${t}</option>`).join("")}</select> - <select id="cB"><option value="">Select Time</option>${CALC_TIMES.map((t) => `<option>${t}</option>`).join("")}</select><button class="jbtn sm" id="cAdd">&gt;</button></div></fieldset>
      <div class="jrow"><button class="jbtn sm" id="cSetG">Set Global Default</button><button class="jbtn sm" id="cClrG">Clear Global Default</button></div>
    </div>
    <div style="display:flex;flex-direction:column;justify-content:center;gap:8px"><button class="jbtn" id="cRem" title="Remove">&lt;</button><button class="jbtn" id="cIns" title="Add">&gt;</button></div>
    <div style="flex:1;display:flex;flex-direction:column;min-width:0">
      <fieldset class="jgrp" style="margin:0 0 4px"><legend>Current Default</legend><select disabled><option>${curDef()}</option></select></fieldset>
      <fieldset class="jgrp" style="margin:0;flex:1"><legend>Fields Displayed</legend><div style="display:flex;gap:4px"><div class="fm-lst" style="height:250px;flex:1">${cols.map((id) => { const f = fieldOf(id); return `<div class="fm-li${selR === id ? " sel" : ""}" data-r="${esc(id)}"><b>${esc(f?.label || id)}</b><span>${esc(f?.desc || "")}</span></div>`; }).join("")}</div>
      <div style="display:flex;flex-direction:column;gap:4px"><button class="jbtn sm" id="cUp">Up</button><button class="jbtn sm" id="cDn">Down</button></div></div></fieldset>
    </div></div>`;
  const bind = (d) => {
    const re = () => { d.body.innerHTML = html(); bind(d); };
    for (const x of d.body.querySelectorAll("[data-l]")) { x.onclick = () => { selL = x.dataset.l; re(); }; x.ondblclick = () => { if (!cols.includes(x.dataset.l)) cols.push(x.dataset.l); re(); }; }
    for (const x of d.body.querySelectorAll("[data-r]")) { x.onclick = () => { selR = x.dataset.r; re(); }; x.ondblclick = () => { if (x.dataset.r !== "ACID") cols = cols.filter((c) => c !== x.dataset.r); re(); }; }
    d.body.querySelector("#cIns").onclick = () => { if (selL && !cols.includes(selL)) cols.push(selL); re(); };
    d.body.querySelector("#cRem").onclick = () => { if (selR === "ACID") { UI.infoBox("ACID cannot be removed."); return; } if (selR) cols = cols.filter((c) => c !== selR); selR = null; re(); };
    d.body.querySelector("#cUp").onclick = () => { const i = cols.indexOf(selR); if (i > 0) { [cols[i - 1], cols[i]] = [cols[i], cols[i - 1]]; re(); } };
    d.body.querySelector("#cDn").onclick = () => { const i = cols.indexOf(selR); if (i >= 0 && i < cols.length - 1) { [cols[i + 1], cols[i]] = [cols[i], cols[i + 1]]; re(); } };
    d.body.querySelector("#cAdd").onclick = () => { const a = d.body.querySelector("#cA").value, b = d.body.querySelector("#cB").value; if (a && b && a !== b) { const id = `calc:${a}-${b}`; if (!cols.includes(id)) cols.push(id); re(); } };
    const msg = (t) => UI.dialog({ title: "FSM Information", w: 440, html: `<div class="jmsg"><span class="jmsgIcon">&#8505;</span><div>${t}<br>These changes will not take effect until OK is clicked in the Add/Remove Columns window.</div></div>`, buttons: [{ label: "Continue", def: true }] });
    d.body.querySelector("#cSetG").onclick = () => { st._pendingG = [...cols]; msg(`Global default set to [${esc(cols.map((c) => fieldOf(c)?.label || c).join(", "))}]`); };
    d.body.querySelector("#cClrG").onclick = () => { st._pendingG = null; st._clearG = true; msg("Global default cleared."); };
  };
  UI.dialog({ title: "Add/Remove Columns", w: 820, html: html(), onOpen: bind, buttons: [
    { label: "OK", def: true, act: () => {
      if (st._pendingG) { o.globalCols = st._pendingG; app.save(); }
      else if (st._clearG) { delete o.globalCols; app.save(); }
      st._pendingG = null; st._clearG = false;
      if (!cols.includes("ACID")) cols.unshift("ACID");
      st.cols = cols; win.render();
    } },
    { label: "Cancel", act: () => { st._pendingG = null; st._clearG = false; } },
  ] });
}

/** Group Flights (Figure 6-28) and Sort Flights (Figure 6-30): three levels each. */
function levelsDialog(st, win, kind) {
  const isGroup = kind === "group";
  const cur = isGroup ? st.group : st.sort;
  const cols = flCols(st);
  const lv = [0, 1, 2].map((i) => ({ id: cur[i]?.id || "", dir: cur[i]?.dir || 1, bin: cur[i]?.bin || 15 }));
  const html = () => lv.map((l, i) => {
    const f = fieldOf(l.id);
    return `<fieldset class="jgrp"><legend>${i === 0 ? (isGroup ? "Group By" : "Sort By") : "Then By"}</legend><div class="jrow">
      <select data-lv="${i}" style="flex:1"><option value=""></option>${cols.map((c) => `<option value="${esc(c.id)}"${c.id === l.id ? " selected" : ""}>${esc(c.label)}</option>`).join("")}</select>
      <label><input type="radio" name="d${i}" data-dir="${i}" value="1"${l.dir > 0 ? " checked" : ""}> Ascending</label><label><input type="radio" name="d${i}" data-dir="${i}" value="-1"${l.dir < 0 ? " checked" : ""}> Descending</label></div>
      ${isGroup ? `<div class="jrow">${[15, 30, 60].map((b) => `<label class="${f?.time ? "" : "dis"}"><input type="radio" name="b${i}" data-bin="${i}" value="${b}"${l.bin === b ? " checked" : ""}${f?.time ? "" : " disabled"}> ${b}</label>`).join("")}</div>` : ""}</fieldset>`;
  }).join("");
  const bind = (d) => {
    const re = () => { d.body.innerHTML = html(); bind(d); };
    for (const s of d.body.querySelectorAll("[data-lv]")) s.onchange = () => { lv[+s.dataset.lv].id = s.value; re(); };
    for (const r of d.body.querySelectorAll("[data-dir]")) r.onchange = () => { lv[+r.dataset.dir].dir = +r.value; };
    for (const r of d.body.querySelectorAll("[data-bin]")) r.onchange = () => { lv[+r.dataset.bin].bin = +r.value; };
  };
  const apply = () => {
    const list = lv.filter((l) => l.id).map((l) => (isGroup ? { id: l.id, dir: l.dir, bin: l.bin } : { id: l.id, dir: l.dir }));
    if (isGroup) { st.group = list; st.gsel = []; st.gexp = new Set([""]); } else st.sort = list.length ? list : [{ id: "ETA", dir: 1 }];
    win.render();
  };
  UI.dialog({ title: isGroup ? "Group Flights" : "Sort Flights", w: 460, html: html(), onOpen: bind, buttons: [
    { label: "Clear All", act: (d) => { for (const l of lv) { l.id = ""; l.dir = 1; } d.body.innerHTML = html(); bind(d); return false; } },
    { label: "Help", act: () => { helpBox(isGroup ? "Group Flights" : "Sort Flights", isGroup ? "<p>Choose up to three columns to group the flights by. Time columns group by 15, 30 or 60 minutes. The groups show as a tree beside the list; select a group to list its flights.</p>" : "<p>Choose up to three columns to sort by, each ascending or descending.</p>"); return false; } },
    { label: "Apply", act: () => { apply(); return false; } },
    { label: "OK", def: true, act: apply },
    { label: "Cancel" },
  ] });
}
const groupDialog = (st, win) => levelsDialog(st, win, "group");
const sortDialog = (st, win) => levelsDialog(st, win, "sort");

/** Apply Filter (Figure 6-32), extended with carrier, center, airport, fix, type and time fields. */
function filterDialog(st, win) {
  const f = st.filt || { status: [], carrier: "", center: "", orig: "", afix: "", type: "", from: null, to: null };
  const now = app.adl();
  const html = `<div style="display:flex;gap:10px"><fieldset class="jgrp" style="flex:1"><legend>Status (any)</legend><div class="fm-lst" style="height:220px">${STATUS_FILTERS.map(([n]) => `<label class="fm-li"><input type="checkbox" data-sf="${n}"${f.status.includes(n) ? " checked" : ""}> ${n}</label>`).join("")}</div></fieldset>
    <fieldset class="jgrp" style="flex:1"><legend>And</legend><div class="fm-form">
      <label>Carrier (AC):</label><input class="jin" id="fC" value="${esc(f.carrier)}" placeholder="DAL UAL">
      <label>Dep Center:</label><input class="jin" id="fZ" value="${esc(f.center)}" placeholder="ZTL ZJX">
      <label>Origin:</label><input class="jin" id="fO" value="${esc(f.orig)}" placeholder="MCO K*">
      <label>Arrival Fix:</label><input class="jin" id="fA" value="${esc(f.afix)}">
      <label>Aircraft Type:</label><input class="jin" id="fT" value="${esc(f.type)}" placeholder="B73? A32*">
      <label>ETA from (ddhhmm):</label><input class="jin" id="fF" value="${f.from != null ? F.ddhhmm(f.from) : ""}">
      <label>ETA to (ddhhmm):</label><input class="jin" id="fTo" value="${f.to != null ? F.ddhhmm(f.to) : ""}"></div></fieldset></div>`;
  UI.dialog({ title: "Apply Filter", w: 600, html, buttons: [
    { label: "OK", def: true, act: (d) => {
      const v = (id) => d.body.querySelector(id).value.trim().toUpperCase();
      const nf = { status: [...d.body.querySelectorAll("[data-sf]:checked")].map((x) => x.dataset.sf), carrier: v("#fC"), center: v("#fZ"), orig: v("#fO"), afix: v("#fA"), type: v("#fT"),
        from: v("#fF") ? F.parseDdhhmm(v("#fF"), now) : null, to: v("#fTo") ? F.parseDdhhmm(v("#fTo"), now) : null };
      const empty = !nf.status.length && !nf.carrier && !nf.center && !nf.orig && !nf.afix && !nf.type && nf.from == null && nf.to == null;
      st.filt = empty ? null : nf;
      st.gsel = [];
      win.render();
    } },
    { label: "Cancel" },
  ] });
}

/* ================================================================ Flight Info / Flight Detail */

const pathNm = (p) => { let d = 0; for (let i = 1; i < (p || []).length; i++) d += X.distNm(p[i - 1], p[i]) || 0; return p && p.length > 1 ? d : null; };
const est = (t) => (t == null || !isFinite(t) ? "-" : "~" + F.ddSlashHhmm(t));
/** The flight's proposed gate departure (filed deptime) as ms near the ADL time. */
function proposedTime(f) {
  if (!f.deptime || !/^\d{4}$/.test(f.deptime)) return null;
  const n = new Date(app.adl());
  let t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate(), +f.deptime.slice(0, 2), +f.deptime.slice(2));
  if (t - app.adl() > 14 * HOUR) t -= 24 * HOUR; else if (app.adl() - t > 14 * HOUR) t += 24 * HOUR;
  return t;
}
/**
 * Extra data for Flight Info / Flight Detail (shared/fsm-flight-extra.js): FIRs, the actual (or estimated)
 * departure, EET boundary times and US entry / exit, fix estimates, filed ETE, progress, squawks, the
 * ARTCC the aircraft is in and the centre controllers online.
 */
function extraFor(r, f) {
  const D = app.D;
  const depLL = Dm.aptLL(r.orig), arrLL = Dm.aptLL(r.dest);
  const h = D.hist.get(r.cs) || {};
  const rem = X.parseRemarks(r.remarks || f.remarks || "");
  const depFir = Dm.firFor(r.orig), arrFir = Dm.firFor(r.dest);
  const live = r.status !== "CNX" && r.status !== "ARR";
  // Actual departure: wheels up seen in the feed, else (first seen airborne) estimated back from that position.
  let artd = D.wheelsUp.get(r.cs) ?? null, artdEst = false;
  if (artd == null && (r.active || r.status === "ARR") && h.firstAir) {
    artd = X.estimateDeparture({ depLL, firstLL: h.firstLL, firstAt: h.firstSeen, tas: f.tas, gs: f.gs });
    artdEst = artd != null;
  }
  const depBase = artd ?? r.etd ?? null;
  const eteFiled = X.hhmmToMin(f.eteFiled);
  // Filed EETs are elapsed times at the filed speed: once the flight has a live ETA, stretch or shrink them to it
  // (within 20%), so a boundary is never estimated after the flight lands.
  const k = depBase != null && r.eta && eteFiled ? (r.eta - depBase) / MIN / eteFiled : 1;
  const eetScale = k >= 0.8 && k <= 1.2 ? k : 1;
  const pts = X.eetTimes(rem.eet.map((p) => ({ ...p, filed: p.min, min: Math.round(p.min * eetScale) })), depBase);
  const ee = X.entryExit(pts, { depUs: depFir.us, arrUs: arrFir.us, arrCenter: r.arrCenter });
  const pgtd = proposedTime(f);
  const dfixLL = Dm.fixLL(r.dfix, { refLL: depLL, dep: r.orig, arr: r.dest });
  const afixLL = Dm.fixLL(r.afix, { refLL: arrLL, dep: r.orig, arr: r.dest });
  const full = live ? Dm.fullPathFor(f) : null;
  const ahead = live ? D.paths.get(r.cs) || null : null;
  const pos = f.lat != null && r.active ? [f.lat, f.lon] : null;
  const prog = live ? X.progress({ totalNm: pathNm(full), toGoNm: r.active ? pathNm(ahead) : pathNm(full), depLL, arrLL, pos }) : null;
  // On the ground (not yet airborne) the flight is in its departure centre.
  const curArtcc = pos ? Dm.artccAt(pos[0], pos[1]) : live && !r.active && depFir.us ? r.depCenter || null : null;
  return {
    rem, depFir, arrFir, artd, artdEst, depBase, pts, ee, eteFiled, pgtd, pgta: X.proposedArrival(pgtd, eteFiled, TAXI_MIN),
    edft: X.departureFixEstimate({ depTime: depBase, depLL, fixLL: dfixLL, tas: f.tas }),
    eaft: X.arrivalFixEstimate({ eta: r.eta, fixLL: afixLL, arrLL }) ?? (r.afix && r.afix !== "OTHER" && r.eta ? r.eta - 12 * MIN : null),
    ete: r.eta && depBase ? Math.round((r.eta - depBase) / MIN) : r.ete ?? null,
    eetScale, full, ahead, pos, prog, curArtcc, depLL, arrLL, dfixLL, afixLL,
    ctrNow: X.centerControllers(curArtcc, D.controllers), ctrArr: X.centerControllers(r.arrCenter, D.controllers),
    sq: X.squawkCheck(f.squawk, f.asgnSquawk), live,
  };
}
const centerName = (fir, fallback) => (fir?.id ? fir.id : fallback && fallback !== "UNKN" ? fallback : "-");
/** Show the flight's route on the Map window. */
function showOnMap(r, f, x) {
  if (!x.full && !x.pos) { UI.infoBox(`${r.cs}: the route could not be drawn (route not resolved).`, "Show on Map"); return; }
  const points = [
    x.depLL && { ll: x.depLL, name: bare(r.orig) }, x.dfixLL && { ll: x.dfixLL, name: r.dfix },
    ...x.pts.filter((p) => !p.fir && /^\d{2}[NS]\d{3}[EW]$/.test(p.pt)).map((p) => ({ ll: [(+p.pt.slice(0, 2)) * (p.pt[2] === "S" ? -1 : 1), (+p.pt.slice(3, 6)) * (p.pt[6] === "W" ? -1 : 1)], name: p.pt })),
    x.afixLL && { ll: x.afixLL, name: r.afix }, x.arrLL && { ll: x.arrLL, name: bare(r.dest) },
  ].filter(Boolean);
  app.showRoute({ cs: r.cs, path: x.full, ahead: r.active ? x.ahead : null, pos: x.pos, hdg: f.hdg, points });
}

function flightTitle(label, apt, mode) {
  const t = app.adl(), d = new Date(t);
  const mon = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
  return mode === "GDT" ? app.title(label, apt, mode) : `${label}: ${bare(apt)} ${d.getUTCFullYear()}/${mon}/${p2(d.getUTCDate())} ${F.hhmm(t)} ${mode}`;
}
const codes = (obj, extra = {}) => Object.entries(obj).map(([k, on]) => `<span class="${on ? "fm-hl" : "fm-cd"}">${k}${on && extra[k] != null ? `(${extra[k]})` : ""}</span>`).join(" ");
function infoStatus(r) {
  if (!r) return "Unknown";
  if (r.status === "CNX") return "Cancelled";
  if (r.status === "ARR") return "Arrived";
  if (r.ctd || r.gs || (r._model && !r._model.exempt)) return "In Program";
  if ((r.absDelay || 0) >= 15) return "Delayed";
  return "Normal";
}

function openFlightInfo(apt, mode, op = {}) {
  if (!op.cs) return null;
  const cs = String(op.cs).toUpperCase();
  apt = app.norm(apt || app.S.active?.apt || "");
  const win = UI.openWindow({
    id: `flightInfo|${cs}|${mode}`, icon: "&#8505;", ...geo(op, 760, 380), data: { kind: "flightInfo", apt, mode },
    menus: [
      { label: "File", items: () => [{ label: "Save As", act: () => UI.download(`flight_info_${cs}.txt`, fiText(cs, apt, mode)) }, { label: "Print", act: () => UI.printHtml(win.title, `<pre>${esc(fiText(cs, apt, mode))}</pre>`) }, { label: "Close", act: () => win.close() }] },
      { label: "View", items: () => [{ label: "Flight Detail", act: () => app.openComponent("flightDetail", apt, mode, { cs }) }] },
      { label: "Help", items: () => [{ label: "Flight Information", act: () => helpBox("Flight Information", "<p>Flight Info shows the general ADL data of one flight. Highlighted (red) delay and cancel codes apply to the flight: GDP controlled by a GDP, DAS delay assignment, GSD ground stop delay, TOD ETD timed out (minutes); TO time-out cancel, DV diverted / rerouted. DO is red Y when the flight dropped out. ENTRY and EXIT come from the EET/ times in the remarks (the first and last US boundary); ~ marks a time estimated from where the flight was first seen airborne. Squawk is set / assigned (red when they differ). TMA-RT is not available on VATSIM.</p>") }] },
    ],
    render: (w) => renderFlightInfo(w, cs, apt, mode),
  });
  return win;
}
function fiData(cs, apt, mode) {
  const r = recordFor(cs, apt, mode);
  if (!r) return null;
  const m = r._model;
  const ctd = m ? (m.exempt ? null : m.edct) : r.ctd;
  const cta = m ? (m.exempt ? null : m.cta) : r.cta;
  const f = r.f || app.flight(cs) || {};
  return { r, m, ctd, cta, f, fl: flightFlags(r, Date.now()), x: extraFor(r, f) };
}
function fiText(cs, apt, mode) {
  const x = fiData(cs, apt, mode);
  if (!x) return `${cs}: NOT FOUND`;
  const { r, ctd, cta, fl } = x;
  const on = (o) => Object.entries(o).filter(([, v]) => v).map(([k]) => k).join(" ") || "-";
  return [`ADL Date/Time: ${adlDate(app.adl())} ${adlTime(app.adl())}    Status: ${infoStatus(r)}`, `Flight ID: ${r.acid || r.cs}    Aircraft Type: ${r.type || "-"}`,
    `Orig: ${bare(r.orig)}(${centerName(x.x.depFir, r.depCenter)})/${r.dfix && r.dfix !== "OTHER" ? r.dfix : "-"}    Dest: ${bare(r.dest)}(${r.arrCenter || "-"})/${r.afix && r.afix !== "OTHER" ? r.afix : "-"}`,
    `ETD: ${x.x.artd != null ? (x.x.artdEst ? "~A" : "A") + F.ddSlashHhmm(x.x.artd) : ddOr(r.etd, r.etdPre || "")}  ENTRY: ${x.x.ee.entry ? est(x.x.ee.entry.t) + " " + x.x.ee.entry.center : "-"}  EXIT: ${x.x.ee.exit ? est(x.x.ee.exit.t) + " " + x.x.ee.exit.center : "-"}  ETA: ${ddOr(r.eta, r.etaPre || "")}  ETE: ${x.x.ete ?? "-"}`,
    `Squawk: ${x.x.sq.set}/${x.x.sq.assigned}  Progress: ${x.x.prog ? `${x.x.prog.pct}% (${x.x.prog.flown}/${x.x.prog.total} nm)` : "-"}  Center: ${x.x.curArtcc || "-"}`,
    `Ctl Element: ${ctd ? bare(r.ctlElement || apt) : "-"}  Ctl Program: ${ctd ? bare(r.ctlElement || apt) : "-"}  CTD: ${ddOr(ctd)}  CTA: ${ddOr(cta)}`, `TMA-RT: -`,
    `Delay: ${on(fl.delay)}    Cancel: ${on(fl.cancel)}    DO: ${fl.do ? "Y" : "-"}`].join("\n");
}
function renderFlightInfo(win, cs, apt, mode) {
  win.setTitle(flightTitle("Flight Info", apt, mode));
  win.setToolbar(UI.toolBtn("save", UI.ICON.save, "Save As") + UI.toolBtn("print", UI.ICON.print, "Print"));
  for (const b of win.toolbar.querySelectorAll("[data-tb]")) b.onclick = () => (b.dataset.tb === "save" ? UI.download(`flight_info_${cs}.txt`, fiText(cs, apt, mode)) : UI.printHtml(win.title, `<pre>${esc(fiText(cs, apt, mode))}</pre>`));
  const x = fiData(cs, apt, mode);
  if (!x) { win.body.innerHTML = `<div class="fill"><div class="grow" style="padding:16px">${esc(cs)} is no longer in the ADL (VATSIM feed).</div><div class="jdlgBtns"><button class="jbtn" data-c>Close</button></div></div>`; win.body.querySelector("[data-c]").onclick = () => win.close(); return; }
  const { r, ctd, cta, fl, f } = x;
  const e = x.x;
  const L = (l) => `<td class="fm-l">${esc(l)}</td>`, V = (v, cls = "") => `<td class="fm-v ${cls}">${v}</td>`;
  const fix = (f) => (f && f !== "OTHER" ? f : "-");
  const etdCell = e.artd != null ? `${e.artdEst ? "~A" : "A"}${dd(e.artd)}` : ddOr(r.etd, r.etdPre || "");
  const bnd = (b) => (b ? `${est(b.t)} <span class="fm-dim">${esc(b.center)}</span>` : "-");
  const ctrs = e.ctrNow.length ? e.ctrNow.map((c) => `${esc(c.callsign)} ${esc(c.freq || "")}`).join(", ") : e.curArtcc ? "none online" : "";
  win.body.innerHTML = `<div class="fill"><div class="grow fm-panel"><table class="fm-fi">
    <tr class="fm-sep">${L("ADL Date/Time:")}${V(`${adlDate(app.adl())} ${adlTime(app.adl())}`)}<td></td><td></td>${L("Status:")}${V(esc(infoStatus(r)))}<td></td><td></td><td></td><td></td></tr>
    <tr>${L("Flight ID:")}${V(esc(r.acid || r.cs))}<td></td><td></td>${L("Aircraft Type:")}${V(esc(r.type || "-"))}</tr>
    <tr>${L("Orig:")}${V(esc(`${bare(r.orig)}(${centerName(e.depFir, r.depCenter)})/${fix(r.dfix)}`))}<td></td><td></td>${L("Dest:")}${V(esc(`${bare(r.dest)}(${r.arrCenter || "-"})/${fix(r.afix)}`))}</tr>
    <tr class="fm-gap"><td colspan="10"></td></tr>
    <tr>${L("ETD:")}${V(etdCell)}${L("ENTRY:")}${V(bnd(e.ee.entry))}${L("EXIT:")}${V(bnd(e.ee.exit))}${L("ETA:")}${V(ddOr(r.eta, r.etaPre || ""))}${L("ETE:")}${V(e.ete ?? "-")}</tr>
    <tr>${L("Ctl Element:")}${V(ctd ? esc(bare(r.ctlElement || apt)) : "-")}${L("Ctl Program:")}${V(ctd ? esc(bare(r.ctlElement || apt)) : "-")}${L("CTD:")}${V(ddOr(ctd))}${L("CTA:")}${V(ddOr(cta))}</tr>
    <tr>${L("TMA-RT:")}${V("-")}${L("Squawk:")}${V(`<span class="${e.sq.mismatch ? "fm-red" : ""}">${e.sq.set} / ${e.sq.assigned}</span>`)}${L("Progress:")}<td class="fm-v" colspan="3">${e.prog ? `${e.prog.pct}% &middot; ${e.prog.flown} / ${e.prog.total} nm` : "-"}</td></tr>
    <tr>${L("Center:")}<td class="fm-v" colspan="5">${e.curArtcc ? `${esc(e.curArtcc)} ${ctrs ? `<span class="fm-dim">(${ctrs})</span>` : ""}` : r.active ? "Outside US ARTCCs" : "-"}</td>${L("Filed ETE:")}${V(e.eteFiled ? X.minToHhmm(e.eteFiled) : "-")}</tr>
    <tr class="fm-gap"><td colspan="10"></td></tr>
    <tr>${L("Delay:")}<td class="fm-v" colspan="3">${codes(fl.delay, { TOD: fl.todMin })}</td>${L("Cancel:")}<td class="fm-v" colspan="3">${codes(fl.cancel, { TO: fl.toMin })}</td>${L("DO:")}${V(fl.do ? '<span class="fm-red">Y</span>' : "-")}</tr>
    </table></div><div class="jdlgBtns" style="position:relative"><button class="jbtn" data-fd>Flight Detail</button><button class="jbtn" data-map>Show on Map</button><button class="jbtn" data-c style="position:absolute;right:8px">Close</button></div></div>`;
  win.body.querySelector("[data-fd]").onclick = () => app.openComponent("flightDetail", apt, mode, { cs });
  win.body.querySelector("[data-map]").onclick = () => showOnMap(r, f, e);
  win.body.querySelector("[data-c]").onclick = () => win.close();
}

function openFlightDetail(apt, mode, op = {}) {
  if (!op.cs) return null;
  const cs = String(op.cs).toUpperCase();
  apt = app.norm(apt || app.S.active?.apt || "");
  const win = UI.openWindow({
    id: `flightDetail|${cs}|${mode}`, icon: "&#128196;", ...geo(op, 920, 640), data: { kind: "flightDetail", apt, mode },
    menus: [
      { label: "File", items: () => [{ label: "Save As", act: () => UI.download(`flight_detail_${cs}.txt`, fdText(win)) }, { label: "Print", act: () => UI.printHtml(win.title, win.body.querySelector(".fm-fd")?.outerHTML || "") }, { label: "Close", act: () => win.close() }] },
      { label: "Help", items: () => [{ label: "Flight Details", act: () => helpBox("Flight Details", "<p>All ADL fields of the flight. The ADL Element column names the fields of each row. Times: Estimated (ETD, ETA), Controlled (CTD, CTA), Proposed (the filed departure time), Initial (IGTD/IGTA, first seen), Actual (wheels up / landing seen in the feed), Original (OETD/OETA, frozen when active, controlled or timed out) and Base (BETD/BETA, frozen when active or controlled). Fields VATSIM does not provide show -.</p><p>Below: the route as filed, and the flight's event history as this FSM saw it.</p>") }] },
    ],
    render: (w) => renderFlightDetail(w, cs, apt, mode),
  });
  return win;
}
function fdText(win) {
  const el = win.body.querySelector(".fm-fd");
  if (!el) return "";
  return [...el.querySelectorAll("tr")].map((tr) => [...tr.children].map((td) => td.textContent.trim()).filter(Boolean).join("  ")).filter(Boolean).join("\n");
}
function renderFlightDetail(win, cs, apt, mode) {
  win.setTitle(flightTitle("Flight Detail", apt, mode));
  win.setToolbar(UI.toolBtn("save", UI.ICON.save, "Save As") + UI.toolBtn("print", UI.ICON.print, "Print") + `<button class="jbtn" data-tb="map" style="margin-left:6px">Show on Map</button>`);
  const keep = win.body.querySelector(".grow")?.scrollTop || 0;
  const x = fiData(cs, apt, mode);
  for (const b of win.toolbar.querySelectorAll("[data-tb]")) b.onclick = () => (b.dataset.tb === "save" ? UI.download(`flight_detail_${cs}.txt`, fdText(win)) : b.dataset.tb === "map" ? x && showOnMap(x.r, x.f, x.x) : UI.printHtml(win.title, win.body.querySelector(".fm-fd")?.outerHTML || ""));
  if (!x) { win.body.innerHTML = `<div style="padding:16px">${esc(cs)} is no longer in the ADL (VATSIM feed).</div>`; return; }
  const { r, m, ctd, cta, fl, f } = x;
  const e = x.x;
  const pr = procedures(r.route);
  const fix = (v) => (v && v !== "OTHER" ? v : "-");
  const L = (l, cls = "") => `<td class="fm-l ${cls}">${esc(l)}</td>`, V = (v) => `<td class="fm-v">${v == null || v === "" ? "-" : v}</td>`;
  const T = (t, pre = "") => ddOr(t, pre);
  const proposed = e.pgtd;
  const actualDep = e.artd;
  const A = (t) => (t == null ? "-" : (e.artdEst ? "~" : "") + dd(t));
  const actualArr = r.status === "ARR" ? r.eta : null;
  const cete = ctd && cta ? Math.round((cta - ctd) / MIN) : null;
  const oete = r.oeta && r.oetd ? Math.round((r.oeta - r.oetd) / MIN) : null;
  const sv = r.eta && r.igta ? Math.round((r.eta - (r.igta - TAXI_MIN * MIN)) / MIN) : null;
  const rem = { NRP: /\bNRP\b/i.test(r.remarks || ""), LFG: !!r.priority, III: /CAT\s?III/i.test(r.remarks || ""), ATV: false, SWP: false, DVT: false, ADC: false, FCA: false, WXR: false };
  const alarm = { CC: r.active && r.ctd && r.etd != null && Math.abs(r.etd - r.ctd) > 5 * MIN, EC: false, EA: false, SF: false, CF: false };
  const ev = (HIST.get(cs)?.ev || []).slice().reverse();
  const grid = (rows) => rows.map((rw) => rw === "-" ? `<tr class="fm-hr"><td colspan="9"></td></tr>` : `<tr>${L(rw[0])}${rw.slice(1, 8).map((v) => `<td class="fm-v">${v ?? ""}</td>`).join("")}<td class="fm-v fm-el">${esc(rw[8] || "")}</td></tr>`).join("");
  win.body.innerHTML = `<div class="fill"><div class="grow fm-panel"><div class="fm-fd">
    <div class="fm-fdh">Flight Detail Information</div>
    <table class="fm-t3"><tr>${L("Flight ID:")}${V(esc(r.acid || r.cs))}${L("ADL Date:")}${V(adlDate(app.adl()))}${L("ADL Time:")}${V(adlTime(app.adl()))}</tr>
      <tr>${L("Aircraft Type:")}${V(esc(r.type))}${L("Aircraft Category:")}${V(({ J: "Jet", T: "Turbo", P: "Prop" })[r.cat] || "Unknown")}${L("Aircraft Class:")}${V(({ S: "Small", L: "Large", H: "Heavy", J: "Super" })[r.cls] || "Unknown")}</tr>
      <tr>${L("Major:")}${V(r.major && r.major !== "GA" ? esc(r.major) : "-")}${L("CDM_Participant:")}${V(esc(r.cdm || "N"))}${L("User:")}${V(esc({ C: "Air Carrier", F: "Air Cargo", T: "Air Taxi", M: "Military", G: "General Aviation", O: "Other" }[r.user] || "Unknown"))}</tr></table>
    <table class="fm-t4"><tr class="fm-sh"><td></td><td>Departure</td><td>GCD</td><td>Arrival</td><td>ADL Element</td></tr>
      <tr>${L("Airport/Center:")}${V(esc(`${bare(r.orig)} / ${centerName(e.depFir, r.depCenter)}`))}${V(r.gcd ?? "-")}${V(esc(`${bare(r.dest)} / ${centerName(e.arrFir, r.arrCenter)}`))}<td class="fm-v fm-el"></td></tr>
      <tr>${L("Fix/Estimate:")}${V(esc(`${fix(r.dfix)} / ${fix(r.dfix) !== "-" ? est(e.edft) : "-"}`))}<td></td>${V(esc(`${fix(r.afix)} / ${fix(r.afix) !== "-" ? est(e.eaft) : "-"}`))}<td class="fm-v fm-el">DFIX / EDFT / AFIX / EAFT</td></tr>
      <tr>${L("Procedure:")}${V(esc(`${pr.dp || "-"} / ${pr.dtrsn || "-"}`))}<td></td>${V(esc(`${pr.star || "-"} / ${pr.strsn || "-"}`))}<td class="fm-v fm-el">DP / DTRSN / STAR / STRSN</td></tr></table>
    <table class="fm-t9"><tr class="fm-sh"><td></td><td>Gate</td><td>Runway</td><td>Entry</td><td>Exit</td><td>Runway</td><td>Gate</td><td>En Route</td><td>ADL Element</td></tr>
      ${grid([
        ["Estimated:", "", r.etd != null ? T(r.etd, r.etdPre || "") : e.artd != null ? (e.artdEst ? "~A" : "A") + dd(e.artd) : "-", e.ee.entry ? `${est(e.ee.entry.t)} ${esc(e.ee.entry.center)}` : "-", e.ee.exit ? `${est(e.ee.exit.t)} ${esc(e.ee.exit.center)}` : "-", T(r.eta, r.etaPre || ""), "", e.ete ?? "-", "ETD / ENTRY / EXIT / ETA / ETE"],
        ["Controlled:", "", T(ctd), "", "", T(cta), "", cete ?? "-", "CTD / CTA / CETE"],
        ["TMA-RT:", "", "-", "", "", "", "", "", "ETD"],
        "-",
        ["Scheduled:", "-", "", "", "", "", "-", "", "SGTD / SGTA"],
        ["Proposed:", T(proposed), "", "", "", "", T(e.pgta), e.eteFiled ?? "-", "PGTD / PGTA / PETE"],
        ["Airline:", "-", "-", "", "", "-", "-", "", "LGTD / LRTD / LRTA / LGTA"],
        "-",
        ["Initial Estimate:", T(r.igtd), "", "-", "", "", T(r.igta), "", "IGTD / IENTRY / IGTA"],
        "-",
        ["Actual(TFMS):", "", A(actualDep), "", "", T(actualArr), "", actualDep && actualArr ? Math.round((actualArr - actualDep) / MIN) : "-", "ARTD / ARTA / ETE"],
        ["Actual(Airline):", "-", "-", "", "", "-", "-", "", "OUT / OFF / ON / IN"],
        "-",
        ["Earliest:", "", "-", "-", "", "-", "", "", "ERTD / EENTRY / ERTA"],
        "-",
        ["Original Estimate:", "", T(r.oetd), "-", "", T(r.oeta), "", oete ?? "-", "OETD / OENTRY / OETA / OETE"],
        ["Base Estimate:", "", T(r.betd), "-", "", T(r.beta), "", "", "BETD / BENTRY / BETA"],
        ["Original Control:", "", T(r.octd ?? ctd), "", "", T(r.octa ?? cta), "", "", "OCTD / OCTA"],
      ])}</table>
    <table class="fm-t3"><tr>${L("Ctl Element:")}${V(ctd ? esc(bare(r.ctlElement || apt)) : "-")}${L("Subbable:")}${V(r.cdm === "Y" && !app.S.subsOff?.[apt] ? "Y" : "N")}${L("Slot ID:")}${V(m && !m.exempt && m.slot >= 0 ? esc(`${bare(apt)}.${F.ddhhmm(m.cta)}A`) : "-")}</tr>
      <tr>${L("Ctl Type:")}${V(esc(m ? m.control : r.ctlType || "-"))}${L("Slot Hold:")}${V("-")}${L("Ctl Exempt:")}${V(esc(m ? (m.exempt ? m.reason : "N") : "-"))}</tr>
      <tr>${L("Ctl Program:")}${V(ctd ? esc(bare(r.ctlElement || apt)) : "-")}<td></td><td></td><td></td><td></td></tr></table>
    <div class="fm-flags"><span class="fm-bl">Delay Status:</span> ${codes(fl.delay, { TOD: fl.todMin })} <span class="fm-bl">LTOD:</span> ${fl.todMin ?? 0} <span class="fm-bl">CNX Status:</span> ${codes(fl.cancel, { TO: fl.toMin })}</div>
    <div class="fm-flags"><span class="fm-bl">Remark:</span> ${codes(rem)} <span class="fm-bl">Alarm:</span> ${codes(alarm)} <span class="fm-bl">DO:</span> ${fl.do ? '<span class="fm-red">Y</span>' : "-"}</div>
    <div style="display:flex;gap:6px;margin-top:4px"><table class="fm-box" style="flex:1"><tr>${L("Absolute Delay (Max(0, ETA - (IGTA - Taxi))):")}${V(r.absDelay ?? 0)}</tr><tr>${L("Schedule Variation (ETA - (IGTA - Taxi)):")}${V(sv ?? "-")}</tr><tr>${L("Program Delay (Max(0, CTA - BETA)):")}${V(m ? m.delayMin : r.progDelay ?? 0)}</tr></table>
      <table class="fm-box" style="flex:1"><tr>${L("Div Recovery:")}${V("-")}</tr><tr>${L("Pilot (VATSIM):")}${V(esc(r.pilot || f.name || "-"))}</tr><tr>${L("Rules / Filed Alt:")}${V(esc(`${r.rules || f.rules || "-"} / ${r.alt || f.fpAlt ? "FL" + Math.round((r.alt || f.fpAlt) / 100) : "-"}`))}</tr>
      <tr>${L("Position:")}${V(f.lat != null ? esc(`${(+f.lat).toFixed(2)} ${(+f.lon).toFixed(2)}  ${f.alt || 0} ft  ${f.gs || 0} kt`) : "-")}</tr></table></div>
    ${vatsimPanel(r, f, e)}
    <div class="fm-sub">Route</div><div class="fm-route">${esc(r.route || "-")}</div>
    ${boundaryPanel(r, e)}
    ${remarksPanel(r, e)}
    <div class="fm-sub">Event History</div><table class="jtable fm-ev"><thead><tr><th>Time</th><th>Event</th></tr></thead><tbody>${ev.length ? ev.map((e) => `<tr><td>${dd(e.t)}Z</td><td>${esc(e.text)}</td></tr>`).join("") : '<tr><td colspan="2">No events recorded yet: the history starts when a data set with this flight is open.</td></tr>'}</tbody></table>
  </div></div></div>`;
  win.body.querySelector(".grow").scrollTop = keep;
}

/** VATSIM panel of the Flight Detail: flight plan, connection, transponder, position, progress, controllers. */
function vatsimPanel(r, f, e) {
  const L = (l) => `<td class="fm-l">${esc(l)}</td>`, V = (v) => `<td class="fm-v">${v == null || v === "" ? "-" : v}</td>`;
  const now = Date.now();
  const logon = f.logon ? Date.parse(f.logon) : null;
  const online = logon && !f.prefile ? Math.round((now - logon) / MIN) : null;
  const fuel = X.hhmmToMin(f.fuel);
  const fl = (ft) => (ft ? (ft >= 18000 ? "FL" + Math.round(ft / 100) : `${ft} ft`) : "-");
  const altDiff = f.alt && f.fpAlt && r.active ? f.alt - f.fpAlt : null;
  const bar = e.prog ? `<span class="fm-prog"><span style="width:${e.prog.pct}%"></span></span>` : "";
  const ctr = (list, id) => (!id ? "-" : `${esc(id)}: ${list.length ? list.map((c) => `${esc(c.callsign)} <span class="fm-dim">${esc(c.freq || "")}${c.name ? " " + esc(c.name) : ""}</span>`).join(", ") : '<span class="fm-dim">no centre controller online</span>'}`);
  return `<div class="fm-sub">VATSIM</div>
    <div style="display:flex;gap:6px"><table class="fm-box" style="flex:1">
      <tr>${L("CID / Pilot:")}${V(esc(`${f.cid ?? "-"} / ${f.name || r.pilot || "-"}`))}</tr>
      <tr>${L(f.prefile ? "Prefiled:" : "Logon / Online:")}${V(logon ? `${dd(logon)}Z${online != null ? ` &middot; ${X.minToHhmm(online)}` : ""}` : "-")}</tr>
      <tr>${L("Equipment:")}${V(esc(f.equip || r.type || "-"))}</tr>
      <tr>${L("Filed TAS / Altitude:")}${V(`${f.tas ? f.tas + " kt" : "-"} / ${fl(f.fpAlt)}`)}</tr>
      <tr>${L("Filed ETE / Fuel:")}${V(`${e.eteFiled ? X.minToHhmm(e.eteFiled) : "-"} / ${fuel ? X.minToHhmm(fuel) : "-"}${e.eteFiled && fuel ? ` <span class="fm-dim">(${X.minToHhmm(fuel - e.eteFiled)} reserve)</span>` : ""}`)}</tr>
      <tr>${L("Alternate:")}${V(esc(f.altn ? bare(f.altn) : "-"))}</tr>
      <tr>${L("Flight plan revision:")}${V(f.fpRev ?? "-")}</tr>
    </table><table class="fm-box" style="flex:1">
      <tr>${L("Squawk set / assigned:")}${V(`<span class="${e.sq.mismatch ? "fm-red" : ""}">${e.sq.set} / ${e.sq.assigned}${e.sq.mismatch ? " MISMATCH" : ""}</span>`)}</tr>
      <tr>${L("Altitude (filed):")}${V(r.active ? `${(f.alt || 0).toLocaleString("en-US")} ft (${fl(f.fpAlt)})${altDiff != null && Math.abs(altDiff) >= 1000 ? ` <span class="fm-dim">${altDiff > 0 ? "+" : ""}${altDiff.toLocaleString("en-US")}</span>` : ""}` : "-")}</tr>
      <tr>${L("Groundspeed / Heading:")}${V(r.active ? `${f.gs || 0} kt / ${String(f.hdg ?? 0).padStart(3, "0")}&deg;` : "-")}</tr>
      <tr>${L("Position:")}${V(e.pos ? `${e.pos[0].toFixed(2)} ${e.pos[1].toFixed(2)}` : "-")}</tr>
      <tr>${L("Progress:")}${V(e.prog ? `${bar} ${e.prog.pct}% &middot; flown ${e.prog.flown.toLocaleString("en-US")} nm &middot; to go ${e.prog.toGo.toLocaleString("en-US")} nm &middot; route ${e.prog.total.toLocaleString("en-US")} nm` : "-")}</tr>
      <tr>${L("Current ARTCC:")}${V(e.curArtcc ? ctr(e.ctrNow, e.curArtcc) + (e.pos ? "" : ' <span class="fm-dim">(on the ground)</span>') : "-")}</tr>
      <tr>${L("Arrival ARTCC:")}${V(ctr(e.ctrArr, r.arrCenter))}</tr>
    </table></div>
    ${e.pos && !e.curArtcc ? '<div class="fm-dim" style="padding:0 6px">Outside the US ARTCC boundaries.</div>' : ""}
    ${e.artdEst ? `<div class="fm-dim" style="padding:0 6px">~ estimated: ${esc(r.cs)} was first seen airborne, so its departure (ARTD ~${dd(e.artd)}) is worked back from where it was first seen at 90% of its speed; ENTRY, EXIT, EDFT and boundary times follow from it.</div>` : ""}`;
}
/** Boundary times from the EET/ remarks: each FIR (and lat/lon point) with its estimated clock time. */
function boundaryPanel(r, e) {
  if (!e.pts.length) return "";
  const mark = (p) => (p === e.ee.entry ? "US entry" : p === e.ee.usEntry ? "First domestic ARTCC" : p === e.ee.arrEntry ? "Arrival ARTCC" : p === e.ee.exit ? "US exit" : "");
  return `<div class="fm-sub">Boundary Times (EET, from ${e.artd != null ? (e.artdEst ? "estimated " : "") + "actual departure" : "ETD"} ${e.depBase ? dd(e.depBase) + "Z" : "-"}${e.eetScale !== 1 ? `, filed times scaled ${Math.round(e.eetScale * 100)}% to the ETA` : ""})</div>
    <table class="jtable fm-ev"><thead><tr><th>Point</th><th>Centre</th><th>Elapsed</th><th>Estimate</th><th></th></tr></thead><tbody>
    ${e.pts.map((p) => { const k = mark(p); return `<tr class="${k ? "fm-hlrow" : ""}"><td>${esc(p.pt)}</td><td>${p.fir ? esc(p.center) + (p.us ? " (US)" : "") : '<span class="fm-dim">position</span>'}</td><td>+${X.minToHhmm(p.filed ?? p.min)}</td><td>${est(p.t)}</td><td>${k}</td></tr>`; }).join("")}</tbody></table>`;
}
/** Remarks: item 18 indicators decoded, then the raw text. */
function remarksPanel(r, e) {
  const rem = e.rem;
  if (!rem.raw) return "";
  const rows = rem.fields.filter((f) => f.key !== "EET");
  const flags = [rem.voice && `Voice: ${rem.voice}`, rem.tcas && "TCAS", rem.simbrief && "SimBrief flight plan"].filter(Boolean).join(" &middot; ");
  return `<div class="fm-sub">Remarks</div>
    ${rows.length ? `<table class="jtable fm-ev"><thead><tr><th>Item</th><th>Meaning</th><th>Value</th><th>Decoded</th></tr></thead><tbody>${rows.map((f) => `<tr><td>${esc(f.key)}</td><td>${esc(f.label)}</td><td>${esc(f.value)}</td><td>${esc(f.decoded || "")}</td></tr>`).join("")}</tbody></table>` : ""}
    ${flags ? `<div style="padding:2px 6px">${flags}</div>` : ""}
    <div class="fm-route">${esc(r.remarks || "")}</div>`;
}

/* ================================================================ Search By Callsign */

/** Matches across the whole feed: callsign (wildcards) and optional origin. */
export function searchFlights(flights, cs, orig) {
  return flights.filter((f) => matchWild(cs, f.cs) && (!orig || matchWild(orig, f.dep) || matchWild(orig, bare(f.dep))));
}
function openSearch(apt, mode, op = {}) {
  apt = apt ? app.norm(apt) : app.S.active?.apt;
  return UI.dialog({ title: "Search By Callsign", w: 330, icon: "&#9776;", html: `<div class="fm-form"><label>Callsign:</label><input class="jin" id="scCs" value="${esc(op.cs || "")}"><label>Origin Airport:</label><input class="jin" id="scOr"></div><div class="note" id="scMsg" style="min-height:14px;padding-top:4px">Wildcards: ? one character, * any.</div>`,
    buttons: [{ label: "OK", def: true, act: (d) => {
      const cs = d.body.querySelector("#scCs").value.trim().toUpperCase(), orig = d.body.querySelector("#scOr").value.trim().toUpperCase();
      const msg = d.body.querySelector("#scMsg");
      if (!cs) { msg.textContent = "Enter a callsign."; return false; }
      const hits = searchFlights(app.D.flights || [], cs, orig);
      // Cancelled and landed flights of the data set are searched too.
      const extra = apt ? app.rows(apt).filter((r) => (r.status === "CNX" || r.status === "ARR") && matchWild(cs, r.cs) && !hits.some((f) => f.cs === r.cs) && (!orig || matchWild(orig, r.orig) || matchWild(orig, bare(r.orig)))) : [];
      if (!hits.length && !extra.length) { msg.textContent = `No flight matches ${cs}${orig ? " from " + orig : ""}.`; return false; }
      if (hits.length + extra.length === 1) {
        const one = hits[0]?.cs || extra[0].cs;
        msg.textContent = `${one} found.`;
        if (op.onPick) op.onPick(one);
        app.openComponent("flightInfo", apt, mode, { cs: one });
        return false;
      }
      msg.textContent = `${hits.length + extra.length} flights match.`;
      const list = () => [...searchFlights(app.D.flights || [], cs, orig).map((f) => recordFor(f.cs, apt, "LIVE")).filter(Boolean), ...extra];
      app.openComponent("flightList", apt || app.norm(hits[0]?.arr), mode === "GDT" ? "LIVE" : mode, { rows: list, data: "Arrivals, Departures", filterText: "<anonymous>", sortBy: "ACID" });
      return false;
    } }, { label: "Cancel" }] });
}

/* ================================================================ CSS, icons, registration */

const STYLE = `
.fm-hdr { white-space: nowrap; overflow: hidden; }
.fm-dim { color: #555; font-weight: normal; }
.fm-prog { display: inline-block; width: 80px; height: 9px; border: 1px solid #555; background: #fff; vertical-align: -1px; }
.fm-prog > span { display: block; height: 100%; background: #3a6fd8; }
.fm-ev tr.fm-hlrow td { background: #ffffc0; font-weight: bold; }
.fm-tabs { padding-top: 2px; }
.fm-note { background: #ffffe1; border: 1px solid #c8c890; margin: 0 8px 3px; padding: 2px 6px; font-weight: normal; }
.fm-plot { flex: 1; min-height: 120px; position: relative; overflow: hidden; margin: 0 6px; border: 1px solid #a0a0a0; background: var(--panel); }
.fm-plot svg { position: absolute; left: 0; top: 0; }
.fm-scroll { flex: none; height: 17px; overflow-x: scroll; overflow-y: hidden; margin: 1px 6px 2px; }
.fm-scroll > div { height: 1px; }
.fm-leg { flex: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px 10px; padding: 3px 8px 4px; border-top: 1px solid var(--panel-lo); max-height: 42%; overflow: auto; }
.fm-leg label, .tl-leg label { display: flex; align-items: center; gap: 3px; white-space: nowrap; overflow: hidden; min-height: 18px; }
.fm-leg .jbtn, .tl-leg .jbtn { justify-self: start; }
.fm-sw { display: inline-block; width: 12px; height: 12px; border: 1px solid #000; flex: none; }
.fm-lt { overflow: hidden; text-overflow: ellipsis; }
.fm-air { width: 48px; height: 18px; }
.jtb.fm-txt { font: bold 11px Tahoma, Arial; min-width: 26px; }
.jtb.fm-txt.on { background: #fff; box-shadow: inset 1px 1px 2px #666; }
.fm-ic-leg { display: inline-block; width: 14px; height: 14px; vertical-align: -2px; background: linear-gradient(90deg, #fff 0 50%, #0c0 50%) top / 100% 50% no-repeat, linear-gradient(90deg, #000 0 50%, #fff 50%) bottom / 100% 50% no-repeat; border: 1px solid #333; }
.fm-ic-flow { display: inline-block; width: 15px; height: 14px; vertical-align: -2px; background: linear-gradient(0deg, #0a0 0 60%, transparent 60%) 1px 100% / 4px 100% no-repeat, linear-gradient(0deg, #c00 0 85%, transparent 85%) 6px 100% / 4px 100% no-repeat, linear-gradient(0deg, #0a0 0 40%, transparent 40%) 11px 100% / 4px 100% no-repeat; }
.fm-ic-cnx { display: inline-block; width: 14px; height: 14px; vertical-align: -2px; background: #0ff; border: 2px solid #077; }
.fm-ic-cols { display: inline-block; width: 15px; height: 13px; vertical-align: -2px; border: 1px solid #333; background: linear-gradient(90deg, #fff 0 33%, #4a7fe0 33% 66%, #fff 66%); }
.fm-mline { display: inline-block; width: 22px; height: 4px; margin-right: 6px; vertical-align: 2px; border: 1px solid #333; }
.fm-cpop { position: fixed; z-index: 100002; background: var(--panel); border: 1px solid #555; box-shadow: 2px 2px 4px rgba(0,0,0,.4); padding: 1px; }
.fm-cpi { padding: 2px 4px; cursor: default; }
.fm-cpi:hover { background: var(--hover); }
.fm-cpi span { display: block; width: 40px; height: 10px; border: 1px solid #000; }
.fm-fixl { background: #fff; border: 1px solid #7a7a7a; max-height: 260px; overflow: auto; }
.fm-fixr { display: flex; align-items: center; gap: 6px; padding: 1px 3px; }
.fm-fixr.sel { background: var(--sel); }
.fm-swb { width: 60px; height: 14px; border: 1px solid #000; padding: 0; cursor: pointer; }
.fm-form { display: grid; grid-template-columns: auto 1fr; gap: 4px 8px; align-items: center; }
.fm-form label { text-align: right; }
.fm-out { margin: 6px 0 0; padding: 4px; min-height: 22px; background: #fff; border: 1px solid #888; font: bold 12px var(--mono); white-space: pre-wrap; }
.fm-lst { background: #fff; border: 1px solid #7a7a7a; overflow: auto; }
.fm-li { display: flex; gap: 8px; padding: 1px 4px; white-space: nowrap; cursor: default; }
.fm-li b { min-width: 74px; }
.fm-li span { font-weight: normal; }
.fm-li.sel { background: var(--sel); }
.fm-li.dis { color: var(--dis); }
.fm-mr input { width: 34px; height: 18px; text-align: right; }
.fm-mr th { text-align: right; }
/* Time Line */
.tl-main { flex: 1; min-height: 0; display: flex; border-top: 1px solid var(--panel-lo); }
.tl-cols { flex: 1; min-width: 0; overflow: auto; position: relative; background: var(--panel); }
.tl-in { display: flex; width: max-content; }
.tl-col { flex: none; border-right: 1px solid #b4b4b4; }
.tl-ch { position: sticky; top: 0; z-index: 2; background: var(--panel); text-align: center; font: bold 11px Tahoma, Arial; line-height: 13px; padding: 2px 0 3px; border-bottom: 1px solid var(--panel-lo); white-space: nowrap; }
.tl-r { display: flex; align-items: center; white-space: nowrap; overflow: hidden; font-weight: bold; }
.tl-r.now { background: #FFC800; }
.tl-r.rng { box-shadow: inset 0 0 0 1px #000; }
.tl-m { width: 17px; flex: none; padding-left: 2px; cursor: pointer; line-height: 1; }
.tl-m.c0 { background: #ff0; }
.tl-i { flex: none; margin-right: 1px; cursor: default; overflow: visible; }
.tl-i.sel { outline: 2px solid #ff0; outline-offset: 0; }
.tl-i.fnd { outline: 2px solid #fff; outline-offset: 1px; }
.tl-cnx { width: 150px; flex: none; display: flex; flex-direction: column; border-left: 3px double var(--panel-lo); }
.tl-cnx .tl-ch { position: static; }
.tl-cl { flex: 1; min-height: 0; overflow: auto; margin: 2px; border: 1px solid var(--panel-lo); padding: 2px; }
.tl-cr { display: flex; align-items: center; gap: 4px; font: bold 10px Tahoma; }
.tl-leg { width: 170px; flex: none; overflow: auto; border-left: 1px solid var(--panel-lo); padding: 3px 4px; }
/* Flight List */
.fl-info { margin: 0 6px 3px; }
.fl-info div { font-weight: normal; }
.fl-info b { font-weight: bold; }
.fl-ft { max-height: 3.2em; overflow: auto; }
.fl-crumbs { padding: 0 8px 3px; display: flex; flex-direction: column; }
.fl-crumbs span { border: 1px solid #555; background: #fff; padding: 0 4px; align-self: flex-start; }
.fl-grid { border-top: 1px solid var(--panel-lo); background: #fff; }
.fl-grid th.num { min-width: 28px; }
.fl-grid th.sub { font-size: 10px; }
.fl-grid tr.fl-cnx td { color: #007a7a; }
.fl-tree { border-width: 1px 1px 0 0; }
.fl-tot { background: #ffff80; padding: 0 3px; }
/* Flight Info / Detail */
.fm-panel { margin: 6px; border: 1px solid #9a9a9a; box-shadow: inset 1px 1px 0 #fff; padding: 6px 8px; }
.fm-fi { border-collapse: collapse; width: 100%; }
.fm-fi td { padding: 2px 6px 2px 0; white-space: nowrap; }
.fm-fi tr.fm-sep td { border-bottom: 2px groove #fff; padding-bottom: 5px; }
.fm-fi tr.fm-gap td { height: 10px; }
.fm-l { font-weight: bold; white-space: nowrap; }
.fm-v { font-weight: normal; white-space: nowrap; }
.fm-cd { color: #333; font-weight: normal; }
.fm-hl { color: #fff; background: #c00000; font-weight: bold; padding: 0 2px; }
.fm-red { color: #f00; font-weight: bold; }
.fm-fd table { width: 100%; border-collapse: collapse; margin-bottom: 4px; border: 1px solid #a8a8a8; }
.fm-fd td { padding: 2px 6px; }
.fm-fdh { text-align: center; font-weight: bold; background: #c8c8c8; padding: 3px; border: 1px solid #a8a8a8; margin-bottom: 4px; }
.fm-sh td { background: #c8c8c8; font-weight: bold; text-align: center; }
.fm-t9 td:not(:first-child) { text-align: left; }
.fm-hr td { border-top: 2px groove #fff; padding: 0; height: 2px; }
.fm-el { color: #222; }
.fm-flags { border: 1px solid #a8a8a8; padding: 3px 6px; margin-bottom: 3px; word-spacing: 6px; white-space: nowrap; overflow: auto; }
.fm-bl { color: #0000CC; font-weight: bold; word-spacing: normal; margin-left: 8px; }
.fm-box td:first-child { width: 60%; }
.fm-sub { font-weight: bold; background: #c8c8c8; padding: 2px 6px; margin-top: 6px; border: 1px solid #a8a8a8; }
.fm-route { font: 12px var(--mono); background: #fff; border: 1px solid #a8a8a8; border-top: 0; padding: 4px 6px; white-space: pre-wrap; word-break: break-word; }
.fm-ev { width: 100%; }
.fm-ev td { white-space: normal; }
`;
// Time Line icon shapes (12x10 viewBox, pointing left; departures mirrored): auto icon, TSD shapes, slot icons.
const PLANE = "M0.4 5 L4 3.7 L5.2 0.6 L6.6 0.6 L6.3 3.5 L9.6 3.3 L10.8 1.6 L11.8 1.6 L11.2 5 L11.8 8.4 L10.8 8.4 L9.6 6.7 L6.3 6.5 L6.6 9.4 L5.2 9.4 L4 6.3 Z";
const SHAPES = {
  A: PLANE, Ju: "M0.5 5 Q0.5 1.2 4.5 1.2 L11.5 1.2 L11.5 8.8 L4.5 8.8 Q0.5 8.8 0.5 5 Z", He: "M0.3 5 L11.7 0.4 L9.6 5 L11.7 9.6 Z",
  Je: "M0.3 5 L3 4.2 L6.3 0.4 L7.6 0.4 L6.8 4.1 L9.8 4 L11.3 2 L11.8 2 L11.4 5 L11.8 8 L11.3 8 L9.8 6 L6.8 5.9 L7.6 9.6 L6.3 9.6 L3 5.8 Z",
  Pr: "M0.3 5 L4.8 4.3 L4.8 0.3 L6.4 0.3 L6.4 4.3 L10 4.4 L10.4 3 L11.6 3 L11.6 7 L10.4 7 L10 5.6 L6.4 5.7 L6.4 9.7 L4.8 9.7 L4.8 5.7 Z",
};
function symbolsSvg() {
  let s = "";
  for (const [k, d] of Object.entries(SHAPES)) {
    const id = k === "A" ? "tlA" : `tl${k}`;
    s += `<symbol id="${id}" viewBox="0 0 12 10"><path d="${d}"/></symbol><symbol id="${k === "A" ? "tlD" : `tl${k}R`}" viewBox="0 0 12 10"><path d="${d}" transform="translate(12 0) scale(-1 1)"/></symbol>`;
  }
  s += `<symbol id="tlSq" viewBox="0 0 12 10"><rect x="2" y="1" width="8" height="8"/></symbol><symbol id="tlSqO" viewBox="0 0 12 10"><rect x="2" y="1" width="8" height="8"/></symbol>`;
  s += `<symbol id="tlTr" viewBox="0 0 12 10"><path d="M6 0.8 L11 9.2 L1 9.2 Z"/></symbol><symbol id="tlTrO" viewBox="0 0 12 10"><path d="M6 0.8 L11 9.2 L1 9.2 Z"/></symbol>`;
  s += `<symbol id="tlDi" viewBox="0 0 12 10"><path d="M6 0.4 L10.6 5 L6 9.6 L1.4 5 Z"/></symbol>`;
  return `<svg id="fm-symbols" width="0" height="0" style="position:absolute" aria-hidden="true"><defs>${s}</defs></svg>`;
}

export function register(a) {
  app = a;
  UI = a.UI;
  Dm = a.Dm;
  if (typeof document !== "undefined") {
    if (!document.getElementById("fsm-monitor-css")) {
      const st = document.createElement("style");
      st.id = "fsm-monitor-css";
      st.textContent = STYLE;
      document.head.appendChild(st);
    }
    if (!document.getElementById("fm-symbols")) document.body.insertAdjacentHTML("beforeend", symbolsSvg());
    // Colour lines in "Open Flight List For:" submenus.
    new MutationObserver((muts) => { for (const m of muts) for (const n of m.addedNodes) if (n.nodeType === 1 && n.classList.contains("jmenu")) decorateMenus(n); }).observe(document.body, { childList: true });
    // Ctrl+L toggles the legend and Ctrl+W renames the active Bar Graph / Time Line.
    document.addEventListener("keydown", (e) => {
      if (!e.ctrlKey || e.target.closest?.("input,textarea,select")) return;
      const w = UI.windows().find((x) => x.el.classList.contains("active"));
      if (!w || !w.data || !/^(barGraph|timeLine|flightList)$/.test(w.data.kind)) return;
      const k = e.key.toLowerCase();
      if (k === "l" && w.data.kind !== "flightList") {
        e.preventDefault();
        const o = app.comp(w.data.kind + (w.data.mode === "GDT" ? "GDT" : ""));
        o.legend = !o.legend; app.save(); w.render();
      } else if (k === "w") {
        e.preventDefault();
        const mb = [...w.menuEl.children].find((x) => x.textContent === "View");
        if (mb) mb.dispatchEvent(new MouseEvent("mousedown"));
      }
    });
  }
  app.on((what) => { if (what === "feed" || what === "hub" || what === "cc") { try { trackEvents(); } catch (e) { console.error("FSM history:", e); } } });
  app.defineComponent("timeLine", { label: "Time Line", gdtLabel: "GDT Time Line", w: 560, h: 720, open: openTimeLine });
  app.defineComponent("barGraph", { label: "Bar Graph", gdtLabel: "GDT Bar Graph", w: 680, h: 420, open: openBarGraph });
  app.defineComponent("flightList", { label: "Flight List", gdtLabel: "GDT Flight List", w: 720, h: 440, open: openFlightList });
  app.defineComponent("flightInfo", { label: "Flight Info", w: 720, h: 330, open: openFlightInfo });
  app.defineComponent("flightDetail", { label: "Flight Detail", w: 920, h: 640, open: openFlightDetail });
  app.defineComponent("search", { label: "Search By Callsign", open: openSearch });
}
