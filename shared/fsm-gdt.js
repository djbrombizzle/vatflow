/**
 * FSM Ground Delay Tools (GDT mode): GDT Setup (Parameters, Scope, Modeling Options), GDT Map, Data
 * Graph, Demand By Center, Coversheet, Program Manager and ECR (EDCT Change Request). FSM User's Guide
 * v13.0, Chapter 3 (GDT components), Chapters 8-20 (issuing, revising, compression, blanket, ground
 * stop, purge).
 *
 * Issuing sends the program to the VATFLOW hub as a Command Center advisory (cc-add) carrying the GDT
 * parameters (`gdt`); an actual GDP carries its EDCTs, which reach every VATFLOW page; an actual GS
 * goes into the hub's ground stops at its start time. Purge ends the program (cc-end). ECR changes one
 * flight's EDCT in the running GDP (cc-edct). The Command Center tab shows all of it from the hub.
 */
import * as F from "./fsm-core.js";
import * as A from "./fsm-advisory.js";
import { createMap } from "./fsm-map.js";
import { carrierStatistics, carrierStatsText } from "./fsm-reports.js";

let app, UI, Dm, D, esc, $, $$;
const MIN = 60e3, HOUR = 3600e3, Q = 15 * MIN;

/* ---------------------------------------------------------------- program types */

export const TYPES = [
  { id: "GDP-DAS", label: "GDP - DAS" }, { id: "GDP-GAAP", label: "GDP - GAAP" }, { id: "GDP-UDP", label: "GDP - UDP" },
  { id: "COMPRESS-FLIGHTS", label: "Compress Flights" }, { id: "COMPRESS-SLOTS", label: "Compress Slots" },
  { id: "GS", label: "Ground Stop" }, { id: "BLANKET", label: "Blanket" }, { id: "AIRBORNE", label: "Airborne Holding" }, { id: "PURGE", label: "Purge" },
];
const typeLabel = (t) => (TYPES.find((x) => x.id === t) || { label: t }).label;
const isGdp = (t) => /^GDP-/.test(t);
const isComp = (t) => /^COMPRESS-/.test(t);
/** The coversheet heading's program name: "GDP - DAS", "GS", "COMPRESSION", "BLANKET", "PURGE". */
const covType = (t) => (isGdp(t) ? typeLabel(t) : t === "GS" ? "GS" : isComp(t) ? "COMPRESSION" : t === "BLANKET" ? "BLANKET" : t === "PURGE" ? "PURGE" : "AIRBORNE HOLDING");
const sendLabel = (t) => (isGdp(t) ? typeLabel(t) : t === "GS" ? "GS" : isComp(t) ? "Compression" : t === "BLANKET" ? "Blanket" : t === "PURGE" ? "Purge" : "");

/**
 * Enable matrix (spec C 2.9): what each Program Type uses. The Setup greys out the rest.
 */
export function enabled(type, hasProgram = false) {
  const gdp = isGdp(type);
  return {
    purgeFlights: gdp && hasProgram,
    compressLast: gdp || isComp(type),
    dataTime: type !== "AIRBORNE",
    rates: gdp || type === "AIRBORNE",
    popup: type === "GDP-DAS",
    reserve: type === "GDP-UDP",
    delayLimit: gdp,
    schedArr: gdp,
    holdBy: type === "AIRBORNE",
    dasMult: type === "GDP-UDP",
    rslot: type === "GDP-UDP",
    minEdct: gdp,
    adjust: type === "BLANKET",
    purgeNotify: type === "PURGE",
    slotHold: gdp || isComp(type),
    include: !(type === "COMPRESS-FLIGHTS" || type === "AIRBORNE"),
    scope: !(type === "AIRBORNE" || type === "PURGE"),
    modeling: type !== "PURGE",
  };
}

/** Power Run By options (Table 3-8) for a program type and scope. */
export function powerRunOptions(type, by) {
  if (isGdp(type)) return by === "Distance" ? ["GDP Distance", "GDP Data Time", "GDP Data Time & Distance"] : ["GDP Center Group", "GDP Data Time", "GDP Center Group & Data Time", "GDP Distance"];
  if (type === "GS") return ["GS Center Group", "GS Time Period", "GS Center Group & Time Period"];
  if (isComp(type)) return ["Start Time"];
  if (type === "BLANKET") return ["Minutes of Adjustment"];
  return [];
}

/* ---------------------------------------------------------------- session */

const gridStart = (t) => Math.floor(t / HOUR) * HOUR - HOUR;
const GRID_HOURS = 37;

function actualOf(apt, kind) { return app.programs(apt).find((p) => p.kind === kind && !p.proposed) || null; }

/** A new GDT session for an element: default parameters (Section 2.6). */
function newSession(apt) {
  const now = app.adl();
  const center = Dm.artccOf(apt) || "ZZZ";
  const start = Math.ceil((now + MIN) / MIN) * MIN;
  const s = {
    apt, center, dataTime: now, dataTimeSet: null, dirty: true, model: null, stats: null, power: null, tab: "params", rows: [], snapAt: 0, runs: 0,
    params: defaults(apt, start, center, "GDP-DAS"),
  };
  // An actual GDP in effect: start from its parameters (a revision).
  const g = actualOf(apt, "gdp");
  if (g && g.adv.gdt) loadParams(s, g.adv, "actual");
  snapshot(s);
  return s;
}
function defaults(apt, start, center, type) {
  const g0 = gridStart(start);
  const pr = {};
  for (let i = 0; i < GRID_HOURS; i++) pr[g0 + i * HOUR] = Dm.aarFor(apt) || 30;
  return {
    type, start, end: type === "GS" ? F.defaultGsEnd(start) : F.defaultGdpEnd(start, 4),
    purgeBefore: false, purgeAfter: false, compressLast: true, purgeTarget: null,
    pr, popup: {}, popupQ: {}, reserve: {}, cyan: {}, aarMode: "set",
    delayLimit: 180, dasMult: 1.0, earliestRslotMin: 0, minEdctMin: 5, schedArr: false, holdBy: "ETA", adjustDelay: 20, notify: { taxied: 20, gs: 20, gdp: 45 }, afpOverride: false, slotHold: "",
    include: { arrFix: "ALL", type: "ALL", carrier: "ALL" },
    scope: {
      by: "Tier", tier: "Internal", centers: F.tierScope("Internal", center, D.neighbors).centers.filter((c) => F.US_CENTERS.includes(c) || F.CAN_CENTERS.includes(c)),
      exemptAirports: [], airports: [], destExempt: [], exemptActiveOnly: type === "GS", exemptWithinMin: 45, exemptFlights: [],
      distanceNm: 199, centersExempt: [], centersNonExempt: [], nonExemptIfDist: [],
    },
    modeling: { powerRunBy: "", startDist: 200, endDist: 2600, step: 200, cancelTime: start, freezeCancel: false, nStart: 2, nEnd: 2, minAdj: -30, maxAdj: 30, adjStep: 10, earliest: start, latest: start + HOUR, timeStep: 15 },
    causal: null,
  };
}
/** File > Load Actual / Proposed Parameters: a program's GDT parameters into the Setup. */
function loadParams(s, adv, which) {
  const g = adv.gdt || {};
  const P = s.params;
  const type = g.type || (adv.kind === "gs" ? "GS" : "GDP-DAS");
  Object.assign(P, {
    type, start: +(g.start || adv.start || adv.at), end: +(g.end || adv.until),
    delayLimit: g.delayLimit ?? 180, dasMult: g.dasMult ?? 1, earliestRslotMin: g.earliestRslotMin ?? 0, minEdctMin: g.minEdctMin ?? 5, schedArr: !!g.schedArr,
    include: { ...P.include, ...(g.include || {}) },
    scope: { ...P.scope, ...(g.scope || {}), centers: g.scope?.centers || (adv.facilities || []).filter((x) => /^[ZC][A-Z]{2}$/.test(x)) },
    causal: g.causal || P.causal,
  });
  if (Array.isArray(g.rates)) {
    const h0 = Math.floor(P.start / HOUR) * HOUR;
    g.rates.forEach((r, i) => { P.pr[h0 + i * HOUR] = +r; P.cyan["pr" + (h0 + i * HOUR)] = true; });
    (g.popups || []).forEach((r, i) => { if (+r) { P.popup[h0 + i * HOUR] = +r; P.cyan["popup" + (h0 + i * HOUR)] = true; } });
    (g.reserve || []).forEach((r, i) => { if (+r) { P.reserve[h0 + i * HOUR] = +r; P.cyan["reserve" + (h0 + i * HOUR)] = true; } });
  }
  s.loaded = { id: adv.id, which, kind: adv.kind };
  s.dirty = true;
}
/** Reload: the latest ADL into the session (the data the model runs on). */
function snapshot(s) {
  s.rows = app.arrivals(s.apt).filter((r) => r.status !== "ARR" && r.status !== "CNX").map((r) => ({ ...r }));
  s.dataTime = app.adl();
  s.snapAt = Date.now();
}
function session(apt) {
  if (!app.gdt[apt]) app.gdt[apt] = newSession(apt);
  return ensureCenter(app.gdt[apt]);
}
/** The airport database loads after start-up: fill in the element's centre and its tier scope once known. */
function ensureCenter(s) {
  if (s.center !== "ZZZ") return s;
  const c = Dm.artccOf(s.apt);
  if (!c) return s;
  s.center = c;
  const sc = s.params.scope;
  if (sc.tier !== "Manual" && !sc.centers.length) sc.centers = F.tierScope(sc.tier, c, D.neighbors).centers;
  if (!s.rows.length) snapshot(s);
  s.dirty = true;
  return s;
}

/** The fsm-core parameters of a session (rates per program hour, scope, include). */
export function coreParams(s) {
  const P = s.params;
  const hours = F.programHours(P.start, P.end);
  const aar = Dm.aarFor ? Dm.aarFor(s.apt) : 30;
  const sc = P.scope;
  const scope = sc.by === "Distance"
    ? { by: "Distance", distanceNm: +sc.distanceNm || 0, centersExempt: sc.centersExempt, centersNonExempt: sc.centersNonExempt, airports: [...sc.airports, ...sc.nonExemptIfDist], exemptAirports: sc.exemptAirports, exemptFlights: sc.exemptFlights, exemptActiveOnly: sc.exemptActiveOnly, exemptWithinMin: sc.exemptActiveOnly ? 0 : +sc.exemptWithinMin }
    : { by: "Tier", tier: sc.tier, centers: sc.centers, airports: sc.airports, exemptAirports: sc.exemptAirports, exemptFlights: sc.exemptFlights, exemptActiveOnly: sc.exemptActiveOnly, exemptWithinMin: sc.exemptActiveOnly ? 0 : +sc.exemptWithinMin };
  const incType = { "Jet Only": "JET", "Prop Only": "PROP" }[P.include.type] || "ALL";
  return {
    type: P.type === "GS" ? "GS" : isGdp(P.type) ? P.type : P.type,
    start: P.start, end: P.end,
    rates: hours.map((h) => (P.pr[h] != null ? +P.pr[h] : aar)),
    popups: hours.map((h) => (P.type === "GDP-DAS" ? +(P.popup[h] || 0) : 0)),
    reserve: hours.map((h) => (P.type === "GDP-UDP" ? +(P.reserve[h] || 0) : 0)),
    delayLimit: +P.delayLimit, dasMult: P.type === "GDP-UDP" ? +P.dasMult : 1, earliestRslotMin: P.type === "GDP-UDP" ? +P.earliestRslotMin : 0,
    minEdctMin: isGdp(P.type) ? +(P.minEdctMin ?? 5) : 0,
    schedArr: isGdp(P.type) && !!P.schedArr, holdBy: P.holdBy || "ETA",
    scope, include: { arrFix: P.include.arrFix, type: incType, carrier: P.include.carrier },
  };
}
/** Model input flights: uncontrolled times for flights already controlled (their ETA before the EDCT). */
function modelFlights(s, revAt) {
  return s.rows.map((r) => {
    const ctl = r.ctd && !r.active;
    const eta0 = ctl ? (D.etas.get(r.cs) ?? r.eta) : r.eta;
    const h = D.hist.get(r.cs);
    return { ...r, eta: eta0, arrFix: r.afix, taxiing: r.etdPre === "T", popup: !!(revAt && h && h.firstSeen > revAt) };
  });
}

/**
 * Model the session: the program, its statistics and, with a Power Run, the alternatives.
 * Returns an error text, or "".
 */
function model(s, opts = {}) {
  const P = s.params;
  const now = s.dataTimeSet ?? s.dataTime;
  const p = opts.p || coreParams(s);
  const gdp = actualOf(s.apt, "gdp"), gs = actualOf(s.apt, "gs");
  const rev = isGdp(P.type) && gdp && gdp.adv.edcts ? { prev: gdp.adv.edcts, start: P.start, purgeBefore: P.purgeBefore, at: gdp.adv.at } : null;
  const flights = modelFlights(s, rev?.at);
  let m;
  if (isGdp(P.type)) m = F.modelProgram(flights, { ...p, revision: rev }, opts.now ?? now);
  else if (P.type === "GS") m = F.modelProgram(flights, { ...p, type: "GS" }, opts.now ?? now);
  else if (P.type === "AIRBORNE") m = F.modelAirborne(flights, p, now);
  else if (isComp(P.type) || P.type === "BLANKET") {
    if (!gdp) return "There is no actual GDP for " + app.bare(s.apt) + ": nothing to " + (P.type === "BLANKET" ? "adjust." : "compress.");
    const g = gdp.adv.gdt || {};
    const base = { start: Math.max(p.start, +(g.start || gdp.start)), end: Math.min(p.end, +(g.end || gdp.end)), rates: g.rates || [Dm.aarFor(s.apt)], scope: p.scope };
    if (g.rates && g.start) { // rates of the hours from the compression start
      const off = Math.floor(base.start / HOUR) - Math.floor(+g.start / HOUR);
      base.rates = g.rates.slice(Math.max(0, off));
    }
    m = P.type === "BLANKET" ? F.modelBlanket(flights, base, gdp.adv.edcts, opts.adjust ?? +P.adjustDelay, now, p.scope)
      : F.modelCompression(flights, base, gdp.adv.edcts, now, { toLastCta: P.compressLast });
  } else if (P.type === "PURGE") {
    const target = P.purgeTarget || (gdp ? "gdp" : gs ? "gs" : null);
    if (!target) return "There is no actual GDP or GS for " + app.bare(s.apt) + " to purge.";
    const prog = target === "gs" ? gs : gdp;
    if (!prog) return `There is no actual ${target.toUpperCase()} to purge.`;
    m = F.modelPurge(flights, target === "gdp" ? prog.adv.edcts : null, now, P.notify, target === "gs" ? "GS" : "GDP");
    m.purge = { target, prog };
  }
  if (opts.p) return { m, stats: F.programStats(m, p, flights, opts.now ?? now, P.modeling.cancelTime) };
  s.model = m;
  s.modelP = p;
  s.modelNow = now;
  s.stats = F.programStats(m, p, flights, now, P.modeling.freezeCancel ? P.modeling.cancelTime : P.start);
  s.prevStats = previousStats(s, flights);
  s.dirty = false;
  s.modeledAt = Date.now();
  s.power = null;
  const by = P.modeling.powerRunBy;
  if (by && powerRunOptions(P.type, P.scope.by).includes(by)) {
    const list = F.powerRunScenarios(by, p, { ...P.modeling, center: s.center, neighbors: D.neighbors, now });
    const out = [];
    for (const sc of list.slice(0, 40)) {
      const r = model(s, { p: sc.params, now: sc.now ?? now, adjust: sc.params.adjust });
      if (typeof r === "object") out.push({ ...sc, stats: r.stats });
    }
    let sel = 0;
    if (by.includes("Distance")) { let d = Infinity; out.forEach((x, i) => { const dd = Math.abs((x.params.scope.distanceNm || 0) - (+P.scope.distanceNm || 0)); if (dd < d) { d = dd; sel = i; } }); }
    if (by.includes("Center Group")) { const i = out.findIndex((x) => x.params.scope.tier === P.scope.tier); if (i >= 0) sel = i; }
    s.power = { by, list: out, sel };
  }
  return "";
}
/** "Before" delays (View Program Results): the delays the flights have now (their current EDCTs). */
function previousStats(s, flights) {
  const rows = s.rows.filter((r) => r.ctd && !r.active);
  const d = rows.map((r) => Math.max(0, r.edctDelay || r.progDelay || 0));
  const total = d.reduce((a, b) => a + b, 0);
  return { n: rows.length, total, max: d.length ? Math.max(...d) : 0, min: d.length ? Math.min(...d) : 0, avg: d.length ? Math.round(total / d.length) : 0 };
}

/** Changes to the setup: mark it unmodeled (red border) and redraw the GDT windows. */
function touch(s, redraw = true) {
  s.dirty = true;
  if (redraw) renderGdt(s.apt);
}
function renderGdt(apt) {
  for (const w of UI.windows()) if (w.data.apt === apt && w.data.mode === "GDT") w.render();
}

/* ---------------------------------------------------------------- GDT Setup */

const fmtT = (ms) => F.ddhhmm(ms);
const parseT = (s, txt, after) => F.parseDdhhmm(txt, s.params.start || Date.now(), after);
const list = (v) => String(v || "").toUpperCase().split(/[\s,;:]+/).filter(Boolean);

function openSetup(apt, mode, opts = {}) {
  const s = session(apt);
  if (opts.type) { s.params.type = opts.type; s.dirty = true; }
  const id = `gdtSetup|${apt}`;
  const desk = $("#fsmDesk");
  const w = UI.openWindow({
    id, icon: "&#9881;", w: opts.w || 640, h: opts.h || 700, x: opts.x ?? 0, y: opts.y ?? 128, static: true, minW: 520,
    data: { kind: "gdtSetup", apt, mode: "GDT" },
    menus: (win) => setupMenus(s, win),
    onClose: () => { for (const x of UI.windows()) if (x !== w && x.data.apt === apt && x.data.mode === "GDT") x.close(); app.removeDataSet(apt, "GDT"); },
    render: (win) => renderSetup(win, s),
  });
  // Data updates: Reload becomes available; the title keeps the session's data time.
  if (!w.data.sub) {
    w.data.sub = app.on((what) => { if (what === "feed" && UI.getWindow(id)) updateReload(w, s); });
    const close0 = w.o.onClose;
    w.o.onClose = (x) => { w.data.sub(); close0(x); };
  }
  return w;
}

function setupMenus(s, w) {
  const apt = s.apt;
  const progs = app.programs(apt);
  const load = (proposed) => ["Airspace Flow Program", "Ground Delay Program", "Ground Stop", "Blanket", "Compression"].map((n) => {
    const kind = n === "Ground Stop" ? "gs" : n === "Ground Delay Program" || n === "Blanket" || n === "Compression" ? "gdp" : null;
    const p = kind && progs.find((x) => x.kind === kind && x.proposed === proposed && (n !== "Compression" || x.adv.gdt?.op === "COMPRESSION") && (n !== "Blanket" || x.adv.gdt?.op === "BLANKET"));
    return { label: n, off: !p, act: () => { loadParams(s, p.adv, proposed ? "proposed" : "actual"); renderGdt(apt); } };
  });
  return [
    { label: "File", items: () => [
      { label: "Load Proposed Parameters", sub: load(true) },
      { label: "Load Actual Parameters", sub: load(false) },
      { label: "Open Coversheet", act: () => openCoversheetFile(apt) },
      { label: "Open IPM Mode Instance", off: true },
      { label: "Open Parameters File", act: () => openParamsFile(s) },
      { label: "Save As", act: () => saveParamsFile(s) },
      "-",
      { label: "Close", act: () => w.close() },
    ] },
    { label: "View", items: () => [
      { label: "Rename Window", act: async () => { const n = await UI.inputBox("Please enter a name for the window:", w.data.name || "GDT Setup", "Rename Window"); if (n) { w.data.name = n; w.render(); } } },
      { label: "GDT Data Graph", off: !s.model, act: () => openDataGraph(apt) },
      { label: "GDT Map", act: () => openGdtMap(apt) },
      { label: "GDT Bar Graph", act: () => app.openComponent("barGraph", apt, "GDT") },
      { label: "GDT Time Line", act: () => app.openComponent("timeLine", apt, "GDT") },
      { label: "GDT Flight List", act: () => app.openComponent("flightList", apt, "GDT") },
      { label: "Show Demand", off: !s.model, act: () => openDemand(apt) },
    ] },
    { label: "Help", items: [{ label: "GDT Setup", act: () => gdtHelp() }] },
  ];
}

