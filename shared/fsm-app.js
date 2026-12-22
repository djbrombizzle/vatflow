/**
 * VATFLOW FSM (fsm.html): the Flight Schedule Monitor in its own browser tab, modelled on the TFMS FSM
 * client (FSM User's Guide v13.0). This module is the shell: the Control Panel (menus, toolbar, data
 * set shortcut buttons, status line, Alerts), Open Data Set, the Map, the TFMS Tools / Utilities /
 * Window / Help menus, the component registry and the sync with the Command Center tab.
 *
 * Components register with app.defineComponent(kind, def) (fsm-monitor.js: Time Line, Bar Graph,
 * Flight List, Flight Info/Detail, Search By Callsign; fsm-gdt.js: GDT Setup, Data Graph, Demand By
 * Center, Coversheet, Program Manager; fsm-reports.js: the Reports menu).
 *
 * Sync: programs are issued through the VATFLOW hub (cc-add, cc-end), so the Command Center's OIS,
 * EDCT list and ground stops follow. The Command Center and this tab also talk over the
 * BroadcastChannel "vatflow-fsm": {t:"open", apt} opens a data set here ({t:"open-ack"} answers),
 * {t:"ping"}/{t:"pong"}, and without the hub {t:"adv-local", advisory} hands a program to the
 * Command Center's local advisories ({t:"advs?"} / {t:"advs", list} share them back).
 */
import * as CC from "./command-center.js";
import * as F from "./fsm-core.js";
import * as Dm from "./fsm-data.js";
import * as UI from "./fsm-ui.js";
import { createMap } from "./fsm-map.js";
import { initVatflowAuth, isSignedIn, canFullControl, canEditAirport, authStatusLabel } from "./vatflow-auth.js";

const { esc, $, $$ } = UI;
const D = Dm.D;
const LS = "vatflow.fsm.v1";
const MIN = 60e3, HOUR = 3600e3;
export const VERSION = "13.0-V";

const DEFAULTS = {
  shortcuts: [],                         // [{apt, mode}] data set shortcut buttons
  active: null,                          // {apt, mode}
  openWith: { timeLine: true, flightList: false, barGraph: true, ecr: false },
  odsSort: "apt",
  myAirports: [],                        // added to Monitored Live
  alertsSeen: {},                        // advisory id → true
  comp: {},                              // per component kind options
  modelRate: {},                         // apt → {hourMs: rate}  (Utilities > Model Program Rate)
  adaptations: {},                       // name → [{kind, apt, mode, x, y, w, h}]
  coversheets: [],                       // saved coversheets (View File / File > Open Coversheet)
  subsOff: {},                           // apt → true (EDCT SUB OFF)
  mapProj: "CONUS",
  mapAuto: { apt: true },
};

function load() {
  try {
    const o = JSON.parse(localStorage.getItem(LS) || "{}");
    return { ...structuredClone(DEFAULTS), ...o, openWith: { ...DEFAULTS.openWith, ...(o.openWith || {}) } };
  } catch (_) { return structuredClone(DEFAULTS); }
}

/* ---------------------------------------------------------------- the app object */

export const app = {
  S: load(),
  D, F, CC, UI, Dm,
  comps: new Map(),
  gdt: {},             // apt → GDT session (fsm-gdt.js)
  listeners: new Set(),
  now: () => Date.now(),
  save() { try { localStorage.setItem(LS, JSON.stringify(app.S)); } catch (_) {} },

  /** Notify components: what = "feed" | "hub" | "cc" | "auth" | "model" | "tick" | "select". */
  on(fn) { app.listeners.add(fn); return () => app.listeners.delete(fn); },
  emit(what, detail) {
    for (const fn of app.listeners) { try { fn(what, detail); } catch (e) { console.error(e); } }
    if (what !== "select") renderAll(what);
  },

  /** The ADL time: when the VATSIM data feed was last updated. */
  adl: () => D.feedAt || Date.now(),
  /** Data older than 11 minutes is stale (red header, Time Line Section 3.5). */
  stale: () => !D.feedAt || Date.now() - D.feedAt > 11 * MIN,
  bare: (apt) => String(apt || "").replace(/^K(?=[A-Z0-9]{3}$)/, ""),
  norm: (apt) => CC.normApt(String(apt || "").toUpperCase().trim()),

  /** "Bar Graph: ATL 19/0000 LIVE"; GDT and historical titles carry the date: "GDT Setup: BOS 2014/Jun/20 1820 GDT". */
  title(label, apt, mode = "LIVE") {
    const t = app.adl();
    if (mode === "GDT") {
      const d = new Date(app.gdt[apt]?.dataTime || t);
      const mon = d.toLocaleString("en-US", { month: "short", timeZone: "UTC" });
      return `${label}: ${app.bare(apt)} ${d.getUTCFullYear()}/${mon}/${String(d.getUTCDate()).padStart(2, "0")} ${F.hhmm(+d)} GDT`;
    }
    return `${label}: ${app.bare(apt)} ${F.ddSlashHhmm(t)} ${mode}`;
  },
  /** "ATL   01/19/2010   00:00Z" component header. */
  header(apt) {
    const t = app.adl(), d = new Date(t);
    const p2 = (n) => String(n).padStart(2, "0");
    return `${app.bare(apt)}\u2003${p2(d.getUTCMonth() + 1)}/${p2(d.getUTCDate())}/${d.getUTCFullYear()}\u2003${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}Z`;
  },

  /**
   * All records for an element: arrivals and departures (fsm-data elementFlights), landed arrivals
   * (status ARR) and cancelled / dropped-out flights (status CNX). Cached per data tick.
   */
  rows(apt) {
    const key = `${apt}|${D.feedAt}|${hubTick}|${ccTick}`;
    const c = rowCache.get(apt);
    if (c && c.key === key) return c.rows;
    const now = Date.now();
    const rows = [...Dm.elementFlights(apt, now), ...Dm.landedFor(apt), ...Dm.cnxFor(apt)];
    rowCache.set(apt, { key, rows });
    return rows;
  },
  arrivals: (apt) => app.rows(apt).filter((r) => r.kind === "arr"),
  departures: (apt) => app.rows(apt).filter((r) => r.kind === "dep"),

  /** Programs (actual and proposed GDP and GS) for an element: [{kind, proposed, start, end, adv, label}]. */
  programs(apt, now = Date.now()) {
    return Dm.programsFor(apt, now).map((a) => ({
      kind: a.kind, proposed: !!a.proposed, adv: a, id: a.id,
      start: +(a.gdt?.start || a.gdp?.start || a.start || a.at || now), end: +a.until,
      type: a.gdt?.type || (a.kind === "gs" ? "GS" : "GDP-DAS"),
      label: `${a.kind === "gs" ? "GS" : "GDP"} ${a.proposed ? "PROPOSED" : "ACTUAL"}`,
    })).sort((x, y) => x.start - y.start);
  },
  actualProgram: (apt) => app.programs(apt).find((p) => !p.proposed) || null,
  /** Program rate in force for an hour: the actual GDP's rate, else the ADL AAR. */
  aar(apt, hourMs) {
    const g = app.programs(apt).find((p) => p.kind === "gdp" && !p.proposed);
    const gdt = g?.adv?.gdt;
    if (gdt && gdt.rates && hourMs >= Math.floor(gdt.start / HOUR) * HOUR && hourMs < gdt.end) {
      const i = Math.floor((hourMs - Math.floor(gdt.start / HOUR) * HOUR) / HOUR);
      if (gdt.rates[i] != null) return +gdt.rates[i];
    }
    if (g?.adv?.gdp?.aar && hourMs >= g.start && hourMs < g.end) return +g.adv.gdp.aar;
    return Dm.aarFor(apt);
  },
  adr: (apt) => Dm.adrFor(apt),
  /** Model Program Rate (Utilities): a dashed line on the Bar Graph; defaults to the AAR. */
  modelRate(apt, hourMs) {
    const m = app.S.modelRate[apt];
    if (m && m[hourMs] != null) return +m[hourMs];
    if (m && m.all != null) return +m.all;
    return null;
  },

  /** The GDT view of an element when GDT mode is on: {session, model, byCs: Map(cs → model row)} or null. */
  gdtView(apt) {
    const s = app.gdt[apt];
    if (!s || !s.model) return null;
    if (s._viewFor !== s.model) { s._view = new Map(s.model.flights.map((r) => [r.cs, r])); s._viewFor = s.model; }
    return { session: s, model: s.model, byCs: s._view, params: s.params };
  },

  /** Register a component kind. def: {label, gdtLabel, w, h, open(apt, mode, opts) → window} */
  defineComponent(kind, def) { app.comps.set(kind, def); },
  openComponent(kind, apt, mode = "LIVE", opts = {}) {
    const def = app.comps.get(kind);
    if (!def) { UI.infoBox(`${kind} is not available.`); return null; }
    return def.open(apt, mode, opts);
  },

  /** Selected data set (Control Panel shortcut buttons). */
  active: () => app.S.active,
  selectDataSet(apt, mode = "LIVE") {
    apt = app.norm(apt);
    if (!app.S.shortcuts.some((s) => s.apt === apt && s.mode === mode)) app.S.shortcuts.push({ apt, mode });
    app.S.active = { apt, mode };
    app.save();
    renderControlPanel();
    app.emit("select", { apt, mode });
  },
  removeDataSet(apt, mode) {
    app.S.shortcuts = app.S.shortcuts.filter((s) => !(s.apt === apt && s.mode === mode));
    if (app.S.active && app.S.active.apt === apt && app.S.active.mode === mode) app.S.active = app.S.shortcuts[0] || null;
    for (const w of UI.windows()) if (w.data.apt === apt && (w.data.mode || "LIVE") === mode) w.close();
    if (mode === "GDT") delete app.gdt[apt];
    app.save();
    renderControlPanel();
  },
  /** Open a data set with the Open With components (Open Data Set > OK). */
  openDataSet(apt, mode = "LIVE", openWith = app.S.openWith) {
    apt = app.norm(apt);
    if (!apt) return;
    app.selectDataSet(apt, mode);
    const desk = $("#fsmDesk");
    const W = desk.clientWidth, H = desk.clientHeight;
    const top = 128;
    const kinds = Object.entries(openWith).filter(([, on]) => on).map(([k]) => k);
    const n = kinds.length;
    kinds.forEach((k, i) => {
      if (k === "ecr" && !app.actualProgram(apt)) return;
      const geo = n === 1 ? { x: 0, y: top, w: W, h: H - top } : k === "timeLine" ? { x: 0, y: top, w: Math.round(W * 0.5), h: H - top } : { x: Math.round(W * 0.5), y: top + Math.round((H - top) * (i % 2 ? 0 : 0.5)) * 0, w: Math.round(W * 0.5), h: H - top };
      if (n >= 3 && k !== "timeLine") {
        const others = kinds.filter((x) => x !== "timeLine");
        const j = others.indexOf(k), hh = Math.round((H - top) / others.length);
        Object.assign(geo, { y: top + j * hh, h: hh });
      }
      app.openComponent(k, apt, mode, geo);
    });
  },

  /** Issue checks (the hub enforces the same): '' when allowed, else the reason. */
  issueBlock(apt) {
    if (!D.cc.ok && D.hubState !== "ok") return "";
    if (!isSignedIn()) return "Sign in with VATSIM (on any VATFLOW page) to issue programs.";
    if (!canFullControl()) return "Issuing programs needs a whitelisted VATFLOW account (TMU access).";
    if (apt && !canEditAirport(apt)) return `${app.bare(apt)} is outside your ARTCC scope.`;
    return "";
  },
  /** Send a program advisory: hub cc-add, or the Command Center tab's local advisories without the hub. */
  async sendAdvisory(advisory) {
    if (D.ws && D.ws.readyState === 1 && D.cc.ok) {
      const ack = await Dm.ccSend({ type: "cc-add", advisory });
      if (!ack.ok) return { ok: false, error: Dm.CC_ERRORS[ack.error] || `The hub refused the advisory (${ack.error || "error"})` };
      return { ok: true, id: ack.id, num: ack.num, via: "hub" };
    }
    const ch = Dm.getChannel();
    if (!ch) return { ok: false, error: "The VATFLOW hub is offline and this browser cannot reach the Command Center tab." };
    const adv = { id: "adv_" + Date.now(), at: Date.now(), ...advisory };
    ch.postMessage({ t: "adv-local", advisory: adv });
    localAdvs.unshift(adv);
    D.cc.advisories = [adv, ...D.cc.advisories];
    ccTick++;
    app.emit("cc");
    return { ok: true, id: adv.id, num: adv.num, via: "local" };
  },
  async endAdvisory(id) {
    if (D.ws && D.ws.readyState === 1 && D.cc.ok) {
      const ack = await Dm.ccSend({ type: "cc-end", id });
      return ack.ok ? { ok: true } : { ok: false, error: Dm.CC_ERRORS[ack.error] || ack.error };
    }
    Dm.getChannel()?.postMessage({ t: "adv-end", id });
    const a = D.cc.advisories.find((x) => x.id === id);
    if (a) { a.ended = Date.now(); a.until = Date.now(); }
    ccTick++;
    app.emit("cc");
    return { ok: true };
  },
  nextAdvisoryNumber: () => CC.nextAdvisoryNumber(Dm.advisories(), Date.now()),

  /** Tooltip under the pointer. */
  tip(text, ev) {
    const t = $("#tip");
    if (!text) { t.style.display = "none"; return; }
    t.textContent = text;
    t.style.display = "block";
    t.style.left = Math.min(ev.clientX + 12, innerWidth - t.offsetWidth - 4) + "px";
    t.style.top = Math.min(ev.clientY + 14, innerHeight - t.offsetHeight - 4) + "px";
  },
  /** Find a flight anywhere in the feed. */
  flight: (cs) => D.byCs.get(String(cs || "").toUpperCase()) || null,
  /** Flight Info for a callsign (fsm-monitor.js), in the element's context when known. */
  flightInfo(cs, apt, mode = "LIVE") { return app.openComponent("flightInfo", apt || app.S.active?.apt, mode, { cs }); },
  comp(kind) { return (app.S.comp[kind] = app.S.comp[kind] || {}); },
  /** Show a flight route on the Map window (fsm-map setRoute shape). */
  showRoute: (r) => showRouteOnMap(r),
};

