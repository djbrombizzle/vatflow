// Approach page (approach.html): the pure logic for one TRACON. Tests: node scripts/test-approach.mjs
//
//   traconRings(feature)            the TRACON's outline (data/approach-boundaries.geojson) as [lat, lon] rings
//   traconAirports(rings, runways)  the airports inside it (data/nav/runways.json), the primary first
//   wakeCat / requiredNm            wake turbulence categories and final-approach spacing (FAA JO 7110.65 5-5-4)
//   sequence(...)                   tool 10: landing order per runway, scheduled vs estimated times, lose / gain advice
//   climbAlerts(...)                tool 12: departures not climbing, or about to leave the TRACON below a handoff altitude
//   atisInfo / atisAlerts           tool 13: a new ATIS due (new METAR, altimeter change)
//   splitForecast(...)              tool 15: arrivals / departures per 15 minutes for the next hour, and when to open or combine
//
// Everything here is advisory and works from the public VATSIM feed (positions about every 15 s). Nothing is sent anywhere.
import { distNm, inRings } from "./dside-core.js";
import { finalsLayout, classifyFinals, relToFinal, toXY, busiestFlow } from "./finals-monitor.js";

const R = Math.PI / 180;
const angDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);
export const fmtZ = (ms) => { const d = new Date(ms); return String(d.getUTCHours()).padStart(2, "0") + String(d.getUTCMinutes()).padStart(2, "0") + "Z"; };
export const fmtMin = (sec) => { const s = Math.round(Math.abs(sec)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0"); };

/* ---------------------------------------------------------------- the TRACON */

/** A boundary feature (Polygon, MultiPolygon, LineString or MultiLineString, [lon, lat]) -> [[lat, lon], ...] rings. */
export function traconRings(feature) {
  const g = feature && feature.geometry;
  if (!g) return [];
  const flip = (line) => line.map(([lon, lat]) => [lat, lon]);
  switch (g.type) {
    case "Polygon": return g.coordinates.slice(0, 1).map(flip);
    case "MultiPolygon": return g.coordinates.map((p) => flip(p[0]));
    case "LineString": return [flip(g.coordinates)];
    case "MultiLineString": return g.coordinates.map(flip);
    default: return [];
  }
}

export function ringsBox(rings) {
  let s = 90, n = -90, w = 180, e = -180;
  for (const r of rings) for (const [la, lo] of r) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
  return { s, n, w, e };
}

/**
 * The airports inside the TRACON: [{icao, lat, lon, ends, longestFt}], the primary first. runways = data/nav/runways.json
 * ({ICAO: [[id, lat, lon, hdg, lenFt], ...]}). primaryIds: the TRACON's main airports by callsign prefix
 * (approach-sector-data.js TRACON_PREFIX_MAP, e.g. A80 -> ATL), tried as K + prefix; else the longest runway.
 */
export function traconAirports(rings, runways, primaryIds = []) {
  const box = ringsBox(rings), out = [];
  for (const [icao, ends] of Object.entries(runways || {})) {
    if (!ends || !ends.length) continue;
    const lat = ends.reduce((s, e) => s + e[1], 0) / ends.length, lon = ends.reduce((s, e) => s + e[2], 0) / ends.length;
    if (lat < box.s || lat > box.n || lon < box.w || lon > box.e || !inRings(lat, lon, rings)) continue;
    out.push({ icao, lat, lon, ends, longestFt: Math.max(...ends.map((e) => e[4] || 0)) });
  }
  const want = new Set(primaryIds.flatMap((p) => [p, "K" + p, "P" + p]));
  out.sort((a, b) => (want.has(b.icao) - want.has(a.icao)) || (b.longestFt - a.longestFt) || a.icao.localeCompare(b.icao));
  return out;
}

/* ---------------------------------------------------------------- wake turbulence */

const SMALL = /^(C1\d\d|C2[01]\d|C3[45]\d|C177|C182|C206|C208|C210|PA\d\d|P28[A-Z]|P32R|P46T|SR2\d|S22T|BE\d\d|BE3[56]|BE[5-9]\d|DA[2-6]\d|DA42|DA62|M20[A-Z]|PC12|TBM\d|C25[A-C]|C510|E50P|SF50|HDJT|PRM1|EA50|GLAS|RV\d+|AA5|P210|C150|C152|C172|C72R|LA4|PA24|PA28|PA32|PA34|PA44|PA46)$/;
/** Wake category for final-approach spacing: J super, H heavy, B757, L large, S small (by ICAO type). */
export function wakeCat(type) {
  const t = String(type || "").toUpperCase().replace(/^[HJ]\//, "").replace(/\/.*$/, "");
  if (/^A38/.test(t) || t === "A225") return "J";
  if (/^(A30|A31[0]|A33|A34|A35|B74|B76|B77|B78|MD11|DC10|IL76|IL96|A124|B52$|C5M?$|C17$|KC10|K35R|A400|L101)/.test(t)) return "H";
  if (/^B75/.test(t)) return "B757";
  if (SMALL.test(t)) return "S";
  return "L";
}

/** Miles needed between a leader and a follower on final (JO 7110.65 5-5-4, the leader over the threshold), at least minNm. */
export function requiredNm(leader, follower, minNm = 3) {
  const t = {
    J: { J: 6, H: 6, B757: 7, L: 7, S: 8 },
    H: { J: 6, H: 4, B757: 5, L: 5, S: 6 },
    B757: { S: 4 },
    L: { S: 4 }
  }[leader] || {};
  return Math.max(minNm, t[follower] || 0);
}

/** A typical final approach speed (kt) by wake category: what turns miles at the threshold into seconds. */
export const FINAL_KT = { J: 150, H: 150, B757: 140, L: 140, S: 100 };

/* ---------------------------------------------------------------- tool 10: the arrival sequencer */

export const PATH_FACTOR = 1.12;      // vectors and STAR turns: miles flown per straight-line mile to the final
export const ENTRY_NM = 10;           // aircraft join the final about this far out
export const FROZEN_NM = 12;          // on final inside this: its place is fixed, no advice
export const LOSE_MIN_SEC = 30;       // advice starts at this much delay
export const GAIN_MIN_SEC = 60;       // a gap ahead this big is worth closing
export const SEQ_RANGE_NM = 200;      // arrivals inside this are sequenced

/** Seconds to fly `nm` to the threshold with a typical descent: cruise speed down to 30 nm, 210 kt to 10 nm, then final speed. */
export function timeToFly(nm, gs, finalKt) {
  const v1 = Math.max(250, Math.min(gs || 250, 480)), v2 = Math.min(210, Math.max(gs || 210, finalKt + 20)), v3 = finalKt + 10;
  const a = Math.max(0, nm - 30), b = Math.max(0, Math.min(nm, 30) - 10), c = Math.min(nm, 10);
  return (a / v1 + b / v2 + c / v3) * 3600;
}

/** Where on this final an aircraft would be when it joins: ENTRY_NM out on the extended centreline. */
function entryPoint(f) {
  const h = (f.hdg + 180) * R, k = ENTRY_NM / 60;
  return [f.thr[0] + Math.cos(h) * k, f.thr[1] + Math.sin(h) * k / Math.cos(f.thr[0] * R)];
}

function howToLose(sec, distNmLeft) {
  if (sec <= 60) return "SPEED";
  if (sec <= 180) return "VECTORS / EXTEND";
  return distNmLeft > 40 ? "HOLD OR ASK CENTER FOR MIT" : "VECTORS / HOLD";
}

/**
 * Landing order per arrival runway.
 *   apt      {icao, lat, lon, ends}
 *   flights  [{callsign, type, lat, lon, alt, gs, hdg, arr, status: "AIRBORNE" | ...}] (any airport: those landing here are taken)
 *   arrRwys  arrival runway ids in use (ATIS), or [] to pick the busiest flow
 *   opts     {minNm: 3, now}
 * -> {runways: [{id, side, list: [row]}], layout, unassigned: [...]}
 *   row = {callsign, type, wake, distNm, alt, state, rwy, eta, sta, delay (s), gapNm (needed behind the one ahead),
 *          advice: "LOSE" | "GAIN" | "", adviceSec, how, frozen}
 */
export function sequence(apt, flights, arrRwys = [], opts = {}) {
  const now = opts.now || Date.now(), minNm = opts.minNm || 3, aptLL = [apt.lat, apt.lon];
  const mine = (flights || []).filter((f) => f.arr === apt.icao && f.status === "AIRBORNE" && f.lat != null &&
    distNm(f.lat, f.lon, apt.lat, apt.lon) <= SEQ_RANGE_NM);
  const ends = apt.ends || [];
  let layout = finalsLayout(ends, arrRwys.filter((r) => ends.some((e) => e[0] === r)), null, apt.icao);
  if (!layout.finals.length) {
    // no ATIS runways: the flow the arrivals line up with, else the longest runway
    const longest = ends.slice().sort((a, b) => (b[4] || 0) - (a[4] || 0))[0];
    const flow = busiestFlow(ends, mine, aptLL);
    layout = finalsLayout(ends, [], flow != null ? flow : longest ? longest[3] : 0, apt.icao);
  }
  const finals = layout.finals.filter((f) => f.inUse !== false);
  if (!finals.length) return { runways: [], layout, unassigned: mine };
  const cls = classifyFinals({ finals, sectors: layout.sectors }, mine, aptLL);
  const onFinal = new Map();
  for (const f of cls.finals) for (const a of [...f.on, ...f.joining]) onFinal.set(a.callsign, { rwy: f.id, state: f.on.includes(a) ? "FINAL" : "JOINING", along: a.along, cross: a.cross });

  const rows = mine.map((fl) => {
    const wake = wakeCat(fl.type), fkt = FINAL_KT[wake];
    const fin = onFinal.get(fl.callsign);
    let rwy, distLeft, state;
    if (fin && fin.state === "FINAL") {
      rwy = finals.find((f) => f.id === fin.rwy);
      distLeft = Math.max(0, fin.along);
      state = "FINAL";
    } else if (fin) {
      // in the final controller's box: about the miles along the final plus the turn on
      rwy = finals.find((f) => f.id === fin.rwy);
      distLeft = Math.max(0, fin.along) + Math.abs(fin.cross || 0);
      state = "JOINING";
    } else {
      // the final whose joining point is nearest: arrivals from one side go to the final on that side
      rwy = finals.map((f) => ({ f, d: distNm(fl.lat, fl.lon, ...entryPoint(f)) })).sort((a, b) => a.d - b.d)[0].f;
      distLeft = distNm(fl.lat, fl.lon, ...entryPoint(rwy)) * PATH_FACTOR + ENTRY_NM;
      const d = distNm(fl.lat, fl.lon, apt.lat, apt.lon);
      state = d <= 45 ? "FEEDING" : "INBOUND";
    }
    const eta = now + timeToFly(distLeft, fl.gs, fkt) * 1000;
    return { callsign: fl.callsign, type: fl.type || "", wake, distNm: Math.round(distLeft), alt: fl.alt, gs: fl.gs, state, rwy: rwy.id,
      eta, sta: eta, delay: 0, gapNm: 0, advice: "", adviceSec: 0, how: "", frozen: state === "FINAL" && distLeft <= FROZEN_NM };
  });

  const runways = [];
  for (const f of finals) {
    const list = rows.filter((r) => r.rwy === f.id).sort((a, b) => a.eta - b.eta);
    // frozen aircraft keep their order and times; the rest fit in behind the one ahead
    for (let i = 0; i < list.length; i++) {
      const r = list[i];
      if (i === 0) { r.sta = r.eta; continue; }
      const p = list[i - 1];
      r.gapNm = requiredNm(p.wake, r.wake, minNm);
      const need = p.sta + (r.gapNm / FINAL_KT[r.wake]) * 3600 * 1000;
      r.sta = r.frozen ? r.eta : Math.max(r.eta, need);
      r.delay = (r.sta - r.eta) / 1000;
      if (r.frozen && r.eta < need) r.tight = Math.round(((need - r.eta) / 1000) * FINAL_KT[r.wake] / 3600 * 10) / 10;   // nm short, on final
      if (!r.frozen && r.delay >= LOSE_MIN_SEC) { r.advice = "LOSE"; r.adviceSec = r.delay; r.how = howToLose(r.delay, r.distNm); }
    }
    // gaps worth closing: the one ahead lands well before this one has to
    for (let i = 1; i < list.length; i++) {
      const r = list[i], p = list[i - 1];
      if (r.frozen || r.advice || r.distNm < 25) continue;
      const slack = (r.sta - (p.sta + (r.gapNm / FINAL_KT[r.wake]) * 3600 * 1000)) / 1000;
      if (slack >= GAIN_MIN_SEC) { r.advice = "GAIN"; r.adviceSec = Math.min(slack, 120); r.how = "SPEED / SHORTCUT"; }
    }
    runways.push({ id: f.id, side: f.side, sector: f.sector, hdg: f.hdg, thr: f.thr, list });
  }
  return { runways, layout: { finals, sectors: layout.sectors }, unassigned: [] };
}

/* ---------------------------------------------------------------- tool 12: departures */

export const CLIMB_MIN_FPM = 150;     // climbing slower than this counts as level
export const LEVEL_MIN_SEC = 40;      // over at least this long
export const CLIMB_WATCH_FT = 17000;  // above this a departure is center's
export const EXIT_LOOK_NM = 6;        // look this far ahead for the TRACON's edge

/** Keeps the last few (time, altitude) samples per callsign from real feed updates; returns the climb rate (fpm) or null. */
export function createClimbLog(keepSec = 180) {
  const log = new Map();
  return {
    add(cs, t, alt) {
      const l = log.get(cs) || [];
      if (l.length && l[l.length - 1].t === t) return;
      l.push({ t, alt });
      while (l.length && t - l[0].t > keepSec * 1000) l.shift();
      log.set(cs, l);
    },
    /** fpm over the samples kept; span: seconds covered */
    rate(cs) {
      const l = log.get(cs);
      if (!l || l.length < 2) return null;
      const a = l[0], b = l[l.length - 1], sec = (b.t - a.t) / 1000;
      return sec < LEVEL_MIN_SEC ? null : { fpm: (b.alt - a.alt) / sec * 60, span: sec };
    },
    prune(keep) { for (const cs of log.keys()) if (!keep.has(cs)) log.delete(cs); }
  };
}

/** How far along its heading an aircraft leaves the rings (nm), within lookNm; null when it stays inside. */
export function exitAhead(f, rings, lookNm = EXIT_LOOK_NM) {
  if (!inRings(f.lat, f.lon, rings)) return null;
  for (let d = 0.5; d <= lookNm; d += 0.5) {
    const la = f.lat + Math.cos(f.hdg * R) * d / 60, lo = f.lon + Math.sin(f.hdg * R) * d / 60 / Math.cos(f.lat * R);
    if (!inRings(la, lo, rings)) return d;
  }
  return null;
}

/**
 * Departures from the TRACON's airports that need a look:
 *   LEVEL       not climbing below its filed altitude (verify: it may be assigned)
 *   DESCENDING  going down after departure
 *   HANDOFF     about to leave the TRACON below the handoff altitude (handoffFt(f) -> feet | null, from center's rules)
 * deps = [{callsign, dep, lat, lon, alt, gs, hdg, filedFt, elevFt}]; log = createClimbLog(); rings = the TRACON.
 */
export function climbAlerts(deps, log, rings, handoffFt = () => null) {
  const out = [];
  for (const f of deps) {
    const agl = f.alt - (f.elevFt || 0);
    if (f.gs < 100 || agl < 1200 || f.alt >= CLIMB_WATCH_FT) continue;
    const r = log.rate(f.callsign);
    const target = Math.min(f.filedFt || CLIMB_WATCH_FT, CLIMB_WATCH_FT);
    if (r && f.alt < target - 1000) {
      if (r.fpm <= -300) out.push({ callsign: f.callsign, kind: "DESCENDING", alt: f.alt, fpm: Math.round(r.fpm), text: `DESCENDING THROUGH ${fl3(f.alt)} AFTER DEPARTURE` });
      else if (Math.abs(r.fpm) < CLIMB_MIN_FPM) out.push({ callsign: f.callsign, kind: "LEVEL", alt: f.alt, fpm: Math.round(r.fpm), text: `LEVEL AT ${fl3(f.alt)} FOR ${Math.round(r.span)} S (FILED ${fl3(target)}): VERIFY CLIMB` });
    }
    const top = handoffFt(f);
    if (top && f.alt < top - 300) {
      const d = exitAhead(f, rings);
      if (d != null) out.push({ callsign: f.callsign, kind: "HANDOFF", alt: f.alt, text: `LEAVES THE TRACON IN ${d} NM AT ${fl3(f.alt)}, CENTER WANTS ${fl3(top)}` });
    }
  }
  return out;
}

const fl3 = (ft) => String(Math.round(ft / 100)).padStart(3, "0");

/* ---------------------------------------------------------------- tool 13: ATIS and METAR */

/** The ATIS letter, altimeter (inHg) and observation time (HHMM) from VATSIM ATIS text lines. */
export function atisInfo(text) {
  const t = (Array.isArray(text) ? text.join(" ") : String(text || "")).toUpperCase();
  const ALPHA = "ALFA ALPHA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIETT JULIET KILO LIMA MIKE NOVEMBER OSCAR PAPA QUEBEC ROMEO SIERRA TANGO UNIFORM VICTOR WHISKEY XRAY X-RAY YANKEE ZULU".split(" ");
  let letter = null;
  const m1 = t.match(/\b(?:INFO(?:RMATION)?|ATIS)\s+([A-Z])\b/) || t.match(/\b(?:INFO(?:RMATION)?)\s+([A-Z]+)\b/);
  if (m1) letter = m1[1].length === 1 ? m1[1] : ALPHA.includes(m1[1]) ? m1[1][0] : null;
  let alt = null;
  const a = t.match(/\bA(\d{4})\b/) || t.match(/\bALTIMETER\s+(\d{4})\b/) || t.match(/\bALTM\s+(\d{4})\b/) || t.match(/\bALTIMETER\s+(\d{2})\.?(\d{2})\b/);
  if (a) alt = a[2] ? +(a[1] + a[2]) / 100 : +a[1] / 100;
  const q = !alt && t.match(/\bQ(\d{4})\b/);
  if (q) alt = Math.round(+q[1] * 0.02953 * 100) / 100;
  const ob = t.match(/\b(\d{2})?(\d{4})Z\b/);
  return { letter, altimeter: alt, obs: ob ? ob[2] : null };
}

/** METAR -> {obs: "HHMM", altimeter (inHg)}. */
export function metarInfo(raw) {
  const t = String(raw || "");
  const ob = t.match(/\b\d{2}(\d{4})Z\b/), a = t.match(/\bA(\d{4})\b/), q = t.match(/\bQ(\d{4})\b/);
  return { obs: ob ? ob[1] : null, altimeter: a ? +a[1] / 100 : q ? Math.round(+q[1] * 0.02953 * 100) / 100 : null };
}

export const ALTIMETER_ALERT = 0.02;    // inHg: a change this big is said on frequency, not only on the ATIS

/** -> [{kind: "NEW_METAR" | "ALTIMETER" | "NO_ATIS", text}] for one airport. */
export function atisAlerts(atisText, metarRaw) {
  const out = [], m = metarInfo(metarRaw);
  if (!atisText) return metarRaw ? [{ kind: "NO_ATIS", text: "NO ATIS ONLINE" }] : [];
  const a = atisInfo(atisText);
  if (m.altimeter != null && a.altimeter != null && Math.abs(m.altimeter - a.altimeter) >= ALTIMETER_ALERT - 1e-9) {
    out.push({ kind: "ALTIMETER", text: `ALTIMETER ${m.altimeter.toFixed(2)} (ATIS ${a.letter || "?"} SAYS ${a.altimeter.toFixed(2)}): NEW ATIS, ADVISE ARRIVALS` });
  }
  if (m.obs && a.obs && m.obs !== a.obs && newer(m.obs, a.obs)) out.push({ kind: "NEW_METAR", text: `NEW METAR ${m.obs}Z SINCE ATIS ${a.letter || "?"} (${a.obs}Z): ATIS DUE` });
  return out;
}
// HHMM a later than b, allowing for midnight (a report up to 3 hours later)
function newer(a, b) { const d = ((+a.slice(0, 2) * 60 + +a.slice(2)) - (+b.slice(0, 2) * 60 + +b.slice(2)) + 1440) % 1440; return d > 0 && d < 180; }

/* ---------------------------------------------------------------- tool 15: splits */

export const BIN_MIN = 15;
export const SPLIT_DEFAULTS = { finalPer15: 8, feederPer15: 12, depPer15: 8 };   // what one position takes in 15 minutes

/**
 * Load for the next hour in four 15-minute bins.
 *   seq       sequence() results for the TRACON's airports (arrivals with sta)
 *   deps      [{callsign, dep, at (ms: when it will be airborne)}]
 *   online    open TRACON positions [{callsign, sector, tcps}]
 *   limits    SPLIT_DEFAULTS, changeable on the page
 * -> {bins: [{start, arrivals, finals: {sectorKey: n}, deps}], advice: [{at, text, kind: "OPEN" | "COMBINE" | "OK"}], need, have}
 */
export function splitForecast(seqs, deps, online = [], limits = SPLIT_DEFAULTS, now = Date.now()) {
  const t0 = now - (now % (BIN_MIN * 60000));
  const bins = [0, 1, 2, 3].map((i) => ({ start: t0 + i * BIN_MIN * 60000, arrivals: 0, finals: {}, deps: 0 }));
  const binOf = (t) => { const i = Math.floor((t - t0) / (BIN_MIN * 60000)); return i >= 0 && i < 4 ? bins[i] : null; };
  const names = {};
  for (const s of seqs) for (const rw of s.runways) for (const r of rw.list) {
    const b = binOf(r.sta);
    if (!b) continue;
    b.arrivals++;
    const key = s.icao + " " + (rw.sector || rw.id);
    names[key] = s.icao + " " + (rw.side ? rw.side + " " : "") + "FINAL";
    b.finals[key] = (b.finals[key] || 0) + 1;
  }
  for (const d of deps) { const b = binOf(Math.max(d.at, now)); if (b) b.deps++; }
  const advice = [];
  let peak = { finals: 0, feeders: 0, dep: 0 };
  for (const b of bins) {
    const busyFinals = Object.entries(b.finals).filter(([, n]) => n > limits.finalPer15);
    // one final position works every final while the arrivals fit; a busy final gets one of its own
    const finalsNeeded = Math.max(1, Math.ceil(b.arrivals / limits.finalPer15), busyFinals.length ? busyFinals.length + 1 : 0);
    const feeders = Math.max(1, Math.ceil(b.arrivals / limits.feederPer15));
    const dep = b.deps > limits.depPer15 ? 1 : 0;
    b.need = { finals: finalsNeeded, feeders, dep };
    peak = { finals: Math.max(peak.finals, finalsNeeded), feeders: Math.max(peak.feeders, feeders), dep: Math.max(peak.dep, dep) };
    for (const [k, n] of busyFinals) advice.push({ at: b.start, kind: "OPEN", text: `${names[k]}: ${n} ARRIVALS ${fmtZ(b.start)}-${fmtZ(b.start + BIN_MIN * 60000)} (ONE FINAL TAKES ${limits.finalPer15}): OPEN A SECOND FINAL` });
    if (feeders > 1) advice.push({ at: b.start, kind: "OPEN", text: `${b.arrivals} ARRIVALS ${fmtZ(b.start)}-${fmtZ(b.start + BIN_MIN * 60000)}: SPLIT THE FEEDERS (${feeders})` });
    if (dep) advice.push({ at: b.start, kind: "OPEN", text: `${b.deps} DEPARTURES ${fmtZ(b.start)}-${fmtZ(b.start + BIN_MIN * 60000)}: OPEN A DEPARTURE POSITION` });
  }
  // positions at the peak: the finals, the feeders when more than one is needed (one approach position feeds and works
  // the final when it's quiet), and a departure position
  const need = Math.max(1, peak.finals + (peak.feeders > 1 ? peak.feeders : 0) + peak.dep);
  const have = online.length;
  if (have > need && bins.every((b) => b.arrivals <= limits.feederPer15 / 2 && b.deps <= limits.depPer15 / 2)) {
    advice.push({ at: now, kind: "COMBINE", text: `UNDER HALF A POSITION'S LOAD ALL HOUR: ${have} POSITIONS ONLINE, ${need} NEEDED` });
  }
  if (!advice.length) advice.push({ at: now, kind: "OK", text: `NO SPLIT NEEDED IN THE NEXT HOUR (PEAK ${Math.max(...bins.map((b) => b.arrivals))} ARRIVALS / ${Math.max(...bins.map((b) => b.deps))} DEPARTURES IN 15 MIN)` });
  // first OPEN in each bin first
  advice.sort((a, b) => a.at - b.at);
  return { bins, advice, need, have };
}

/**
 * When a departure on the ground will be off: taxiing = in taxiMin; parked = its filed time or parkedMin from now, whichever is
 * later; no filed time = null (listed, not counted). deptime: "HHMM" from the flight plan.
 */
export function departureAt(f, now = Date.now(), taxiMin = 10, parkedMin = 20) {
  if (f.gs >= 5) return now + taxiMin * 60000;
  if (!/^\d{4}$/.test(f.deptime || "") || f.deptime === "0000") return null;
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +f.deptime.slice(0, 2), +f.deptime.slice(2));
  if (t < now - 12 * 3600000) t += 86400000;
  if (t > now + 12 * 3600000) t -= 86400000;
  if (now - t > 30 * 60000) return null;          // 30 minutes past it and still parked: not counted
  return Math.max(t, now + parkedMin * 60000);
}

/** VATSIM feed pilot -> the flight shape used here (alt ft, filedFt from the flight plan). */
export function fromPilot(p) {
  const fp = p.flight_plan || {};
  const filed = String(fp.altitude || "").replace(/^FL/i, "");
  const filedFt = /^\d+$/.test(filed) ? (+filed < 1000 ? +filed * 100 : +filed) : null;
  return {
    callsign: p.callsign, type: fp.aircraft_short || "", lat: p.latitude, lon: p.longitude, alt: p.altitude, gs: p.groundspeed, hdg: p.heading,
    dep: fp.departure || "", arr: fp.arrival || "", route: fp.route || "", rules: fp.flight_rules || "", filedFt, deptime: fp.deptime || "",
    squawk: p.transponder, t: Date.parse(p.last_updated) || 0
  };
}

/** Airborne or on the ground at a field (within 3 nm, under 40 kt, within 300 ft of it). */
export function groundAt(f, apt) {
  return f.gs < 40 && distNm(f.lat, f.lon, apt.lat, apt.lon) <= 3 && Math.abs(f.alt - (apt.elevFt ?? f.alt)) < 300;
}

/* ---------------------------------------------------------------- workload threshold */

export const WORK_MIN = 30;            // the threshold looks this far ahead
export const WORK_ARR_NM = 40;         // an arrival is ours once it is this close to its field (about the TRACON's edge)
export const WORK_TOP_FT = 18000;      // traffic above this passing over is center's, not ours
export const PREFILE_OFF_MIN = 20;     // a prefile takes off 10 minutes after its P-time, or this long from now (as D-Side)
export const PREFILE_OLD_MIN = 30;     // 30 minutes past its P-time and still not connected: not counted

/** "HHMM" (UTC) -> ms nearest to now, or null. */
export function hhmmMs(t, now) {
  if (!/^\d{4}$/.test(t || "") || t === "0000") return null;
  const d = new Date(now);
  let ms = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +t.slice(0, 2), +t.slice(2));
  if (ms < now - 12 * 3600000) ms += 86400000;
  if (ms > now + 12 * 3600000) ms -= 86400000;
  return ms;
}

/**
 * Aircraft the TRACON will work in the next WORK_MIN minutes, each counted once.
 *   flights   airborne [{callsign, lat, lon, alt, gs, hdg, arr, dep}]
 *   ground    connected aircraft on the ground at our fields [{callsign, at, gs, deptime}]
 *   prefiles  VATSIM feed prefiles (flight plans of pilots not connected yet)
 *   airports  the TRACON's fields [{icao, lat, lon}], rings its boundary
 * Counted: airborne inside the TRACON now; arrivals to our fields reaching WORK_ARR_NM in time; others below WORK_TOP_FT whose
 * straight track enters the TRACON in time; connected departures off in time (departureAt); IFR prefiles from our fields off in time.
 * -> {connected: n, prefiled: n, total: n, list: [{callsign, why, inMin, prefile}]}
 */
export function workloadForecast({ flights = [], ground = [], prefiles = [], airports = [], rings = [], now = Date.now(), min = WORK_MIN }) {
  const ours = new Map(airports.map((a) => [a.icao, a])), list = [], seen = new Set();
  const add = (callsign, why, inMin, prefile = false) => { if (!seen.has(callsign)) { seen.add(callsign); list.push({ callsign, why, inMin: Math.max(0, Math.round(inMin)), prefile }); } };
  for (const f of flights) {
    if (!Number.isFinite(f.lat)) continue;
    if (inRings(f.lat, f.lon, rings)) { add(f.callsign, ours.has(f.arr) ? "ARRIVAL" : ours.has(f.dep) ? "DEPARTURE" : "IN THE TRACON", 0); continue; }
    const a = ours.get(f.arr);
    if (a && f.gs > 60) {
      const t = (Math.max(0, distNm(f.lat, f.lon, a.lat, a.lon) - WORK_ARR_NM) / f.gs) * 60;
      if (t <= min) add(f.callsign, "ARRIVAL " + a.icao, t);
      continue;
    }
    if (f.alt > WORK_TOP_FT || !(f.gs > 60) || !Number.isFinite(f.hdg)) continue;
    const h = (f.hdg * Math.PI) / 180, k = Math.cos((f.lat * Math.PI) / 180);
    for (let m = 1; m <= min; m++) {
      const nm = (f.gs * m) / 60;
      if (inRings(f.lat + (Math.cos(h) * nm) / 60, f.lon + (Math.sin(h) * nm) / 60 / k, rings)) { add(f.callsign, "ENTERING", m); break; }
    }
  }
  for (const g of ground) {
    if (!ours.has(g.at)) continue;
    const at = departureAt(g, now);
    if (at && at <= now + min * 60000) add(g.callsign, "DEPARTING " + g.at, (at - now) / 60000);
  }
  const connected = list.length;
  for (const p of prefiles) {
    const fp = p.flight_plan || {}, dep = String(fp.departure || "").toUpperCase(), cs = String(p.callsign || "").toUpperCase();
    if (!ours.has(dep) || fp.flight_rules === "V" || seen.has(cs)) continue;
    const filed = hhmmMs(fp.deptime, now);
    if (filed == null || now - filed > PREFILE_OLD_MIN * 60000) continue;
    const off = Math.max(filed + 10 * 60000, now + PREFILE_OFF_MIN * 60000);
    if (off <= now + min * 60000) add(cs, "PREFILE " + dep, (off - now) / 60000, true);
  }
  return { connected, prefiled: list.length - connected, total: list.length, list: list.sort((a, b) => a.inMin - b.inMin) };
}

/** Threshold level: "red" when connected aircraft go over it, "yellow" when prefiles take the forecast over it, else "". */
export function workloadLevel(w, threshold) {
  if (!(threshold > 0) || !w) return "";
  return w.connected > threshold ? "red" : w.total > threshold ? "yellow" : "";
}

export { distNm, inRings, relToFinal, toXY };
