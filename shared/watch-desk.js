/**
 * Watch desk: one ARTCC's view of an event field's arrivals.
 *
 * A TMU working the event sits on a center that feeds it (a Tier 1 neighbour of
 * the field's home center, say ZTL for KMCO) and wants that center's traffic
 * only: which arrivals are inside it now, which depart from its fields, which
 * will cross it later, where and when each one leaves it for the next center,
 * and what in-trail spacing the center should give for each arrival gate.
 *
 * Each arrival's filed route is expanded (shared/route-engine.js) and, for an
 * airborne flight, cut at the aircraft's position. The route is sampled every
 * DESK_SAMPLE_NM to find where it is inside the watched center; the last time it
 * leaves the center before the field is the border crossing (bisected to about a
 * mile). When the aircraft passes it is the gate ETA minus the miles still to fly
 * to the gate fix at STREAM_KT, the same clock the merge points use.
 *
 * MIT: in each rolling 60-minute window (by landing time, like the rest of
 * VATSMART) a gate gets its max-min fair share of the rate (calcGateMit). When
 * the gate is over its share, every stream onto it takes the same cut: the
 * watched center keeps its proportion of the gate's share (9 of 13 GRNCH arrivals
 * with room for 8 gives it 5.5 an hour), and its MIT is what that allows at
 * MIT_NOMINAL_KT. Nothing is recommended for a gate that has room.
 */
import { calcGateMit, NO_GATE, MIT_NOMINAL_KT, GATE_MIT_STEP_NM, GATE_MIT_MAX_NM } from "./mit-monitor.js";
import { STREAM_KT } from "./merge-points.js";

const MIN = 60000, HOUR = 3600000;
export const DESK_SAMPLE_NM = 8;          // route sampling step when looking for the center's border
export const DESK_BIN_MIN = 15;           // border-crossing chart bins
export const DESK_BINS = 12;              // three hours of them
export const FIX_NEAR_NM = 45;            // a crossing is named after the nearest route fix within this
export const DESK_HORIZON_MIN = 180;      // flights that leave the center later than this are only counted
export const DESK_MIN_STREAM = 3;         // a center sending fewer than this an hour onto a gate gets no MIT (one flight isn't a stream)
export const DESK_OVER_MIN = 1;           // and only when it sends at least one aircraft more than its part
export const DESK_PRACTICAL_MIT = 60;     // past this, in-trail can't absorb it: the rest is ground delay at the center's fields

function gcNm(a, b, c, d) {
  const r = x => x * Math.PI / 180, R = 3440.065;
  const h = Math.sin(r(c - a) / 2) ** 2 + Math.cos(r(a)) * Math.cos(r(c)) * Math.sin(r(d - b) / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}
export const mitFor = rate => rate > 0
  ? Math.min(GATE_MIT_MAX_NM, Math.max(GATE_MIT_STEP_NM, Math.ceil(MIT_NOMINAL_KT / rate / GATE_MIT_STEP_NM) * GATE_MIT_STEP_NM))
  : GATE_MIT_MAX_NM;

/** "ZTL", "KZTL", " ztl " -> "ZTL"; anything that isn't a three-letter id -> "" */
export function normCenter(s) {
  const t = String(s || "").toUpperCase().replace(/[^A-Z]/g, "");
  const id = t.length === 4 && t[0] === "K" ? t.slice(1) : t;
  return /^[A-Z]{3}$/.test(id) ? id : "";
}

/** Tier of `center` relative to the field's home center: 0 home, 1 adjacent, 2 adjacent to a Tier 1, else null. */
export function tierOf(center, home, neighbors = {}) {
  if (!center || !home) return null;
  if (center === home) return 0;
  const t1 = neighbors[home] || [];
  if (t1.includes(center)) return 1;
  if (t1.some(c => (neighbors[c] || []).includes(center))) return 2;
  return null;
}

/** Tier 1 and Tier 2 centers around the home center, each list sorted. */
export function tiersAround(home, neighbors = {}) {
  const t1 = [...(neighbors[home] || [])].sort();
  const t2 = [...new Set(t1.flatMap(c => neighbors[c] || []))].filter(c => c !== home && !t1.includes(c)).sort();
  return { t1, t2 };
}

/* local flat projection, good enough to drop a point on a route leg */
function project(p, a, b) {
  const k = Math.cos(p[0] * Math.PI / 180);
  const ax = a[1] * k, ay = a[0], bx = b[1] * k, by = b[0], px = p[1] * k, py = p[0];
  const dx = bx - ax, dy = by - ay, L = dx * dx + dy * dy;
  const u = L ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L)) : 0;
  return { u, ll: [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u] };
}