const rowCache = new Map();
let hubTick = 0, ccTick = 0;
const localAdvs = [];

/* ---------------------------------------------------------------- rendering */

let renderTimer = 0;
function renderAll(what) {
  clearTimeout(renderTimer);
  renderTimer = setTimeout(() => {
    renderControlPanel();
    for (const w of UI.windows()) {
      if (w.el.classList.contains("min")) continue;
      if (w.o.static) continue;                  // dialogs that keep the data they opened with
      if (what === "tick" && w.o.noTick) continue;
      w.render();
    }
  }, 30);
}

/* ---------------------------------------------------------------- Control Panel */

const AUTH_HINT = "Sign in on any VATFLOW page (VATSIM) to issue programs; viewing needs no sign-in.";
function cpMenus() {
  const a = app.S.active;
  const hasDs = !!a;
  const live = hasDs && a.mode === "LIVE";
  const alerts = alertList();
  const unseen = alerts.filter((x) => !app.S.alertsSeen[x.id]);
  const rep = (id, label, o = {}) => ({ label, off: !hasDs || o.off, act: () => app.openComponent("report", a.apt, a.mode, { report: id }) });
  return [
    { label: "File", items: () => [
      { label: "Open Data Set", act: openDataSetWindow },
      "-",
      { label: "Load Adaptation", act: loadAdaptation, off: !Object.keys(app.S.adaptations).length },
      { label: "Save Adaptation", act: saveAdaptation },
      "-",
      { label: "Exit", act: async () => { if ((await UI.askBox("Exit FSM? This closes the FSM tab.", ["Exit", "Cancel"])) === "Exit") window.close(); } },
    ] },
    { label: "View", items: () => [
      { label: "Map", act: openMap },
      { label: "GDT Mode", off: !hasDs, act: () => gdtMode() },
      { label: "IPM Mode", act: ipmMode },
      { label: "Flight List", off: !hasDs, act: () => app.openComponent("flightList", a.apt, a.mode) },
    ] },
    { label: "Reports", items: () => [
      { label: "Counts", sub: [rep("countDemand", "By Demand"), rep("countCenter", "By Center"), rep("countCategory", "By Aircraft Category"), rep("countClass", "By Aircraft Class"),
        rep("countAfix", "By Arrival Fix"), rep("countDfix", "By Departure Fix"), rep("countUser", "By User"), rep("countUnassigned", "By Unassigned Slot")] },
      { label: "Compliance", sub: [rep("compCtd", "By CTD"), rep("compEte", "By ETE"), rep("compCta", "By CTA"), rep("compSpurious", "Spurious Flight"), rep("compCtf", "Cancel That Flew")] },
      { label: "Delay Histograms", sub: [rep("histProgram", "Program Delay"), rep("histAbsolute", "Absolute Delay")] },
      "-",
      rep("surfaceDelay", "Surface Delay"), rep("priority", "Priority Flights"), rep("tod", "Time Out Delay"), rep("toc", "Time Out Cancel"),
      rep("slotHold", "Slot Hold"), rep("subOpp", "Sub Opportunities"),
      { label: "Slot List", off: !hasDs, sub: [rep("slotCarrier", "By Carrier"), rep("slotCenter", "By Center")] },
      rep("carrierStats", "Carrier Statistics"), rep("dropOut", "Uncontrolled Drop Out"),
    ] },
    { label: "Alerts", items: () => alertMenu(alerts) },
    { label: "TFMS Tools", items: () => tfmsMenu(a) },
    { label: "Utilities", items: () => [
      { label: "Query Manager", key: "Ctrl+Q", act: () => app.openComponent("query", a?.apt, a?.mode || "LIVE") },
      { label: "Search By Callsign", key: "Ctrl+C", off: !hasDs, act: () => app.openComponent("search", a.apt, a.mode) },
      "-",
      { label: "Model Program Rate", off: !hasDs, sub: [{ label: "Specify", act: () => modelRateWindow(a.apt) }, { label: "Reset", act: () => { delete app.S.modelRate[a.apt]; app.save(); app.emit("model"); } }] },
      "-",
      { label: "Historical Pop-up Demand", off: !hasDs, act: () => popupDemandWindow(a.apt) },
      "-",
      { label: "View File", act: viewFile },
      "-",
      { label: "Set Time", off: true },
      { label: "Update", key: "Ctrl+U", off: true },
      "-",
      { label: "ECR", key: "Ctrl+R", off: !live || !app.actualProgram(a.apt), act: () => app.openComponent("ecr", a.apt, "LIVE") },
    ] },
    { label: "Window", items: () => [
      { label: "Hide All Windows", act: () => UI.windows().forEach((w) => w.id !== "cp" && w.minimize()) },
      { label: "Hide All Iconified Windows", act: () => { hideIconified = !hideIconified; renderTaskbar(); } },
      { label: "Cascade", act: UI.cascade },
      { label: "Tile", act: UI.tile },
      "-",
      ...UI.windows().map((w) => ({ label: w.title || w.id, chk: w.el.classList.contains("active"), act: () => w.restore() })),
    ] },
    { label: "Help", items: () => [
      { label: "Event Guide (new tab)", act: () => window.open("fsm-guide.html", "vatflow-fsm-guide") },
      "-",
      { label: "FSM", act: helpWindow },
      { label: "ADL Data Elements", act: adlElementsWindow },
      { label: "Show Configuration", act: configWindow },
      "-",
      { label: "About FSM", act: () => UI.infoBox(`FSM - Flight Schedule Monitor (VATFLOW)\nVersion ${VERSION}\n\nA VATSIM version of the TFMS FSM client, modelled on the FSM User's Guide, Release 13.0. Programs issued here are shared through the VATFLOW hub with the Command Center, Airport TMU, EDST and pilot pages.\n\nNot for real-world use.`, "About FSM") },
    ] },
  ];
}

