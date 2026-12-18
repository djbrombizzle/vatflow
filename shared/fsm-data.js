/**
 * FSM (fsm.html) data: the "ADL" of the VATSIM version. Reads the VATSIM feed, builds each flight's
 * FSM record (times with prefixes, original/base times that freeze, control times from the hub's
 * programs), and keeps the VATFLOW hub connection: shared state (EDCTs, ground stops, airport
 * rates), Command Center advisories (cc-sync) and issuing them (cc-add / cc-end).
 *
 * The Command Center tab and this page also talk over a BroadcastChannel ("vatflow-fsm"): the
 * Command Center opens a data set here, and programs issued without the hub reach its advisories.
 */
import * as CC from "./command-center.js";
import * as F from "./fsm-core.js";
import { init as initFcaStore } from "./fca-store.js";
import { getAirport, hasAirport, airportArtcc } from "./fca-metering.js";
import { buildRoutePathLLs, bindAirports, isNavReady, resolveToken } from "./route-engine.js";
import { fetchArtccBoundaries, artccForPoint } from "./artcc-scope.js";
import { firOf } from "./fsm-flight-extra.js";
import { normPrograms } from "./mit-monitor.js";
import { getAccessApiBase } from "./vatflow-access-api.js";
import { getStoredToken } from "./vatflow-auth.js";
import { VATSIM_FEED_MS } from "./vatflow-refresh.js";

const VATSIM_URL = "https://data.vatsim.net/v3/vatsim-data.json";
export const TAXI_MIN = 10; // FSM's default taxi time (Delay = ETA - (IGTA - taxi))
export const CHANNEL = "vatflow-fsm";

/** Typical VMC arrival rates (the "ADL AAR" when no program rate is set). Same table as the Command Center. */
export const DEFAULT_AAR = {
  KATL: 126, KBOS: 60, KBWI: 40, KCLE: 40, KCLT: 82, KCVG: 72, KDCA: 36, KDEN: 114, KDFW: 120, KDTW: 92, KEWR: 40,
  KFLL: 44, PHNL: 40, KIAD: 96, KIAH: 80, KJFK: 44, KLAS: 52, KLAX: 72, KLGA: 36, KMCO: 72, KMDW: 32, KMEM: 76,
  KMIA: 68, KMSP: 90, KORD: 112, KPDX: 40, KPHL: 48, KPHX: 72, KPIT: 60, KSAN: 28, KSEA: 48, KSFO: 54, KSLC: 64,
  KSTL: 52, KTPA: 52,
};

export const D = {
  flights: [], byCs: new Map(), feedAt: 0, feedState: "wait",
  hub: { rates: {}, edcts: {}, groundStops: {}, restrictions: {} }, hubState: "wait", programs: {},
  cc: { ok: false, advisories: [] }, ws: null, acks: [],
  neighbors: {}, navReady: false, pathCache: new Map(), etas: new Map(), paths: new Map(),
  hist: new Map(),   // cs → frozen/initial times {igtd, igta, oetd, oeta, betd, beta, firstSeen}
  cnx: [], landed: [], wheelsUp: new Map(), aar: {}, adr: {},
  controllers: [],   // VATSIM feed controllers (Flight Detail: centre controllers online)
};
const listeners = new Set();
export function onData(fn) { listeners.add(fn); return () => listeners.delete(fn); }
const emit = (what) => { for (const fn of listeners) { try { fn(what); } catch (e) { console.error(e); } } };

export const artccOf = (icao) => {
  let a = null;
  try { a = airportArtcc(icao) || null; } catch (_) { a = null; }
  if (a || !/^C/.test(String(icao || "").toUpperCase())) return a;
  const f = firOf(icao, { ll: aptLL(icao) });
  return f.kind === "canada" ? f.id : null;
};
/** FIR / centre of any airport (foreign ones by ICAO prefix): {id, us, kind}. */
export const firFor = (icao) => firOf(icao, { artcc: artccOf(icao), ll: aptLL(icao) });
/** ARTCC containing a point (US boundaries), or null. */
export const artccAt = (lat, lon) => { try { return artccForPoint(lat, lon); } catch (_) { return null; } };
/** Position of a route fix / navaid / airport near a reference point: [lat, lon] or null. */
export function fixLL(name, ctx = {}) {
  if (!D.navReady || !name || name === "OTHER") return null;
  try { const r = resolveToken(name, ctx); return r?.ll || null; } catch (_) { return null; }
}
export function aptLL(icao) {
  if (!icao) return null;
  return getAirport(icao) || getAirport(CC.normApt(icao)) || null;
}
const NA = (lat, lon) => lat != null && lat > 5 && lat < 75 && lon > -180 && lon < -40;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------------------------------------------------------- feed + ETAs */