/**
 * The route still to fly: [{ name, ll, via, d, ai }] with d = nm from the start
 * and ai = the anchor's index (null for the aircraft's own position).
 * pos = [lat, lon] for an airborne flight (the route is cut at the leg nearest it), else null.
 */
export function remainingPath(anchors, pos = null) {
  const pts = (anchors || []).map((a, i) => ({ name: a.name, ll: a.ll, via: a.via || "", ai: i })).filter(a => a.ll);
  if (!pts.length) return [];
  let path = pts;
  if (pos && pts.length > 1) {
    let best = null;
    for (let i = 0; i < pts.length - 1; i++) {
      const pr = project(pos, pts[i].ll, pts[i + 1].ll);
      const off = gcNm(pos[0], pos[1], pr.ll[0], pr.ll[1]);
      if (!best || off < best.off - 1e-9) best = { i, off };
    }
    path = [{ name: "", ll: pos, via: "", ai: null }, ...pts.slice(best.i + 1)];
  }
  let d = 0;
  return path.map((p, i) => {
    if (i) d += gcNm(path[i - 1].ll[0], path[i - 1].ll[1], p.ll[0], p.ll[1]);
    return { ...p, d };
  });
}

/* the point d nm along the path */
function pointAt(path, d) {
  for (let i = 1; i < path.length; i++) {
    if (path[i].d >= d) {
      const a = path[i - 1], b = path[i], seg = b.d - a.d;
      const u = seg > 0 ? (d - a.d) / seg : 0;
      return [a.ll[0] + (b.ll[0] - a.ll[0]) * u, a.ll[1] + (b.ll[1] - a.ll[1]) * u];
    }
  }
  return path[path.length - 1].ll;
}

/**
 * Where the path is inside the center: { startsIn, entry, exit } with entry / exit
 * as { d, ll } (nm from the path start). exit is the last time the path leaves the
 * center; null when the path ends inside it (the field is in the center) or never
 * enters. entry is where it comes in before that exit (null when it starts inside).
 * Returns null when the path never touches the center.
 */
export function centerSpan(path, inCenter, step = DESK_SAMPLE_NM) {
  if (!path.length) return null;
  const total = path[path.length - 1].d;
  const ds = [];
  for (let d = 0; d < total; d += step) ds.push(d);
  ds.push(total);
  const ins = ds.map(d => { const ll = pointAt(path, d); return inCenter(ll[0], ll[1]) === true; });
  if (!ins.some(Boolean)) return null;
  const refine = (lo, hi, loIn) => {          // the border between two samples
    for (let k = 0; k < 6; k++) {
      const mid = (lo + hi) / 2, ll = pointAt(path, mid);
      if ((inCenter(ll[0], ll[1]) === true) === loIn) lo = mid; else hi = mid;
    }
    const d = (lo + hi) / 2;
    return { d, ll: pointAt(path, d) };
  };
  let last = -1;
  for (let i = ins.length - 1; i >= 0; i--) if (ins[i]) { last = i; break; }
  const exit = last === ins.length - 1 ? null : refine(ds[last], ds[last + 1], true);
  let first = last;
  while (first > 0 && ins[first - 1]) first--;
  const startsIn = first === 0;
  const entry = startsIn ? null : refine(ds[first - 1], ds[first], false);
  return { startsIn, entry, exit, total };
}

/* the route fix nearest a point, within FIX_NEAR_NM: { name, via, nm } or null */
function nearFix(path, ll) {
  let best = null;
  for (const p of path) {
    if (!p.name || p.ai == null || !/^[A-Z0-9]{2,5}$/.test(p.name)) continue;
    const nm = gcNm(ll[0], ll[1], p.ll[0], p.ll[1]);
    if (nm <= FIX_NEAR_NM && (!best || nm < best.nm)) best = { name: p.name, via: p.via, nm: Math.round(nm) };
  }
  return best;
}