function renderControlPanel() {
  const w = UI.getWindow("cp");
  if (!w) return;
  const a = app.S.active;
  const unseen = alertList().filter((x) => !app.S.alertsSeen[x.id]).length;
  w.setMenus(cpMenus());
  const alertMb = [...w.menuEl.children].find((x) => x.textContent === "Alerts");
  if (alertMb) alertMb.classList.toggle("alert", unseen > 0);
  const hasDs = !!a;
  const ecr = hasDs && a.mode === "LIVE" && !!app.actualProgram(a.apt);
  const gdtOn = hasDs && a.mode === "GDT";
  const fsm = D.feedState === "ok" ? "ADL_MGR" : '<span class="bad">ADL_MGR</span>';
  const hub = D.hubState === "ok" ? "FSM_MGR,HIST_MGR" : '<span class="bad">FSM_MGR(offline)</span>';
  const cc = D.cc.ok ? "CC_SYNC" : '<span class="bad">CC_SYNC(local)</span>';
  const subs = hasDs && app.S.subsOff[a.apt] ? "SUBS: ALL OFF" : "SUBS: ALL ON";
  w.body.innerHTML = `
    <div class="cpRow">
      <button class="jbtn" data-cp="ods"><u>O</u>pen Data Set</button>
      <button class="jbtn" data-cp="map"><u>M</u>ap</button>
      <button class="jbtn" data-cp="search"${hasDs ? "" : " disabled"}><u>S</u>earch By Callsign</button>
      <button class="jbtn${gdtOn ? " gdt-on" : ""}" data-cp="gdt"${hasDs ? "" : " disabled"}><u>G</u>DT Mode</button>
      <button class="jbtn" data-cp="ipm"><u>I</u>PM Mode</button>
      <button class="jbtn" data-cp="update" disabled><u>U</u>pdate</button>
      <button class="jbtn" data-cp="ecr"${ecr ? "" : " disabled"}><u>E</u>CR</button>
    </div>
    <div class="cpRow cpShort">${app.S.shortcuts.map((s) => {
      const on = a && a.apt === s.apt && a.mode === s.mode;
      return `<button class="jbtn${on ? " on" : ""}${s.mode === "GDT" ? " gdt" : ""}" data-ds="${esc(s.apt)}|${esc(s.mode)}" title="${esc(app.title("", s.apt, s.mode).replace(/^: /, ""))}">${esc(app.bare(s.apt))}${s.mode === "GDT" ? "/G" : ""}</button>`;
    }).join("")}</div>
    <div class="cpStatus">Connected Servers: vatflow (${fsm},${hub},${cc}) &nbsp; Data Set: ${hasDs ? esc(`${app.bare(a.apt)} ${a.mode}`) : "None"} &nbsp; ${hasDs ? subs : ""} &nbsp; <span class="note">ADL ${D.feedAt ? F.hhmm(D.feedAt) + "Z" : "----"} &middot; ${esc(authStatusLabel ? authStatusLabel() : "")}</span></div>`;
  w.body.querySelector('[data-cp="ods"]').onclick = openDataSetWindow;
  w.body.querySelector('[data-cp="map"]').onclick = openMap;
  w.body.querySelector('[data-cp="search"]').onclick = () => a && app.openComponent("search", a.apt, a.mode);
  w.body.querySelector('[data-cp="gdt"]').onclick = () => gdtMode();
  w.body.querySelector('[data-cp="ipm"]').onclick = ipmMode;
  w.body.querySelector('[data-cp="ecr"]').onclick = () => a && app.openComponent("ecr", a.apt, "LIVE");
  for (const b of $$("[data-ds]", w.body)) {
    const [apt, mode] = b.dataset.ds.split("|");
    b.onclick = () => { app.selectDataSet(apt, mode); for (const x of UI.windows()) if (x.data.apt === apt && (x.data.mode || "LIVE") === mode) x.focus(); };
    b.oncontextmenu = (e) => {
      e.preventDefault();
      UI.showMenu(e.clientX, e.clientY, [
        { label: "Open Time Line", act: () => app.openComponent("timeLine", apt, mode) },
        { label: "Open Bar Graph", act: () => app.openComponent("barGraph", apt, mode) },
        { label: "Open Flight List", act: () => app.openComponent("flightList", apt, mode) },
        mode === "GDT" ? { label: "Open GDT Setup", act: () => app.openComponent("gdtSetup", apt, "GDT") } : null,
        "-",
        { label: `Close Data Set ${app.bare(apt)} ${mode}`, act: () => app.removeDataSet(apt, mode) },
      ]);
    };
  }
}

function gdtMode() {
  const a = app.S.active;
  if (!a) { UI.infoBox("Select a data set first: open one with Open Data Set.", "FSM Error", "error"); return; }
  if (!app.comps.has("gdtSetup")) { UI.infoBox("GDT is not available."); return; }
  const apt = a.apt;
  app.selectDataSet(apt, "GDT");
  // GDT default components (Figure 3-51): GDT Setup, GDT Map, GDT Bar Graph (and the Data Graph after a Power Run).
  const desk = $("#fsmDesk"), W = desk.clientWidth, H = desk.clientHeight, top = 128;
  app.openComponent("gdtSetup", apt, "GDT", { x: 0, y: top, w: Math.min(640, Math.round(W * 0.5)), h: H - top });
  const x2 = Math.min(640, Math.round(W * 0.5));
  app.openComponent("gdtMap", apt, "GDT", { x: x2, y: top, w: W - x2, h: Math.round((H - top) * 0.5) });
  app.openComponent("barGraph", apt, "GDT", { x: x2, y: top + Math.round((H - top) * 0.5), w: W - x2, h: Math.round((H - top) * 0.5) });
}

function ipmMode() {
  UI.infoBox("IPM (Integrated Program Modeling) compares several modeled programs side by side.\n\nIn this VATSIM version, model each candidate in GDT Mode and compare them with the Data Graph (Power Run) and the Coversheet's Analysis and Carrier Statistics reports.", "IPM Mode");
}

/* ---------------------------------------------------------------- Open Data Set */