function updateReload(w, s) {
  const b = $('[data-g="reload"]', w.body);
  if (b) b.disabled = !(app.adl() > s.dataTime);
}

function renderSetup(w, s) {
  const apt = s.apt, P = s.params;
  const gdp = actualOf(apt, "gdp"), gs = actualOf(apt, "gs");
  const en = enabled(P.type, !!gdp);
  w.setTitle(w.data.name ? `${w.data.name}` : app.title("GDT Setup", apt, "GDT").replace(/ GDT$/, " GDT"));
  const scroll = $(".gdtTabBody", w.body)?.scrollTop || 0;
  const subs = app.S.subsOff[apt] ? "SUBS: ALL OFF" : "SUBS: ALL ON";
  const canRun = !!s.model && !s.dirty;
  w.setToolbar(`<button class="jtb" data-g="save" title="Save the parameters to a file">${UI.ICON.save}</button>
    <button class="jbtn" data-g="map">GDT Map</button>
    <button class="jbtn" data-g="reload"${app.adl() > s.dataTime ? "" : " disabled"} title="Load the latest ADL and model">Reload</button>
    <button class="jbtn" data-g="model">Model</button>
    <button class="jbtn" data-g="prop"${canRun && P.type !== "PURGE" && !isComp(P.type) && P.type !== "BLANKET" ? "" : " disabled"}>Run Proposed</button>
    <button class="jbtn" data-g="act"${canRun ? "" : " disabled"}>Run Actual</button>
    <button class="jbtn" data-g="sub">${app.S.subsOff[apt] ? "SUB ON" : "SUB OFF"}</button>
    <span style="flex:1"></span>
    <button class="jbtn" data-g="reset">Reset Parameters</button>`);
  const tab = s.tab;
  let body = "";
  if (tab === "params") body = paramsTab(s, en, gdp, gs);
  else if (tab === "scope") body = en.scope ? scopeTab(s) : `<div class="note" style="padding:20px">The Scope tab is not used for ${esc(typeLabel(P.type))}.</div>`;
  else body = en.modeling ? modelingTab(s) : `<div class="note" style="padding:20px">The Modeling Options tab is not used for Purge.</div>`;
  w.body.innerHTML = `<div class="fill">
    <div class="jrow" style="padding:3px 8px">Program Type <select id="gType">${TYPES.map((t) => `<option value="${t.id}"${t.id === P.type ? " selected" : ""}>${esc(t.label)}</option>`).join("")}</select>
      <span style="flex:1;text-align:center">${esc(subs)}</span>
      <span class="note">${s.model && !s.dirty ? `Modeled ${F.hhmm(s.modeledAt)}Z` : "Not modeled"}${s.loaded ? ` &middot; loaded ${esc(s.loaded.which)} parameters` : gdp && isGdp(P.type) ? " &middot; revision of the actual GDP" : ""}</span></div>
    <div class="gdtFrame${s.dirty ? " dirty" : ""}">
      ${UI.tabsHtml([{ id: "params", label: "Parameters" }, { id: "scope", label: "Scope", off: !en.scope }, { id: "model", label: "Modeling Options", off: !en.modeling }], tab)}
      <div class="gdtTabBody">${body}</div>
    </div></div>`;
  $(".gdtTabBody", w.body).scrollTop = scroll;
  wireSetup(w, s, en);
}

/* -------- Parameters tab */

function paramsTab(s, en, gdp, gs) {
  const P = s.params;
  const g0 = gridStart(s.dataTime);
  const hours = Array.from({ length: GRID_HOURS }, (_, i) => g0 + i * HOUR);
  const span = GRID_HOURS * 60;
  const pos = (t) => Math.max(0, Math.min(span, Math.round((t - g0) / MIN)));
  const cum = gdp?.adv.gdt?.cumStart ?? gdp?.start;
  const pbEn = en.purgeFlights && cum != null && P.start > cum;
  const paEn = en.purgeFlights && gdp && P.end < gdp.end;
  const dt = s.dataTimeSet ?? s.dataTime;
  const cell = (row, h, on) => {
    if (!on) return `<td class="gdtNa">-</td>`;
    const v = row === "pr" ? P.pr[h] ?? "" : row === "popup" ? P.popup[h] ?? 0 : P.reserve[h] ?? 0;
    const cls = P.popupQ[h] && row === "popup" ? "q15" : P.cyan[row + h] ? "cy" : "";
    return `<td class="${cls}"><input class="gcell" data-row="${row}" data-h="${h}" value="${esc(v)}"></td>`;
  };
  const afixes = [...new Set(s.rows.map((r) => r.afix).filter(Boolean))].sort();
  const hourOpts = (sel) => `<option value=""></option>${hours.map((h) => `<option value="${h}"${+sel === h ? " selected" : ""}>${F.hhmm(h).slice(0, 2)}</option>`).join("")}`;
  const fill = s.fill || { what: "pr", with: P.pr[Math.floor(P.start / HOUR) * HOUR] ?? Dm.aarFor(s.apt), from: "", thru: "" };
  s.fill = fill;
  const dis = (on) => (on ? "" : " disabled");
  const lab = (on) => (on ? "" : ' class="dis"');
  const purge = P.type === "PURGE" ? `<div class="jrow">Purge Program <select id="gPurge">${[gdp ? `<option value="gdp"${(P.purgeTarget || "gdp") === "gdp" ? " selected" : ""}>GDP ACTUAL (${F.ddSlashHhmm(gdp.start)} - ${F.ddSlashHhmm(gdp.end)})</option>` : "", gs ? `<option value="gs"${P.purgeTarget === "gs" || !gdp ? " selected" : ""}>GS ACTUAL (${F.ddSlashHhmm(gs.start)} - ${F.ddSlashHhmm(gs.end)})</option>` : ""].join("") || "<option>(no actual program)</option>"}</select></div>` : "";
  return `
  <fieldset class="jgrp"><legend>Program Time Options</legend>
    ${purge}
    <div class="jrow"><span style="width:34px">Start</span><input class="jin" id="gStart" style="width:64px" value="${fmtT(P.start)}"><input type="range" class="gslide" id="gStartS" min="0" max="${span}" step="1" value="${pos(P.start)}"></div>
    <div class="jrow"><span style="width:34px">End</span><input class="jin" id="gEnd" style="width:64px" value="${fmtT(P.end)}"><input type="range" class="gslide" id="gEndS" min="0" max="${span}" step="1" value="${pos(P.end)}"></div>
    <div class="gruler" style="margin-left:110px">${hours.filter((_, i) => i % 2 === 0).map((h) => `<span>${new Date(h).getUTCHours()}</span>`).join("")}</div>
    <div class="jrow"><span${lab(en.purgeFlights)}>Purge Flights</span>
      <label${lab(pbEn)}><input type="checkbox" id="gPB"${P.purgeBefore ? " checked" : ""}${dis(pbEn)}> Before Revision Start</label>
      <label${lab(paEn)}><input type="checkbox" id="gPA"${P.purgeAfter ? " checked" : ""}${dis(paEn)}> After Revision End</label></div>
    <div class="jrow"><label${lab(en.compressLast)}><input type="checkbox" id="gCL"${P.compressLast ? " checked" : ""}${dis(en.compressLast)}> Compress to Last CTA</label>
      <span style="flex:1"></span><span${lab(en.dataTime)}>Data Time</span> <input class="jin${s.dataTimeSet != null && s.dataTimeSet !== s.dataTime ? " chg" : ""}" id="gDT" style="width:64px" value="${fmtT(dt)}"${dis(en.dataTime)}></div>
  </fieldset>
  <fieldset class="jgrp${en.rates ? "" : " dis"}"><legend>Program Rate (Applicable Only to Included Flights)</legend>
    <div class="jrow" style="justify-content:center"><button class="jbtn sm" data-g="loadTimes"${dis(en.rates)}>Load Times</button><button class="jbtn sm" data-g="loadAar"${dis(en.rates)}>Load ADL AAR</button><button class="jbtn sm" data-g="hist"${dis(en.reserve)}>Historical Pop-Ups...</button></div>
    <div class="jrow">Fill <select id="gFillW"${dis(en.rates)}><option value="pr"${fill.what === "pr" ? " selected" : ""}>Program Rate</option><option value="popup"${fill.what === "popup" ? " selected" : ""}${dis(en.popup)}>Pop-Up Factor</option><option value="reserve"${fill.what === "reserve" ? " selected" : ""}${dis(en.reserve)}>Reserve</option></select>
      With <input class="jin" type="number" min="0" id="gFillV" style="width:52px" value="${esc(fill.with)}"${dis(en.rates)}>
      From Hour <select id="gFillF"${dis(en.rates)}>${hourOpts(fill.from)}</select> Through Hour <select id="gFillT"${dis(en.rates)}>${hourOpts(fill.thru)}</select>
      <button class="jbtn sm" data-g="fill"${dis(en.rates)}>Fill</button></div>
    <div class="gridWrap"><table class="gtab"><tbody>
      <tr><th>Hour</th>${hours.map((h) => `<th class="${h >= Math.floor(P.start / HOUR) * HOUR && h < P.end ? "in" : ""}">${F.hhmm(h).slice(0, 2)}</th>`).join("")}</tr>
      <tr><th>PR</th>${hours.map((h) => cell("pr", h, en.rates)).join("")}</tr>
      <tr><th>Pop-Up</th>${hours.map((h) => cell("popup", h, en.popup)).join("")}</tr>
      <tr><th>Reserve</th>${hours.map((h) => cell("reserve", h, en.reserve)).join("")}</tr>
    </tbody></table></div>
    <div class="jrow">AAR <label><input type="radio" name="gAar" value="set"${P.aarMode === "set" ? " checked" : ""}${dis(en.rates)}> Set AAR to Program Rate</label>
      <label><input type="radio" name="gAar" value="retain"${P.aarMode === "retain" ? " checked" : ""}${dis(en.rates)}> Retain Current ADL AAR</label>
      <span style="flex:1"></span><button class="jbtn sm" data-g="edit15"${dis(en.popup && s.popSel != null)}>Edit 15 ...</button></div>
  </fieldset>
  <fieldset class="jgrp"><legend>General Options</legend>
    <div class="gopts">
      <label${lab(en.delayLimit)}>Delay Limit (Minutes)</label><span><input class="jin" type="number" id="gDL" style="width:60px" value="${P.delayLimit}"${dis(en.delayLimit)}> <button class="jbtn sm" data-def="delayLimit"${dis(en.delayLimit)}>Default</button></span>
      <label${lab(en.dasMult)}>Target Delay (Multiplier) DAS Delay x</label><span><input class="jin" type="number" step="0.1" min="1" max="9.9" id="gTM" style="width:60px" value="${Number(P.dasMult).toFixed(1)}"${dis(en.dasMult)}> <button class="jbtn sm" data-def="dasMult"${dis(en.dasMult)}>Default</button></span>
      <label${lab(en.rslot)}>Earliest R-Slot (Minutes) Program Start +</label><span><input class="jin" type="number" step="5" min="0" id="gRS" style="width:60px" value="${P.earliestRslotMin}"${dis(en.rslot)}> = <input class="jin ro" readonly style="width:64px" value="${fmtT(P.start + P.earliestRslotMin * MIN)}"> <button class="jbtn sm" data-def="earliestRslotMin"${dis(en.rslot)}>Default</button></span>
      <label${lab(en.schedArr)} title="FSM RBS++ Schedule-Arrival exemption: a flight scheduled (first seen) to arrive before the program start but now arriving inside it is exempt, so it isn't delayed twice. Off by default on VATSIM: a pilot who simply connects late would skip the program.">Exempt Late Scheduled Arrivals</label><span><label><input type="checkbox" id="gSA"${P.schedArr ? " checked" : ""}${dis(en.schedArr)}> Schedule-Arrival exemption</label></span>
      <label${lab(en.holdBy)} title="The time Airborne Holding sequences the arrivals by.">Airborne Holding By</label><span><select id="gHB"${dis(en.holdBy)}>${[["ETA", "ETA"], ["BETA", "BETA (base ETA)"], ["WHEEL", "Wheel Arrival (IGTA - taxi)"]].map(([v, l]) => `<option value="${v}"${(P.holdBy || "ETA") === v ? " selected" : ""}>${l}</option>`).join("")}</select></span>
      <label${lab(en.minEdct)} title="VATSIM: a flight whose delay would be under this many minutes keeps its slot but gets no EDCT (exempt). 0 issues every delay.">No EDCT Under (Minutes)</label><span><input class="jin" type="number" step="1" min="0" max="60" id="gME" style="width:60px" value="${P.minEdctMin ?? 5}"${dis(en.minEdct)}> <button class="jbtn sm" data-def="minEdctMin"${dis(en.minEdct)}>Default</button></span>
      <label${lab(en.adjust)}>Adjust Delay (Minutes)</label><span><input class="jin" type="number" id="gAD" style="width:60px" value="${P.adjustDelay}"${dis(en.adjust)}> <button class="jbtn sm" data-def="adjustDelay"${dis(en.adjust)}>Default</button> <button class="jbtn sm" data-g="release"${dis(en.adjust)}>Release</button></span>
      <label${lab(en.purgeNotify)}>Purge Notification (Minutes) Taxied</label><span><input class="jin" type="number" step="5" min="0" id="gPN1" style="width:46px" value="${P.notify.taxied}"${dis(en.purgeNotify)}> GS <input class="jin" type="number" step="5" min="0" id="gPN2" style="width:46px" value="${P.notify.gs}"${dis(en.purgeNotify)}> GDP/AFP <input class="jin" type="number" step="5" min="0" id="gPN3" style="width:46px" value="${P.notify.gdp}"${dis(en.purgeNotify)}> <button class="jbtn sm" data-def="notify"${dis(en.purgeNotify)}>Default</button></span>
      <label class="dis">AFP Override</label><span><label class="dis"><input type="checkbox" disabled> Enabled</label></span>
      <label${lab(en.slotHold)}>Slot Hold Override</label><span><input class="jin" id="gSH" style="width:220px" value="${esc(P.slotHold)}"${dis(en.slotHold)}> <button class="jbtn sm" data-g="shSel"${dis(en.slotHold)}>Select ...</button> <button class="jbtn sm" data-g="shClr"${dis(en.slotHold)}>Clear</button></span>
      <label class="dis">Exempt AFPs</label><span><input class="jin" disabled style="width:220px"> <button class="jbtn sm" disabled>Select ...</button> <button class="jbtn sm" disabled>Clear</button></span>
      <label class="dis">Exempt CTOPs</label><span><input class="jin" disabled style="width:220px"> <button class="jbtn sm" disabled>Select ...</button> <button class="jbtn sm" disabled>Clear</button></span>
    </div>
  </fieldset>
  <fieldset class="jgrp"><legend>Include Only Options</legend>
    <div class="jrow"><span${lab(en.include)}>Arrival Fix</span> <select id="gIF"${dis(en.include)}><option>ALL</option>${afixes.map((f) => `<option${P.include.arrFix === f ? " selected" : ""}>${esc(f)}</option>`).join("")}</select>
      <span${lab(en.include)}>Aircraft Type</span> <select id="gIT"${dis(en.include)}>${["ALL", "Jet Only", "Prop Only"].map((x) => `<option${P.include.type === x ? " selected" : ""}>${x}</option>`).join("")}</select>
      <span${lab(en.include)}>Carrier (Major)</span> <input class="jin" id="gIC" style="width:60px" value="${esc(P.include.carrier)}"${dis(en.include)}>
      <button class="jbtn sm" data-g="incDef"${dis(en.include)}>Default</button></div>
  </fieldset>`;
}

/* -------- Scope tab */

function scopeCounts(s) {
  const c = {};
  for (const r of s.model?.flights || []) {
    if (r.reason === "NOT INCLUDED") continue;
    const k = r.depCenter || "ZZZ";
    c[k] = c[k] || [0, 0];
    if (r.exempt) c[k][1]++; else c[k][0]++;
  }
  return c;
}
function scopeTab(s) {
  const P = s.params, sc = P.scope;
  const cnt = scopeCounts(s);
  const has = !!s.model && !s.dirty;
  const box = (c, dis) => `<label class="${dis ? "dis" : ""}"><input type="checkbox" data-ctr="${c}"${sc.centers.includes(c) ? " checked" : ""}${dis ? " disabled" : ""}> ${c} (${has ? (cnt[c]?.[0] ?? 0) : "-"}/${has ? (cnt[c]?.[1] ?? 0) : "-"})</label>`;
  const flights = `<fieldset class="jgrp"><legend>Flights</legend>
    <div class="jrow"><label><input type="radio" name="gEx" value="active"${sc.exemptActiveOnly ? " checked" : ""}> Exempt Active Flights Only (By Status)</label></div>
    <div class="jrow"><label><input type="radio" name="gEx" value="within"${!sc.exemptActiveOnly ? " checked" : ""}> Exempt All Flights Departing Within</label> <input class="jin" type="number" step="5" min="0" id="gEW" style="width:52px" value="${sc.exemptWithinMin}"${sc.exemptActiveOnly ? " disabled" : ""}> Minutes</div>
    <div class="jrow">Exempt Individual Flights <input class="jin" id="gEF" style="flex:1" value="${esc(sc.exemptFlights.join(" "))}"></div></fieldset>`;
  const head = `<div class="jrow">Select By <select id="gBy"><option${sc.by === "Tier" ? " selected" : ""}>Tier</option><option${sc.by === "Distance" ? " selected" : ""}>Distance</option></select><span style="flex:1"></span><button class="jbtn sm" data-g="demand"${has ? "" : " disabled"}>Show Demand ...</button></div>`;
  if (sc.by === "Distance") {
    return `${head}
    <fieldset class="jgrp"><legend>Distance (nautical miles)</legend><div class="jrow"><input class="jin" id="gDist" style="width:60px" value="${sc.distanceNm}"><input type="range" class="gslide" id="gDistS" min="0" max="2600" step="1" value="${sc.distanceNm}"></div>
      <div class="gruler" style="margin-left:72px">${[0, 200, 400, 600, 800, 1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400, 2600].map((d) => `<span>${d}</span>`).join("")}</div></fieldset>
    <fieldset class="jgrp"><legend>Centers - Origin</legend>
      <div class="jrow"><span style="width:110px">Exempt</span><input class="jin" id="gCE" style="flex:1" value="${esc(sc.centersExempt.join(" "))}"></div>
      <div class="jrow"><span style="width:110px">Non-Exempt</span><input class="jin" id="gCN" style="flex:1" value="${esc(sc.centersNonExempt.join(" "))}"></div></fieldset>
    <fieldset class="jgrp"><legend>Airports - Origin</legend>
      <div class="jrow"><span style="width:110px">Exempt</span><input class="jin" id="gAE" style="flex:1" value="${esc(sc.exemptAirports.join(" "))}"></div>
      <div class="jrow"><span style="width:110px">Non-Exempt</span><input class="jin" id="gAN" style="flex:1" value="${esc(sc.airports.join(" "))}"></div>
      <div class="jrow"><span style="width:110px">Non-Exempt if Distance</span><select disabled><option>Manual</option></select><input class="jin" id="gAD2" style="flex:1" value="${esc(sc.nonExemptIfDist.join(" "))}"></div></fieldset>
    ${flights}
    <div class="jrow" style="justify-content:center"><button class="jbtn" data-g="map">GDT Map</button></div>`;
  }
  return `${head}
    <div class="jrow">Scope <select id="gTier"><option value="Manual"${sc.tier === "Manual" ? " selected" : ""}>Manual</option>${F.tierNames().map((t) => `<option${sc.tier === t ? " selected" : ""}>${t}</option>`).join("")}</select>
      <span style="flex:1;text-align:center">Total Centers Selected: ${sc.centers.length}</span><button class="jbtn sm" data-g="clrCtr">Clear</button></div>
    <fieldset class="jgrp"><legend>Centers - Origin (Non-Exempt / Exempt)</legend>
      <div class="ctrGrid">${F.US_CENTERS.map((c) => box(c, false)).join("")}</div><div class="gsep"></div>
      <div class="ctrGrid">${F.CAN_CENTERS.map((c) => box(c, false)).join("")}</div><div class="gsep"></div>
      <div class="ctrGrid">${F.OTHER_CENTERS.map((c) => box(c, true)).join("")}</div></fieldset>
    <fieldset class="jgrp"><legend>Airports - Origin</legend>
      <div class="jrow"><span style="width:80px">Exempt</span><input class="jin" id="gAE" style="flex:1" value="${esc(sc.exemptAirports.join(" "))}" title="Departure airports exempt from the program (at most 24)"></div>
      <div class="jrow"><span style="width:80px">Non-Exempt</span><select disabled><option>Manual</option></select><input class="jin" id="gAN" style="flex:1" value="${esc(sc.airports.join(" "))}" title="Airports outside the centre scope to include (at most 16)"></div></fieldset>
    <fieldset class="jgrp dis"><legend>Airports - Destination</legend><div class="jrow"><span style="width:80px" class="dis">Exempt</span><input class="jin" disabled style="flex:1"></div></fieldset>
    ${flights}
    <div class="jrow" style="justify-content:center"><button class="jbtn" data-g="map">GDT Map</button></div>`;
}

