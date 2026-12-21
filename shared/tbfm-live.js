/**
 * VATFLOW TBFM live engine (browser): VATSIM feed -> ETAs (the FCA Builder's engine, shared/gate-eta.js)
 * -> the scheduler (shared/tbfm-core.js), with the shared metering state from the VATFLOW hub
 * (tbfm-sync.js in vatflow-hub) and the result shared with the other TBFM tabs.
 *
 *   const E = createTbfmEngine({ apt: "KATL", follow: false, onUpdate(E) {...} });
 *   E.op({ op: "manual", cs, t })   -> Promise<{ok, error}>  (hub, or practice state in this browser)
 *
 * Tabs talk on BroadcastChannel "vatflow-tbfm":
 *   { t: "sched", apt, at, view }       the TGUI's latest schedule (PGUI follows it while it comes)
 *   { t: "sel", apt, id, center }       a flight selected in either display
 * The PGUI (follow: true) runs its own engine only when no TGUI has sent a schedule for 20 s.
 * Batching: ETAs are worked out once per feed (15 s); the scheduler runs again at once for a shared
 * state change or an action, and at most every 6 s otherwise.
 */
import * as T from "./tbfm-core.js";
import { getAirport, loadAirports, fpFields } from "./fca-metering.js";
import { loadNavData, isNavReady } from "./route-engine.js";
import { fetchWinds, bindWindAirportLookup } from "./winds-aloft.js";
import { gateEtaFor } from "./gate-eta.js";
import { wakeFromFp, AIRCRAFT_ENGINE } from "./mit-monitor.js";
import { getAccessApiBase } from "./vatflow-access-api.js";
import { getStoredToken } from "./vatflow-auth.js";

export const VATSIM_URL = "https://data.vatsim.net/v3/vatsim-data.json";
export const FEED_MS = 15000;
export const RUN_MS = 6000;
export const FOLLOW_MS = 20000;
export const CHANNEL = "vatflow-tbfm";
const TRACK_PTS = 40;
const OTHERS_NM = 300;
const PRACTICE_LS = "vatflow.tbfm.practice.";

export const ERRORS = {
  denied: "The hub refused: controlling needs a VATFLOW account whose ARTCC covers this airport (view only otherwise)",
  hub_offline: "The VATFLOW hub is offline",
  not_found: "That item is no longer on the hub",
  bad_block: "The interval must end after it starts",
};

export async function loadAdaptation(apt) {
  const r = await fetch(`data/tbfm/${apt}.json`, { cache: "no-cache" });
  if (!r.ok) throw new Error(`No TBFM adaptation for ${apt} (data/tbfm/${apt}.json)`);
  return r.json();
}

let channel = null;
export function getChannel() {
  if (!channel && typeof BroadcastChannel !== "undefined") channel = new BroadcastChannel(CHANNEL);
  return channel;
}