function odsLabel(apt) {
  const progs = app.programs(apt);
  const t = D.feedAt ? " " + F.ddSlashHhmm(D.feedAt) : "";
  const p = progs.map((x) => ` ${x.label} (${F.ddSlashHhmm(x.start)} - ${F.ddSlashHhmm(x.end)})`).join("");
  return `${app.bare(apt)}${t}${p}`;
}
function allLiveAirports() {
  const set = new Set();
  for (const f of D.flights) { const a = CC.normApt(f.arr); if (/^[A-Z0-9]{4}$/.test(a) && Dm.aptLL(a)) set.add(a); }
  return [...set].sort();
}
function openDataSetWindow() {
  const st = { tab: "mon", sel: app.S.active?.apt || null, sort: app.S.odsSort, open: { ...app.S.openWith }, expand: { "Airports": true } };
  const w = UI.openWindow({
    id: "ods", title: "Open Data Set", icon: "&#128193;", w: 600, h: 400, x: Math.max(0, ($("#fsmDesk").clientWidth - 600) / 2), y: 130, static: true,
    menus: [{ label: "File", items: [{ label: "Close", act: () => w.close() }] }, { label: "Help", items: [{ label: "Open Data Set", act: () => helpWindow("ods") }] }],
    render: (win) => renderOds(win, st),
  });
}
function renderOds(w, st) {
  const scroll = $(".tree", w.body)?.scrollTop || 0;
  const mon = Dm.monitoredAirports(app.S.myAirports);
  const list = st.tab === "mon" ? mon : st.tab === "all" ? allLiveAirports() : st.tab === "act" ? app.S.shortcuts.map((s) => s.apt) : [];
  const node = (apt, lv) => {
    const progs = app.programs(apt);
    const cls = progs.some((p) => !p.proposed) ? "act" : progs.length ? "prop" : "";
    return `<div class="tn ${cls}${st.sel === apt ? " sel" : ""}" style="--lv:${lv}" data-apt="${esc(apt)}"><span class="tg"></span>${esc(st.tab === "act" ? app.title("", apt, (app.S.shortcuts.find((s) => s.apt === apt) || {}).mode || "LIVE").replace(/^: /, "") : odsLabel(apt))}</div>`;
  };
  const folder = (name, lv, n) => `<div class="tn" style="--lv:${lv}" data-fold="${esc(name)}"><span class="tg">${st.expand[name] ? "&#9662;" : "&#9656;"}</span>&#128193; ${esc(name)}${n != null ? ` (${n})` : ""}</div>`;
  let tree = "";
  if (st.tab === "hist") {
    tree = `<div class="tn note" style="padding:8px">VATSIM keeps no archived ADLs. FSM keeps today's landed and cancelled flights in each live data set (black and cyan on the Bar Graph), so recent history is already in the Monitored Live view.</div>`;
  } else if (st.tab === "act") {
    tree = list.length ? list.map((a) => node(a, 0)).join("") : `<div class="tn note">No data sets open.</div>`;
  } else {
    tree += folder("FEAs/FCAs", 0, 0);
    if (st.sort === "apt") {
      tree += folder("Airports", 0, list.length);
      if (st.expand.Airports) tree += list.map((a) => node(a, 1)).join("");
    } else {
      const by = new Map();
      for (const a of list) { const c = Dm.artccOf(a) || "ZZZ"; if (!by.has(c)) by.set(c, []); by.get(c).push(a); }
      const ctrs = [...by.keys()].sort((x, y) => (x[0] === "C") - (y[0] === "C") || x.localeCompare(y));
      tree += folder("Center", 0, null).replace("(null)", "") .replace("Center</div>", `Center (${list.length} Airports)</div>`);
      if (st.expand.Center) for (const c of ctrs) {
        const progs = by.get(c).flatMap((a) => app.programs(a));
        const nA = progs.filter((p) => !p.proposed).length, nP = progs.filter((p) => p.proposed).length;
        const tag = [nA ? `${nA} Actual` : "", nP ? `${nP} Proposed` : ""].filter(Boolean).join(", ");
        tree += folder(c + (tag ? ` (${tag})` : ""), 1, null).replace(" (null)", "");
        if (st.expand[c + (tag ? ` (${tag})` : "")]) tree += by.get(c).map((a) => node(a, 2)).join("");
      }
    }
  }
  const ow = st.open;
  const def = ow.timeLine && ow.barGraph && !ow.flightList && !ow.ecr;
  const canEcr = st.sel && !!app.actualProgram(st.sel);
  w.body.innerHTML = `<div class="fill">
    <div style="display:flex;flex:1;min-height:0;gap:4px;padding:4px">
      <div style="flex:1;display:flex;flex-direction:column;min-width:0">
        ${UI.tabsHtml([{ id: "mon", label: "Monitored Live" }, { id: "all", label: "All Live" }, { id: "hist", label: "Historical" }, { id: "act", label: "Active Historical" }], st.tab)}
        <div style="border:1px solid var(--panel-lo);border-top:0;flex:1;display:flex;flex-direction:column;min-height:0;padding:4px">
          ${st.tab === "mon" || st.tab === "all" ? `<div class="jrow" style="justify-content:center">Sort Airports By: <label><input type="radio" name="odsSort" value="apt"${st.sort === "apt" ? " checked" : ""}> Airport ID</label> <label><input type="radio" name="odsSort" value="ctr"${st.sort === "ctr" ? " checked" : ""}> Center ID</label></div>` : ""}
          <div class="tree" style="flex:1">${tree}</div>
          ${st.tab === "mon" ? `<div class="jrow"><span class="note">Monitor another airport:</span><input class="jin" id="odsAdd" placeholder="e.g. MCO" style="width:70px"><button class="jbtn sm" id="odsAddB">Add</button></div>` : ""}
        </div>
      </div>
      <fieldset class="jgrp" style="width:130px;margin:0"><legend>Open With</legend>
        <div class="owList">
          <label><input type="checkbox" data-ow="timeLine"${ow.timeLine ? " checked" : ""}> Time Line</label>
          <label><input type="checkbox" data-ow="flightList"${ow.flightList ? " checked" : ""}> Flight List</label>
          <label><input type="checkbox" data-ow="barGraph"${ow.barGraph ? " checked" : ""}> Bar Graph</label>
          <label class="${canEcr ? "" : "dis"}"><input type="checkbox" data-ow="ecr"${ow.ecr && canEcr ? " checked" : ""}${canEcr ? "" : " disabled"}> ECR</label>
        </div>
        <button class="jbtn" id="odsDef" style="width:100%;margin-top:4px"${def ? " disabled" : ""}>Default</button>
      </fieldset>
    </div>
    <div class="jrow" style="justify-content:center">Group By: <label><input type="radio" checked> Element Name</label> <label class="dis"><input type="radio" disabled> Custom Group:</label> <select disabled><option>&lt;NewGrp&gt;</option></select></div>
    <div class="jrow" style="justify-content:center;position:relative;padding-bottom:6px">
      <button class="jbtn" id="odsApply"${st.sel ? "" : " disabled"}>Apply</button><button class="jbtn" id="odsOk"${st.sel ? "" : " disabled"}>OK</button><button class="jbtn" id="odsCancel">Cancel</button>
      <button class="jbtn" style="position:absolute;right:8px" disabled>View Element</button>
    </div></div>`;
  $(".tree", w.body).scrollTop = scroll;
  for (const t of $$(".jtab", w.body)) t.onclick = () => { st.tab = t.dataset.tab; w.render(); };
  for (const r of $$('[name="odsSort"]', w.body)) r.onchange = () => { st.sort = app.S.odsSort = r.value; if (r.value === "ctr") st.expand.Center = true; app.save(); w.render(); };
  for (const n of $$("[data-fold]", w.body)) n.onclick = () => { st.expand[n.dataset.fold] = !st.expand[n.dataset.fold]; w.render(); };
  for (const n of $$("[data-apt]", w.body)) {
    n.onclick = () => { st.sel = n.dataset.apt; w.render(); };
    n.ondblclick = () => { st.sel = n.dataset.apt; go(true); };
  }
  for (const c of $$("[data-ow]", w.body)) c.onchange = () => { st.open[c.dataset.ow] = c.checked; w.render(); };
  $("#odsDef", w.body).onclick = () => { st.open = { timeLine: true, flightList: false, barGraph: true, ecr: false }; w.render(); };
  const go = (close) => {
    if (!st.sel) return;
    app.S.openWith = { ...st.open };
    app.save();
    app.openDataSet(st.sel, "LIVE", st.open);
    if (close) w.close();
  };
  $("#odsApply", w.body).onclick = () => go(false);
  $("#odsOk", w.body).onclick = () => go(true);
  $("#odsCancel", w.body).onclick = () => w.close();
  const add = $("#odsAddB", w.body);
  if (add) add.onclick = () => {
    const apt = app.norm($("#odsAdd", w.body).value);
    if (!/^[A-Z0-9]{3,4}$/.test(apt)) return;
    if (!app.S.myAirports.includes(apt)) app.S.myAirports.push(apt);
    app.save();
    st.sel = apt;
    w.render();
  };
}

/* ---------------------------------------------------------------- Map */