/* -------- Modeling Options tab */

function modelingTab(s) {
  const P = s.params, M = P.modeling;
  const opts = powerRunOptions(P.type, P.scope.by);
  const by = opts.includes(M.powerRunBy) ? M.powerRunBy : "";
  const dist = /Distance/.test(by);
  const num = (id, label, v, on = true, step = 1) => `<div class="jrow"><span style="width:200px;text-align:right">${label}</span> <input class="jin" type="number" step="${step}" data-m="${id}" style="width:70px" value="${v}"${on ? "" : " disabled"}></div>`;
  let fields = "";
  if (isGdp(P.type)) fields = num("startDist", "Start Distance", M.startDist, dist) + num("endDist", "End Distance", M.endDist, dist) + num("step", "Step Size", M.step, dist);
  else if (P.type === "GS") fields = num("nStart", "Number of Start Times", M.nStart, /Time/.test(by)) + num("nEnd", "Number of End Times", M.nEnd, /Time/.test(by));
  else if (isComp(P.type)) fields = `<div class="jrow"><span style="width:200px;text-align:right">Earliest Start Time</span> <input class="jin" data-mt="earliest" style="width:70px" value="${fmtT(M.earliest)}"></div><div class="jrow"><span style="width:200px;text-align:right">Latest Start Time</span> <input class="jin" data-mt="latest" style="width:70px" value="${fmtT(M.latest)}"></div>` + num("timeStep", "Step Size (Minutes)", M.timeStep);
  else if (P.type === "BLANKET") fields = num("minAdj", "Minimum Adjustment", M.minAdj) + num("maxAdj", "Maximum Adjustment", M.maxAdj) + num("adjStep", "Step Size", M.adjStep);
  const cancelOn = isGdp(P.type);
  return `<fieldset class="jgrp"><legend>Power Run Options</legend>
    <div class="jrow" style="justify-content:center">Power Run By <select id="gPR" style="min-width:220px"><option value="">(None)</option>${opts.map((o) => `<option${o === by ? " selected" : ""}>${o}</option>`).join("")}</select></div>
    ${fields}
    <div class="jrow"><span style="width:200px;text-align:right" class="${cancelOn ? "" : "dis"}">Program Cancellation Time</span> <input class="jin" id="gCT" style="width:70px" value="${fmtT(M.freezeCancel ? M.cancelTime : P.start)}"${cancelOn && M.freezeCancel ? "" : " disabled"}>
      <label class="${cancelOn ? "" : "dis"}"><input type="checkbox" id="gFC"${M.freezeCancel ? " checked" : ""}${cancelOn ? "" : " disabled"}> Freeze Cancellation Time</label></div>
    <div class="note" style="padding:4px 8px">Model runs each alternative; the Data Graph shows their statistics. Click an alternative in the Data Graph to use its parameters.</div>
  </fieldset>
  <fieldset class="jgrp dis"><legend>Impact Modeling Options</legend>
    <div style="display:flex;gap:6px;align-items:flex-end">
      <fieldset class="jgrp" style="flex:1"><legend>Available</legend><div class="tree" style="height:110px">${app.S.shortcuts.filter((x) => x.mode === "LIVE").map((x) => `<div class="tn">${esc(app.bare(x.apt))} ${F.ddSlashHhmm(app.adl())}</div>`).join("") || '<div class="tn note">Currently Open Data Sets</div>'}</div></fieldset>
      <div style="display:flex;flex-direction:column;gap:4px;padding-bottom:8px"><button class="jbtn sm" disabled>&gt;</button><button class="jbtn sm" disabled>&lt;</button></div>
      <fieldset class="jgrp" style="flex:1"><legend>Selected</legend><div class="tree" style="height:110px"></div></fieldset>
    </div>
    <div class="note" style="padding:2px 6px">Impact elements are not modeled in the VATSIM FSM: open the other airport's Bar Graph after sending to see the effect.</div>
  </fieldset>`;
}

/* -------- wiring */

function wireSetup(w, s, en) {
  const P = s.params, apt = s.apt, b = w.body;
  const on = (sel, ev, fn) => { const el = $(sel, b) || $(sel, w.toolbar); if (el) el.addEventListener(ev, fn); };
  const tb = (g, fn) => { const el = $(`[data-g="${g}"]`, w.toolbar) || $(`[data-g="${g}"]`, b); if (el) el.onclick = fn; };
  for (const t of $$(".jtab", b)) t.onclick = () => { if (t.classList.contains("off")) return; s.tab = t.dataset.tab; w.render(); };
  on("#gType", "change", (e) => setType(s, e.target.value));
  // Toolbar
  tb("save", () => saveParamsFile(s));
  tb("map", () => openGdtMap(apt));
  tb("reload", () => { snapshot(s); s.dataTimeSet = null; doModel(s); });
  tb("model", () => doModel(s));
  tb("prop", () => (P.type === "AIRBORNE" ? openAirborneReports(s) : runCoversheet(s, true)));
  tb("act", () => (P.type === "AIRBORNE" ? openAirborneReports(s) : runCoversheet(s, false)));
  tb("sub", () => { if (app.S.subsOff[apt]) delete app.S.subsOff[apt]; else app.S.subsOff[apt] = true; app.save(); app.emit("model"); w.render(); });
  tb("reset", async () => {
    if ((await UI.askBox("Reset all GDT parameters to their defaults and load the latest ADL?", ["OK", "Cancel"], "FSM Warning")) !== "OK") return;
    const type = P.type;
    s.params = defaults(apt, Math.ceil((app.adl() + MIN) / MIN) * MIN, s.center, type);
    s.loaded = null; s.model = null; s.power = null; s.dataTimeSet = null;
    snapshot(s);
    touch(s);
  });
  // Program time
  const setStart = (t) => { if (t == null) return; P.start = t; if (P.end <= t) P.end = P.type === "GS" ? F.defaultGsEnd(t) : F.defaultGdpEnd(t, 4); if (!P.modeling.freezeCancel) P.modeling.cancelTime = t; touch(s); };
  const setEnd = (t) => { if (t == null || t <= P.start) { UI.infoBox("The end must be after the start.", "FSM Error", "error"); w.render(); return; } P.end = t; touch(s); };
  on("#gStart", "change", (e) => setStart(parseT(s, e.target.value)));
  on("#gEnd", "change", (e) => setEnd(parseT(s, e.target.value, P.start)));
  const g0 = gridStart(s.dataTime);
  const startS = $("#gStartS", b), endS = $("#gEndS", b);
  if (startS) {
    startS.oninput = () => { $("#gStart", b).value = fmtT(g0 + +startS.value * MIN); };
    startS.onchange = () => setStart(g0 + +startS.value * MIN);
    endS.oninput = () => { $("#gEnd", b).value = fmtT(snapEnd(P.type, g0 + +endS.value * MIN)); };
    endS.onchange = () => setEnd(snapEnd(P.type, g0 + +endS.value * MIN));
  }
  on("#gPurge", "change", (e) => { P.purgeTarget = e.target.value; touch(s); });
  on("#gPB", "change", (e) => { P.purgeBefore = e.target.checked; touch(s); });
  on("#gPA", "change", (e) => { P.purgeAfter = e.target.checked; touch(s); });
  on("#gCL", "change", (e) => { P.compressLast = e.target.checked; touch(s); });
  on("#gDT", "change", (e) => {
    const t = parseT(s, e.target.value);
    if (t == null) { w.render(); return; }
    s.dataTimeSet = t === s.dataTime ? null : t;
    if (s.dataTimeSet != null) UI.infoBox("Data Time changed from default", "FSM Warning", "warn");
    touch(s);
  });
  // Rates
  for (const c of $$(".gcell", b)) {
    c.onfocus = () => { if (c.dataset.row === "popup") { s.popSel = +c.dataset.h; const e15 = $('[data-g="edit15"]', b); if (e15) e15.disabled = !en.popup; } };
    c.onchange = () => {
      const h = +c.dataset.h, row = c.dataset.row, v = Math.max(0, Math.round(+c.value || 0));
      P[row][h] = v;
      P.cyan[row + h] = true;
      if (row === "popup") delete P.popupQ[h];
      touch(s);
    };
  }
  on("#gFillW", "change", (e) => { s.fill.what = e.target.value; });
  on("#gFillV", "change", (e) => { s.fill.with = e.target.value; });
  on("#gFillF", "change", (e) => { s.fill.from = e.target.value; });
  on("#gFillT", "change", (e) => { s.fill.thru = e.target.value; });
  tb("loadTimes", () => { s.fill.from = String(Math.floor(P.start / HOUR) * HOUR); s.fill.thru = String(Math.floor((P.end - 1) / HOUR) * HOUR); w.render(); });
  tb("loadAar", () => { for (const h of Object.keys(P.pr)) { P.pr[h] = app.aar(apt, +h) || Dm.aarFor(apt); delete P.cyan["pr" + h]; } touch(s); });
  tb("fill", () => {
    const f = s.fill, from = +f.from, thru = +f.thru;
    if (!from || !thru || thru < from) { UI.infoBox("Choose From Hour and Through Hour.", "FSM Error", "error"); return; }
    for (let h = from; h <= thru; h += HOUR) { P[f.what][h] = Math.max(0, +f.with || 0); P.cyan[f.what + h] = true; if (f.what === "popup") delete P.popupQ[h]; }
    touch(s);
  });
  tb("hist", () => historicalPopups(s));
  tb("edit15", () => edit15(s));
  for (const r of $$('[name="gAar"]', b)) r.onchange = () => { P.aarMode = r.value; touch(s); };
  // General options
  const numSet = (sel, key, min, max) => on(sel, "change", (e) => { let v = +e.target.value; if (!isFinite(v)) v = 0; if (min != null) v = Math.max(min, v); if (max != null) v = Math.min(max, v); P[key] = v; touch(s); });
  numSet("#gDL", "delayLimit", 0, 1440);
  numSet("#gTM", "dasMult", 1, 9.9);
  numSet("#gME", "minEdctMin", 0, 60);
  on("#gSA", "change", (e) => { P.schedArr = e.target.checked; touch(s); });
  on("#gHB", "change", (e) => { P.holdBy = e.target.value; touch(s); });
  on("#gRS", "change", (e) => { const v = Math.max(0, +e.target.value || 0); if (P.start + v * MIN >= P.end) { UI.infoBox("The Earliest R-Slot must be before the program end.", "FSM Error", "error"); w.render(); return; } P.earliestRslotMin = v; touch(s); });
  on("#gAD", "change", (e) => { P.adjustDelay = Math.max(-999, Math.min(999, Math.round(+e.target.value || 0))); touch(s); });
  tb("release", () => { P.adjustDelay = -999; touch(s); });
  on("#gPN1", "change", (e) => { P.notify.taxied = Math.max(0, +e.target.value || 0); touch(s); });
  on("#gPN2", "change", (e) => { P.notify.gs = Math.max(0, +e.target.value || 0); touch(s); });
  on("#gPN3", "change", (e) => { P.notify.gdp = Math.max(0, +e.target.value || 0); touch(s); });
  for (const d of $$("[data-def]", b)) d.onclick = () => {
    const k = d.dataset.def;
    P[k] = { delayLimit: 180, dasMult: 1.0, earliestRslotMin: 0, minEdctMin: 5, adjustDelay: 20, notify: { taxied: 20, gs: 20, gdp: 45 } }[k];
    touch(s);
  };
  on("#gSH", "change", (e) => { P.slotHold = list(e.target.value).join(" "); touch(s); });
  tb("shSel", () => slotHoldSelect(s));
  tb("shClr", () => { P.slotHold = ""; touch(s); });
  on("#gIF", "change", (e) => { P.include.arrFix = e.target.value; touch(s); });
  on("#gIT", "change", (e) => { P.include.type = e.target.value; touch(s); });
  on("#gIC", "change", (e) => { const v = list(e.target.value)[0] || "ALL"; P.include.carrier = v; touch(s); });
  tb("incDef", () => { P.include = { arrFix: "ALL", type: "ALL", carrier: "ALL" }; touch(s); });
  // Scope
  const sc = P.scope;
  on("#gBy", "change", (e) => { sc.by = e.target.value; P.modeling.powerRunBy = ""; touch(s); });
  on("#gTier", "change", (e) => {
    sc.tier = e.target.value;
    if (sc.tier !== "Manual") {
      const t = F.tierScope(sc.tier, s.center, D.neighbors);
      sc.centers = t.centers;
      sc.airports = [...new Set([...sc.airports.filter((a) => !Object.values(F.CAN_AIRPORT_GROUPS).flat().includes(a)), ...t.airports])];
    }
    touch(s);
  });
  for (const c of $$("[data-ctr]", b)) c.onchange = () => {
    const id = c.dataset.ctr;
    sc.centers = c.checked ? [...new Set([...sc.centers, id])] : sc.centers.filter((x) => x !== id);
    sc.tier = "Manual";
    touch(s);
  };
  tb("clrCtr", () => { sc.centers = []; sc.tier = "Manual"; touch(s); });
  const listSet = (sel, key, max) => on(sel, "change", (e) => {
    let v = list(e.target.value).map((x) => (key.includes("irport") || key === "nonExemptIfDist" ? app.norm(x) : x));
    if (max && v.length > max) { UI.infoBox(`At most ${max} entries.`, "FSM Error", "error"); v = v.slice(0, max); }
    sc[key] = v;
    touch(s);
  });
  listSet("#gAE", "exemptAirports", 24);
  listSet("#gAN", "airports", 16);
  listSet("#gAD2", "nonExemptIfDist", 16);
  listSet("#gCE", "centersExempt", 36);
  listSet("#gCN", "centersNonExempt", 16);
  listSet("#gEF", "exemptFlights", 60);
  for (const r of $$('[name="gEx"]', b)) r.onchange = () => { sc.exemptActiveOnly = r.value === "active"; touch(s); };
  on("#gEW", "change", (e) => { sc.exemptWithinMin = Math.max(0, Math.round((+e.target.value || 0) / 5) * 5); touch(s); });
  const ds = $("#gDistS", b);
  if (ds) {
    ds.oninput = () => { $("#gDist", b).value = ds.value; sc.distanceNm = +ds.value; s.dirty = true; renderMapOnly(apt); };
    ds.onchange = () => { sc.distanceNm = +ds.value; touch(s); };
  }
  on("#gDist", "change", (e) => { sc.distanceNm = Math.max(0, Math.min(2600, Math.round(+e.target.value || 0))); touch(s); });
  tb("demand", () => openDemand(apt));
  // Modeling options
  const M = P.modeling;
  on("#gPR", "change", (e) => { M.powerRunBy = e.target.value; touch(s); });
  for (const i of $$("[data-m]", b)) i.onchange = () => { M[i.dataset.m] = +i.value; touch(s); };
  for (const i of $$("[data-mt]", b)) i.onchange = () => { const t = parseT(s, i.value); if (t != null) M[i.dataset.mt] = t; touch(s); };
  on("#gFC", "change", (e) => { M.freezeCancel = e.target.checked; if (M.freezeCancel) M.cancelTime = P.start; touch(s); });
  on("#gCT", "change", (e) => { const t = parseT(s, e.target.value); if (t != null) M.cancelTime = t; touch(s); });
}
/** End times snap to the end of a 15-minute bin (:14, :29, :44, :59), or for a GS to :00/:15/:30/:45. */
export function snapEnd(type, t) {
  if (type === "GS") return Math.round(t / Q) * Q;
  return Math.round((t + MIN) / Q) * Q - MIN;
}
function setType(s, type) {
  const P = s.params;
  const was = P.type;
  P.type = type;
  if (type === "GS" && was !== "GS") { P.end = F.defaultGsEnd(P.start); P.scope.exemptActiveOnly = true; }
  if (was === "GS" && type !== "GS") { P.end = F.defaultGdpEnd(P.start, 4); P.scope.exemptActiveOnly = !!actualOf(s.apt, "gs"); }
  if (isComp(type) || type === "BLANKET") {
    const g = actualOf(s.apt, "gdp");
    if (g) { P.start = Math.max(Math.ceil((app.adl() + MIN) / MIN) * MIN, g.start); P.end = g.end; if (g.adv.gdt?.scope) P.scope = { ...P.scope, ...g.adv.gdt.scope }; P.causal = g.adv.gdt?.causal || P.causal; }
    if (isComp(type)) P.modeling.earliest = P.start, P.modeling.latest = P.start + HOUR;
  }
  if (type === "PURGE") { const g = actualOf(s.apt, "gdp") || actualOf(s.apt, "gs"); if (g) { P.start = Math.ceil((app.adl() + MIN) / MIN) * MIN; P.end = g.end; } }
  P.modeling.powerRunBy = "";
  if (s.tab !== "params" && !enabled(type)[s.tab === "scope" ? "scope" : "modeling"]) s.tab = "params";
  touch(s);
}

function doModel(s) {
  const err = model(s);
  if (err) { UI.infoBox(err, "FSM Error", "error"); return; }
  if (s.power && s.power.list.length) openDataGraph(s.apt);
  app.emit("model", { apt: s.apt });
  renderGdt(s.apt);
}