/**
 * One center's desk for the event field.
 *   sit        buildSituation(...) (live, roll.windows, cap, slots, reroutes, merges, restrictions)
 *   center     the watched center ("ZTL"); home = the field's own center (for the tier)
 *   neighbors  data/artcc-neighbors.json
 *   routeOf    callsign -> pilot { dep, arr, route, lat, lon, ... } or null
 *   anchorsFor pilot -> expanded route anchors
 *   gateIndex  (anchors, gate) -> gate fix index or -1
 *   inCenter   (lat, lon) -> true when inside the watched center
 *   artccFor   (lat, lon) -> center id (names the center a crossing hands off to)
 * Returns { center, home, tier, flights, bins, mits, merges, restrictions, counts, later, peak }; flights that
 * leave the center more than horizonMin from now are only counted in `later`.
 */
export function buildWatchDesk({ sit, center, home = "", neighbors = {}, routeOf, anchorsFor, gateIndex, inCenter, artccFor = () => null, now = sit && sit.now, horizonMin = DESK_HORIZON_MIN }) {
  const tier = tierOf(center, home, neighbors);
  const out = { center, home, tier, flights: [], bins: [], mits: [], merges: [], restrictions: [], counts: { in: 0, dep: 0, up: 0 }, later: 0, peak: null };
  if (!center || !sit) return out;

  const slotBy = new Map((sit.slots || []).flatMap(r => r.moves || []).map(m => [m.callsign, m]));
  const rerouteBy = new Map();
  for (const r of [...(sit.closures || []), ...(sit.reroutes || [])]) for (const m of r.moves || []) if (!rerouteBy.has(m.callsign)) rerouteBy.set(m.callsign, { ...m, from: r.gate });

  for (const f of sit.live || []) {
    const p = routeOf(f.callsign);
    if (!p) continue;
    let anchors;
    try { anchors = anchorsFor(p); } catch (_) { anchors = null; }
    if (!anchors || anchors.length < 2) continue;
    const airborne = f.status === "AIRBORNE" && f.lat != null;
    const path = remainingPath(anchors, airborne ? [f.lat, f.lon] : null);
    if (path.length < 2) continue;
    const span = centerSpan(path, inCenter);
    if (!span) continue;

    /* when it passes a point d nm along the path */
    const gi = f.gate && f.gate !== NO_GATE ? gateIndex(anchors, f.gate) : -1;
    const gp = gi >= 0 ? path.find(x => x.ai === gi) : null;
    const timeAt = d => {
      let t;
      if (gp && f.gateEta && d <= gp.d) t = f.gateEta - (gp.d - d) / STREAM_KT * HOUR;
      else if (gp && f.gateEta && f.eta > f.gateEta && span.total > gp.d) t = f.gateEta + (f.eta - f.gateEta) * Math.min(1, (d - gp.d) / (span.total - gp.d));
      else t = f.eta - (span.total - d) / STREAM_KT * HOUR;
      return Math.max(now, t);
    };
    const where = span.startsIn ? (airborne ? "in" : "dep") : "up";
    const exit = span.exit;
    const crossT = exit ? timeAt(exit.d) : f.eta;
    if (crossT > now + horizonMin * MIN && where !== "in") { out.later++; continue; }
    let next = "";
    if (exit) {
      const beyond = pointAt(path, Math.min(span.total, exit.d + 3));
      next = artccFor(beyond[0], beyond[1]) || "";
    }
    const fix = exit ? nearFix(path, exit.ll) : null;
    out.counts[where]++;
    out.flights.push({
      callsign: f.callsign, type: f.type, dep: f.dep, gate: f.gate, status: f.status, prefiled: !!f.prefiled, where,
      eta: f.eta, gateEta: f.gateEta, gateFix: f.gateFix,
      lat: f.lat, lon: f.lon, alt: f.alt, gs: f.gs, hdg: f.hdg,
      entryT: span.entry ? timeAt(span.entry.d) : null, entryLL: span.entry ? span.entry.ll : null,
      crossT, crossLL: exit ? exit.ll : null, crossFix: fix ? fix.name : "", crossVia: fix ? fix.via : "", crossFixNm: fix ? fix.nm : null,
      nmToBorder: exit ? Math.round(exit.d) : null, next,
      slot: slotBy.get(f.callsign) || null, reroute: rerouteBy.get(f.callsign) || null,
      /* when it passes each fix still ahead (for MIT the center says it is giving) */
      fixTimes: Object.fromEntries(path.filter(x => x.ai != null && x.name).map(x => [x.name, timeAt(x.d)])),
    });
  }
  out.flights.sort((a, b) => a.crossT - b.crossT || a.callsign.localeCompare(b.callsign));

  /* border crossings per 15 minutes, by gate */
  const t0 = Math.floor(now / (DESK_BIN_MIN * MIN)) * DESK_BIN_MIN * MIN;
  for (let i = 0; i < DESK_BINS; i++) {
    const start = t0 + i * DESK_BIN_MIN * MIN, end = start + DESK_BIN_MIN * MIN;
    const byGate = {};
    let n = 0;
    for (const f of out.flights) if (f.crossT >= start && f.crossT < end) { byGate[f.gate] = (byGate[f.gate] || 0) + 1; n++; }
    out.bins.push({ start, end, n, byGate });
  }

  /* MIT for the center, per gate, from the rolling windows */
  const cap = sit.cap ? sit.cap.capacity : 0;
  const windows = (sit.roll && sit.roll.windows) || [];
  const mine = new Set(out.flights.map(f => f.callsign));
  const byGate = {};
  windows.forEach((w, wi) => {
    const inWin = (sit.live || []).filter(f => f.eta >= w.start && f.eta < w.end && f.gate && f.gate !== NO_GATE);
    const desk = {};
    for (const f of inWin) if (mine.has(f.callsign)) desk[f.gate] = (desk[f.gate] || 0) + 1;
    let total = 0;
    for (const n of Object.values(desk)) total += n;
    if (total > (out.peak ? out.peak.n : -1)) out.peak = { start: w.start, end: w.end, n: total };
    if (!cap) return;
    const rows = calcGateMit(cap, w.entries, w.unassigned, MIT_NOMINAL_KT).rows;
    for (const [gate, nc] of Object.entries(desk)) {
      const r = rows.find(x => x.gate === gate);
      if (!r) continue;
      const ng = r.demand;
      const g = byGate[gate] = byGate[gate] || { gate, mit: 0, wins: [] };
      if (!r.limited) continue;
      /* every stream onto the gate takes the same cut: the center keeps its proportion of the gate's share */
      const slice = r.slice * Math.min(1, nc / Math.max(ng, nc));
      if (nc < DESK_MIN_STREAM || nc - slice < DESK_OVER_MIN - 1e-9) continue;
      g.wins.push({ i: wi, start: w.start, end: w.end, mit: mitFor(slice), n: nc, gateN: ng, gateSlice: r.slice, slice });
    }
  });
  for (const g of Object.values(byGate)) {
    if (!g.wins.length) continue;
    const peak = g.wins.reduce((a, b) => (b.mit > a.mit || (b.mit === a.mit && b.n > a.n) ? b : a));
    const fl = out.flights.filter(f => f.gate === g.gate);
    const fixes = {}, nexts = {};
    for (const f of fl) {
      if (f.crossFix) fixes[f.crossFix] = (fixes[f.crossFix] || 0) + 1;
      if (f.next) nexts[f.next] = (nexts[f.next] || 0) + 1;
    }
    const top = o => Object.entries(o).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([k]) => k);
    out.mits.push({
      gate: g.gate, mit: peak.mit, heavy: peak.mit > DESK_PRACTICAL_MIT, over: Math.round((peak.n - peak.slice) * 10) / 10, n: peak.n, gateN: peak.gateN, gateSlice: Math.round(peak.gateSlice * 10) / 10, slice: Math.round(peak.slice * 10) / 10,
      from: g.wins[0].start, until: g.wins[g.wins.length - 1].end, peakStart: peak.start, peakEnd: peak.end,
      fixes: top(fixes).slice(0, 3), to: top(nexts)[0] || "",
      gateMit: ((sit.gates || []).find(x => x.name === g.gate) || {}).peakMit || 0,
      nowNm: ((sit.gates || []).find(x => x.name === g.gate) || {}).nowNm || 0,
    });
  }
  out.mits.sort((a, b) => b.mit - a.mit || b.n - a.n || a.gate.localeCompare(b.gate));

  /* merge points with a stream from this center, and restrictions that name it */
  out.merges = (sit.merges || []).filter(m => (m.centers || []).some(c => c.id === center))
    .map(m => ({ ...m, mine: m.centers.find(c => c.id === center) }));
  const re = new RegExp("\\b(K?" + center + ")\\b", "i");
  out.restrictions = (sit.restrictions || []).filter(r => re.test([r.requesting, r.providing, r.restriction].join(" ")));
  return out;
}