function mapStatus(apt) {
  const p = app.programs(apt);
  if (p.some((x) => !x.proposed)) return p.some((x) => x.proposed && x.kind === "gdp") ? "proposed" : "actual";
  return p.length ? "proposed" : "none";
}
let mapState = null;
/** Flight Detail / Flight Info "Show on Map": the Map window with the flight's route (r: fsm-map setRoute). */
export function showRouteOnMap(r) {
  openMap();
  const go = () => { if (mapState?.map) { mapState.route = r; mapState.map.setRoute(r); } else setTimeout(go, 50); };
  go();
}
function openMap() {
  const st = mapState && UI.getWindow("map") ? mapState : { map: null, sel: null };
  mapState = st;
  const w = UI.openWindow({
    id: "map", icon: "&#127758;", w: 760, h: 470, x: 260, y: 140,
    menus: () => [
      { label: "File", items: [{ label: "Save as", act: () => UI.infoBox("Use your browser's screenshot tool to save the map as an image.") }, { label: "Print", act: () => window.print() }, { label: "Close", act: () => w.close() }] },
      { label: "View", items: () => [
        { label: "Rename Window", act: async () => { const n = await UI.inputBox("Please enter a name for the window:", st.name || "Map", "Rename Window"); if (n) { st.name = n; w.render(); } } },
        { label: "Projection", sub: ["Alaskan", "Atlantic", "Canada", "CONUS", "London"].map((p) => ({ label: p, chk: app.S.mapProj === p, radio: true, act: () => { app.S.mapProj = p; app.save(); st.map.projection(p); } })) },
      ] },
      { label: "Map", items: () => [
        { label: "Auto-Show", sub: [{ label: "Monitored Airports", chk: app.S.mapAuto.apt !== false, act: () => { app.S.mapAuto.apt = app.S.mapAuto.apt === false; app.save(); w.render(); } },
          { label: "Monitored FEAs/FCAs", chk: true, off: true }, { label: "Unmonitored FEAs/FCAs", off: true }, { label: "FCAs with AFP", chk: true, off: true }] },
        { label: "Zoom In", act: () => st.map.zoom(1) }, { label: "Zoom Out", act: () => st.map.zoom(-1) }, { label: "Default Zoom", act: () => st.map.defaultZoom() },
      ] },
      { label: "Help", items: [{ label: "Map", act: () => helpWindow("map") }] },
    ],
    onClose: () => { if (st.map) st.map.destroy(); mapState = null; },
    render: (win) => {
      if (!st.map) {
        st.map = createMap(win.body, {
          onPick: (apt) => { st.sel = apt; showMapScope(st, apt); },
          onMenu: (apt, ev) => {
            UI.showMenu(ev.clientX, ev.clientY, [
              { label: "Default Zoom", act: () => st.map.defaultZoom() },
              { label: "Undo Zoom", off: !st.map.canUndo(), act: () => st.map.undo() },
              { label: "Clear Flight Route", off: !st.route, act: () => { st.route = null; st.map.setRoute(null); } },
              "-",
              { label: "Open Time Line", off: !apt, act: () => app.openDataSet(apt, "LIVE", { timeLine: true }) },
              { label: "Open Bar Graph", off: !apt, act: () => app.openDataSet(apt, "LIVE", { barGraph: true }) },
              { label: "Open Flight List", off: !apt, act: () => app.openDataSet(apt, "LIVE", { flightList: true }) },
              { label: "Open ECR", off: !apt || !app.actualProgram(apt), act: () => app.openComponent("ecr", apt, "LIVE") },
            ]);
          },
        });
        if (app.S.mapProj !== "CONUS") st.map.projection(app.S.mapProj);
      }
      const mon = Dm.monitoredAirports(app.S.myAirports);
      const list = app.S.mapAuto.apt === false ? [] : mon.map((apt) => ({ apt, ll: Dm.aptLL(apt), status: mapStatus(apt), label: app.bare(apt), tip: odsLabel(apt) }));
      st.map.setAirports(list);
      st.map.resize();
      if (st.sel) showMapScope(st, st.sel);
      win.setTitle(st.name || (st.sel && app.programs(st.sel).length ? `Map: Program Parameters: ${app.bare(st.sel)}` : `Map: Monitored Airports (${list.length}) / Monitored FEAs/FCAs (0/0) / FCAs with AFPs (0)`));
    },
  });
}
/** Scope of a program from its GDT parameters (advisory.gdt) for the map. */
export function scopeOverlay(apt, p) {
  const s = p?.scope || {};
  const ll = Dm.aptLL(apt);
  const centers = s.by === "Distance" ? [] : s.centers || F.US_CENTERS;
  const airports = (s.airports || []).map((a) => ({ apt: a, ll: Dm.aptLL(a) })).filter((a) => a.ll);
  return { apt, ll, centers, airports, distanceNm: s.by === "Distance" ? s.distanceNm : null };
}
function showMapScope(st, apt) {
  if (!apt) { st.map.setScope(null); return; }
  const progs = app.programs(apt);
  if (!progs.length) { st.map.setScope({ apt, ll: Dm.aptLL(apt), centers: [], airports: [], block: odsLabel(apt) }); return; }
  const pick = (p) => {
    const g = p.adv.gdt || {};
    const sc = scopeOverlay(apt, g.scope ? g : { scope: p.kind === "gs" ? { by: "Manual", centers: p.adv.facilities || [] } : null });
    sc.block = `${app.bare(apt)} ${F.ddSlashHhmm(app.adl())} ${p.label} (${F.ddSlashHhmm(p.start)} - ${F.ddSlashHhmm(p.end)})${p.kind === "gs" ? "\n" + (sc.centers.join(" ") || "ALL") : ""}`;
    st.map.setScope(sc);
  };
  if (progs.length === 1) pick(progs[0]);
  else {
    const r = st.map.map.getContainer().getBoundingClientRect();
    UI.showMenu(r.left + r.width / 2, r.top + r.height / 2, progs.map((p) => ({ label: `${p.proposed ? "Proposed" : "Actual"} ${p.kind.toUpperCase()} ${F.ddSlashHhmm(p.start)}`, act: () => pick(p) })));
  }
}

/* ---------------------------------------------------------------- Alerts */

/** Alert items: programs (actual/proposed GDP and GS, compression, purge) received from the hub. */
function alertList() {
  return Dm.advisories().filter((a) => a.kind === "gdp" || a.kind === "gs").map((a) => ({
    id: a.id, apt: a.apt, adv: a,
    group: `${a.proposed ? "Proposed" : "Actual"} ${a.kind === "gs" ? "GS" : a.gdt?.op === "COMPRESSION" ? "COMP" : "GDP"} Parameters`,
  }));
}
function alertMenu(alerts) {
  const groups = ["Actual GDP Parameters", "Proposed GDP Parameters", "Actual GS Parameters", "Proposed GS Parameters", "Actual COMP Parameters"];
  const seen = app.S.alertsSeen;
  const items = [
    { label: "Acknowledge All Alerts", act: async () => {
      if ((await UI.askBox("All data set(s) Alert red background coloring will be cleared. Alert information is still available for viewing.", ["OK", "Cancel"], "FSM Warning")) !== "OK") return;
      for (const a of alerts) seen[a.id] = true;
      app.save(); renderControlPanel();
    } },
    "-",
    { label: "FADT Parameters Available", sub: alerts.length ? alerts.map((a) => ({ label: `${app.bare(a.apt)} ${a.group.replace(" Parameters", "")} ${F.ddSlashHhmm(a.adv.at)}`, act: () => paramWindow(a) })) : [{ label: "(none)", off: true }] },
    { label: "SCS Bridge", sub: Object.keys(app.S.subsOff).length ? Object.keys(app.S.subsOff).map((apt) => ({ label: `${app.bare(apt)} SUBS: OFF`, off: true })) : [{ label: "(no OFF status)", off: true }] },
    "-",
  ];
  for (const g of groups) {
    const list = alerts.filter((a) => a.group === g);
    items.push({ label: g + (list.some((a) => !seen[a.id]) ? " \u25CF" : ""), off: !list.length, sub: list.map((a) => ({ label: `${app.bare(a.apt)} ${F.ddSlashHhmm(a.adv.at)}${seen[a.id] ? "" : "  (new)"}`, act: () => paramWindow(a) })) });
  }
  return items;
}
/** A static parameter window for an alert (Figure 3-3): the program's parameters and advisory text. */
function paramWindow(a) {
  app.S.alertsSeen[a.id] = true;
  app.save();
  renderControlPanel();
  const adv = a.adv, g = adv.gdt || {};
  const lines = [
    `${a.group.toUpperCase()}: ${app.bare(a.apt)}`,
    `Received: ${F.ddSlashHhmm(adv.at)}Z   Advisory ${String(adv.num || 0).padStart(3, "0")}`,
    g.type ? `Program Type: ${g.type}` : "",
    g.start ? `Start: ${F.ddhhmm(g.start)}   End: ${F.ddhhmm(g.end)}` : `Until: ${F.ddhhmm(adv.until)}`,
    g.rates ? `Program Rate: ${g.rates.join(" ")}` : "",
    g.scope ? `Scope: ${F.scopeText(g.scope)}` : adv.facilities ? `Facilities: ${adv.facilities.join(" ")}` : "",
    adv.edcts ? `EDCTs: ${Object.keys(adv.edcts).length}` : "",
    "",
    adv.text || "",
  ].filter((l) => l !== "");
  UI.textBox(`${a.group}: ${app.bare(a.apt)}`, lines.join("\n"));
}

/* ---------------------------------------------------------------- TFMS Tools */