async function fetchFeed() {
  try {
    const r = await fetch(VATSIM_URL, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    const flights = [
      ...(d.pilots || []).filter((p) => p.flight_plan || p.groundspeed >= 50).map((p) => ({ ...CC.normFlight(p), ...feedExtra(p), name: p.name, logon: p.logon_time })),
      ...(d.prefiles || []).filter((p) => p.flight_plan).map((p) => ({ ...CC.normFlight(p, { prefile: true }), ...feedExtra(p), name: p.name, logon: p.last_updated })),
    ];
    for (const f of flights) {
      f.arrived = CC.hasArrived(f, aptLL(f.dep), aptLL(f.arr));
      f.remarks = "";
    }
    // Remarks (LIFEGUARD → LFG priority) from the feed.
    for (const p of [...(d.pilots || []), ...(d.prefiles || [])]) {
      const f = flights.find((x) => x.cs === String(p.callsign || "").toUpperCase());
      if (f && p.flight_plan) f.remarks = String(p.flight_plan.remarks || "");
    }
    D.controllers = (d.controllers || []).map((c) => ({ callsign: c.callsign, frequency: c.frequency, facility: c.facility, name: c.name, logon: c.logon_time }));
    D.flights = flights;
    D.byCs = new Map(flights.map((f) => [f.cs, f]));
    D.feedAt = Date.parse(d.general?.update_timestamp || "") || Date.now();
    D.feedState = "ok";
  } catch (err) {
    console.warn("VATSIM feed:", err);
    D.feedState = "bad";
  }
  await recompute();
}

/** Feed fields the Flight Detail shows that the shared normFlight does not keep. */
function feedExtra(p) {
  const fp = p.flight_plan || {};
  return {
    squawk: p.transponder ?? null, asgnSquawk: fp.assigned_transponder ?? null, altn: String(fp.alternate || "").toUpperCase(),
    fuel: String(fp.fuel_time || ""), eteFiled: String(fp.enroute_time || ""), equip: String(fp.aircraft_faa || fp.aircraft || ""),
    fpRev: fp.revision_id ?? null, qnh: p.qnh_i_hg ?? null,
  };
}
/** Whole filed route of a flight (from its departure), [[lat, lon]…], or null. */
export function fullPathFor(f) {
  let full = D.pathCache.get(pathKey(f));
  if (full === undefined) { full = fullPath(f); D.pathCache.set(pathKey(f), full); }
  return full;
}

function relevant(f) {
  if (f.arrived) return false;
  const arr = aptLL(f.arr);
  const intoNA = !!arr && NA(arr[0], arr[1]);
  if (f.air) return NA(f.lat, f.lon) || intoNA;
  const d = aptLL(f.dep);
  return (!!d && NA(d[0], d[1])) || intoNA;
}
const pathKey = (f) => `${f.dep}|${f.arr}|${f.route}`;
function fullPath(f) {
  if (D.navReady) {
    try {
      const path = buildRoutePathLLs({ dep: f.dep, arr: f.arr, route: f.route, phase: "gnd" }, {});
      if (path && path.length >= 2) {
        const a = aptLL(f.dep), b = aptLL(f.arr);
        if (!(a && b) || CC.pathLengthNm(path) < 2.2 * CC.distNm(a[0], a[1], b[0], b[1]) + 150) return path;
      }
    } catch (_) {}
  }
  const a = aptLL(f.dep), b = aptLL(f.arr);
  return a && b ? [a, b] : null;
}
function pathFor(f) {
  let full = D.pathCache.get(pathKey(f));
  if (full === undefined) { full = fullPath(f); D.pathCache.set(pathKey(f), full); }
  if (f.air) {
    if (full) return CC.trimPathFrom(full, f.lat, f.lon);
    const b = aptLL(f.arr);
    return b ? [[f.lat, f.lon], b] : null;
  }
  return full;
}

/** Just after take-off the groundspeed is far below cruise: within 100 nm of the origin use at least 85% of the filed TAS. */
function climbing(f) {
  if (!f.air || !(f.tas > 100) || (f.gs || 0) >= f.tas * 0.85) return f;
  const d = aptLL(f.dep);
  return d && f.lat != null && CC.distNm(f.lat, f.lon, d[0], d[1]) < 100 ? { ...f, gs: Math.round(f.tas * 0.85) } : f;
}

let computing = false, again = false;
async function recompute() {
  if (computing) { again = true; return; }
  computing = true;
  try {
    const now = Date.now();
    const paths = new Map(), etas = new Map();
    let t0 = performance.now();
    for (const f of D.flights) {
      if (!relevant(f)) continue;
      const p = pathFor(f);
      if (!p) continue;
      paths.set(f.cs, p);
      const eta = CC.etaAlong(climbing(f), p, now, TAXI_MIN);
      if (eta) etas.set(f.cs, eta);
      if (performance.now() - t0 > 25) { await sleep(0); t0 = performance.now(); }
    }
    D.paths = paths;
    D.etas = etas;
    trackHistory(now);
    emit("feed");
  } catch (err) {
    console.error("FSM recompute:", err);
  } finally {
    computing = false;
    if (again) { again = false; recompute(); }
  }
}

/**
 * Initial, original and base times (Appendix B): IGTD/IGTA never change; OETD/OETA track ETD/ETA and
 * freeze when the flight goes active, controlled or time-out delayed; BETD/BETA freeze when active or
 * controlled. Also: arrivals that land, and flights that vanish (TO) or divert (DV) while open.
 */
function trackHistory(now) {
  const seen = new Set();
  for (const f of D.flights) {
    seen.add(f.cs);
    const arr = CC.normApt(f.arr);
    const h = D.hist.get(f.cs);
    const etd = f.air ? null : CC.departureTime(f, now, TAXI_MIN);
    const eta = D.etas.get(f.cs) || null;
    const ctl = !!edctFor(f.cs);
    if (!h) {
      D.hist.set(f.cs, { arr, air: f.air, f, firstSeen: now, firstLL: f.lat != null ? [f.lat, f.lon] : null, firstAir: f.air, igtd: CC.proposedWheelsUp(f, now) ?? etd, igta: eta ? eta + TAXI_MIN * 60e3 : null,
        oetd: etd, oeta: eta, betd: etd, beta: eta, frozenO: f.air || ctl, frozenB: f.air || ctl, at: now, eta });
      continue;
    }
    if (h.arr && h.arr !== arr && !h.done) D.cnx.push({ cs: f.cs, apt: h.arr, t: h.eta || now, at: now, code: "DV", f: h.f });
    if (!h.air && f.air) D.wheelsUp.set(f.cs, now);
    if (h.air && f.arrived && !h.done) D.landed.push({ cs: f.cs, apt: arr, t: now, f: h.f });
    if (h.igta == null && eta) h.igta = eta + TAXI_MIN * 60e3;
    const tod = !f.air && etd != null && h.oetd != null && now > h.oetd + 5 * 60e3;
    // Going airborne freezes the last ground values: the first airborne ETA uses the climb-out groundspeed, and
    // an airborne flight has no ETD.
    if (!h.frozenO) { if (f.air) h.frozenO = true; else { h.oetd = etd; h.oeta = eta; if (ctl || tod) h.frozenO = true; } }
    if (!h.frozenB) { if (f.air) h.frozenB = true; else { h.betd = etd; h.beta = eta; if (ctl) h.frozenB = true; } }
    Object.assign(h, { arr, air: f.air, f, done: f.arrived || (h.done && h.arr === arr), at: now, eta: eta || h.eta });
  }
  for (const [cs, h] of D.hist) {
    if (seen.has(cs)) continue;
    D.hist.delete(cs);
    if (h.done || !h.arr) continue;
    const a = aptLL(h.arr);
    const near = h.air && a && h.f.lat != null && CC.distNm(h.f.lat, h.f.lon, a[0], a[1]) < 40;
    if (near) D.landed.push({ cs, apt: h.arr, t: h.at, f: h.f });
    else D.cnx.push({ cs, apt: h.arr, t: h.eta || h.at, at: now, code: "TO", f: h.f, wasAir: h.air });
  }
  const keep = now - 12 * 3600e3;
  D.landed = D.landed.filter((x) => x.t > keep);
  D.cnx = D.cnx.filter((x) => x.at > keep);
}

/* ---------------------------------------------------------------- programs */

const running = (a, now = Date.now()) => !!(a.until && a.until > now && !a.ended);
export function advisories() { return D.cc.advisories || []; }
/** Actual and proposed programs (GDP, GS) for an airport, running or future. */
export function programsFor(apt, now = Date.now()) {
  return advisories().filter((a) => (a.kind === "gdp" || a.kind === "gs") && a.apt === apt && running(a, now));
}
export function actualGdp(apt, now) { return programsFor(apt, now).find((a) => a.kind === "gdp" && !a.proposed) || null; }
export function actualGs(apt, now) { return programsFor(apt, now).find((a) => a.kind === "gs" && !a.proposed) || null; }

/** The EDCT a GDP gave a flight (hub state): {t, apt} or null. */
export function edctFor(cs) {
  for (const k in D.hub.edcts) {
    const e = D.hub.edcts[k];
    if (e && String(e.cs || k).toUpperCase() === cs && e.t) return { t: +e.t, apt: e.gdp || null };
  }
  return null;
}
/** Ground stops in force (hub state + actual GS advisories that are live). */
export function groundStops(now = Date.now()) {
  const out = [];
  for (const g of Object.values(D.hub.groundStops || {})) if (g) out.push({ apt: CC.normApt(g.airport), scope: String(g.scope || "").split(/\s+/).filter(Boolean), id: g.id });
  for (const a of advisories()) {
    if (a.kind !== "gs" || a.proposed || !running(a, now) || (a.start && a.start > now)) continue;
    if (!out.some((g) => g.id === a.id)) out.push({ apt: a.apt, scope: a.facilities || [], id: a.id, adv: a });
  }
  return out;
}
export function aarFor(apt) {
  return +D.aar[apt] || D.programs[apt]?.aar || DEFAULT_AAR[apt] || 0;
}
export function adrFor(apt) {
  return +D.adr[apt] || D.programs[apt]?.adr || Math.round((DEFAULT_AAR[apt] || 30) * 1.1);
}

/* ---------------------------------------------------------------- FSM flight records */

const CARGO = new Set(["FDX", "UPS", "GTI", "ABX", "ATN", "CKS", "PAC", "CLX", "BOX", "GEC", "CAO", "ABW", "MPH", "NCA", "KYE", "WGN", "SRR"]);
const TAXI = new Set(["EJA", "LXJ", "XOJ", "JTL", "TWY", "FFL", "EJM", "GAJ", "VJA", "VJT", "JRE", "PJC", "KOW"]);
/** User class (Count By User): C air carrier, F freight/cargo, T air taxi, M military, G general aviation, O other, U unknown. */
export function userClass(f) {
  if (CC.isMilitary(f)) return "M";
  const c = CC.carrierOf(f.cs);
  if (c === "GA") return /^N\d|^C-?[FG]|^[A-Z]-?[A-Z]{3,4}$/.test(f.cs) ? "G" : "O";
  if (CARGO.has(c)) return "F";
  if (TAXI.has(c)) return "T";
  return "C";
}
const SUPER = /^(A388|A225|A3ST|B74S)$/;
const HEAVY = /^(B74\w|B77\w|B78\w|B76\w|A30\w|A310|A33\w|A34\w|A35\w|MD11|DC10|KC10|C5M?|C17|IL76|IL96|K35R|E3TF|B52|A400|AN12|AN22|AN124|B703|DC85|DC86|DC87)$/;
/** Weight class (Color/Count By Aircraft Class): S small, L large, H heavy, J super (jumbo), U unknown. */
export function weightClass(type) {
  const t = String(type || "").toUpperCase();
  if (!t) return "U";
  if (SUPER.test(t)) return "J";
  if (HEAVY.test(t)) return "H";
  if (F.engineClass(t) !== "J" && !/^(AT7\d|DH8D|Q400)$/.test(t)) return "S";
  return "L";
}
export const CAT_NAME = { J: "Jet", T: "Turbo", P: "Prop" };
export const CLASS_NAME = { S: "Small", L: "Large", H: "Heavy", J: "Super", U: "Unknown" };
export const USER_NAME = { C: "Carrier", F: "Air Cargo", T: "Air Taxi", M: "Military", G: "General Aviation", O: "Other", U: "Unknown" };

/**
 * The FSM record of every flight arriving at (and, with deps, departing from) an airport, plus the
 * cancelled / drop-out flights and the landed ones. Times ms; prefixes per Appendix B:
 * ETD S/P (filed), T (taxiing), A (actual); ETA E (estimated), C (controlled), A (arrived).
 */
export function elementFlights(apt, now = Date.now()) {
  const out = [];
  const arrLL = aptLL(apt);
  const gsList = groundStops(now).filter((g) => g.apt === apt);
  for (const f of D.flights) {
    if (f.arrived && CC.normApt(f.arr) !== apt) continue;
    const isArr = CC.normApt(f.arr) === apt;
    const isDep = !f.air && !f.arrived && CC.normApt(f.dep) === apt;
    if (!isArr && !isDep) continue;
    if (f.arrived) continue;
    out.push(record(f, apt, isArr, now, gsList, arrLL));
  }
  return out;
}

function record(f, apt, isArr, now, gsList, arrLL) {
  const h = D.hist.get(f.cs) || {};
  const etd = f.air ? D.wheelsUp.get(f.cs) ?? null : CC.departureTime(f, now, TAXI_MIN);
  const eta0 = D.etas.get(f.cs) || null;
  const e = edctFor(f.cs);
  const dep = aptLL(f.dep);
  const depCenter = artccOf(f.dep) || (dep ? "ZZZ" : "UNKN");
  // EDCT: the controlled departure; CTA moves with it.
  let ctd = null, cta = null, ctlElement = null, ctlType = null;
  if (e) {
    ctd = e.t;
    ctlElement = e.apt || null;
    const adv = advisories().find((a) => a.kind === "gdp" && !a.proposed && a.edcts && +a.edcts[f.cs] === e.t);
    // gdt.ctl: {DAS: [cs...], RSLOT: [...], COMP: [...]} (the control type the FSM gave each flight).
    const ctl = adv?.gdt?.ctl || {};
    ctlType = Object.keys(ctl).find((k) => Array.isArray(ctl[k]) && ctl[k].includes(f.cs)) || "GDP";
    const base = h.betd ?? etd;
    if (eta0 && base != null && !f.air) cta = eta0 + (ctd - (etd ?? base));
    else if (eta0) cta = eta0;
  }
  const gs = !f.air && isArr && gsList.some((g) => !g.scope.length || g.scope.includes("ALL") || g.scope.includes(depCenter) || g.scope.includes(f.dep));
  if (gs && !ctlType) ctlType = "GS";
  const taxiing = !f.air && !f.prefile && (f.gs || 0) >= 5;
  const eta = f.air ? eta0 : (cta ?? eta0);
  const r = {
    cs: f.cs, f, apt, kind: isArr ? "arr" : "dep",
    acid: f.cs, major: CC.carrierOf(f.cs), orig: f.dep, dest: f.arr, type: f.type || "",
    cat: F.engineClass(f.type), cls: weightClass(f.type), user: userClass(f), cdm: CC.carrierOf(f.cs) !== "GA" ? "Y" : "N",
    afix: CC.arrivalFixOf(f.route, CC.normApt(f.arr)), dfix: CC.departureFixOf(f.route, CC.normApt(f.dep)),
    depCenter, arrCenter: artccOf(f.arr), dep: f.dep, carrier: CC.carrierOf(f.cs),
    active: f.air, etd, etdPre: f.air ? "A" : taxiing ? "T" : f.prefile ? "P" : "P",
    eta, etaPre: f.air ? "E" : ctd ? "C" : "E",
    ete: eta0 && etd != null ? Math.round((eta0 - etd) / 60e3) : null,
    ctd, cta, ctlElement, ctlType, gs,
    igtd: h.igtd ?? null, igta: h.igta ?? null, oetd: h.oetd ?? null, oeta: h.oeta ?? null, betd: h.betd ?? null, beta: h.beta ?? null,
    gcd: dep && arrLL ? Math.round(CC.distNm(dep[0], dep[1], arrLL[0], arrLL[1])) : null,
    depDistNm: dep && arrLL ? CC.distNm(dep[0], dep[1], arrLL[0], arrLL[1]) : null,
    priority: /LIFEGUARD|MEDEVAC|\bLFG\b|STS\/(MEDEVAC|HOSP)/i.test(f.remarks || ""),
    route: f.route, alt: f.fpAlt, rules: f.rules, pilot: f.name || "", remarks: f.remarks || "",
  };
  // Delays (Appendix B): absolute = max(0, ETA - (IGTA - taxi)); program = max(0, CTA - BETA).
  r.absDelay = r.eta && r.igta ? Math.max(0, Math.round((r.eta - (r.igta - TAXI_MIN * 60e3)) / 60e3)) : 0;
  r.progDelay = r.cta && r.beta ? Math.max(0, Math.round((r.cta - r.beta) / 60e3)) : 0;
  r.edctDelay = ctd && r.betd != null ? Math.max(0, Math.round((ctd - r.betd) / 60e3)) : r.progDelay;
  r.status = statusOf(r, now);
  r.delayStatus = gs ? "GSD" : ctd ? (ctlType === "DAS" ? "DAS" : "GDP") : (!f.air && r.oetd && now > r.oetd + 5 * 60e3 ? "TOD" : "");
  return r;
}

/**
 * Bar Graph / Time Line Status colour key (Table 3-4): ARR arrived, ACT flight active, GS ground stopped,
 * CTD CTD issued (this element), CTDX CTD other element, PAST past ETD, NOCTD departing no CTD, CNX cancelled.
 */
export function statusOf(r, now) {
  if (r.active) return "ACT";
  if (r.gs) return "GS";
  if (r.ctd) return r.ctlElement && r.ctlElement !== r.apt && r.kind === "arr" ? "CTDX" : (r.ctlElement && r.ctlElement !== r.apt ? "CTDX" : "CTD");
  if (r.etd != null && r.f.deptime && CC.proposedWheelsUp(r.f, now) != null && now > CC.proposedWheelsUp(r.f, now) + 5 * 60e3) return "PAST";
  return "NOCTD";
}

/** Landed (black) and cancelled/drop-out flights for an airport, as records for graphs and lists. */
export function landedFor(apt) {
  return D.landed.filter((x) => x.apt === apt).map((x) => ({ ...baseFrom(x.f, apt), status: "ARR", eta: x.t, etaPre: "A", active: false, arrived: true }));
}
export function cnxFor(apt) {
  return D.cnx.filter((x) => x.apt === apt).map((x) => ({ ...baseFrom(x.f, apt), status: "CNX", eta: x.t, cnx: x.code, cnxAt: x.at, drop: x.code === "DV" }));
}
function baseFrom(f, apt) {
  return {
    cs: f.cs, f, apt, kind: "arr", acid: f.cs, major: CC.carrierOf(f.cs), orig: f.dep, dest: f.arr, type: f.type || "",
    cat: F.engineClass(f.type), cls: weightClass(f.type), user: userClass(f), cdm: CC.carrierOf(f.cs) !== "GA" ? "Y" : "N",
    afix: CC.arrivalFixOf(f.route, CC.normApt(f.arr)), dfix: CC.departureFixOf(f.route, CC.normApt(f.dep)),
    depCenter: artccOf(f.dep) || "ZZZ", carrier: CC.carrierOf(f.cs), etd: null, etdPre: "A", ete: null, ctd: null, cta: null,
    route: f.route, absDelay: 0, progDelay: 0, edctDelay: 0, delayStatus: "",
  };
}

/** The monitored airports: the OEP 35, airports with a program or a rate on the hub, and the user's own list. */
export function monitoredAirports(extra = []) {
  const set = new Set(CC.OEP35);
  for (const k of Object.keys(D.programs)) set.add(k);
  for (const a of advisories()) if (a.apt && (a.kind === "gdp" || a.kind === "gs")) set.add(a.apt);
  for (const k of extra) set.add(k);
  return [...set].filter((x) => /^[A-Z0-9]{3,4}$/.test(x)).sort();
}

/* ---------------------------------------------------------------- hub */

let retry = 0;
function connectHub() {
  let ws;
  try { ws = new WebSocket(getAccessApiBase().replace(/^http/, "ws")); } catch (_) { D.hubState = "bad"; emit("hub"); return; }
  D.ws = ws;
  ws.onopen = () => { retry = 0; hubSignIn(); };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    if (m.type === "authok") { D.hubAuth = !!m.ok; emit("auth"); return; }
    if (m.type === "cc") { D.cc = { ok: true, advisories: Array.isArray(m.advisories) ? m.advisories : [] }; emit("cc"); return; }
    if (m.type === "cc-ack") { const cb = D.acks.shift(); if (cb) cb(m); return; }
    if (m.type !== "state") return;
    D.hub = { rates: m.rates || {}, edcts: m.edcts || {}, groundStops: m.groundStops || {}, restrictions: m.restrictions || {} };
    D.programs = normPrograms(D.hub.rates);
    D.hubState = "ok";
    emit("hub");
  };
  ws.onclose = () => {
    for (const cb of D.acks.splice(0)) cb({ ok: false, error: "hub_offline" });
    D.hubState = retry > 2 ? "bad" : "wait";
    emit("hub");
    retry = Math.min(retry + 1, 6);
    setTimeout(connectHub, 2000 * retry);
  };
  ws.onerror = () => { try { ws.close(); } catch (_) {} };
}
export function hubSignIn() {
  const t = getStoredToken();
  if (t && D.ws && D.ws.readyState === 1) D.ws.send(JSON.stringify({ type: "auth", token: t }));
}
/** Send a cc-* operation; resolves with the hub's cc-ack. */
export function ccSend(msg) {
  return new Promise((resolve) => {
    if (!D.ws || D.ws.readyState !== 1) { resolve({ ok: false, error: "hub_offline" }); return; }
    D.acks.push(resolve);
    D.ws.send(JSON.stringify(msg));
  });
}
export const CC_ERRORS = {
  denied: "The hub refused: sign in with VATSIM on a whitelisted VATFLOW account (TMU access)",
  not_your_airport: "That airport is outside your ARTCC scope",
  bad_advisory: "The hub refused the advisory (missing text or airport)",
  not_found: "That program is no longer on the hub",
  hub_offline: "The VATFLOW hub is offline: try again in a moment",
};

/* ---------------------------------------------------------------- start */

let channel = null;
export function getChannel() {
  if (!channel && typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(CHANNEL);
  return channel;
}

/** ADL Request: fetch the feed now. */
export function refreshNow() { return fetchFeed(); }

export async function startData() {
  connectHub();
  fetchArtccBoundaries().then(() => emit("nav")).catch(() => {});
  fetch("data/artcc-neighbors.json").then((r) => (r.ok ? r.json() : {})).then((nb) => { D.neighbors = nb || {}; emit("neighbors"); }).catch(() => {});
  initFcaStore({ canPush: () => false })
    .then(() => {
      bindAirports(getAirport, hasAirport);
      D.navReady = isNavReady();
      D.pathCache.clear();
      recompute();
      emit("nav");
    })
    .catch((err) => console.warn("FCA store:", err));
  fetchFeed();
  setInterval(fetchFeed, VATSIM_FEED_MS);
}