/* -------- small dialogs */

function edit15(s) {
  const P = s.params, h = s.popSel;
  if (h == null) return;
  const q = P.popupQ[h] || splitQuarters(+(P.popup[h] || 0));
  const labels = ["00-14", "15-29", "30-44", "45-59"];
  UI.dialog({ title: "15 Minute Pop-Up Factor", w: 280, html: `<div class="jmsg"><span class="jmsgIcon">&#8505;</span><div>${labels.map((l, i) => `<div class="jrow"><span style="width:50px">${l}</span><input class="jin" data-q="${i}" style="width:50px" value="${q[i]}"></div>`).join("")}</div></div>`,
    buttons: [{ label: "OK", def: true, act: (d) => {
      const v = $$("[data-q]", d.body).map((i) => Math.max(0, Math.round(+i.value || 0)));
      P.popupQ[h] = v;
      P.popup[h] = v.reduce((a, b) => a + b, 0);
      touch(s);
    } }, { label: "Cancel" }] });
}
const splitQuarters = (n) => [0, 1, 2, 3].map((i) => Math.floor(n / 4) + (i < n % 4 ? 1 : 0));

function historicalPopups(s) {
  const P = s.params;
  const c = app.Dm && window.__fsmPopups ? window.__fsmPopups(s.apt) : popupEstimate(s.apt);
  const g0 = gridStart(s.dataTime);
  const hours = Array.from({ length: 24 }, (_, i) => g0 + (i + 1) * HOUR);
  const hr = (h) => new Date(h).getUTCHours();
  let level = "medium";
  const loadWith = hours.map((h) => P.reserve[h] ?? c.medium[hr(h)]);
  const html = () => `<fieldset class="jgrp"><legend>${esc(app.bare(s.apt))} Historical Pop-up Demand</legend><div style="overflow:auto"><table class="gtab"><tbody>
    <tr><th>Hour</th>${hours.map((h) => `<th>${String(hr(h)).padStart(2, "0")}</th>`).join("")}</tr>
    <tr><th>HIGH (75%)</th>${hours.map((h) => `<td>${c.high[hr(h)]}</td>`).join("")}</tr>
    <tr><th>MEDIUM (50%)</th>${hours.map((h) => `<td>${c.medium[hr(h)]}</td>`).join("")}</tr>
    <tr><th>LOW (25%)</th>${hours.map((h) => `<td>${c.low[hr(h)]}</td>`).join("")}</tr>
    <tr><th>Load With</th>${hours.map((h, i) => `<td class="cy"><input class="gcell" data-lw="${i}" value="${loadWith[i]}"></td>`).join("")}</tr></tbody></table></div></fieldset>
    <div class="jrow" style="justify-content:center">${["high", "medium", "low"].map((l) => `<label><input type="radio" name="hpl" value="${l}"${l === level ? " checked" : ""}> ${l[0].toUpperCase() + l.slice(1)}</label>`).join(" ")} <button class="jbtn sm" id="hpFill">Fill With</button></div>
    <div class="note" style="padding:2px 6px">Estimated from the flights this FSM saw appear less than two hours before arrival.</div>`;
  UI.dialog({ title: "Load Historical Pop-Up", w: 760, html: html(),
    onOpen: (d) => {
      const wire = () => {
        for (const r of $$('[name="hpl"]', d.body)) r.onchange = () => { level = r.value; };
        $("#hpFill", d.body).onclick = () => { hours.forEach((h, i) => { loadWith[i] = c[level][hr(h)]; }); d.body.innerHTML = html(); wire(); };
        for (const i of $$("[data-lw]", d.body)) i.onchange = () => { loadWith[+i.dataset.lw] = Math.max(0, +i.value || 0); };
      };
      wire();
    },
    buttons: [{ label: "OK", def: true, act: () => { hours.forEach((h, i) => { P.reserve[h] = loadWith[i]; P.cyan["reserve" + h] = true; }); touch(s); } }, { label: "Cancel" }, { label: "Help", act: () => { UI.infoBox("Choose a confidence level and Fill With: the Load With row (cyan, editable) goes into the Reserve row of the Program Rate table when you click OK."); return false; } }] });
}
function popupEstimate(apt) {
  const by = Array(24).fill(0);
  for (const [, h] of D.hist) if (h.arr === apt && h.igta && h.firstSeen && h.igta - h.firstSeen < 2 * HOUR) by[new Date(h.igta).getUTCHours()]++;
  return { high: by.map((n) => Math.ceil(n * 1.5)), medium: by.map((n) => n), low: by.map((n) => Math.floor(n / 2)) };
}
function slotHoldSelect(s) {
  const counts = {};
  for (const r of app.rows(s.apt)) if (r.status === "CNX" && r.ctd) counts[r.carrier] = (counts[r.carrier] || 0) + 1;
  const cars = Object.keys(counts).sort();
  const cur = new Set(list(s.params.slotHold));
  UI.dialog({ title: "Select Slot Holding", w: 340, html: `<div style="text-align:center;margin:4px 0 8px"><b>Select Carrier To Override:</b></div>
    <div class="jrow"><label><input type="checkbox" id="shAll"> All</label><button class="jbtn sm" id="shClr">Clear</button></div>
    <fieldset class="jgrp"><legend>Carrier(CNX/Held)</legend>${cars.length ? cars.map((c) => `<label style="display:inline-block;width:46%"><input type="checkbox" data-c="${c}"${cur.has(c) ? " checked" : ""}> ${c} (${counts[c]}/0)</label>`).join("") : '<span class="note">No carrier holds slots at this element.</span>'}</fieldset>`,
    onOpen: (d) => { $("#shAll", d.body).onchange = (e) => $$("[data-c]", d.body).forEach((c) => (c.checked = e.target.checked)); $("#shClr", d.body).onclick = () => $$("[data-c]", d.body).forEach((c) => (c.checked = false)); },
    buttons: [{ label: "OK", def: true, act: (d) => { s.params.slotHold = $$("[data-c]", d.body).filter((c) => c.checked).map((c) => c.dataset.c).join(" "); touch(s); } }, { label: "Cancel" }] });
}
function saveParamsFile(s) {
  const name = `param.${app.bare(s.apt).toLowerCase()}.${F.ddhhmm(Date.now())}.json`;
  UI.download(name, JSON.stringify({ apt: s.apt, params: s.params }, null, 1), "application/json");
}
function openParamsFile(s) {
  const inp = document.createElement("input");
  inp.type = "file";
  inp.accept = ".json";
  inp.onchange = async () => {
    try {
      const o = JSON.parse(await inp.files[0].text());
      if (!o.params) throw new Error("not a parameters file");
      s.params = { ...defaults(s.apt, o.params.start, s.center, o.params.type), ...o.params };
      touch(s);
    } catch (e) { UI.infoBox("That file is not an FSM parameters file.", "FSM Error", "error"); }
  };
  inp.click();
}
function gdtHelp() {
  UI.dialog({ title: "GDT Setup Help", w: 640, html: `<div style="font:12px Tahoma,Arial;line-height:1.45;max-height:60vh;overflow:auto">
    <p><b>Program Type</b>: GDP - DAS (ration by schedule; pop-up factor leaves room for unknown flights), GDP - GAAP (unknown demand gets unassigned slots or a fixed delay up to the Delay Limit), GDP - UDP (reserved slots for pop-ups, Target Delay multiplier, Delay Limit), Compress Flights / Slots (move controlled flights up into open slots of the actual GDP), Ground Stop, Blanket (add or release minutes of delay), Airborne Holding (the holding without a program), Purge (cancel the actual GDP or GS).</p>
    <p><b>Parameters</b>: Start and End (ddhhmm), Program Rate per hour (cyan = filled, green = set by quarter hour), General Options (No EDCT Under: a VATSIM option, default 5 minutes; a flight that would only move a slot or two keeps its slot but gets no EDCT) and Include Only. <b>Scope</b>: centres by tier or by distance, exempt and non-exempt origin airports, flight exemptions. <b>Modeling Options</b>: Power Run alternatives for the Data Graph.</p>
    <p>Any change turns the border <span style="color:#f00">red</span>: click <b>Model</b>. Then <b>Run Proposed</b> or <b>Run Actual</b> opens the Coversheet, where you review the parameters, fill in the Advisory/Causal Factors and Send.</p>
    <p><b>Reload</b> takes the latest VATSIM data (enabled when newer data has arrived). <b>SUB OFF</b> marks substitutions off for the element.</p></div>`, buttons: [{ label: "Close", def: true }] });
}

/* ---------------------------------------------------------------- GDT Map */

function renderMapOnly(apt) { const w = UI.getWindow(`gdtMap|${apt}`); if (w) w.render(); }
function openGdtMap(apt, geo = {}) {
  const s = session(apt);
  const st = { map: null };
  const w = UI.openWindow({
    id: `gdtMap|${apt}`, icon: "&#127758;", w: geo.w || 620, h: geo.h || 380, x: geo.x, y: geo.y, data: { kind: "gdtMap", apt, mode: "GDT" },
    menus: () => [
      { label: "File", items: [{ label: "Save as", act: () => UI.infoBox("Use your browser's screenshot tool to save the map as an image.") }, { label: "Print", act: () => window.print() }, { label: "Close", act: () => w.close() }] },
      { label: "View", items: [{ label: "Rename Window", act: async () => { const n = await UI.inputBox("Please enter a name for the window:", w.data.name || "Map", "Rename Window"); if (n) { w.data.name = n; w.render(); } } },
        { label: "Projection", sub: ["Alaskan", "Atlantic", "Canada", "CONUS", "London"].map((p) => ({ label: p, act: () => st.map.projection(p) })) }] },
      { label: "Map", items: [{ label: "Auto-Show", off: true }, { label: "Zoom In", act: () => st.map.zoom(1) }, { label: "Zoom Out", act: () => st.map.zoom(-1) }, { label: "Default Zoom", act: () => st.map.defaultZoom() }] },
      { label: "Help", items: [{ label: "Map", act: () => UI.infoBox("GDT Map: included centres are maroon. Click an airport to toggle it exempt / non-exempt; click a centre once to include it, twice to exempt it, three times to go back to the default. Keys: M move, Z zoom in, U zoom out, X undo.", "GDT Map") }] },
    ],
    onClose: () => st.map && st.map.destroy(),
    render: (win) => {
      if (!st.map) {
        st.map = createMap(win.body, {
          onPick: (a) => { if (a && a !== apt) toggleAirport(s, a); },
          onCenter: (c) => cycleCenter(s, c),
          onMenu: (a, ev) => UI.showMenu(ev.clientX, ev.clientY, [{ label: "Default Zoom", act: () => st.map.defaultZoom() }, { label: "Undo Zoom", off: !st.map.canUndo(), act: () => st.map.undo() }]),
        });
        const ll = Dm.aptLL(apt);
        if (ll) setTimeout(() => st.map.map.setView(ll, 5), 0);
      }
      win.setTitle(win.data.name || app.title("Map", apt, "GDT"));
      const p = coreParams(s);
      const sc = p.scope;
      const ll = Dm.aptLL(apt);
      const centers = sc.by === "Distance" ? [...new Set([...(sc.centersNonExempt || [])])] : sc.centers || [];
      // Departure airports of the element's flights: red included, green exempt.
      const deps = new Map();
      const mrow = s.model && !s.dirty ? new Map(s.model.flights.map((r) => [r.cs, r])) : null;
      for (const r of s.rows) {
        if (!r.dep || r.dep === apt) continue;
        const rr = mrow?.get(r.cs);
        const reason = rr ? rr.reason : F.exemptReason({ ...r, arrFix: r.afix, etd: null, active: false }, p, s.dataTime);
        const inc = !reason || reason === "ACTIVE" || /^DEP WITHIN/.test(reason);
        const cur = deps.get(r.dep);
        deps.set(r.dep, cur === "inc" ? "inc" : inc ? "inc" : "ex");
      }
      const apts = [{ apt, ll, status: "none", label: app.bare(apt) }];
      for (const [a, st2] of deps) {
        const l = Dm.aptLL(a);
        if (l) apts.push({ apt: a, ll: l, status: st2 === "inc" ? "actual" : "none", label: app.bare(a) });
      }
      st.map.setAirports(apts);
      st.map.select(apt);
      st.map.setScope({ apt, ll, centers: sc.by === "Distance" ? centers : centers, airports: (sc.airports || []).map((a) => ({ apt: a, ll: Dm.aptLL(a) })).filter((a) => a.ll), distanceNm: sc.by === "Distance" ? sc.distanceNm : null });
      st.map.resize();
    },
  });
  return w;
}
function toggleAirport(s, a) {
  const sc = s.params.scope;
  if (sc.exemptAirports.includes(a)) { sc.exemptAirports = sc.exemptAirports.filter((x) => x !== a); sc.airports = [...new Set([...sc.airports, a])].slice(0, 16); }
  else if (sc.airports.includes(a)) { sc.airports = sc.airports.filter((x) => x !== a); sc.exemptAirports = [...sc.exemptAirports, a].slice(0, 24); }
  else {
    // Included by the centre or distance scope: make it exempt; otherwise include it.
    const p = coreParams(s);
    const f = s.rows.find((r) => r.dep === a);
    const inScope = f && F.exemptReason({ ...f, arrFix: f.afix, etd: null, active: false }, p, s.dataTime) !== "OUT OF SCOPE";
    if (inScope) sc.exemptAirports = [...sc.exemptAirports, a].slice(0, 24); else sc.airports = [...sc.airports, a].slice(0, 16);
  }
  touch(s);
}
function cycleCenter(s, c) {
  const sc = s.params.scope;
  if (sc.by === "Distance") {
    if (sc.centersExempt.includes(c)) sc.centersExempt = sc.centersExempt.filter((x) => x !== c);
    else if (sc.centersNonExempt.includes(c)) { sc.centersNonExempt = sc.centersNonExempt.filter((x) => x !== c); sc.centersExempt = [...sc.centersExempt, c]; }
    else sc.centersNonExempt = [...sc.centersNonExempt, c];
  } else {
    s._clk = s._clk || {};
    const n = (s._clk[c] = ((s._clk[c] || 0) + 1) % 3);
    if (n === 1) sc.centers = [...new Set([...sc.centers, c])];
    else if (n === 2) sc.centers = sc.centers.filter((x) => x !== c);
    else { const t = sc.tier !== "Manual" ? F.tierScope(sc.tier, s.center, D.neighbors).centers : sc.centers; if (t.includes(c) && !sc.centers.includes(c)) sc.centers = [...sc.centers, c]; }
    sc.tier = "Manual";
  }
  touch(s);
}

/* ---------------------------------------------------------------- Data Graph */