function tfmsMenu(a) {
  const hasDs = !!a;
  const prog = hasDs ? app.actualProgram(a.apt) : null;
  const edct = (cmd) => () => edctCommand(cmd);
  return [
    { label: "EDCT Commands", sub: [
      { label: "EDCT CHECK", act: edct("EDCT CHECK") }, { label: "EDCT HOLD", off: true, title: "Slot holds are not used on VATSIM" },
      { label: "EDCT LIST", act: edct("EDCT LIST") }, { label: "EDCT LOG", act: edct("EDCT LOG") },
      { label: "EDCT PURGE", off: !prog, act: () => app.openComponent("gdtSetup", a.apt, "GDT", { type: "PURGE" }) },
      { label: "EDCT RELEASE", off: true }, "-",
      { label: "EDCT SCS OFF", off: true }, { label: "EDCT SCS ON", off: true },
      { label: "EDCT SHOW", act: edct("EDCT SHOW") }, { label: "EDCT SLIST", off: !hasDs, act: () => app.openComponent("report", a.apt, a.mode, { report: "slotCarrier" }) },
      "-",
      { label: "EDCT SUB OFF", off: !hasDs, act: () => { app.S.subsOff[a.apt] = true; app.save(); renderControlPanel(); app.emit("model"); } },
      { label: "EDCT SUB ON", off: !hasDs, act: () => { delete app.S.subsOff[a.apt]; app.save(); renderControlPanel(); app.emit("model"); } },
      { label: "EDCT SUB SHOW", act: edct("EDCT SUB SHOW") },
      "-",
      { label: "EDCT UPDATE", off: !prog, act: () => app.openComponent("ecr", a.apt, "LIVE") },
      { label: "EDCT UNASSIGNED SLOTS", off: !hasDs, act: () => app.openComponent("report", a.apt, a.mode, { report: "countUnassigned" }) },
    ] },
    { label: "Command Line", act: commandLine },
    { label: "Weather Request", act: weatherRequest },
    { label: "ADL Request", act: () => { Dm.refreshNow?.(); UI.infoBox("A new ADL was requested: the data refresh with the next VATSIM feed (every 30 s)."); } },
    { label: "ADL AAR/ADR", off: !hasDs, sub: [
      { label: "Modify AAR/ADR", act: () => aarAdrWindow(a.apt) },
      { label: "Reset AAR", act: () => { delete D.aar[a.apt]; app.save(); app.emit("model"); UI.infoBox(`${app.bare(a.apt)} AAR reset to the default arrival rate (${Dm.aarFor(a.apt)}).`, "Reset AAR"); } },
      { label: "Reset ADR", act: () => { delete D.adr[a.apt]; app.emit("model"); UI.infoBox(`${app.bare(a.apt)} ADR reset to the default departure rate (${Dm.adrFor(a.apt)}).`, "Reset ADR"); } },
    ] },
    { label: "Delete Proposed Parameters", off: !hasDs, act: () => deleteProposed(a.apt) },
  ];
}

/** EDCT command text (Section 3.1.5): CHECK, LIST, LOG, SHOW, SUB SHOW. */
export function edctText(cmd, arg = "") {
  const now = Date.now();
  const advs = Dm.advisories();
  const live = advs.filter((x) => x.kind === "gdp" && !x.proposed && x.until > now && !x.ended);
  const gs = Dm.groundStops(now);
  cmd = cmd.toUpperCase().trim();
  if (cmd === "EDCT CHECK") {
    const cs = arg.toUpperCase().trim();
    if (!cs) return "EDCT CHECK: ENTER A CALLSIGN";
    const e = Dm.edctFor(cs);
    if (!e) return `${cs} NOT CONTROLLED`;
    return `${cs} CTD ${F.ddSlashHhmm(e.t)} ${e.apt ? app.bare(e.apt) : ""} CT MESSAGE SENT`;
  }
  if (cmd === "EDCT LIST") {
    const lines = ["EDCT LIST " + F.ddSlashHhmm(now) + "Z", "ELEMENT  TYPE  START    END      FLIGHTS"];
    for (const a of live) lines.push(`${app.bare(a.apt).padEnd(8)} GDP   ${F.ddSlashHhmm(a.gdt?.start || a.gdp?.start || a.at)}  ${F.ddSlashHhmm(a.until)}  ${Object.keys(a.edcts || {}).length}`);
    for (const g of gs) lines.push(`${app.bare(g.apt).padEnd(8)} GS    ${g.adv ? F.ddSlashHhmm(g.adv.start || g.adv.at) : "-------"}  ${g.adv ? F.ddSlashHhmm(g.adv.until) : "-------"}  ${(g.scope || []).join(" ") || "ALL"}`);
    if (lines.length === 2) lines.push("NO DATA SETS CONTROLLED BY EDCT PROGRAMS");
    return lines.join("\n");
  }
  if (cmd === "EDCT LOG") {
    const lines = ["EDCT LOG " + F.ddSlashHhmm(now) + "Z"];
    for (const a of [...advs].sort((x, y) => x.at - y.at)) {
      if (a.kind !== "gdp" && a.kind !== "gs") continue;
      lines.push(`${F.ddSlashHhmm(a.at)}  ADVZY ${String(a.num || 0).padStart(3, "0")}  ${app.bare(a.apt)} ${a.proposed ? "PROPOSED " : ""}${a.kind.toUpperCase()}${a.ended ? "  CANCELLED " + F.ddSlashHhmm(a.ended) : ""}${a.edcts ? "  " + Object.keys(a.edcts).length + " CTDS" : ""}`);
    }
    return lines.join("\n");
  }
  if (cmd === "EDCT SHOW") {
    const lines = ["EDCT SHOW " + F.ddSlashHhmm(now) + "Z", "ACID      ORIG  DEST  CTD      DELAY"];
    for (const a of live) for (const [cs, t] of Object.entries(a.edcts || {}).sort((x, y) => x[1] - y[1])) {
      const f = app.flight(cs);
      lines.push(`${cs.padEnd(9)} ${app.bare(f?.dep || "----").padEnd(5)} ${app.bare(a.apt).padEnd(5)} ${F.ddSlashHhmm(+t)}  ${a.dla?.[cs] ?? ""}`);
    }
    if (lines.length === 2) lines.push("NO CONTROLLED FLIGHTS");
    return lines.join("\n");
  }
  if (cmd === "EDCT SUB SHOW") {
    const off = Object.keys(app.S.subsOff);
    return ["EDCT SUB SHOW", ...Dm.monitoredAirports(app.S.myAirports).filter((x) => app.programs(x).length).map((x) => `${app.bare(x)}  SUBS ${off.includes(x) ? "OFF" : "ON"}`), off.length ? "" : "ALL SUBS ON"].join("\n");
  }
  return `${cmd}: COMMAND NOT RECOGNIZED`;
}
async function edctCommand(cmd) {
  let arg = "";
  if (cmd === "EDCT CHECK") { arg = await UI.inputBox("Callsign:", "", "EDCT CHECK"); if (arg == null) return; }
  UI.textBox(cmd, edctText(cmd, arg));
}
function commandLine() {
  UI.dialog({ title: "Command Line", w: 560, html: `<div class="jrow">Command: <input class="jin" id="clIn" style="flex:1" placeholder="EDCT CHECK AAL123 / EDCT LIST / EDCT SHOW / EDCT LOG / EDCT SUB SHOW"></div><pre id="clOut" style="background:#fff;border:1px solid #888;height:240px;overflow:auto;margin:4px 0 0;padding:4px;font:12px var(--mono)"></pre>`,
    buttons: [{ label: "Send", def: true, act: (d) => {
      const v = $("#clIn", d.body).value.trim().toUpperCase();
      const m = /^(EDCT (?:CHECK|LIST|LOG|SHOW|SUB SHOW))\s*(.*)$/.exec(v);
      $("#clOut", d.body).textContent = m ? edctText(m[1], m[2]) : `${v}: COMMAND NOT RECOGNIZED`;
      return false;
    } }, { label: "Close" }] });
}
async function weatherRequest() {
  const ids = await UI.inputBox("Airports (3-letter IDs, separated by commas or spaces):", app.S.active ? app.bare(app.S.active.apt) : "", "Weather Request");
  if (!ids) return;
  const list = ids.toUpperCase().split(/[\s,]+/).filter(Boolean).map((x) => app.norm(x));
  const out = [];
  for (const id of list) {
    try {
      const r = await fetch(`https://metar.vatsim.net/metar.php?id=${encodeURIComponent(id)}`);
      out.push((await r.text()).trim() || `${id} NO METAR`);
    } catch (_) { out.push(`${id} METAR UNAVAILABLE`); }
  }
  UI.textBox("Weather Request", out.join("\n\n"));
}
function aarAdrWindow(apt) {
  const now = Date.now();
  const h0 = Math.floor(now / HOUR) * HOUR;
  const hours = Array.from({ length: 12 }, (_, i) => h0 + i * HOUR);
  UI.dialog({ title: "Modify AAR/ADR", w: 640, html: `<fieldset class="jgrp"><legend>${esc(app.bare(apt))} AAR/ADR</legend>
    <div style="overflow:auto"><table class="jtable"><thead><tr><th>Hour</th>${hours.map((t) => `<th>${F.hhmm(t).slice(0, 2)}</th>`).join("")}</tr></thead>
    <tbody><tr><td>AAR</td>${hours.map(() => `<td><input class="jin" data-aar style="width:36px" value="${Dm.aarFor(apt)}"></td>`).join("")}</tr>
    <tr><td>ADR</td>${hours.map(() => `<td><input class="jin" data-adr style="width:36px" value="${Dm.adrFor(apt)}"></td>`).join("")}</tr></tbody></table></div></fieldset>
    <div class="note" style="padding:4px">This FSM's AAR/ADR (one value: the first hour). The airport TMU publishes the shared rates on the hub from the Airport TMU page.</div>`,
    buttons: [{ label: "Send", def: true, act: (d) => {
      const aar = +$$("[data-aar]", d.body)[0].value, adr = +$$("[data-adr]", d.body)[0].value;
      if (aar > 0) D.aar[apt] = aar;
      if (adr > 0) D.adr[apt] = adr;
      app.emit("model");
    } }, { label: "Cancel" }] });
}
async function deleteProposed(apt) {
  const props = app.programs(apt).filter((p) => p.proposed);
  if (!props.length) { UI.infoBox(`${app.bare(apt)} has no proposed parameters.`); return; }
  const block = app.issueBlock(apt);
  if (block) { UI.infoBox(block, "FSM Error", "error"); return; }
  UI.dialog({ title: "Delete Proposed Parameters", w: 420, html: `<div class="jrow" style="justify-content:center">For Data Set: <select id="dpSel">${props.map((p) => `<option value="${esc(p.id)}">${esc(app.bare(apt))} ${esc(p.label)} ${F.ddSlashHhmm(p.start)}</option>`).join("")}</select></div>`,
    buttons: [{ label: "Send", def: true, act: (d) => { const id = $("#dpSel", d.body).value; app.endAdvisory(id).then((r) => UI.infoBox(r.ok ? "Proposed parameters deleted." : r.error, r.ok ? "FSM Information" : "FSM Error", r.ok ? "info" : "error")); } }, { label: "Cancel" }] });
}