/** One line telling the center what to do for a gate. */
export function deskMitText(m, center, fmtZ) {
  const at = m.fixes.length ? " over " + m.fixes.join("/") : "";
  const to = m.to ? ` to ${m.to}` : "";
  return `${center}${to}: ${m.mit} MIT${at} for ${m.gate}, ${fmtZ(m.from)}–${fmtZ(m.until)}`;
}

/* ---------------- MIT the center says it is giving ---------------- */

/**
 * "ZJAYX 20", "ZJAYX 20MIT", "20 MIT ZJAYX", "zjayx/20" -> { fix: "ZJAYX", nm: 20 }, else null.
 */
export function parseGivenMit(text) {
  const t = String(text || "").toUpperCase().replace(/\bMIT\b|MIT\b/g, " ").replace(/[\/,]/g, " ").trim();
  const parts = t.split(/\s+/).filter(Boolean);
  if (parts.length !== 2) return null;
  const num = parts.find(x => /^\d{1,3}$/.test(x)), fix = parts.find(x => /^[A-Z][A-Z0-9]{1,5}$/.test(x));
  if (!num || !fix) return null;
  const nm = +num;
  return nm >= 3 && nm <= 300 ? { fix, nm } : null;
}

/**
 * Check a MIT the center is giving over a fix against the desk's traffic.
 *   given  { fix, nm }  (the fix can also be a gate/STAR name: then the flights on that gate count)
 * Returns { fix, nm, rate, flights: [{ callsign, gate, t, gap, tight, where }], tight, gates, rec, enough, ask }
 *   flights: the desk's flights over the fix, in the order they pass it, with the projected gap to the one ahead
 *   (minutes apart at STREAM_KT); tight = closer than the MIT, airborne pairs only. rate = what the MIT lets through per hour.
 *   rec = the desk's MIT for the gate those flights land on (null if the gate has room); enough = given >= rec.
 */