const STAT_DEF = [
  ["total", "Total # Flts", "#FF00FF", false], ["affected", "Affected Flts", "#FFC800", false], ["totalDelay", "Total Delay", "#A0522D", false],
  ["maxDelay", "Max Delay", "#FFFFFF", true], ["avgDelay", "Avg Delay", "#000000", true], ["maxHold", "Max Air Hold", "#C8A0FF", true],
  ["avgHold", "Avg Air Hold", "#FFA500", true], ["stack", "Stack", "#008000", false], ["unrec", "Unrec Delay", "#80FF80", false],
  ["pctUnrec", "% Unrec", "#FFFF00", false], ["delayVar", "Delay Var", "#FF0000", true], ["ema", "EMA", "#00FFFF", false],
  ["emf", "EMF", "#0000FF", false], ["avgDiff", "Avg Dly Diff", "#00C000", false],
];
function openDataGraph(apt, geo = {}) {
  const s = session(apt);
  const opt = app.comp("dataGraph");
  if (!opt.show) opt.show = Object.fromEntries(STAT_DEF.map(([k, , , d]) => [k, d]));
  const map = UI.getWindow(`gdtMap|${apt}`);
  const g = map ? { x: map.el.offsetLeft, y: map.el.offsetTop, w: map.el.offsetWidth, h: map.el.offsetHeight } : geo;
  const w = UI.openWindow({
    id: `dataGraph|${apt}`, icon: "&#128200;", w: g.w || 700, h: g.h || 380, x: g.x, y: g.y, data: { kind: "dataGraph", apt, mode: "GDT" },
    menus: () => [
      { label: "File", items: [{ label: "Save As", act: () => { const svg = $("svg", w.body); if (svg) UI.download(`datagraph.${app.bare(apt).toLowerCase()}.svg`, svg.outerHTML, "image/svg+xml"); } }, { label: "Print", act: () => UI.printHtml(w.title, w.body.innerHTML) }, { label: "Close", act: () => w.close() }] },
      { label: "View", items: () => [{ label: "Show Legend", chk: opt.legend !== false, act: () => { opt.legend = opt.legend === false; app.save(); w.render(); } }] },
      { label: "Help", items: [{ label: "Data Graph", act: () => UI.infoBox("The Data Graph shows the statistics of each Power Run alternative. Check statistics in the legend (All / Default); the radio button shows one statistic alone. Click an alternative (or drag the black line) to use its parameters in all GDT components.", "Data Graph") }] },
    ],
    render: (win) => renderDataGraph(win, s, opt),
  });
  w.focus();
  return w;
}
function renderDataGraph(w, s, opt) {
  w.setTitle(app.title("Data Graph", s.apt, "GDT"));
  const pw = s.power;
  const list = pw && pw.list.length ? pw.list : s.stats ? [{ label: "*Model*", stats: s.stats }] : [];
  if (!list.length) { w.body.innerHTML = `<div class="note" style="padding:20px">Model the program to see its statistics.</div>`; return; }
  const sel = pw ? Math.min(pw.sel, list.length - 1) : 0;
  const cur = list[sel].stats;
  const only = opt.only || null;
  const shown = STAT_DEF.filter(([k]) => (only ? k === only : opt.show[k]));
  const W = Math.max(300, w.body.clientWidth - (opt.legend === false ? 10 : 250)), H = Math.max(180, w.body.clientHeight - 40);
  const pad = { l: 44, r: 44, t: 10, b: 56 };
  const vals = shown.flatMap(([k]) => list.map((x) => +x.stats[k] || 0));
  const maxV = Math.max(10, ...vals);
  const step = niceStep(maxV / 7);
  const top = Math.ceil(maxV / step) * step;
  const X = (i) => pad.l + (list.length === 1 ? (W - pad.l - pad.r) / 2 : (i * (W - pad.l - pad.r)) / (list.length - 1));
  const Y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
  let svg = `<svg width="${W}" height="${H}" style="background:#d4d0c8"><rect x="${pad.l}" y="${pad.t}" width="${W - pad.l - pad.r}" height="${H - pad.t - pad.b}" fill="#c0c0c0" stroke="#000"/>`;
  for (let v = 0; v <= top; v += step) svg += `<line x1="${pad.l}" x2="${W - pad.r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#000" stroke-width=".4"/><text x="${pad.l - 4}" y="${Y(v) + 4}" text-anchor="end" font-size="10" font-weight="bold">${v}</text><text x="${W - pad.r + 4}" y="${Y(v) + 4}" font-size="10" font-weight="bold">${v}</text>`;
  list.forEach((x, i) => {
    svg += `<line x1="${X(i)}" x2="${X(i)}" y1="${pad.t}" y2="${H - pad.b}" stroke="#000" stroke-width=".3"/>`;
    svg += `<text transform="translate(${X(i) + 4},${H - pad.b + 6}) rotate(90)" font-size="10" font-weight="bold">${esc(x.label)}</text>`;
  });
  for (const [k, , color] of shown) {
    const pts = list.map((x, i) => `${X(i)},${Y(+x.stats[k] || 0)}`).join(" ");
    svg += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2"><title>${k}</title></polyline>`;
    list.forEach((x, i) => { svg += `<circle cx="${X(i)}" cy="${Y(+x.stats[k] || 0)}" r="2.5" fill="${color}"><title>${esc(x.label)} ${k}: ${x.stats[k]}</title></circle>`; });
  }
  svg += `<line id="dgSel" x1="${X(sel)}" x2="${X(sel)}" y1="${pad.t}" y2="${H - pad.b}" stroke="#000" stroke-width="3"/>`;
  if (only) svg += `<rect x="2" y="${Y(+cur[only] || 0) - 8}" width="${pad.l - 6}" height="15" fill="#ff4040" stroke="#000"/><text x="${pad.l / 2 - 1}" y="${Y(+cur[only] || 0) + 4}" text-anchor="middle" font-size="10" font-weight="bold">${cur[only]}</text>`;
  svg += `<rect id="dgHit" x="${pad.l - 10}" y="${pad.t}" width="${W - pad.l - pad.r + 20}" height="${H - pad.t - pad.b}" fill="transparent" style="cursor:col-resize"/></svg>`;
  const fmt = (k, v) => (k === "totalDelay" ? Number(v).toLocaleString("en-US") : v);
  const legend = opt.legend === false ? "" : `<div class="dgLeg">
    <div class="jrow"><label><input type="checkbox" id="dgAll"${STAT_DEF.every(([k]) => opt.show[k]) ? " checked" : ""}> All</label><label><input type="checkbox" id="dgDef"${STAT_DEF.every(([k, , , d]) => !!opt.show[k] === d) ? " checked" : ""}> Default</label></div>
    ${STAT_DEF.map(([k, label, color]) => { const off = k === "avgDiff" && !isComp(s.params.type); return `<div class="dgRow${off ? " dis" : ""}"><input type="radio" name="dgOnly" data-only="${k}"${only === k ? " checked" : ""}${off ? " disabled" : ""}><input type="checkbox" data-st="${k}"${opt.show[k] ? " checked" : ""}${off ? " disabled" : ""}><span class="chip" style="background:${color}"></span><span class="dgL">${label}</span><span class="dgV">${fmt(k, cur[k])}</span></div>`; }).join("")}
    ${only ? '<div class="jrow"><button class="jbtn sm" id="dgAllLines">Show all lines</button></div>' : ""}</div>`;
  w.body.innerHTML = `<div style="text-align:center;font:bold 15px Tahoma,Arial;padding:3px">Power Run By - ${esc(pw ? pw.by.replace(/^GDP /, "GDP By ").replace(/^GS /, "GS By ") : "Model")}</div>
    <div style="display:flex;gap:6px;padding:0 4px">${legend}<div>${svg}</div></div>`;
  for (const c of $$("[data-st]", w.body)) c.onchange = () => { opt.show[c.dataset.st] = c.checked; opt.only = null; app.save(); w.render(); };
  for (const r of $$("[data-only]", w.body)) r.onchange = () => { opt.only = r.dataset.only; app.save(); w.render(); };
  const all = $("#dgAll", w.body); if (all) all.onchange = () => { for (const [k] of STAT_DEF) opt.show[k] = all.checked; opt.only = null; app.save(); w.render(); };
  const def = $("#dgDef", w.body); if (def) def.onchange = () => { for (const [k, , , d] of STAT_DEF) opt.show[k] = d; opt.only = null; app.save(); w.render(); };
  const sa = $("#dgAllLines", w.body); if (sa) sa.onclick = () => { opt.only = null; app.save(); w.render(); };
  const hit = $("#dgHit", w.body);
  if (hit && pw && list.length > 1) {
    const pick = (ev) => {
      const r = hit.getBoundingClientRect();
      const x = ev.clientX - r.left + (pad.l - 10);
      let best = 0, d = Infinity;
      list.forEach((_, i) => { const dd = Math.abs(X(i) - x); if (dd < d) { d = dd; best = i; } });
      return best;
    };
    hit.onmousemove = (ev) => { const i = pick(ev); app.tip(`${list[i].label}\n${STAT_DEF.filter(([k]) => opt.show[k]).map(([k, l]) => `${l}: ${list[i].stats[k]}`).join("\n")}`, ev); };
    hit.onmouseleave = () => app.tip(null);
    hit.onclick = (ev) => { app.tip(null); selectScenario(s, pick(ev)); };
  }
}
const niceStep = (x) => { const p = Math.pow(10, Math.floor(Math.log10(Math.max(1e-9, x)))); for (const m of [1, 2, 5, 10]) if (m * p >= x) return m * p; return 10 * p; };
/** Use a Power Run alternative's parameters (scope, distance, times, adjustment) and model it. */
function selectScenario(s, i) {
  const pw = s.power;
  const sc = pw.list[i];
  const P = s.params;
  const q = sc.params;
  if (q.scope) {
    P.scope.by = q.scope.by;
    if (q.scope.by === "Distance") P.scope.distanceNm = q.scope.distanceNm;
    else { P.scope.tier = q.scope.tier || P.scope.tier; P.scope.centers = q.scope.centers || P.scope.centers; }
  }
  if (q.start) P.start = q.start;
  if (q.end) P.end = q.end;
  if (q.adjust != null) P.adjustDelay = q.adjust;
  if (sc.now) s.dataTimeSet = sc.now === s.dataTime ? null : sc.now;
  const keep = s.power;
  model(s);
  s.power = { ...keep, sel: i };
  app.emit("model", { apt: s.apt });
  renderGdt(s.apt);
}

/* ---------------------------------------------------------------- Demand By Center */

export function demandByCenterRows(rows) {
  const m = new Map();
  for (const r of rows) {
    if (r.reason === "ACTIVE" || r.reason === "NOT INCLUDED" || r.active) continue;
    const c = r.depCenter || "ZZZ";
    const o = m.get(c) || { center: c, non: 0, ex: 0, apts: new Map() };
    const a = o.apts.get(r.dep) || { apt: r.dep, non: 0, ex: 0 };
    if (r.exempt) { o.ex++; a.ex++; } else { o.non++; a.non++; }
    o.apts.set(r.dep, a);
    m.set(c, o);
  }
  const out = [...m.values()].sort((x, y) => y.non - x.non || y.ex - x.ex || x.center.localeCompare(y.center));
  for (const o of out) {
    const apts = [...o.apts.values()].sort((x, y) => y.non - x.non || y.ex - x.ex);
    o.top = apts.slice(0, 5);
    if (apts.length > 5) o.top.push({ apt: "Others", non: apts.slice(5).reduce((s, a) => s + a.non, 0), ex: apts.slice(5).reduce((s, a) => s + a.ex, 0) });
  }
  return out;
}
function openDemand(apt) {
  const s = session(apt);
  const open = new Set();
  return UI.openWindow({
    id: `demand|${apt}`, icon: "&#128202;", w: 380, h: 460, x: 340, y: 160, data: { kind: "demand", apt, mode: "GDT" },
    menus: (w) => [{ label: "File", items: [{ label: "Save as", act: () => UI.download(`demand.${app.bare(apt).toLowerCase()}.txt`, w.body.innerText) }, { label: "Print", act: () => UI.printHtml(w.title, w.body.innerHTML) }, { label: "Close", act: () => w.close() }] }, { label: "Help", items: [{ label: "Center Demand", act: () => UI.infoBox("Non-exempt and exempt flights by departure centre for the modeled program. Red: at least one non-exempt flight. Click the key to see the top five airports.") }] }],
    render: (w) => {
      w.setTitle(app.title("Demand by Center", apt, "GDT"));
      if (!s.model) { w.body.innerHTML = `<div class="note" style="padding:20px">Model the program first.</div>`; return; }
      const sc = s.params.scope;
      const rows = demandByCenterRows(s.model.flights);
      const body = rows.map((o) => `<tr><td><span class="dbcKey" data-c="${o.center}">${open.has(o.center) ? "&#9662;" : "&#9656;"}</span> <span class="dot" style="background:${o.non ? "#f00" : "#0c0"}"></span> ${esc(o.center)}</td><td class="r">${o.non}</td><td class="r">${o.ex}</td></tr>${open.has(o.center) ? o.top.map((a) => `<tr><td style="padding-left:40px">${esc(app.bare(a.apt))}</td><td class="r">${a.non}</td><td class="r">${a.ex}</td></tr>`).join("") : ""}`).join("");
      w.body.innerHTML = `<div class="fill"><fieldset class="jgrp"><legend>Scope Modeled</legend><div style="text-align:center;font:bold 16px Tahoma,Arial">${esc(app.bare(apt))} ${sc.by === "Distance" ? `${sc.distanceNm} nm` : esc(sc.tier)}</div></fieldset>
        <div class="grow"><table class="jtable"><thead><tr><th>Centers</th><th>Non-Exempt</th><th>Exempt</th></tr></thead><tbody>${body}</tbody></table></div>
        <div class="foot note">Note: All counts are for Non-Active, Included flights only.</div></div>`;
      for (const k of $$(".dbcKey", w.body)) k.onclick = () => { const c = k.dataset.c; open.has(c) ? open.delete(c) : open.add(c); w.render(); };
    },
  });
}

/* ---------------------------------------------------------------- Coversheet */

/**
 * Airborne Holding (Chapter 18): Run Proposed / Run Actual sends nothing; it opens the Airborne Holding Flight List
 * (ASLOT, ASLOT - ETA, sorted by holding) and the Carrier Statistics of the holding.
 */