/* ---------------------------------------------------------------- Utilities */

function modelRateWindow(apt) {
  const now = Date.now(), h0 = Math.floor(now / HOUR) * HOUR - HOUR;
  const hours = Array.from({ length: 14 }, (_, i) => h0 + i * HOUR);
  const cur = app.S.modelRate[apt] || {};
  UI.dialog({ title: `Specify Model Program Rate: ${app.bare(apt)}`, w: 720, html: `<div style="overflow:auto"><table class="jtable"><thead><tr><th>Hour</th>${hours.map((t) => `<th>${F.hhmm(t).slice(0, 2)}</th>`).join("")}</tr></thead>
    <tbody><tr><td>Rate</td>${hours.map((t) => `<td><input class="jin" data-h="${t}" style="width:36px" value="${cur[t] ?? app.aar(apt, t)}"></td>`).join("")}</tr></tbody></table></div>
    <div class="note" style="padding:4px">Turn on Bar Graph View &gt; Model Program Rate to see it (dashed white line).</div>`,
    buttons: [{ label: "OK", def: true, act: (d) => {
      const m = {};
      for (const i of $$("[data-h]", d.body)) if (+i.value >= 0 && i.value !== "") m[i.dataset.h] = +i.value;
      app.S.modelRate[apt] = m;
      app.save();
      app.emit("model");
    } }, { label: "Cancel" }] });
}
/** Historical Pop-Up Demand (Figure 3-8): flights first seen less than 2 h before their ETA, by hour, today. */
export function popupCounts(apt) {
  const by = Array(24).fill(0);
  const days = 1;
  for (const [, h] of D.hist) {
    if (h.arr !== apt || !h.igta || !h.firstSeen) continue;
    if (h.igta - h.firstSeen < 2 * HOUR) by[new Date(h.igta).getUTCHours()]++;
  }
  for (const x of D.landed) { /* landed flights are already in hist until they leave */ }
  return { high: by.map((n) => Math.ceil(n * 1.5 / days)), medium: by.map((n) => Math.round(n / days)), low: by.map((n) => Math.floor(n * 0.5 / days)) };
}
function popupDemandWindow(apt) {
  const c = popupCounts(apt);
  const h0 = new Date().getUTCHours();
  const order = Array.from({ length: 24 }, (_, i) => (h0 - 2 + i + 24) % 24);
  const row = (label, arr) => `<tr><td>${label}</td>${order.map((h) => `<td class="r">${arr[h]}</td>`).join("")}</tr>`;
  UI.dialog({ title: "Display Historical Pop-Up", w: 760, html: `<fieldset class="jgrp"><legend>${esc(app.bare(apt))} Historical Pop-Up Demand</legend><div style="overflow:auto">
    <table class="jtable"><thead><tr><th>Hour</th>${order.map((h) => `<th>${String(h).padStart(2, "0")}</th>`).join("")}</tr></thead><tbody>${row("HIGH (75%)", c.high)}${row("MEDIUM (50%)", c.medium)}${row("LOW (25%)", c.low)}</tbody></table></div></fieldset>
    <div class="note" style="padding:4px">Pop-ups: flights this FSM first saw less than two hours before their arrival, since the tab opened.</div>`, buttons: [{ label: "Close", def: true }] });
}
function viewFile() {
  const files = app.S.coversheets;
  UI.dialog({ title: "View File", w: 560, html: `<div class="jrow">Look In: <select disabled><option>coversheets</option></select></div>
    <div class="tree" style="height:240px">${files.length ? files.map((f, i) => `<div class="tn" data-i="${i}">&#128196; ${esc(f.name)}</div>`).join("") : '<div class="tn note">No saved coversheets. Coversheets are saved when you Send a program.</div>'}</div>`,
    onOpen: (d) => { for (const n of $$("[data-i]", d.body)) n.ondblclick = () => { d.close(); const f = files[+n.dataset.i]; UI.textBox(f.name, f.text); }; },
    buttons: [{ label: "Open", def: true, act: (d) => { const n = $(".tn.sel", d.body) || $("[data-i]", d.body); if (n && n.dataset.i) { const f = files[+n.dataset.i]; setTimeout(() => UI.textBox(f.name, f.text), 0); } } }, { label: "Cancel" }] });
}

/* ---------------------------------------------------------------- adaptations */

async function saveAdaptation() {
  const name = await UI.inputBox("Adaptation name:", "Default", "Save Adaptation");
  if (!name) return;
  app.S.adaptations[name] = UI.windows().filter((w) => w.data.kind).map((w) => ({ kind: w.data.kind, apt: w.data.apt, mode: w.data.mode || "LIVE", x: w.el.offsetLeft, y: w.el.offsetTop, w: w.el.offsetWidth, h: w.el.offsetHeight }));
  app.save();
  UI.infoBox(`Adaptation "${name}" saved (${app.S.adaptations[name].length} windows).`);
}
function loadAdaptation() {
  const names = Object.keys(app.S.adaptations);
  UI.dialog({ title: "Load Adaptation", w: 340, html: `<select id="adSel" size="6" style="width:100%;height:120px">${names.map((n) => `<option>${esc(n)}</option>`).join("")}</select>`,
    buttons: [{ label: "Load", def: true, act: (d) => {
      const n = $("#adSel", d.body).value || names[0];
      for (const w of UI.windows()) if (w.data.kind) w.close();
      for (const x of app.S.adaptations[n] || []) {
        if (x.mode === "GDT") continue;
        if (x.apt) app.selectDataSet(x.apt, x.mode);
        app.openComponent(x.kind, x.apt, x.mode, { x: x.x, y: x.y, w: x.w, h: x.h });
      }
    } }, { label: "Delete", act: (d) => { delete app.S.adaptations[$("#adSel", d.body).value]; app.save(); } }, { label: "Cancel" }] });
}

/* ---------------------------------------------------------------- Help */