export function checkGivenMit(desk, given) {
  const out = { ...given, rate: Math.round(MIT_NOMINAL_KT / given.nm * 10) / 10, flights: [], tight: 0, gates: [], rec: null, enough: true, ask: 0 };
  const over = desk.flights
    .map(f => ({ f, t: f.fixTimes && f.fixTimes[given.fix] != null ? f.fixTimes[given.fix] : f.gate === given.fix ? f.crossT : null }))
    .filter(x => x.t != null)
    .sort((a, b) => a.t - b.t);
  const nmPerMs = STREAM_KT / HOUR;
  over.forEach((x, i) => {
    const gap = i ? Math.round((x.t - over[i - 1].t) * nmPerMs) : null;
    /* only airborne pairs: a ground departure's time over the fix is a guess, and the FCA meters it */
    const tight = gap != null && gap < given.nm - 0.5 && x.f.where !== "dep" && over[i - 1].f.where !== "dep";
    if (tight) out.tight++;
    out.flights.push({ callsign: x.f.callsign, gate: x.f.gate, t: x.t, gap, tight, where: x.f.where, airborne: x.f.where !== "dep" });
  });
  out.gates = [...new Set(out.flights.map(x => x.gate))];
  const recs = desk.mits.filter(m => out.gates.includes(m.gate) || m.fixes.includes(given.fix));
  if (recs.length) {
    const top = recs.reduce((a, b) => (b.mit > a.mit ? b : a));
    out.rec = top;
    out.enough = given.nm >= top.mit;
    out.ask = out.enough ? 0 : top.mit;
  }
  return out;
}