function openAirborneReports(s) {
  if (s.dirty || !s.model) { UI.infoBox("Model the parameters first.", "FSM Error", "error"); return; }
  const apt = s.apt, m = s.model, P = s.params;
  const rows = m.flights.filter((r) => r.control === "HOLD").sort((a, b) => b.hold - a.hold || a.cta - b.cta || a.cs.localeCompare(b.cs));
  const n = rows.filter((r) => r.hold > 0).length;
  const total = rows.reduce((t, r) => t + r.hold, 0);
  const max = rows.reduce((t, r) => Math.max(t, r.hold), 0);
  const head = `${app.bare(apt)} Airborne Holding ${F.ddhhmm(P.start)}-${F.ddhhmm(P.end)} &middot; PR ${esc(F.programHours(P.start, P.end).map((h) => P.pr[h] ?? "").join(" "))} &middot; modeled ${F.hhmm(s.modelNow)}Z`;
  const sum = `${rows.length} flights &middot; ${n} holding &middot; total ${total} min &middot; avg ${rows.length ? (total / rows.length).toFixed(1) : 0} min &middot; max ${max} min`;
  const text = () => [`${app.bare(apt)} AIRBORNE HOLDING FLIGHT LIST`, sum.replace(/&middot;/g, "-"), "", "ACID      ORIG  TYPE  STATUS   ETA     ASLOT   ASLOT-ETA",
    ...rows.map((r) => `${r.cs.padEnd(9)} ${app.bare(r.dep || "").padEnd(5)} ${(r.type || "").padEnd(5)} ${(r.active ? "ACTIVE" : "SCHED").padEnd(8)} ${F.hhmm(r.eta)}Z   ${F.hhmm(r.cta)}Z   ${String(r.hold).padStart(5)}`)].join("\n");
  for (const id of [`ahFlights|${apt}`, `ahCarriers|${apt}`]) UI.getWindow(id)?.close(); // a new run replaces the old reports
  const fl = UI.openWindow({
    id: `ahFlights|${apt}`, icon: "&#9992;", w: 620, h: 420, data: { kind: "ahFlights", apt, mode: "GDT" }, title: app.title("Airborne Holding Flight List", apt, "GDT"),
    menus: () => [{ label: "File", items: [{ label: "Save As", act: () => UI.download(`airborne_holding_${app.bare(apt).toLowerCase()}.txt`, text()) }, { label: "Print", act: () => UI.printHtml("Airborne Holding Flight List", `<pre>${esc(text())}</pre>`) }] },
      { label: "Help", items: [{ label: "Airborne Holding", act: () => UI.infoBox("Each flight keeps its ETA (no ground delay) and lands in the first free arrival slot at the program rate: ASLOT. ASLOT - ETA is the airborne holding it would take. If the holding is small for every flight and carrier, airborne holding may do instead of a GDP. Nothing is sent.", "Airborne Holding") }] }],
    render: (win) => {
      win.body.innerHTML = `<div class="fill"><div style="padding:4px 6px;font-weight:bold">${head}</div><div style="padding:0 6px 4px">${sum}</div>
        <div class="grow"><table class="jtable"><thead><tr><th>ACID</th><th>ORIG</th><th>TYPE</th><th>Status</th><th>ETA</th><th>ASLOT</th><th>ASLOT - ETA</th></tr></thead><tbody>
        ${rows.map((r) => `<tr><td>${esc(r.cs)}</td><td>${esc(app.bare(r.dep || ""))}</td><td>${esc(r.type || "")}</td><td>${r.active ? "Active" : "Scheduled"}</td><td>${F.ddhhmm(r.eta)}</td><td>${F.ddhhmm(r.cta)}</td><td style="text-align:right${r.hold >= 30 ? ";color:#d00;font-weight:bold" : ""}">${r.hold}</td></tr>`).join("") || '<tr><td colspan="7">No arrivals in the program period.</td></tr>'}
        </tbody></table></div></div>`;
    },
  });
  const st = carrierStatistics(rows.map((r) => ({ group: r.carrier || "Other", cdm: "Y", exempt: false, cnx: false, scheduled: !!r.carrier, delay: r.hold })));
  UI.openWindow({
    id: `ahCarriers|${apt}`, icon: "&#128200;", w: 860, h: 360, x: (fl.el?.offsetLeft || 0) + 40, y: (fl.el?.offsetTop || 0) + 60, data: { kind: "ahCarriers", apt, mode: "GDT" }, title: app.title("Carrier Statistics (Airborne Holding)", apt, "GDT"),
    menus: () => [{ label: "File", items: [{ label: "Save As", act: () => UI.download(`airborne_holding_carriers_${app.bare(apt).toLowerCase()}.txt`, carrierStatsText(st)) }] }],
    render: (win) => { win.body.innerHTML = `<div class="fill"><div style="padding:4px 6px">Delay = airborne holding (ASLOT - ETA), in minutes.</div><div class="grow" style="margin:0 6px 6px;border:1px solid var(--panel-dk)"><pre class="rtxt">${esc(carrierStatsText(st))}</pre></div></div>`; },
  });
  fl.focus();
}

function runCoversheet(s, proposed) {
  if (s.dirty || !s.model) { UI.infoBox("Model the parameters first.", "FSM Error", "error"); return; }
  if (Date.now() - s.modeledAt > 15 * MIN) UI.infoBox("More than 15 minutes have passed since the model: Reload before sending.", "FSM Warning", "warn");
  if (app.S.subsOff[s.apt] && false) return;
  const run = {
    n: ++s.runs, apt: s.apt, proposed, type: s.params.type, params: structuredClone(s.params), p: s.modelP, model: s.model, stats: s.stats, prev: s.prevStats,
    dataTime: s.modelNow, at: Date.now(), reviewed: false, causalDone: false, sent: false,
    causal: (() => {
      const c = s.params.causal || {};
      const g = actualOf(s.apt, "gdp");
      const inherit = (isComp(s.params.type) || s.params.type === "BLANKET") && g?.adv.gdt?.causal;
      const end = s.params.type === "PURGE" ? Date.now() : s.params.end;
      return {
        facType: "Airport", facId: app.bare(s.apt), notFaa: false,
        category: inherit ? g.adv.gdt.causal.category : c.category || "", cause: inherit ? g.adv.gdt.causal.cause : c.cause || "",
        eqFaa: c.eqFaa || "nonfaa", eqSched: c.eqSched || "nonsched",
        respondBy: proposed ? A.defaultRespondBy(Date.now()) : null, validUntil: A.defaultValidUntil(Date.now(), end, proposed),
        probability: "MEDIUM", comments: isComp(s.params.type) ? A.COMPRESSION_COMMENT : "", locked: !!inherit || s.params.type === "PURGE",
      };
    })(),
  };
  openCoversheet(run);
}

const BORDER = (t) => (t === "GS" ? "#ffff00" : t === "PURGE" ? "#ff0000" : "#7b2c2c");
function openCoversheet(run) {
  const id = `cov|${run.apt}|${run.n}|${run.proposed ? "P" : "A"}`;
  const w = UI.openWindow({
    id, title: `Coversheet: ${app.bare(run.apt)} ${covType(run.type)} ${run.proposed ? "PROPOSED" : "ACTUAL"}`, icon: "&#9992;", w: 660, h: 780, x: 120 + (run.n % 5) * 20, y: 40, static: true, data: { kind: "coversheet", apt: run.apt, mode: "GDT" },
    menus: () => [
      { label: "File", items: [{ label: "Close", act: () => w.close() }] },
      { label: "View", items: [{ label: "FADT", act: () => UI.textBox(`FADT: ${app.bare(run.apt)}`, fadtText(run)) }, { label: "Analysis", act: () => analysisWindow(run) }, { label: "Carrier Statistics", act: () => carrierWindow(run) }] },
      { label: "Resend", items: () => [
        { label: "Resend Program", off: !run.sent || run.proposed || !isGdp(run.type), act: () => send(run, w, { advisoryOnly: false }) },
        { label: "Resend Advisory", off: !run.sent, act: () => send(run, w, { advisoryOnly: true }) },
        { label: "Resend Program & Advisory", off: !run.sent || run.proposed, act: () => send(run, w, {}) },
      ] },
      { label: "Help", items: [{ label: "Coversheet", act: () => UI.infoBox("Check Program Parameters after reviewing them, complete the Advisory/Causal Factors and check it: the tab turns green and Send is enabled. Preview Advisory shows the advisory text.", "Coversheet") }] },
    ],
    render: (win) => renderCoversheet(win, run),
  });
  return w;
}
function rateGridHtml(run) {
  const P = run.params;
  if (!(isGdp(run.type) || run.type === "AIRBORNE")) return "";
  const h0 = Math.floor(P.start / HOUR) * HOUR - HOUR;
  const hours = Array.from({ length: Math.min(24, F.programHours(P.start, P.end).length + 4) }, (_, i) => h0 + i * HOUR);
  const td = (row, h, on) => (on ? `<td class="${row === "popup" && P.popupQ[h] ? "q15" : P.cyan[row + h] ? "cy" : ""}">${row === "pr" ? P.pr[h] ?? "" : (P[row][h] ?? 0)}</td>` : `<td class="gdtNa">-</td>`);
  return `<fieldset class="jgrp"><legend>Program Rate</legend><div class="gridWrap"><table class="gtab"><tbody>
    <tr><th>Hour</th>${hours.map((h) => `<th>${F.hhmm(h).slice(0, 2)}</th>`).join("")}</tr>
    <tr><th>PR</th>${hours.map((h) => td("pr", h, true)).join("")}</tr>
    <tr><th>Pop-Up</th>${hours.map((h) => td("popup", h, run.type === "GDP-DAS")).join("")}</tr>
    <tr><th>Reserve</th>${hours.map((h) => td("reserve", h, run.type === "GDP-UDP")).join("")}</tr></tbody></table></div></fieldset>`;
}
function renderCoversheet(w, run) {
  const P = run.params, c = run.causal;
  const ok = run.reviewed && run.causalDone;
  const ro = (v, wd = 64) => `<input class="jin ro" readonly style="width:${wd}px" value="${esc(v)}">`;
  const sc = P.scope;
  const scrollY = $(".covBody", w.body)?.scrollTop || 0;
  let summary = `<div class="jrow">Start ${ro(F.ddhhmm(P.start))} End ${ro(F.ddhhmm(run.type === "PURGE" ? run.at : P.end))} Model Time ${ro(F.ddhhmm(run.dataTime))}</div>`;
  if (run.type === "PURGE") summary += `<div class="jrow">Purge Notification (Minutes) Taxied ${ro(P.notify.taxied, 40)} GS ${ro(P.notify.gs, 40)} GDP/AFP ${ro(P.notify.gdp, 40)}</div><div class="jrow">Program Purged: ${esc((run.model.purge?.target || "").toUpperCase())} ACTUAL</div>`;
  else {
    if (isGdp(run.type) && (P.purgeBefore || P.purgeAfter)) summary += `<div class="jrow">${P.purgeBefore ? "<label><input type=checkbox checked disabled> Before Revision Start</label>" : ""} ${P.purgeAfter ? "<label><input type=checkbox checked disabled> After Revision End</label>" : ""}</div>`;
    if (isGdp(run.type) || isComp(run.type)) summary += `<div class="jrow">Compress to Last CTA <label><input type="checkbox" disabled${P.compressLast ? " checked" : ""}> Enabled</label></div>`;
    if (!isComp(run.type) && (P.include.arrFix !== "ALL" || P.include.type !== "ALL" || P.include.carrier !== "ALL")) summary += `<div class="jrow">Include Only: Arrival Fix ${ro(P.include.arrFix, 60)} Aircraft Type ${ro(P.include.type, 70)} Carrier (Major) ${ro(P.include.carrier, 50)}</div>`;
    if (!isComp(run.type)) summary += `<div class="jrow">${sc.exemptActiveOnly ? "Exempt Active Flights Only (By Status)" : `Exempt All Flights Departing Within ${ro(sc.exemptWithinMin, 40)} Minutes`}</div>
      <div class="jrow">Scope Selected By ${ro(sc.by, 70)} of ${ro(sc.by === "Distance" ? sc.distanceNm : sc.tier, 80)}${sc.by === "Distance" ? " Miles" : ""}</div>`;
    if (run.type === "BLANKET") summary += `<div class="jrow">Adjusting Delays By ${ro((P.adjustDelay > 0 ? "+" : "") + P.adjustDelay, 50)} Minutes</div>`;
  }
  let sections = `<fieldset class="jgrp"><legend>Summary</legend>${summary}</fieldset>${rateGridHtml(run)}`;
  if (isGdp(run.type)) {
    const opts = [];
    opts.push(`Delay Limit ${ro(P.delayLimit, 46)}`);
    if (P.schedArr) opts.push("Schedule-Arrival Exemption On");
    if (+P.minEdctMin > 1) opts.push(`No EDCT Under ${ro(P.minEdctMin, 40)} Minutes`);
    if (run.type === "GDP-UDP") opts.push(`Target Delay DAS Delay x ${ro(Number(P.dasMult).toFixed(1), 40)}`, `Earliest R-Slot Created at ${ro(F.ddhhmm(P.start + P.earliestRslotMin * MIN))} (Program Start + ${ro(P.earliestRslotMin, 40)} Minutes)`);
    if (P.slotHold) opts.push(`Slot Hold Override ${ro(P.slotHold, 160)}`);
    if (opts.length) sections += `<fieldset class="jgrp"><legend>Options</legend>${opts.map((o) => `<div class="jrow">${o}</div>`).join("")}</fieldset>`;
  }
  if (!isComp(run.type) && run.type !== "PURGE" && run.type !== "AIRBORNE") {
    if (sc.by === "Tier") sections += `<fieldset class="jgrp"><legend>Centers - Origin (Non-Exempt)</legend><div class="ctrGrid">${sc.centers.map((x) => `<label><input type="checkbox" checked disabled> ${x}</label>`).join("") || '<span class="note">None</span>'}</div></fieldset>`;
    else sections += `<fieldset class="jgrp"><legend>Centers - Origin</legend><div class="jrow">Exempt ${ro(sc.centersExempt.join(" "), 200)}</div><div class="jrow">Non-Exempt ${ro(sc.centersNonExempt.join(" "), 200)}</div></fieldset>`;
    if (sc.exemptAirports.length || sc.airports.length || sc.nonExemptIfDist.length) sections += `<fieldset class="jgrp"><legend>Airports - Origin</legend><div class="jrow">Exempt ${ro(sc.exemptAirports.join(" "), 220)}</div><div class="jrow">Non-Exempt ${ro(sc.airports.join(" "), 220)}</div>${sc.by === "Distance" ? `<div class="jrow">Non-Exempt If Distance ${ro(sc.nonExemptIfDist.join(" "), 180)}</div>` : ""}</fieldset>`;
    if (sc.exemptFlights.length) sections += `<fieldset class="jgrp"><legend>Flights</legend><div class="jrow">Exempt Individual Flights ${ro(sc.exemptFlights.join(" "), 260)}</div></fieldset>`;
  }
  const lock = c.locked;
  const causes = A.CAUSES[c.category] || [""];
  const isEq = c.category === "Equipment" && !lock;
  const canSend = ok && !run.sending && !run.sent && run.type !== "AIRBORNE";
  w.body.innerHTML = `<div class="fill">
    ${UI.tabsHtml([{ id: "c", label: app.bare(run.apt), icon: ok ? '<span style="color:#008000">&#10004;</span> ' : '<span style="color:#d00">&#10006;</span> ' }], "c")}
    <div class="covBody" style="flex:1;overflow:auto;border:8px solid ${BORDER(run.type)};margin:4px;padding:4px;background:var(--panel)">
      <div style="text-align:center;font:bold 15px Tahoma,Arial;padding:4px">${esc(app.bare(run.apt))} / ${esc(covType(run.type))} / ${run.proposed ? "PROPOSED" : "ACTUAL"}</div>
      <div class="covHead"><label><input type="checkbox" id="cvPP"${run.reviewed ? " checked" : ""}> Program Parameters</label><button class="jbtn sm" id="cvPPm">&#9660;</button></div>
      ${sections}
      <div class="covHead"><label><input type="checkbox" id="cvAC"${run.causalDone ? " checked" : ""}> Advisory/Causal Factors</label><button class="jbtn sm" id="cvACm">&#9660;</button></div>
      <fieldset class="jgrp">
        <div class="jrow">Charge To: Facility Type <select disabled><option>${esc(c.facType)}</option></select><span style="flex:1"></span>ID <select disabled><option>${esc(c.facId)}</option></select></div>
        <div class="jrow"><label class="dis"><input type="checkbox" disabled${c.notFaa ? " checked" : ""}> Not Charged To FAA</label></div>
        <div class="jrow">Impacting Condition: Category <select id="cvCat"${lock || run.type === "PURGE" ? " disabled" : ""}>${A.CATEGORIES.map((x) => `<option${x === c.category ? " selected" : ""}>${esc(x)}</option>`).join("")}</select><span style="flex:1"></span>Cause <select id="cvCause"${lock || run.type === "PURGE" || !c.category ? " disabled" : ""}>${causes.map((x) => `<option${x === c.cause ? " selected" : ""}>${esc(x)}</option>`).join("")}</select></div>
        <div class="jrow${isEq ? "" : " dis"}">Equipment: <label><input type="radio" name="cvEq" value="faa"${c.eqFaa === "faa" ? " checked" : ""}${isEq ? "" : " disabled"}> FAA</label><label><input type="radio" name="cvEq" value="nonfaa"${c.eqFaa === "nonfaa" ? " checked" : ""}${isEq ? "" : " disabled"}> Non-FAA</label><span style="flex:1"></span>
          <label><input type="radio" name="cvSc" value="sched"${c.eqSched === "sched" ? " checked" : ""}${isEq ? "" : " disabled"}> Scheduled</label><label><input type="radio" name="cvSc" value="nonsched"${c.eqSched === "nonsched" ? " checked" : ""}${isEq ? "" : " disabled"}> Non-Scheduled</label></div>
        <div class="gsep"></div>
        <div class="jrow">Respond By: <input class="jin" id="cvRB" style="width:70px" value="${c.respondBy ? F.ddhhmm(c.respondBy) + "Z" : ""}"${run.proposed ? "" : " disabled"}><span style="flex:1"></span>Valid Until: <input class="jin" id="cvVU" style="width:70px" value="${F.ddhhmm(c.validUntil)}Z"></div>
        ${run.type === "GS" ? `<div class="jrow">Probability of Extension: <select id="cvProb">${A.PROBABILITIES.map((x) => `<option${x === c.probability ? " selected" : ""}>${x}</option>`).join("")}</select></div>` : ""}
        <div>Comments:</div><textarea id="cvCm" rows="4" style="width:100%">${esc(c.comments)}</textarea>
      </fieldset>
    </div>
    <div class="jrow" style="padding:4px 10px 8px"><button class="jbtn" id="cvSend"${canSend ? "" : " disabled"}>${run.type === "AIRBORNE" ? "Airborne Holding is modeling only" : `Send ${run.proposed ? "Proposed" : "Actual"} ${esc(sendLabel(run.type))}`}</button><span style="flex:1"></span><span class="note">${run.sent ? `Sent ${F.hhmm(run.sentAt)}Z${run.via === "local" ? " (Command Center tab only: hub offline)" : ""}` : ""}</span><button class="jbtn" id="cvClose">Close</button></div>
  </div>`;
  $(".covBody", w.body).scrollTop = scrollY;
  const re = () => w.render();
  $("#cvPP", w.body).onchange = (e) => { run.reviewed = e.target.checked; re(); };
  $("#cvAC", w.body).onchange = (e) => {
    if (e.target.checked) {
      const miss = causalMissing(run);
      if (miss) { e.target.checked = false; UI.infoBox(miss, "FSM Error", "error"); return; }
    }
    run.causalDone = e.target.checked; re();
  };
  $("#cvPPm", w.body).onclick = (e) => { const r = e.target.getBoundingClientRect(); UI.showMenu(r.left, r.bottom, [{ label: "View Weather", act: () => viewWeather(run.apt) }, { label: "View Program Results", act: () => programResults(run) }, { label: "View Delay Assignments", off: !(isGdp(run.type)), act: () => delayAssignments(run) }]); };
  $("#cvACm", w.body).onclick = (e) => { const r = e.target.getBoundingClientRect(); UI.showMenu(r.left, r.bottom, [{ label: "Preview Advisory", act: () => { const miss = causalMissing(run); if (miss) { UI.infoBox(miss, "FSM Error", "error"); return; } UI.textBox("Advisory Preview", advisoryText(run, app.nextAdvisoryNumber(), Date.now())); } }, { label: "Copy Impacting Condition", off: true }]); };
  const cat = $("#cvCat", w.body);
  if (cat) cat.onchange = () => { c.category = cat.value; c.cause = (A.CAUSES[c.category] || [""])[1] || ""; run.causalDone = false; re(); };
  const cause = $("#cvCause", w.body);
  if (cause) cause.onchange = () => { c.cause = cause.value; run.causalDone = false; re(); };
  for (const r of $$('[name="cvEq"]', w.body)) r.onchange = () => { c.eqFaa = r.value; };
  for (const r of $$('[name="cvSc"]', w.body)) r.onchange = () => { c.eqSched = r.value; };
  const rb = $("#cvRB", w.body);
  if (rb) rb.onchange = () => { const t = F.parseDdhhmm(rb.value, Date.now()); if (t) c.respondBy = t; re(); };
  $("#cvVU", w.body).onchange = (e) => { const t = F.parseDdhhmm(e.target.value, Date.now()); if (t) c.validUntil = t; re(); };
  const pr = $("#cvProb", w.body);
  if (pr) pr.onchange = () => { c.probability = pr.value; };
  $("#cvCm", w.body).onchange = (e) => { c.comments = e.target.value.toUpperCase(); };
  $("#cvSend", w.body).onclick = () => send(run, w, {});
  $("#cvClose", w.body).onclick = () => w.close();
}
function causalMissing(run) {
  const c = run.causal;
  if (run.type !== "PURGE" && !c.locked && (!c.category || !c.cause)) return "Choose the Impacting Condition Category and Cause.";
  if (!c.validUntil) return "Enter Valid Until.";
  if (run.proposed && !c.respondBy) return "Enter Respond By for a proposed program.";
  return "";
}
const condition = (run) => A.impactingCondition(run.causal.category, run.causal.cause);

/** The advisory text of a coversheet. */
function advisoryText(run, num, now) {
  const P = run.params, m = run.model, c = run.causal;
  const artcc = Dm.artccOf(run.apt) || "";
  const g = actualOf(run.apt, "gdp");
  if (isGdp(run.type)) {
    return A.gdpAdvisoryText({ num, apt: run.apt, artcc, now, type: run.type, start: P.start, end: P.end, cumStart: cumStart(run, g), rates: run.p.rates, scopeText: F.scopeText(run.p.scope),
      canadian: (run.p.scope.airports || []).filter((a) => /^C[A-Z]{3}$/.test(a)), maxDelay: m.maxDelayMin, avgDelay: m.avgDelayMin, delayLimit: P.delayLimit,
      condition: condition(run), comments: c.comments, proposed: run.proposed, respondBy: c.respondBy, validUntil: c.validUntil, revision: !!(g && !run.proposed) });
  }
  if (run.type === "GS") {
    const prev = actualOf(run.apt, "gs");
    const pd = prev?.adv.gdt?.stats;
    return A.gsAdvisoryText({ num, apt: run.apt, artcc, now, start: P.start, end: P.end, tier: P.scope.by === "Tier" ? P.scope.tier : `${P.scope.distanceNm}NM`, centers: gsFacilities(run),
      airports: [], prev: pd ? { total: pd.total, max: pd.max, avg: pd.avg } : null, total: m.totalDelayMin, max: m.maxDelayMin, avg: m.avgDelayMin,
      probability: c.probability, condition: condition(run), comments: c.comments, proposed: run.proposed, respondBy: c.respondBy, validUntil: c.validUntil });
  }
  if (isComp(run.type)) return A.compressionAdvisoryText({ num, apt: run.apt, artcc, now, start: P.start, end: P.end, cumStart: g ? cumStart(run, g) : P.start, cumEnd: g?.end, condition: condition(run), comments: c.comments, validUntil: c.validUntil });
  if (run.type === "BLANKET") {
    const t = A.compressionAdvisoryText({ num, apt: run.apt, artcc, now, start: P.start, end: P.end, cumStart: g ? cumStart(run, g) : P.start, cumEnd: g?.end, condition: condition(run), comments: c.comments || `DELAYS ${P.adjustDelay <= -999 ? "RELEASED" : (P.adjustDelay > 0 ? "INCREASED" : "REDUCED") + " BY " + Math.abs(P.adjustDelay) + " MINUTES"} FOR INCLUDED FLIGHTS.`, validUntil: c.validUntil });
    return t.replace("CDM COMPRESSION", "CDM BLANKET ADJUSTMENT").replace("COMPRESSION PERIOD", "ADJUSTMENT PERIOD");
  }
  if (run.type === "PURGE") {
    const prog = run.model.purge?.prog;
    return A.purgeAdvisoryText({ num, apt: run.apt, artcc, now, program: run.model.purge?.target === "gs" ? "GS" : "GDP", start: prog?.start, end: prog?.end, condition: prog?.adv.gdt?.causal ? A.impactingCondition(prog.adv.gdt.causal.category, prog.adv.gdt.causal.cause) : "", comments: c.comments, validUntil: c.validUntil });
  }
  return "";
}
function cumStart(run, g) {
  const P = run.params;
  if (!g || run.proposed) return P.start;
  const prev = +(g.adv.gdt?.cumStart ?? g.start);
  return P.purgeBefore ? P.start : Math.min(prev, P.start);
}
/** GS facilities: tier centres, or for a distance scope the centres of the included departures. */
function gsFacilities(run) {
  const sc = run.p.scope;
  if (sc.by !== "Distance") return [...(sc.centers || []), ...(sc.airports || [])].slice(0, 40);
  const set = new Set(sc.centersNonExempt || []);
  for (const r of run.model.flights) if (!r.exempt && r.depCenter) set.add(r.depCenter);
  for (const c of sc.centersExempt || []) set.delete(c);
  return [...set, ...(sc.airports || [])].slice(0, 40);
}
/** The compact GDT parameters an advisory carries (at most 16 KB on the hub). */
function gdtPayload(run, extra = {}) {
  const P = run.params, p = run.p;
  const ctl = {};
  for (const r of run.model.flights) if (!r.exempt && r.edct != null && r.control !== "KEPT") (ctl[r.control === "UDP" || r.control === "GAAP" ? r.control : r.control] = ctl[r.control] || []).push(r.cs);
  for (const k of Object.keys(ctl)) ctl[k] = ctl[k].slice(0, 400);
  return {
    type: isGdp(run.type) || run.type === "GS" ? run.type : actualOf(run.apt, "gdp")?.adv.gdt?.type || "GDP-DAS",
    start: P.start, end: P.end, rates: p.rates, popups: p.popups, reserve: p.reserve, delayLimit: P.delayLimit, dasMult: p.dasMult, earliestRslotMin: p.earliestRslotMin, minEdctMin: p.minEdctMin, schedArr: !!p.schedArr,
    scope: { by: P.scope.by, tier: P.scope.tier, centers: P.scope.centers, airports: P.scope.airports, exemptAirports: P.scope.exemptAirports, exemptFlights: P.scope.exemptFlights,
      exemptActiveOnly: P.scope.exemptActiveOnly, exemptWithinMin: P.scope.exemptWithinMin, distanceNm: P.scope.distanceNm, centersExempt: P.scope.centersExempt, centersNonExempt: P.scope.centersNonExempt },
    include: P.include, ctl, aarMode: P.aarMode,
    causal: { category: run.causal.category, cause: run.causal.cause, eqFaa: run.causal.eqFaa, eqSched: run.causal.eqSched },
    stats: { total: run.model.totalDelayMin, max: run.model.maxDelayMin, avg: run.model.avgDelayMin, controlled: run.model.controlled, exempt: run.model.exempt },
    ...extra,
  };
}
/** EDCTs of an actual GDP run: the model's controlled flights with a delay, plus EDCTs kept from the running GDP. */
export function gdpEdcts(rows, prevAdv, opts = {}) {
  const edcts = {}, dla = {}, revised = {};
  const inModel = new Set(rows.map((r) => r.cs));
  for (const r of rows) {
    if (r.exempt || r.active || r.edct == null) continue;
    if (r.control === "KEPT") { edcts[r.cs] = +r.edct; dla[r.cs] = prevAdv?.dla?.[r.cs] ?? r.delayMin; continue; }
    if (r.delayMin < 1) continue;
    edcts[r.cs] = Math.round(r.edct / MIN) * MIN;
    dla[r.cs] = r.delayMin;
  }
  // EDCTs of flights outside the revised period stay, unless purged before the start / after the end.
  for (const [cs, t] of Object.entries(prevAdv?.edcts || {})) {
    if (inModel.has(cs) || edcts[cs] != null) continue;
    const before = opts.ctaOf ? opts.ctaOf(cs) < opts.start : true;
    if ((before && opts.purgeBefore) || (!before && opts.purgeAfter)) continue;
    edcts[cs] = +t;
    dla[cs] = prevAdv.dla?.[cs] ?? 0;
  }
  for (const [cs, t] of Object.entries(prevAdv?.edcts || {})) {
    if (edcts[cs] == null) continue;
    if (edcts[cs] !== +t) revised[cs] = +t;
    else if (prevAdv.revised?.[cs] != null) revised[cs] = +prevAdv.revised[cs];
  }
  return { edcts, dla, revised };
}

/** The hub operations of a coversheet send, as Program Manager actions. */
function buildActions(run, opts) {
  const apt = run.apt, a3 = app.bare(apt).toLowerCase().padEnd(6, "_");
  const stamp = `${String(new Date().getUTCDate()).padStart(2, "0")}${F.hhmm(Date.now())}${String(new Date().getUTCSeconds()).padStart(2, "0")}zz`;
  const kind = run.type === "GS" ? "GS" : run.type === "PURGE" ? "CNX" : isComp(run.type) ? "COMP" : run.type === "BLANKET" ? "BLKT" : "GDP";
  const g = actualOf(apt, "gdp");
  const covName = `covr.${a3}.${stamp}.${kind}${g && kind === "GDP" ? "Rev" : "New"}.Manual.xml`;
  const ctx = { advId: null, num: null };
  const now = () => Date.now();
  const advisory = () => {
    const num = app.nextAdvisoryNumber();
    const text = advisoryText(run, num, now());
    const P = run.params;
    const bare = app.bare(apt);
    if (run.type === "PURGE") return { num, kind: "free", apt, title: `${bare} ${run.model.purge?.target === "gs" ? "GROUND STOP" : "GDP"} CANCELLED`, text, until: now() + HOUR };
    if (run.type === "GS") return { num, kind: "gs", proposed: run.proposed, apt, start: P.start, until: P.end, facilities: gsFacilities(run), reason: condition(run), title: `${bare} ${run.proposed ? "PROPOSED " : ""}GROUND STOP`, text, gdt: gdtPayload(run, { probability: run.causal.probability }) };
    // GDP, compression and blanket: a (revised) GDP advisory with the EDCTs.
    const base = isGdp(run.type) ? null : g;
    const rows = run.model.flights;
    const op = isComp(run.type) ? "COMPRESSION" : run.type === "BLANKET" ? "BLANKET" : null;
    const gp = op ? { ...(g?.adv.gdt || {}), ctl: mergeCtl(g?.adv.gdt?.ctl, rows, op), op, causal: g?.adv.gdt?.causal || gdtPayload(run).causal, cumStart: g?.adv.gdt?.cumStart ?? g?.start }
      : gdtPayload(run, { cumStart: cumStart(run, g) });
    const out = { num, kind: "gdp", proposed: run.proposed, apt, start: op ? g.start : P.start, until: op ? g.end : P.end,
      title: `${bare} ${run.proposed ? "PROPOSED " : ""}GDP${op ? ` (${op === "COMPRESSION" ? "COMPRESSED" : "BLANKET"})` : g && !run.proposed ? " (REVISED)" : ""}`, text,
      gdp: { aar: run.p.rates?.[0] ?? Dm.aarFor(apt), start: op ? g.start : P.start, end: op ? g.end : P.end, max: run.model.maxDelayMin, avg: run.model.avgDelayMin, scope: F.scopeText(run.p.scope), reason: condition(run) },
      gdt: gp };
    if (!run.proposed) {
      if (op) {
        // Compression / blanket: the running GDP's EDCTs with the moved flights' new times.
        const e = { ...(g.adv.edcts || {}) }, d = { ...(g.adv.dla || {}) }, rv = { ...(g.adv.revised || {}) };
        for (const r of rows) {
          if (r.control !== "COMP" && r.control !== "BLKT") continue;
          if (r.edct == null || r.delayMin < 1) { delete e[r.cs]; delete d[r.cs]; delete rv[r.cs]; continue; }
          const t = Math.round(r.edct / MIN) * MIN;
          if (e[r.cs] != null && e[r.cs] !== t && rv[r.cs] == null) rv[r.cs] = e[r.cs];
          e[r.cs] = t; d[r.cs] = r.delayMin;
        }
        Object.assign(out, { edcts: e, dla: d, revised: rv });
      } else {
        const ctaOf = (cs) => { const r = app.rows(apt).find((x) => x.cs === cs); return r?.cta ?? r?.eta ?? 0; };
        Object.assign(out, gdpEdcts(rows, g?.adv, { start: P.start, purgeBefore: P.purgeBefore, purgeAfter: P.purgeAfter, ctaOf }));
      }
    }
    return out;
  };
  const acts = [];
  const msg = (name, fn) => acts.push({ name, fn });
  msg("Send Message: ADV_NUM_REQUEST", async () => { ctx.num = app.nextAdvisoryNumber(); return ""; });
  if (run.type === "PURGE") {
    const prog = run.model.purge?.prog;
    msg(`Send Message: CANCEL_${run.model.purge?.target === "gs" ? "GS" : "GDP"} ${app.bare(apt)}`, async () => { if (opts.advisoryOnly) return ""; const r = await app.endAdvisory(prog.id); return r.ok ? "" : r.error; });
  }
  msg(`AUTOSEND adzy.${a3}.${stamp} -ag all -t adv`, async () => {
    const adv = advisory();
    const r = await app.sendAdvisory(adv);
    if (!r.ok) return r.error;
    ctx.advId = r.id; ctx.num = r.num; run.via = r.via;
    return "";
  });
  if (!run.proposed && (isGdp(run.type) || isComp(run.type) || run.type === "BLANKET")) msg(`Send Message: ADD_ADL_AAR_GDP`, async () => {
    if (run.params.aarMode === "set" && isGdp(run.type)) { const h = Math.floor(Date.now() / HOUR) * HOUR; const i = Math.floor((h - Math.floor(run.params.start / HOUR) * HOUR) / HOUR); const r = run.p.rates[Math.max(0, i)]; if (r) D.aar[apt] = r; }
    return "";
  });
  msg(`AUTOSEND covr.${a3}.${stamp}.${kind}New.Manual.xml -no_option`, async () => "");
  if (!run.proposed && run.type !== "GS") msg(`AUTOSEND fadt.${a3}.${stamp} -allfiles`, async () => "");
  msg(`Copy WEB_COVERSHEET file(s): ${covName}`, async () => {
    app.S.coversheets.unshift({ name: covName, apt, at: Date.now(), text: coversheetText(run, ctx.num) });
    app.S.coversheets = app.S.coversheets.slice(0, 40);
    app.save();
    return "";
  });
  msg(`Send Message: ADD_ADL_${run.type === "GS" ? "GS" : run.type === "PURGE" ? "CNX" : isComp(run.type) ? "COMP" : "GDP"}_PARAM`, async () => { Dm.getChannel()?.postMessage({ t: "program", apt, id: ctx.advId, proposed: run.proposed }); return ""; });
  return { acts, title: `Program Manager: ${run.type === "GS" ? "Ground Stop" : run.type === "PURGE" ? "Purge" : isComp(run.type) ? "Compression" : run.type === "BLANKET" ? "Blanket" : "GDP"} ${app.bare(apt)} ${new Date().getUTCFullYear()}/${new Date().toLocaleString("en-US", { month: "short", timeZone: "UTC" })}/${String(new Date().getUTCDate()).padStart(2, "0")} GDT` };
}
function mergeCtl(prev, rows, op) {
  const out = {};
  for (const [k, v] of Object.entries(prev || {})) out[k] = [...v];
  const mark = op === "COMPRESSION" ? "COMP" : "BLKT";
  const moved = new Set(rows.filter((r) => r.control === mark || r.control === "COMP" || r.control === "BLKT").map((r) => r.cs));
  for (const k of Object.keys(out)) out[k] = out[k].filter((cs) => !moved.has(cs));
  out[mark] = [...moved].slice(0, 400);
  return out;
}

async function send(run, covWin, opts) {
  const block = app.issueBlock(run.apt);
  if (block) { UI.infoBox(block, "FSM Error", "error"); return; }
  if (!run.proposed && run.type === "GS" && run.params.end - run.params.start > HOUR) {
    if ((await UI.askBox("This ground stop is longer than one hour. Send it?", ["Send", "Cancel"], "FSM Warning")) !== "Send") return;
  }
  if (!run.proposed && isGdp(run.type) && app.S.subsOff[run.apt] === undefined && actualOf(run.apt, "gdp")) {
    const a = await UI.askBox("SUBS are ON for this element. Substitutions should be turned off before a revision.", ["Ignore", "Turn Subs OFF", "Cancel"], "Subs On Warning");
    if (a === "Cancel" || a == null) return;
    if (a === "Turn Subs OFF") { app.S.subsOff[run.apt] = true; app.save(); }
  }
  if (!run.proposed && run.type !== "PURGE") {
    const n = run.model.flights.filter((r) => !r.exempt && r.edct != null && r.delayMin >= 1).length;
    if (isGdp(run.type) && !n && (await UI.askBox(`No flight is delayed by this GDP (demand is under the program rate): it will show in the OIS but publish no EDCTs.\n\nSend it anyway?`, ["Send", "Cancel"], "FSM Question")) !== "Send") return;
  }
  run.sending = true;
  covWin.render();
  const { acts, title } = buildActions(run, opts);
  const list = opts.advisoryOnly ? acts.filter((a) => /ADV_NUM|adzy|CANCEL/.test(a.name) && !/CANCEL/.test(a.name)) : acts;
  const ok = await programManager(title, list, run.apt);
  run.sending = false;
  if (ok) {
    run.sent = true;
    run.sentAt = Date.now();
    const s = app.gdt[run.apt];
    if (s && run.type !== "PURGE") s.params.causal = { category: run.causal.category, cause: run.causal.cause, eqFaa: run.causal.eqFaa, eqSched: run.causal.eqSched };
    app.emit("cc");
  }
  if (UI.getWindow(covWin.id)) covWin.render();
}

/** Program Manager (Figure 3-93): runs the actions in order with status icons and a progress bar. */
function programManager(title, acts, apt) {
  return new Promise((resolve) => {
    const state = acts.map(() => "wait");
    const log = [];
    let details = false, done = false, cancelled = false, okAll = true;
    const stamp = () => { const d = new Date(); return `${String(d.getUTCDate()).padStart(2, "0")}/${F.hhmm(+d)}${String(d.getUTCSeconds()).padStart(2, "0")}`; };
    let w = null;
    w = UI.openWindow({
      id: `pm|${apt}|${Date.now()}`, title, icon: "&#9881;", w: 560, h: 330, x: 220, y: 200, static: true, data: { kind: "pm", apt, mode: "GDT" },
      menus: [{ label: "File", items: [{ label: "Close", act: () => { if (done) w.close(); } }] }, { label: "View", items: () => [{ label: "Details", chk: details, act: () => { details = !details; draw(); } }] }],
      onClose: () => { if (!done) { cancelled = true; } resolve(done && okAll && !cancelled); },
      render: () => { if (w) draw(); },
    });
    draw();
    function draw() {
      const n = state.filter((x) => x === "ok" || x === "skip").length;
      const pct = Math.round((n / acts.length) * 100);
      w.body.innerHTML = `<div class="fill"><div class="grow" style="background:#fff;border:1px solid #888;margin:4px">${acts.map((a, i) => `<div style="padding:2px 6px;white-space:nowrap">${{ ok: '<span style="color:#008000">&#10004;</span>', run: '<span style="color:#8040c0">&#10148;</span>', fail: '<span style="color:#d00">&#10006;</span>', skip: '<span style="color:#888">&#8631;</span>', wait: '<span style="color:#bbb">&#9675;</span>' }[state[i]]} ${esc(a.name)}</div>`).join("")}</div>
        ${details ? `<pre style="height:90px;overflow:auto;background:#fff;border:1px solid #888;margin:0 4px;font:11px var(--mono)">${esc(log.join("\n"))}</pre>` : ""}
        <div style="margin:4px;height:18px;border:1px solid #666;background:#fff;position:relative"><div style="position:absolute;inset:0;width:${pct}%;background:#b0b0f0"></div><div style="position:absolute;inset:0;text-align:center;font:bold 11px Tahoma">${pct}%</div></div>
        <div class="jrow" style="justify-content:center;padding-bottom:6px"><button class="jbtn" id="pmClose"${done ? "" : " disabled"}>Close</button><button class="jbtn" id="pmCancel"${done ? " disabled" : ""}>Cancel</button></div></div>`;
      $("#pmClose", w.body).onclick = () => w.close();
      $("#pmCancel", w.body).onclick = async () => {
        if ((await UI.askBox("Canceling the Program Manager while transmitting information may produce unexpected results. Do you still wish to cancel the Program Manager?", ["Yes", "No"], "Autosend Cancel Warning")) === "Yes") { cancelled = true; okAll = false; }
      };
    }
    (async () => {
      for (let i = 0; i < acts.length; i++) {
        if (cancelled) break;
        state[i] = "run"; log.push(`${stamp()}: Running action: ${acts[i].name}`); draw();
        await new Promise((r) => setTimeout(r, 250));
        let err;
        try { err = await acts[i].fn(); } catch (e) { err = String(e.message || e); }
        if (!err) { state[i] = "ok"; log.push(`${stamp()}: ${acts[i].name}: OK`); draw(); continue; }
        state[i] = "fail"; log.push(`${stamp()}: ${acts[i].name}: FAILED ${err}`); draw();
        const a = await UI.askBox(`${acts[i].name} FAILED\n${err}`, ["Retry Action", "Skip & Continue", "Cancel"], "Action Failed");
        if (a === "Retry Action") { i--; continue; }
        if (a === "Skip & Continue") { state[i] = "skip"; okAll = false; continue; }
        cancelled = true; okAll = false;
        UI.infoBox("The send was cancelled. Use the Coversheet's Resend menu to send it again.", "Autosend Cancel Warning", "warn");
        break;
      }
      done = true;
      draw();
      if (okAll && !cancelled) resolve(true);
    })();
  });
}

/* -------- coversheet views */

async function viewWeather(apt) {
  let metar = "", taf = "";
  try { metar = (await (await fetch(`https://metar.vatsim.net/metar.php?id=${encodeURIComponent(apt)}`)).text()).trim(); } catch (_) {}
  try { taf = (await (await fetch(`https://aviationweather.gov/api/data/taf?ids=${encodeURIComponent(apt)}`)).text()).trim(); } catch (_) {}
  UI.textBox("View Weather", `METAR\n${metar || apt + " METAR UNAVAILABLE"}\n\nTAF\n${taf || apt + " TAF UNAVAILABLE"}`);
}
function programResults(run) {
  const m = run.model, b = run.prev || { min: 0, avg: 0, max: 0, total: 0 };
  const stack = m.flights.filter((r) => r.cta >= run.params.end).length;
  const ctl = m.flights.filter((r) => !r.exempt);
  const after = { min: ctl.length ? Math.min(...ctl.map((r) => r.delayMin)) : 0, avg: m.avgDelayMin, max: m.maxDelayMin, total: m.totalDelayMin };
  const row = (l, k) => `<tr><td>${l}</td><td class="r">${b[k]}</td><td class="r">${after[k]}</td><td class="r">${after[k] - b[k]}</td></tr>`;
  UI.dialog({ title: "View Program Results", w: 480, html: `<fieldset class="jgrp"><legend>Flight Metrics</legend><table class="jtable"><thead><tr><th>Metric</th><th>Number of Flights</th></tr></thead><tbody>
    <tr><td>Total Flights</td><td class="r">${m.flights.length}</td></tr><tr><td>Total Affected Flights</td><td class="r">${ctl.length}</td></tr><tr><td>Flights in Stack</td><td class="r">${stack}</td></tr></tbody></table></fieldset>
    <fieldset class="jgrp"><legend>Delay Metrics</legend><table class="jtable"><thead><tr><th>Metric</th><th>Before</th><th>After</th><th>Difference</th></tr></thead><tbody>
    ${row("Minimum Delay (Minutes)", "min")}${row("Average Delay (Minutes)", "avg")}${row("Maximum Delay (Minutes)", "max")}<tr><td colspan="4">&nbsp;</td></tr>${row("Total Delay (Minutes)", "total")}</tbody></table></fieldset>`, buttons: [{ label: "Close", def: true }] });
}
/** View Delay Assignments (Figure 3-82): quarter-hour bins of the program. */
export function delayAssignmentRows(run) {
  const P = run.params, m = run.model;
  const out = [];
  const hours = F.programHours(P.start, P.end);
  hours.forEach((h, i) => {
    for (let q = 0; q < 4; q++) {
      const t0 = h + q * Q, t1 = t0 + Q;
      const inQ = (t) => t >= t0 && t < t1;
      const ctl = m.flights.filter((r) => !r.exempt && inQ(r.eta));
      const pr = +run.p.rates[i] || 0, pu = +run.p.popups[i] || 0, rs = +run.p.reserve[i] || 0;
      out.push({
        day: q === 0 ? F.ddSlashHhmm(h) : "", time: `${String(q * 15).padStart(2, "0")} - ${String(q * 15 + 14).padStart(2, "0")}`,
        avg: ctl.length ? Math.round(ctl.reduce((s, r) => s + r.delayMin, 0) / ctl.length) : 0, tgt: run.type === "GDP-UDP" ? Math.round((ctl.length ? ctl.reduce((s, r) => s + r.delayMin, 0) / ctl.length : 0) * P.dasMult) : "-",
        orig: run.model.flights.filter((r) => inQ(r.eta)).length, unassigned: (m.unassigned || []).filter(inQ).length,
        prQ: splitQuarters(pr)[q], prH: q === 0 ? pr : "", puQ: run.type === "GDP-DAS" ? (P.popupQ[h] || splitQuarters(pu))[q] : "-", puH: q === 0 && run.type === "GDP-DAS" ? pu : "",
        rsQ: run.type === "GDP-UDP" ? Math.round((rs / 4) * 10) / 10 : "-", rsH: q === 0 && run.type === "GDP-UDP" ? rs : "",
      });
    }
  });
  return out;
}
function delayAssignments(run) {
  const rows = delayAssignmentRows(run);
  UI.dialog({ title: "View Delay Assignments", w: 860, html: `<div style="max-height:60vh;overflow:auto"><table class="jtable"><thead>
    <tr><th colspan="2">ETA</th><th colspan="2">Delay</th><th>Demand</th><th>Slots</th><th colspan="2">Program Rate</th><th colspan="2">Pop-Ups</th><th colspan="2">Reserved</th></tr>
    <tr><th>Day/Hour</th><th>Time</th><th>Avg.</th><th>Tgt.</th><th>Orig</th><th>Unassigned</th><th>Qtrly.</th><th>Hrly.</th><th>Qtrly.</th><th>Hrly.</th><th>Qtrly.</th><th>Hrly.</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td>${r.day}</td><td>${r.time}</td><td class="r">${r.avg}</td><td class="r">${r.tgt}</td><td class="r">${r.orig}</td><td class="r">${r.unassigned}</td><td class="r">${r.prQ}</td><td class="r">${r.prH}</td><td class="r">${r.puQ}</td><td class="r">${r.puH}</td><td class="r">${r.rsQ}</td><td class="r">${r.rsH}</td></tr>`).join("")}</tbody></table></div>`, buttons: [{ label: "Close", def: true }] });
}
/** FADT: the flight file sent to the hub (one line per flight with its control times). */
export function fadtText(run) {
  const m = run.model;
  const lines = [`FADT ${app ? app.bare(run.apt) : run.apt} ${covType(run.type)} ${run.proposed ? "PROPOSED" : "ACTUAL"} ${F.ddSlashHhmm(run.dataTime)}Z`, `PROGRAM ${F.ddSlashHhmm(run.params.start)} - ${F.ddSlashHhmm(run.params.end)}`, "",
    "ACID      ORIG  DCENTR  ETD      CTD      ETA      CTA      DELAY  CTL_TYPE  EXEMPT"];
  for (const r of m.flights) lines.push(`${r.cs.padEnd(9)} ${String(r.dep || "").replace(/^K/, "").padEnd(5)} ${String(r.depCenter || "").padEnd(7)} ${F.ddSlashHhmm(r.etd) || "-------"}  ${r.edct ? F.ddSlashHhmm(r.edct) : "-------"}  ${F.ddSlashHhmm(r.eta) || "-------"}  ${F.ddSlashHhmm(r.cta) || "-------"}  ${String(r.delayMin).padStart(5)}  ${String(r.control).padEnd(8)}  ${r.exempt ? r.reason : ""}`);
  if (m.unassigned?.length) { lines.push("", "UNASSIGNED_SLOTS"); for (const t of m.unassigned) lines.push(F.ddSlashHhmm(t)); }
  return lines.join("\n");
}
function analysisWindow(run) {
  const m = run.model;
  const st = F.carrierStats(m.flights);
  const tot = st.reduce((a, o) => ({ flights: a.flights + o.flights, controlled: a.controlled + o.controlled, total: a.total + o.total }), { flights: 0, controlled: 0, total: 0 });
  const prevBy = {};
  for (const r of run.model.flights) { const was = r.was != null && r.was > 1e11 ? Math.round((r.was - r.eta) / MIN) : r.ctd ? r.edctDelay || 0 : 0; prevBy[r.carrier] = (prevBy[r.carrier] || 0) + (r.exempt ? 0 : was); }
  const summary = st.map((o) => `<tr><td>${esc(o.carrier)}</td><td class="r">${o.flights}</td><td class="r">${o.controlled}</td><td class="r">${prevBy[o.carrier] || 0}</td><td class="r">${o.controlled ? Math.round((prevBy[o.carrier] || 0) / o.controlled) : 0}</td><td class="r">${o.total}</td><td class="r">${o.avg}</td><td class="r">${o.total - (prevBy[o.carrier] || 0)}</td><td class="r">${o.avg - (o.controlled ? Math.round((prevBy[o.carrier] || 0) / o.controlled) : 0)}</td></tr>`).join("");
  const det = m.flights.map((r) => `<tr><td>${r.exempt ? "exmp" : r.active ? "arbn" : "ctld"}</td><td>${esc(r.major || r.carrier || "")}</td><td>${esc(r.cs)}</td><td>${esc(app.bare(r.dep))}</td><td>${esc(r.depCenter || "")}</td><td>${F.ddSlashHhmm(r.igtd)}</td><td>${F.ddSlashHhmm(r.igta)}</td><td>${F.ddSlashHhmm(r.betd)}</td><td>${F.ddSlashHhmm(r.beta)}</td><td>${F.ddSlashHhmm(r.edct)}</td><td>${F.ddSlashHhmm(r.cta)}</td><td class="r">${r.delayMin}</td></tr>`).join("");
  UI.dialog({ title: `${app.bare(run.apt)} ${covType(run.type)} Analysis Report`, w: 900, html: `<div style="max-height:64vh;overflow:auto;font:11px Tahoma">
    <b>${esc(app.bare(run.apt))} ${isGdp(run.type) ? "GDP" : covType(run.type)} Analysis Report</b><br>ADL_TIME ${F.ddSlashHhmm(run.dataTime)} &nbsp; REPORT_TIME ${F.ddSlashHhmm(Date.now())} &nbsp; EVENT_START_TIME ${F.ddSlashHhmm(run.params.start)} &nbsp; EVENT_END_TIME ${F.ddSlashHhmm(run.params.end)}<br><br>
    <b>AIRLINE SUMMARY</b><table class="jtable"><thead><tr><th>AOC</th><th>Flights</th><th>Controlled Flights</th><th>Total Delay Before</th><th>Ave Delay Before</th><th>Total Delay After</th><th>Ave Delay After</th><th>Total Delay Diff</th><th>Ave Delay Diff</th></tr></thead>
    <tbody>${summary}<tr><td><b>Total</b></td><td class="r">${tot.flights}</td><td class="r">${tot.controlled}</td><td></td><td></td><td class="r">${tot.total}</td><td></td><td></td><td></td></tr></tbody></table><br>
    <b>START_FLIGHT_DETAILS</b><table class="jtable"><thead><tr><th>Category</th><th>MAJOR</th><th>ACID</th><th>ORIG</th><th>DCENTR</th><th>IGTD</th><th>IGTA</th><th>BETD</th><th>BETA</th><th>CTD</th><th>CTA</th><th>DELAY</th></tr></thead><tbody>${det}</tbody></table></div>`,
    buttons: [{ label: "Save", act: () => { UI.download(`anal.${app.bare(run.apt).toLowerCase()}.csv`, ["ACID,ORIG,DCENTR,ETD,CTD,ETA,CTA,DELAY,CONTROL", ...m.flights.map((r) => [r.cs, r.dep, r.depCenter, F.ddSlashHhmm(r.etd), F.ddSlashHhmm(r.edct), F.ddSlashHhmm(r.eta), F.ddSlashHhmm(r.cta), r.delayMin, r.control].join(","))].join("\n"), "text/csv"); return false; } }, { label: "Close", def: true }] });
}
function carrierWindow(run) {
  const st = F.carrierStats(run.model.flights);
  UI.dialog({ title: `Carrier Statistics: ${app.bare(run.apt)}`, w: 560, html: `<div style="max-height:60vh;overflow:auto">${UI.tableHtml([{ id: "carrier", label: "Carrier" }, { id: "flights", label: "Flights", align: "r" }, { id: "controlled", label: "Controlled", align: "r" }, { id: "exempt", label: "Exempt", align: "r" }, { id: "total", label: "Total Delay", align: "r" }, { id: "avg", label: "Avg Delay", align: "r" }, { id: "max", label: "Max Delay", align: "r" }], st)}</div>`, buttons: [{ label: "Close", def: true }] });
}
function coversheetText(run, num) {
  const P = run.params;
  return [`${app.bare(run.apt)} / ${covType(run.type)} / ${run.proposed ? "PROPOSED" : "ACTUAL"}`, `Start ${F.ddhhmm(P.start)}  End ${F.ddhhmm(P.end)}  Model Time ${F.ddhhmm(run.dataTime)}`,
    isGdp(run.type) ? `Program Rate: ${run.p.rates.join(" ")}` : "", `Scope: ${F.scopeText(run.p.scope)}`, `Impacting Condition: ${condition(run)}`, "", advisoryText(run, num || 0, run.sentAt || Date.now()), "", fadtText(run)].filter((x) => x !== "").join("\n");
}
function openCoversheetFile(apt) {
  const files = app.S.coversheets.filter((f) => f.apt === apt);
  UI.dialog({ title: "Open Coversheet", w: 600, html: `<div class="tree" style="height:260px">${files.length ? files.map((f, i) => `<div class="tn" data-i="${i}">&#128196; ${esc(f.name)}</div>`).join("") : '<div class="tn note">No coversheets for this element yet.</div>'}</div>`,
    onOpen: (d) => { for (const n of $$("[data-i]", d.body)) { n.onclick = () => { $$(".tn", d.body).forEach((x) => x.classList.remove("sel")); n.classList.add("sel"); }; n.ondblclick = () => { d.close(); const f = files[+n.dataset.i]; UI.textBox(f.name, f.text); }; } },
    buttons: [{ label: "Open", def: true, act: (d) => { const n = $(".tn.sel", d.body); if (n) { const f = files[+n.dataset.i]; setTimeout(() => UI.textBox(f.name, f.text), 0); } } }, { label: "Cancel" }] });
}

/* ---------------------------------------------------------------- ECR */

function openEcr(apt, mode, opts = {}) {
  const st = { sel: opts.cs || null, mode: "unlimited", ertd: "", ctd: "" };
  return UI.openWindow({
    id: `ecr|${apt}`, icon: "&#9201;", w: 760, h: 480, x: 200, y: 150, data: { kind: "ecr", apt, mode: "LIVE" },
    menus: (w) => [{ label: "File", items: [{ label: "Print", act: () => UI.printHtml(w.title, w.body.innerHTML) }, { label: "Close", act: () => w.close() }] }, { label: "Help", items: [{ label: "ECR", act: () => UI.infoBox("EDCT Change Request: select a controlled flight, enter its Earliest Runway Time of Departure (ERTD) and Update: Unlimited Delay gives it the first open arrival slot at or after its new arrival time; Limited Delay keeps it at or before its current CTA when possible; Specify sets the CTD you type. Release takes the flight out of the program. The change goes to the hub at once (every VATFLOW page).", "ECR") }] }],
    render: (w) => renderEcr(w, apt, st),
  });
}
function renderEcr(w, apt, st) {
  w.setTitle(app.title("ECR", apt, "LIVE"));
  const g = actualOf(apt, "gdp");
  if (!g) { w.body.innerHTML = `<div class="note" style="padding:20px">${esc(app.bare(apt))} has no actual GDP: ECR is only available for a controlled element.</div>`; return; }
  const rows = app.rows(apt).filter((r) => g.adv.edcts && g.adv.edcts[r.cs] != null);
  const sel = rows.find((r) => r.cs === st.sel);
  const cols = [{ id: "acid", label: "ACID" }, { id: "orig", label: "ORIG", fmt: (r) => app.bare(r.orig) }, { id: "etd", label: "ETD", fmt: (r) => r.etdPre + F.ddSlashHhmm(r.etd) }, { id: "ctd", label: "CTD", fmt: (r) => F.ddSlashHhmm(+g.adv.edcts[r.cs]) },
    { id: "cta", label: "CTA", fmt: (r) => F.ddSlashHhmm(r.cta) }, { id: "dla", label: "DELAY", align: "r", fmt: (r) => g.adv.dla?.[r.cs] ?? "" }, { id: "ctl", label: "CTL_TYPE", fmt: (r) => r.ctlType || "" }, { id: "rev", label: "REV", fmt: (r) => (g.adv.revised?.[r.cs] ? "Y" : "") }];
  w.body.innerHTML = `<div class="fill"><div class="hdrBig">${esc(app.header(apt))}</div>
    <div style="display:flex;flex:1;min-height:0;gap:6px;padding:4px">
      <div class="grow" style="border:1px solid #888">${UI.tableHtml(cols, rows.sort((a, b) => +g.adv.edcts[a.cs] - +g.adv.edcts[b.cs]), { rowCls: (r) => (r.cs === st.sel ? "sel" : ""), rowAttr: (r) => `data-cs="${esc(r.cs)}"` })}</div>
      <fieldset class="jgrp" style="width:270px;margin:0"><legend>EDCT Update</legend>
        ${sel ? `<div class="jrow"><b>${esc(sel.cs)}</b> ${esc(app.bare(sel.orig))} &rarr; ${esc(app.bare(apt))}</div>
        <div class="jrow">Current CTD ${F.ddSlashHhmm(+g.adv.edcts[sel.cs])} &nbsp; CTA ${F.ddSlashHhmm(sel.cta)}</div>
        <div class="jrow">ERTD <input class="jin" id="ecErtd" style="width:70px" placeholder="ddhhmm" value="${esc(st.ertd)}"></div>
        <div><label><input type="radio" name="ecm" value="unlimited"${st.mode === "unlimited" ? " checked" : ""}> Unlimited Delay</label></div>
        <div><label><input type="radio" name="ecm" value="limited"${st.mode === "limited" ? " checked" : ""}> Limited Delay</label></div>
        <div><label><input type="radio" name="ecm" value="specify"${st.mode === "specify" ? " checked" : ""}> Specify CTD</label> <input class="jin" id="ecCtd" style="width:70px" value="${esc(st.ctd)}"${st.mode === "specify" ? "" : " disabled"}></div>
        <div class="jrow" style="margin-top:8px"><button class="jbtn" id="ecUpd">Update</button><button class="jbtn" id="ecRel">Release</button></div>
        <div class="note" id="ecOut"></div>` : '<div class="note">Select a controlled flight.</div>'}
      </fieldset></div>
    <div class="foot">Total controlled flights: ${rows.length}</div></div>`;
  for (const tr of $$("tr[data-cs]", w.body)) tr.onclick = () => { st.sel = tr.dataset.cs; st.ertd = ""; w.render(); };
  if (!sel) return;
  for (const r of $$('[name="ecm"]', w.body)) r.onchange = () => { st.mode = r.value; w.render(); };
  $("#ecErtd", w.body).onchange = (e) => { st.ertd = e.target.value; };
  const ctdIn = $("#ecCtd", w.body); if (ctdIn) ctdIn.onchange = (e) => { st.ctd = e.target.value; };
  $("#ecUpd", w.body).onclick = async () => {
    const block = app.issueBlock(apt);
    if (block) { UI.infoBox(block, "FSM Error", "error"); return; }
    const t = ecrTime(g, sel, st);
    if (typeof t === "string") { UI.infoBox(t, "FSM Error", "error"); return; }
    const dla = sel.etd != null ? Math.max(0, Math.round((t - sel.etd) / MIN)) : 0;
    const r = await sendEdct(g.adv.id, sel.cs, t, dla);
    $("#ecOut", w.body).textContent = r.ok ? `${sel.cs} CTD ${F.ddSlashHhmm(t)}Z UPDATED` : r.error;
  };
  $("#ecRel", w.body).onclick = async () => {
    const block = app.issueBlock(apt);
    if (block) { UI.infoBox(block, "FSM Error", "error"); return; }
    if ((await UI.askBox(`Release ${sel.cs} from the ${app.bare(apt)} GDP? It may depart at its own time.`, ["Release", "Cancel"])) !== "Release") return;
    const r = await sendEdct(g.adv.id, sel.cs, 0, 0);
    if (r.ok) { st.sel = null; w.render(); } else UI.infoBox(r.error, "FSM Error", "error");
  };
}
/** The new CTD for an ECR request: Unlimited (first open slot), Limited (no later than the CTA), Specify. */
function ecrTime(g, r, st) {
  const now = Date.now();
  if (st.mode === "specify") { const t = F.parseDdhhmm(st.ctd, now); return t && t > now - 5 * MIN ? t : "Enter a valid CTD (ddhhmm or hhmm)."; }
  const ertd = st.ertd ? F.parseDdhhmm(st.ertd, now) : Math.max(now, r.etd ?? now);
  if (!ertd) return "Enter the ERTD (ddhhmm or hhmm).";
  const ete = r.ete ?? 60;
  const erta = ertd + ete * MIN;
  const gt = g.adv.gdt || {};
  const slots = F.buildSlots({ start: +(gt.start || g.start), end: +(gt.end || g.end), rates: gt.rates || [Dm.aarFor(g.adv.apt)] }).map((s) => s.t);
  const used = new Set();
  for (const x of app.rows(g.adv.apt)) if (x.cs !== r.cs && x.cta) used.add(Math.round(x.cta / MIN));
  const open = slots.filter((t) => t >= erta - 59e3 && !used.has(Math.round(t / MIN)));
  let cta = open[0] ?? erta;
  if (st.mode === "limited" && r.cta && cta > r.cta) cta = Math.max(erta, r.cta);
  return Math.max(ertd, cta - ete * MIN);
}
async function sendEdct(id, cs, t, dla) {
  if (!(D.ws && D.ws.readyState === 1 && D.cc.ok)) return { ok: false, error: "ECR needs the VATFLOW hub (offline)." };
  const ack = await Dm.ccSend({ type: "cc-edct", id, cs, t, dla });
  return ack.ok ? { ok: true } : { ok: false, error: Dm.CC_ERRORS[ack.error] || ack.error || "refused" };
}

/* ---------------------------------------------------------------- register */

const CSS = `
.gdtFrame { flex: 1; min-height: 0; display: flex; flex-direction: column; margin: 0 4px 4px; border: 8px solid transparent; }
.gdtFrame.dirty { border-color: #ff0000; background: #ff0000; }
.gdtFrame .jtabs { background: var(--panel); }
.gdtTabBody { flex: 1; overflow: auto; background: var(--panel); padding: 2px 2px 8px; }
.gslide { flex: 1; min-width: 120px; }
.gruler { display: flex; justify-content: space-between; font: bold 9px Tahoma; color: #333; padding: 0 6px 2px 0; }
.gridWrap { overflow-x: auto; border: 1px solid #888; background: #fff; }
.gtab { border-collapse: collapse; font: bold 11px Tahoma; }
.gtab th { background: var(--panel); padding: 1px 3px; text-align: right; white-space: nowrap; border: 1px solid #aaa; }
.gtab th.in { background: #c8d8ff; }
.gtab td { border: 1px solid #ccc; padding: 0; text-align: center; min-width: 28px; background: #fff; }
.gtab td.cy, .gtab td.cy input { background: #00ffff; }
.gtab td.q15, .gtab td.q15 input { background: #00ff00; }
.gtab td.gdtNa { color: #666; }
.gcell { width: 30px; border: 0; text-align: center; font: bold 11px Tahoma; background: transparent; padding: 1px 0; }
.gopts { display: grid; grid-template-columns: auto 1fr; gap: 3px 8px; align-items: center; }
.gopts > label { text-align: right; }
.ctrGrid { display: grid; grid-template-columns: repeat(5, 1fr); gap: 1px 6px; }
.gsep { height: 1px; background: #888; margin: 4px 0; border-bottom: 1px solid #fff; }
fieldset.jgrp.dis > legend { color: var(--dis); }
.dgLeg { width: 236px; flex: none; }
.dgRow { display: flex; align-items: center; gap: 3px; padding: 1px 0; }
.dgRow .dgL { flex: 1; }
.dgRow .dgV { width: 62px; background: #fff; border: 1px solid #888; text-align: right; padding: 0 3px; }
.dot { display: inline-block; width: 9px; height: 9px; border-radius: 50%; border: 1px solid #000; vertical-align: -1px; }
.dbcKey { cursor: pointer; display: inline-block; width: 12px; }
.covHead { display: flex; align-items: center; gap: 6px; margin: 8px 2px 2px; font-weight: bold; }
`;

export function register(a) {
  app = a; UI = a.UI; Dm = a.Dm; D = a.D; esc = UI.esc; $ = UI.$; $$ = UI.$$;
  if (!document.getElementById("fsm-gdt-css")) { const st = document.createElement("style"); st.id = "fsm-gdt-css"; st.textContent = CSS; document.head.appendChild(st); }
  app.defineComponent("gdtSetup", { label: "GDT Setup", open: (apt, mode, opts) => openSetup(apt, mode, opts) });
  app.defineComponent("gdtMap", { label: "GDT Map", open: (apt, mode, opts) => openGdtMap(apt, opts) });
  app.defineComponent("dataGraph", { label: "Data Graph", open: (apt, mode, opts) => openDataGraph(apt, opts) });
  app.defineComponent("demand", { label: "Demand by Center", open: (apt) => openDemand(apt) });
  app.defineComponent("demandByCenter", { label: "Demand by Center", open: (apt) => openDemand(apt) });
  app.defineComponent("ecr", { label: "ECR", open: (apt, mode, opts) => openEcr(apt, mode, opts) });
  // A GDT session follows the hub: an issued actual program becomes the base of the next revision.
  // Airport database / neighbours loaded: the element's centre and the map's airports become known.
  app.on((what) => {
    if (what !== "nav" && what !== "neighbors") return;
    for (const s of Object.values(app.gdt)) { const was = s.center; ensureCenter(s); if (was !== s.center || what === "nav") renderGdt(s.apt); }
  });
}

/** For tests: the pure parts with a stand-in app. */
export const _test = { setApp: (a) => { app = a; UI = a.UI; Dm = a.Dm; D = a.D; }, coreParams, newSession, model, defaults, buildActions, advisoryText, gdtPayload };