function helpWindow(topic) {
  UI.dialog({ title: "FSM Help", w: 720, html: `<div style="max-height:62vh;overflow:auto;font:12px Tahoma,Arial;line-height:1.45">
    <h3 style="margin:2px 0 6px">Flight Schedule Monitor (VATFLOW)</h3>
    <p style="background:#ffffe0;border:1px solid #c8c070;padding:4px 6px">New to the FSM or running an event? Open <a href="fsm-guide.html" target="vatflow-fsm-guide"><b>Help &gt; Event Guide</b></a>: what to watch, and when to use a GDP or a Ground Stop, in plain language.</p>
    <p>The FSM shows the arrival demand at an airport (a <b>data set</b>) against its arrival rate, and builds traffic management programs with the <b>Ground Delay Tools (GDT)</b>: ground delay programs (GDP: DAS, GAAP, UDP), ground stops, compression and purges. It follows the TFMS FSM User's Guide (Release 13.0). The data is the VATSIM network: an "ADL" is each refresh of the VATSIM data feed (every 30 seconds).</p>
    <h4>Getting started</h4>
    <ol><li><b>Open Data Set</b>: pick an airport (Monitored Live), choose what to open with (Time Line and Bar Graph by default), OK. Its shortcut button appears on the Control Panel; orange = selected.</li>
    <li>The <b>Bar Graph</b> shows demand per hour (15/30/60 minutes) coloured by status: black arrived, red airborne, green scheduled, brown CTD issued, yellow ground stopped, cyan cancelled. The white line is the arrival rate (AAR). Double-click a bar for its flights.</li>
    <li>The <b>Time Line</b> shows each flight in its arrival minute. Hover for the flight; right-click for Flight Info, EDCT Check, ECR.</li>
    <li><b>GDT Mode</b> opens the GDT Setup, GDT Map and GDT Bar Graph. Choose a Program Type, set the time and rates (Parameters), the scope (Scope), then <b>Model</b>. Hatched bars are the modeled demand. <b>Run Proposed</b> or <b>Run Actual</b> opens the Coversheet: check Program Parameters, fill in the Advisory/Causal Factors, check it, and <b>Send</b>.</li></ol>
    <h4>What sending does</h4>
    <p>A program goes to the VATFLOW hub as a Command Center advisory: the Command Center OIS, advisory list, EDCT list and ground stops update at once for everyone; an actual GDP publishes its EDCTs to all VATFLOW pages (Airport TMU, EDST, pilot pages). A ground stop becomes active at its start time. Purge ends the program and releases the EDCTs. Issuing needs a whitelisted VATFLOW account (TMU access) for an airport in your ARTCC scope. Without the hub, the program is passed to the Command Center tab in this browser only.</p>
    <h4>Command Center link</h4>
    <p>The Command Center's FSM button opens this tab (or brings it to the front) and opens the airport you clicked. Both tabs read the same hub, so they always agree.</p>
    <h4>Keys</h4>
    <p>Map: M move, Z zoom in, U zoom out, X undo. Lists: click a column header to sort. Windows: drag the title bar, resize from the bottom-right corner, double-click the title to maximize.</p>
    </div>`, buttons: [{ label: "Close", def: true }] });
}
function adlElementsWindow() {
  const rows = [
    ["ACID", "Aircraft ID (callsign)"], ["MAJOR", "Major carrier (callsign prefix)"], ["ORIG / DEST", "Origin and destination airports"],
    ["ETD", "Estimated time of departure: prefix P proposed (filed), T taxiing, A actual (wheels up)"], ["ETA", "Estimated time of arrival: E estimated, C controlled, A actual"],
    ["CTD / CTA", "Controlled departure / arrival time (EDCT and its arrival slot)"], ["IGTD / IGTA", "Initial gate departure / arrival time: the first times FSM saw"],
    ["OETD / OETA", "Original ETD/ETA: track the estimates until the flight is controlled, active or time-out delayed"], ["BETD / BETA", "Base ETD/ETA: frozen when the flight goes active or controlled"],
    ["ETE", "Estimated time en route (minutes)"], ["DCENTR / ACENTR", "Departure / arrival center (ARTCC)"], ["AFIX / DFIX", "Arrival / departure fix from the filed route"],
    ["CAT / CLASS / USER", "Engine category (J/T/P), weight class (S/L/H/J), user class (C/F/T/M/G/O)"], ["CTL_ELEM / CTL_TYPE", "Element and type of the program controlling the flight (GDP, DAS, GAAP, UDP, RSLOT, GS, COMP)"],
    ["Absolute delay", "max(0, ETA − (IGTA − taxi)); taxi 10 minutes"], ["Program delay", "max(0, CTA − BETA)"], ["STATUS", "ARR arrived, ACT active, GS ground stopped, CTD controlled, PAST past ETD, NOCTD scheduled, CNX cancelled (TO time out, DV diverted/rerouted)"],
  ];
  UI.dialog({ title: "ADL Data Elements", w: 700, html: `<div style="max-height:60vh;overflow:auto">${UI.tableHtml([{ id: 0, label: "Element" }, { id: 1, label: "Meaning" }], rows)}</div>`, buttons: [{ label: "Close", def: true }] });
}
function configWindow() {
  const cfg = [["LOG_LEVEL", "0x7FF"], ["DISPLAY_ALERT", "true"], ["ADL_SOURCE", "data.vatsim.net/v3/vatsim-data.json"], ["ADL_INTERVAL", "30 s"], ["HUB", D.hubState], ["CC_SYNC", D.cc.ok ? "hub" : "local (BroadcastChannel " + Dm.CHANNEL + ")"],
    ["TAXI_TIME", Dm.TAXI_MIN + " min"], ["STALE_DATA", "11 min"], ["DEFAULT_OPEN_WITH", "Time Line, Bar Graph"], ["DELAY_LIMIT", "180"], ["EXEMPT_WITHIN", "none (set in GDT Setup > Scope)"], ["VERSION", VERSION]];
  UI.dialog({ title: "Configuration Settings", w: 480, html: `<div class="tree" style="height:280px"><div class="tn">&#128193; ROOT</div>${cfg.map(([k, v]) => `<div class="tn" style="--lv:1">&#128196; ${esc(k)} <span class="note">${esc(v)}</span></div>`).join("")}</div>`, buttons: [{ label: "Close", def: true }] });
}

/* ---------------------------------------------------------------- taskbar + clock */

let hideIconified = false;
function renderTaskbar() {
  const tb = $("#taskbar");
  const list = UI.windows();
  tb.innerHTML = list.filter((w) => !(hideIconified && w.el.classList.contains("min"))).map((w) => `<div class="tk${w.el.classList.contains("active") && !w.el.classList.contains("min") ? " on" : ""}" data-w="${esc(w.id)}" title="${esc(w.title)}">${esc(w.title || w.id)}</div>`).join("") + `<span class="clk" id="clk">${F.hhmm(Date.now())}Z</span>`;
  for (const t of $$("[data-w]", tb)) t.onclick = () => { const w = UI.getWindow(t.dataset.w); if (!w) return; if (w.el.classList.contains("min")) w.restore(); else if (w.el.classList.contains("active")) w.minimize(); else w.focus(); };
}

/* ---------------------------------------------------------------- Command Center sync */

function startChannel() {
  const ch = Dm.getChannel();
  if (!ch) return;
  ch.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.t === "ping") ch.postMessage({ t: "pong", active: app.S.active });
    else if (m.t === "open" && m.apt) {
      ch.postMessage({ t: "open-ack", apt: m.apt });
      const apt = app.norm(m.apt);
      const open = UI.windows().some((w) => w.data.apt === apt && w.data.mode !== "GDT");
      if (open) app.selectDataSet(apt, "LIVE"); else app.openDataSet(apt, "LIVE");
      if (m.gdt) gdtMode();
      window.focus();
    } else if (m.t === "advs" && Array.isArray(m.list) && !D.cc.ok) {
      const ids = new Set(m.list.map((a) => a.id));
      D.cc.advisories = [...m.list, ...localAdvs.filter((a) => !ids.has(a.id))];
      ccTick++;
      app.emit("cc");
    }
  };
  ch.postMessage({ t: "advs?" });
  ch.postMessage({ t: "fsm-up" });
}

/* ---------------------------------------------------------------- start */

export async function startFsm() {
  UI.setDesktop($("#fsmDesk"));
  UI.onWindowsChanged(renderTaskbar);
  // Component modules register themselves.
  const mods = await Promise.allSettled([import("./fsm-monitor.js"), import("./fsm-gdt.js"), import("./fsm-reports.js")]);
  for (const r of mods) {
    if (r.status === "fulfilled" && r.value.register) { try { r.value.register(app); } catch (e) { console.error(e); } }
    else if (r.status === "rejected") console.error("FSM module:", r.reason);
  }
  const cp = UI.openWindow({ id: "cp", title: "FSM", icon: "&#128225;", x: 0, y: 0, w: $("#fsmDesk").clientWidth, h: 124, resizable: true, minH: 110,
    render: () => {}, onClose: () => {} });
  cp.el.querySelector(".cls").onclick = async () => { if ((await UI.askBox("Exit FSM? This closes the FSM tab.", ["Exit", "Cancel"])) === "Exit") window.close(); };
  renderControlPanel();
  Dm.onData((what) => {
    if (what === "hub") hubTick++;
    if (what === "cc") ccTick++;
    if (what === "feed") rowCache.clear();
    app.emit(what);
  });
  startChannel();
  initVatflowAuth().then(() => { Dm.hubSignIn(); renderControlPanel(); }).catch(() => {});
  window.addEventListener("vatflow-auth-changed", () => { Dm.hubSignIn(); renderControlPanel(); });
  document.addEventListener("keydown", (e) => {
    if (!e.ctrlKey || e.target.closest("input,textarea,select")) return;
    const a = app.S.active;
    const k = e.key.toLowerCase();
    if (k === "q") { e.preventDefault(); app.openComponent("query", a?.apt, a?.mode || "LIVE"); }
    else if (k === "r" && a && app.actualProgram(a.apt)) { e.preventDefault(); app.openComponent("ecr", a.apt, "LIVE"); }
  });
  setInterval(() => { const c = $("#clk"); if (c) c.textContent = F.hhmm(Date.now()) + "Z"; }, 5000);
  setInterval(() => app.emit("tick"), 60e3);
  await Dm.startData();
  // Open what the URL asks for (Command Center link: fsm.html?apt=KATL[&gdt=1]) or the last data set.
  const q = new URLSearchParams(location.search);
  const apt = q.get("apt");
  if (apt) {
    app.openDataSet(apt, "LIVE");
    if (q.get("gdt")) gdtMode();
    history.replaceState(null, "", location.pathname);
  } else if (app.S.active && app.S.active.mode === "LIVE") app.openDataSet(app.S.active.apt, "LIVE");
  else openDataSetWindow();
}
