/**
 * Pure part of scripts/build-event-ground.mjs: turns StatSim position logs of an event's arrivals into
 * per-flight ground times, and reports how the ground traffic behaved. Tests: node scripts/test-event-ground.mjs
 *
 * Times in the saved file are minutes from the event's t0 (one decimal).
 */
const MIN = 60e3;
export const AIR_KT = 50;     // airborne at or above this groundspeed
export const MOVE_KT = 3;     // moving on the ground (pushback shows as 3-4 kt)
export const AT_FIELD_NM = 5; // first seen this close to the origin = connected there

export function distNm(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(x)));
}

/**
 * One flight's milestones from its position log (ms, or null):
 * conn (first position), seen ('gnd' at the origin, 'air', or 'other'), move (first >= MOVE_KT before
 * wheels-up), off (first >= AIR_KT), land (the list's arrival time).
 */
export function milestones(pos, landMs, originLL) {
  if (!pos.length) return null;
  const p0 = pos[0];
  const atOrigin = originLL && p0.lat != null ? distNm([p0.lat, p0.lon], originLL) <= AT_FIELD_NM : false;
  const seen = p0.spd >= AIR_KT ? "air" : atOrigin ? "gnd" : "other";
  const offP = pos.find((p) => p.spd >= AIR_KT);
  const off = offP ? offP.t : null;
  let move = null;
  if (seen === "gnd") {
    const m = pos.find((p) => p.spd >= MOVE_KT && (off == null || p.t <= off));
    move = m ? m.t : off;
  }
  return { conn: p0.t, seen, move, off, land: landMs };
}

const rel = (ms, t0) => (ms == null ? null : Math.round(((ms - t0) / MIN) * 10) / 10);

/** The file saved per event: flights [{cs, o, d, ac, conn, seen, move, off, land}] in minutes from t0. */
export function summarize({ id, name, fields, t0, from, to, flights, origins, ll }) {
  const rows = [];
  for (const f of flights) {
    const m = milestones(f.pos, f.t, ll(f.apt));
    if (!m) continue;
    const o = ll(f.apt), d = ll(f.dest);
    rows.push({ cs: f.cs, o: f.apt, d: f.dest, ac: f.ac, nm: o && d ? Math.round(distNm(o, d)) : null,
      conn: rel(m.conn, t0), seen: m.seen, move: rel(m.move, t0), off: rel(m.off, t0), land: rel(m.land, t0) });
  }
  const org = {};
  for (const [k, v] of Object.entries(origins)) org[k] = { toEvent: v.toEvent, deps: v.deps.map((t) => rel(t, t0)) };
  return { id, name, fields, t0: new Date(t0).toISOString(), fromMin: rel(from, t0), toMin: rel(to, t0), source: "statsim.net", flights: rows, origins: org };
}

/* ---------------------------------------------------------------- analysis */