export function createTbfmEngine({ apt, follow = false, onUpdate = () => {} }) {
  const E = {
    apt, A: null, error: "", feedAt: 0, feedOk: null, flights: [], result: null, view: null,
    others: [], othersAt: 0, wantOthers: false, refresh: () => fetchFeed(),
    hub: null, hubStatus: "wait", level: "view", authed: false,
    practice: false, local: null, tracks: {}, following: 0, selected: null, gone: {},
  };
  let depsReady = false;
  let prev = {}, seen = { all: 0, ids: {} }, ws = null, retry = 0, acks = [], lastRun = 0, runTimer = null;
  const emit = () => { try { onUpdate(E); } catch (e) { console.error(e); } };

  /* ---------------- shared state ---------------- */
  const shared = () => (E.practice ? E.local : E.hub) || T.emptyShared(apt);
  E.canControl = () => E.practice || E.level === "full" || E.level === "partial";
  E.levelText = () => (E.practice ? "PRACTICE (THIS BROWSER ONLY)" : E.hubStatus === "old" ? "HUB HAS NO TBFM SERVICE: VIEW ONLY" : E.hubStatus !== "ok" ? "HUB OFFLINE: VIEW ONLY" : { full: "FULL CONTROLLING", partial: "PARTIAL CONTROL", view: "NON-CONTROLLING (VIEW ONLY)" }[E.level]);
  E.setPractice = (on) => {
    E.practice = !!on;
    if (on && !E.local) {
      try { E.local = JSON.parse(localStorage.getItem(PRACTICE_LS + apt)) || null; } catch (_) { E.local = null; }
      if (!E.local) E.local = JSON.parse(JSON.stringify(E.hub || T.emptyShared(apt)));
    }
    seen = { all: shared().reschedAll || 0, ids: { ...(shared().resched || {}) } };
    run(true);
  };
  const saveLocal = () => { try { localStorage.setItem(PRACTICE_LS + apt, JSON.stringify(E.local)); } catch (_) {} };

  /** One change: to the hub (checked there) or to the practice state. */
  E.op = (m) => new Promise((resolve) => {
    const msg = { ...m, apt };
    if (E.practice) { E.local = T.applyLocal(E.local, msg, Date.now()); saveLocal(); run(true); resolve({ ok: true }); return; }
    if (!ws || ws.readyState !== 1) { resolve({ ok: false, error: "hub_offline" }); return; }
    acks.push(resolve);
    ws.send(JSON.stringify({ type: "tbfm-op", ...msg }));
  });

  function connect() {
    try { ws = new WebSocket(getAccessApiBase().replace(/^http/, "ws")); } catch (_) { E.hubStatus = "bad"; emit(); return; }
    ws.onopen = () => {
      retry = 0;
      const t = getStoredToken();
      if (t) ws.send(JSON.stringify({ type: "auth", token: t }));
      ws.send(JSON.stringify({ type: "tbfm-who", apt }));
      // A hub without the TBFM service never sends tbfm-all.
      setTimeout(() => { if (ws && ws.readyState === 1 && E.hubStatus !== "ok") { E.hubStatus = "old"; emit(); } }, 6000);
    };
    ws.onmessage = (ev) => {
      let m;
      try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (m.type === "authok") { E.authed = !!m.ok; ws.send(JSON.stringify({ type: "tbfm-who", apt })); return; }
      if (m.type === "tbfm-level" && m.apt === apt) { E.level = m.level; emit(); return; }
      if (m.type === "tbfm-ack") { if (m.level) E.level = m.level; const cb = acks.shift(); if (cb) cb(m); return; }
      if (m.type === "tbfm-all") { E.hub = (m.airports || {})[apt] || T.emptyShared(apt); E.hubStatus = "ok"; if (!E.practice) seen = { all: E.hub.reschedAll || 0, ids: { ...(E.hub.resched || {}) } }; run(true); return; }
      if (m.type === "tbfm" && m.apt === apt) { E.hub = m.state; E.hubStatus = "ok"; run(true); }
    };
    ws.onclose = () => {
      for (const cb of acks.splice(0)) cb({ ok: false, error: "hub_offline" });
      E.hubStatus = retry > 2 ? "bad" : "wait";
      emit();
      retry = Math.min(retry + 1, 6);
      setTimeout(connect, 2000 * retry);
    };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  }

  /* ---------------- feed and ETAs ---------------- */
  const etaCache = new Map();
  function etaOf(p, now) {
    const star = T.meterFixFor(p.route, E.A, p.lat != null ? [p.lat, p.lon] : null);
    if (!star || !star.star || !isNavReady()) return null;
    const k = [p.callsign, p.route, p.deptime, p.phase, p.lat, p.lon, p.gs, p.alt, Math.floor(now / 15000)].join("|");
    if (etaCache.has(k)) return etaCache.get(k);
    if (etaCache.size > 4000) etaCache.clear();
    let r = null;
    // ETA to the meter fix itself (on the expanded STAR), not to the STAR's first point.
    const gate = ((E.A.meterFixes[star.mf] || {}).gates || {})[star.star] || star.mf;
    try { r = gateEtaFor(p, { name: gate, ll: E.A.meterFixes[star.mf].ll }, now); } catch (_) { r = null; }
    etaCache.set(k, r);
    return r;
  }

  /** Other airborne traffic within OTHERS_NM of the airport (the PGUI's non-metered layer, E.wantOthers). */
  function others(d) {
    const out = [];
    for (const p of d.pilots || []) {
      if (typeof p.latitude !== "number" || (p.groundspeed || 0) < 50) continue;
      if (p.flight_plan && String(p.flight_plan.arrival || "").toUpperCase() === apt) continue;
      if (T.distNm([p.latitude, p.longitude], E.A.ll) > OTHERS_NM) continue;
      out.push({ id: p.callsign, lat: p.latitude, lon: p.longitude, alt: p.altitude || 0, gs: p.groundspeed || 0, hdg: p.heading || 0,
        dep: p.flight_plan ? p.flight_plan.departure : "", arr: p.flight_plan ? p.flight_plan.arrival : "", type: p.flight_plan ? String(p.flight_plan.aircraft_short || "") : "" });
    }
    return out;
  }

  async function fetchFeed() {
    const followingNow = follow && Date.now() - E.following < FOLLOW_MS;
    const depsAtStart = depsReady;
    if (followingNow && !E.wantOthers) return;
    try {
      const r = await fetch(VATSIM_URL, { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const d = await r.json();
      const now = Date.now();
      E.others = E.wantOthers ? others(d) : [];
      E.othersAt = now;
      if (followingNow) { emit(); return; }
      const out = [];
      const add = (p, prefile) => {
        const fp = p.flight_plan;
        if (!fp || String(fp.arrival || "").toUpperCase() !== apt) return;
        const gs = p.groundspeed || 0;
        const q = prefile
          ? { callsign: p.callsign, lat: null, lon: null, alt: 0, gs: 0, hdg: 0, phase: "gnd", prefile: true, wake: wakeFromFp(fp), ...fpFields(fp) }
          : { callsign: p.callsign, lat: p.latitude, lon: p.longitude, alt: p.altitude || 0, gs, hdg: p.heading || 0, phase: gs < 50 ? "gnd" : "air", wake: wakeFromFp(fp), ...fpFields(fp) };
        const f = T.toFlight(q, E.A, now, etaOf(q, now), AIRCRAFT_ENGINE);
        if (!f) return;
        if (!f.passed && (f.eta.mf < now - 10 * 60e3 || f.eta.mf > now + 4 * 3600e3)) return;
        if (f.air) {
          const tr = E.tracks[f.id] || (E.tracks[f.id] = []);
          const last = tr[tr.length - 1];
          if (!last || last[0] !== f.lat || last[1] !== f.lon) tr.push([f.lat, f.lon, now]);
          if (tr.length > TRACK_PTS) tr.splice(0, tr.length - TRACK_PTS);
        }
        out.push(f);
      };
      const seenCs = new Set();
      for (const p of d.pilots || []) { if (typeof p.latitude === "number") { add(p, false); seenCs.add(p.callsign); } }
      for (const p of d.prefiles || []) if (!seenCs.has(p.callsign)) add(p, true);
      // Pilots who disconnect hold their slot for goneHoldMin, then it's released.
      const hold = (E.A.goneHoldMin ?? T.DEFAULTS.goneHoldMin) * 60e3;
      const ids = new Set(out.map((f) => f.id));
      for (const f of E.flights) if (!ids.has(f.id) && f.status !== "gone" && prev[f.id] && prev[f.id].sta) E.gone[f.id] = { f: { ...f, status: "gone" }, since: now };
      for (const [cs, g] of Object.entries(E.gone)) {
        if (ids.has(cs) || now - g.since > hold) { delete E.gone[cs]; continue; }
        out.push(g.f);
      }
      for (const cs of Object.keys(E.tracks)) if (!ids.has(cs) && !E.gone[cs]) delete E.tracks[cs];
      E.flights = out;
      // Flights worked out before the routes could be expanded are never scheduled.
      if (depsAtStart) E.ready = true;
      else if (!E.ready) out.length = 0;
      E.feedAt = now;
      E.feedOk = true;
    } catch (e) {
      E.feedOk = false;
      console.warn("VATSIM feed:", e);
    }
    run(true);
  }

  /* ---------------- schedule ---------------- */
  function run(force = false) {
    // No schedule (and nothing frozen) until routes can be expanded: straight-line ETAs frozen now would stick.
    if (!E.A || !E.ready) { emit(); return; }
    if (follow && Date.now() - E.following < FOLLOW_MS) { emit(); return; }
    const now = Date.now();
    if (!force && now - lastRun < RUN_MS) { clearTimeout(runTimer); runTimer = setTimeout(() => run(true), RUN_MS - (now - lastRun)); return; }
    lastRun = now;
    const S = shared();
    // Flights past the meter fix stay on the runway timeline with the STA they had.
    const flights = E.flights.map((f) => (f.passed ? (prev[f.id] && prev[f.id].sta ? { ...f, eta: { mf: prev[f.id].eta.mf, rwy: f.eta.rwy, oma: null } } : null) : f)).filter(Boolean);
    const { config, seen: s2 } = T.configFrom(E.A, S, prev, seen);
    seen = s2;
    E.config = config;
    E.input = flights;
    E.result = T.schedule(flights, config, now);
    prev = T.prevOf(E.result);
    if (!E.practice && E.canControl() && E.hubStatus === "ok") {
      const nf = T.newlyFrozen(E.result, S);
      if (Object.keys(nf).length) E.op({ op: "freeze", sta: nf });
    } else if (E.practice) {
      const nf = T.newlyFrozen(E.result, S);
      if (Object.keys(nf).length) { E.local = T.applyLocal(E.local, { op: "freeze", sta: nf }, now); saveLocal(); }
    }
    E.view = viewOf();
    if (!follow) { const ch = getChannel(); if (ch) ch.postMessage({ t: "sched", apt, at: now, view: E.view }); }
    emit();
  }

  /** What the displays draw (also what the TGUI sends the PGUI). */
  function viewOf() {
    const S = shared();
    return {
      at: Date.now(), feedAt: E.feedAt, feedOk: E.feedOk, hubStatus: E.hubStatus, level: E.level, practice: E.practice,
      runwayConfig: E.result.runwayConfig, conflicts: E.result.conflicts, warnings: E.result.warnings,
      flights: E.result.flights, tracks: E.tracks, blocked: E.config.blocked, blockedSlots: E.config.blockedSlots,
      seqConstraints: E.config.seqConstraints, meteringOff: E.config.meteringOff, metering: S.metering !== false,
      mfRate: E.config.mfRate, rwyRate: E.config.rwyRate, mit: E.config.mit, log: S.log || [],
    };
  }
  E.findSlot = (id, after) => T.findSlot(E.result, E.config, id, after);
  /** What the schedule would be with flight `id` given STA `t` at its meter fix (nothing is sent). */
  E.preview = (id, t) => T.schedule(E.input || [], { ...E.config, prev, reschedule: [], rescheduleAll: false, manual: { ...E.config.manual, [id]: t } }, Date.now());

  /* ---------------- selection across tabs ---------------- */
  E.select = (id, center = false) => {
    E.selected = id;
    const ch = getChannel();
    if (ch) ch.postMessage({ t: "sel", apt, id, center });
    emit();
  };
  const ch = getChannel();
  if (ch) ch.addEventListener("message", (ev) => {
    const m = ev.data || {};
    if (m.apt !== apt) return;
    if (m.t === "sel") { E.selected = m.id; E.centerReq = m.center ? m.id : null; emit(); }
    if (m.t === "sched" && follow) { E.following = Date.now(); E.view = m.view; emit(); }
  });

  /* ---------------- start ---------------- */
  E.start = async () => {
    try { E.A = await loadAdaptation(apt); } catch (e) { E.error = e.message; emit(); return E; }
    bindWindAirportLookup(getAirport);
    const airports = new Promise((res) => { try { const p = loadAirports(res); if (p && p.then) p.then(res, res); } catch (_) { res(); } });
    const nav = loadNavData().catch((e) => console.warn("Nav data:", e));
    const winds = Promise.race([fetchWinds().catch(() => {}), new Promise((r) => setTimeout(r, 10000))]);
    Promise.all([airports, nav, winds]).then(() => { depsReady = true; etaCache.clear(); fetchFeed(); });
    connect();
    fetchFeed();
    setInterval(fetchFeed, FEED_MS);
    setInterval(() => run(), RUN_MS);
    setInterval(() => fetchWinds().then(() => etaCache.clear()).catch(() => {}), 3600e3);
    return E;
  };
  return E;
}