export function pct(xs, q) {
  const a = xs.filter((x) => x != null && isFinite(x)).sort((x, y) => x - y);
  if (!a.length) return null;
  const i = (a.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
  return Math.round((a[lo] + (a[hi] - a[lo]) * (i - lo)) * 10) / 10;
}
const q3 = (xs) => ({ n: xs.filter((x) => x != null).length, p25: pct(xs, 0.25), med: pct(xs, 0.5), p75: pct(xs, 0.75), p90: pct(xs, 0.9) });

/** A flight's state at minute t: 'none' (not connected), 'parked', 'taxi', 'air', 'landed'. */
export function stateAt(f, t) {
  if (f.land != null && t >= f.land) return "landed";
  if (f.conn == null || t < f.conn) return "none";
  if (f.seen === "air" || (f.off != null && t >= f.off)) return "air";
  if (f.seen !== "gnd") return "air";
  if (f.move != null && t >= f.move) return "taxi";
  return "parked";
}

/** Arrivals that landed in [a, b) minutes, split by their state `lead` minutes before they landed. */
export function visibility(flights, lead, a, b) {
  const out = { n: 0, none: 0, parked: 0, taxi: 0, air: 0 };
  for (const f of flights) {
    if (f.land == null || f.land < a || f.land >= b) continue;
    out.n++;
    const s = stateAt(f, f.land - lead);
    out[s === "landed" ? "air" : s]++;
  }
  return out;
}

/**
 * For aircraft parked at a given time, how much longer until they got airborne, by how long they had
 * already been parked. Sampled every `stepMin` across [a, b). Each sample is one (flight, time) pair.
 */
export function parkedRemaining(flights, a, b, stepMin = 10, buckets = [0, 15, 30, 60, 120]) {
  const by = buckets.map((lo, i) => ({ lo, hi: buckets[i + 1] ?? Infinity, rem: [] }));
  for (let t = a; t < b; t += stepMin) {
    for (const f of flights) {
      if (stateAt(f, t) !== "parked" || f.off == null) continue;
      const age = t - f.conn;
      const bk = by.find((x) => age >= x.lo && age < x.hi);
      bk.rem.push(f.off - t);
    }
  }
  return by.map((x) => ({ lo: x.lo, hi: x.hi, ...q3(x.rem) }));
}

/** Most departures in any `winMin` window, scaled to an hour, and the total, for each origin. */
export function originRates(origins, a, b, winMin = 30) {
  const out = [];
  for (const [o, v] of Object.entries(origins)) {
    const d = v.deps.filter((t) => t >= a && t < b);
    let peak = 0;
    for (let i = 0, j = 0; i < d.length; i++) {
      while (d[i] - d[j] >= winMin) j++;
      peak = Math.max(peak, i - j + 1);
    }
    out.push({ o, toEvent: v.toEvent, deps: d.length, peakHr: Math.round((peak * 60) / winMin) });
  }
  return out.sort((x, y) => y.toEvent - x.toEvent);
}

/**
 * The error of "departs now" for parked aircraft (what the pages do once the P-time has passed):
 * predicted wheels-up = t + taxi, actual = off. Returns quantiles of (actual - predicted) in minutes.
 */
export function departsNowError(flights, a, b, taxiMin = 15, stepMin = 10) {
  const err = [];
  for (let t = a; t < b; t += stepMin) for (const f of flights) if (stateAt(f, t) === "parked" && f.off != null) err.push(f.off - (t + taxiMin));
  return q3(err);
}

const fmt = (x) => (x == null ? "  -" : String(x).padStart(5));
const pctOf = (n, d) => (d ? Math.round((100 * n) / d) + "%" : "-");

/** Printed report of one event file. */
export function report(data) {
  const F = data.flights;
  const core = [0, 240]; // the event's first four hours
  const gnd = F.filter((f) => f.seen === "gnd");
  const L = [];
  L.push(`${data.name} (${data.fields.join(", ")}), t0 ${data.t0}. ${F.length} arrivals in the window, ${gnd.length} connected on the ground at their origin.`);
  L.push("");
  L.push("Ground times (min)              n   p25   med   p75   p90");
  const row = (label, xs) => { const s = q3(xs); L.push(`${label.padEnd(28)}${String(s.n).padStart(5)} ${fmt(s.p25)} ${fmt(s.med)} ${fmt(s.p75)} ${fmt(s.p90)}`); };
  row("connect -> first move", gnd.map((f) => (f.move != null ? f.move - f.conn : null)));
  row("first move -> wheels-up", gnd.map((f) => (f.move != null && f.off != null ? f.off - f.move : null)));
  row("connect -> wheels-up", gnd.map((f) => (f.off != null ? f.off - f.conn : null)));
  row("wheels-up -> landed", F.map((f) => (f.off != null && f.land != null ? f.land - f.off : null)));
  L.push("");
  L.push(`Where each arrival landing in t0..t0+4h was, N minutes before it landed`);
  L.push("lead   arrivals  not conn.  parked  taxiing  airborne");
  for (const lead of [30, 60, 90, 120, 180, 240]) {
    const v = visibility(F, lead, ...core);
    L.push(`${String(lead).padStart(4)}  ${String(v.n).padStart(9)}  ${pctOf(v.none, v.n).padStart(9)}  ${pctOf(v.parked, v.n).padStart(6)}  ${pctOf(v.taxi, v.n).padStart(7)}  ${pctOf(v.air, v.n).padStart(8)}`);
  }
  L.push("");
  L.push("Parked aircraft: minutes still to wheels-up, by how long already parked (sampled every 10 min, t0-60..t0+240)");
  L.push("parked for      samples   p25   med   p75   p90");
  for (const b of parkedRemaining(F, -60, 240)) L.push(`${`${b.lo}-${b.hi === Infinity ? "" : b.hi} min`.padEnd(14)}${String(b.n).padStart(9)} ${fmt(b.p25)} ${fmt(b.med)} ${fmt(b.p75)} ${fmt(b.p90)}`);
  const e = departsNowError(F, -60, 240);
  L.push(`"Departs in 15 min" for every parked aircraft: actual minus predicted wheels-up p25 ${e.p25}, median ${e.med}, p75 ${e.p75}, p90 ${e.p90} (${e.n} samples)`);
  L.push("");
  L.push("Busiest origins: departures to anywhere, t0-60..t0+240");
  L.push("origin  to event  departures  peak/hr (30-min window)");
  for (const r of originRates(data.origins, -60, 240).slice(0, 12)) L.push(`${r.o.padEnd(6)}  ${String(r.toEvent).padStart(8)}  ${String(r.deps).padStart(10)}  ${String(r.peakHr).padStart(7)}`);
  return L.join("\n");
}
