/**
 * EDST R/Y/A conflict probe — aircraft-to-aircraft and aircraft-to-SAA.
 *
 * R (red):    A–A within 5 NM and less than 1,000 ft apart
 * Y (yellow): not used (only a 5 NM / 1,000 ft loss of separation is a conflict)
 * A (orange): within 3 NM of an ACTIVE Special Activity Airspace (SAA). SAAs are
 *             closed unless the controller activates them (ctx.activeSaa).
 *
 * Altitude: from the present altitude to the cleared one (assigned, else filed), at the aircraft's own climb or
 * descent rate when it is known (createTrackLog), else CLIMB_FPM. With nothing assigned it also flies the way
 * traffic really does: one that is descending keeps descending, one level below its filed altitude stays there,
 * and every aircraft comes down 1,000 ft each 3 NM to its destination.
 *
 * Bright = on the altitudes the aircraft is cleared for: present to the assigned altitude (else filed),
 * or only as far as the interim altitude while it has one.
 * Muted = only if it goes on past an interim altitude, a change it isn't cleared for yet.
 *
 * Route: the fixes ahead of the aircraft. The hub sends the whole filed route, so passed fixes are dropped. An
 * aircraft off its route and not heading back to it (vectors) is flown on its present track.
 *
 * Time: LOOKAHEAD_MIN ahead. The closest approach is worked out exactly between route points, so a fast crossing
 * can't fall between two time steps.
 *
 * Terminal areas: two aircraft low and near the same airport are approach control's, and aren't probed.
 *
 * Airport stream filters (ctx.streams): two aircraft to (or from) the same filtered airport aren't a conflict unless
 * they're within 5 NM now.
 *
 * GPD highlights only the route segment(s) where the conflict occurs.
 *
 * No audio — visual only.
 */

import { fixEntriesAheadOfAircraft } from "./route-engine.js";

const RED_NM = 5;
const SAA_NM = 3;
// Conflict only if |Δalt| < 1,000 ft: RVSM (1,000 ft) must not alert.
const VERT_FL = 10;
const CLIMB_FPM = 2000;        // climb / descent rate when the aircraft's own isn't known
const SAMPLE_NM = 8;           // route sample spacing
const LOOKAHEAD_MIN = 20;      // how far ahead the probe looks (minutes)
const DR_MIN = 5;              // an aircraft with no route, or off it, is flown this long on its track
const LEVEL_FL = 3;            // within 300 ft of an altitude: level there (altimeter differences)
const VS_LEVEL = 400;          // ft/min: less than this is level
const OFF_ROUTE_NM = 8, OFF_ROUTE_DEG = 30;      // off the route by this much and not heading back to it
const TERM_NM = 35, TERM_FL = 110;               // approach control: near the airport and low
const SEG_PAD_MIN = 1.5;       // pad conflict segments along-track (minutes)
const DRAW_STEP_MIN = 0.5;

function haversineNm(lat1, lon1, lat2, lon2) {
  const R = 3440.065;
  const toR = d => (d * Math.PI) / 180;
  const dLat = toR(lat2 - lat1), dLon = toR(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toR(lat1)) * Math.cos(toR(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

function destPoint(lat, lon, brgDeg, distNm) {
  const R = 3440.065;
  const brg = (brgDeg * Math.PI) / 180;
  const lat1 = (lat * Math.PI) / 180, lon1 = (lon * Math.PI) / 180;
  const ang = distNm / R;
  const lat2 = Math.asin(
    Math.sin(lat1) * Math.cos(ang) + Math.cos(lat1) * Math.sin(ang) * Math.cos(brg),
  );
  const lon2 = lon1 + Math.atan2(
    Math.sin(brg) * Math.sin(ang) * Math.cos(lat1),
    Math.cos(ang) - Math.sin(lat1) * Math.sin(lat2),
  );
  return [(lat2 * 180) / Math.PI, (((lon2 * 180) / Math.PI + 540) % 360) - 180];
}

function bearingDeg(lat1, lon1, lat2, lon2) {
  const toR = d => (d * Math.PI) / 180;
  const φ1 = toR(lat1), φ2 = toR(lat2), Δλ = toR(lon2 - lon1);
  const y = Math.sin(Δλ) * Math.cos(φ2);
  const x = Math.cos(φ1) * Math.sin(φ2) - Math.sin(φ1) * Math.cos(φ2) * Math.cos(Δλ);
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}

function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1];
    const xj = ring[j][0], yj = ring[j][1];
    if (((yi > lat) !== (yj > lat))
      && (lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi)) inside = !inside;
  }
  return inside;
}

function distToSegmentNm(lat, lon, aLat, aLon, bLat, bLon) {
  const cos = Math.cos((lat * Math.PI) / 180);
  const ax = (aLon - lon) * 60 * cos, ay = (aLat - lat) * 60;
  const bx = (bLon - lon) * 60 * cos, by = (bLat - lat) * 60;
  const abx = bx - ax, aby = by - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 > 0 ? (-ax * abx - ay * aby) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  const px = ax + t * abx, py = ay + t * aby;
  return Math.hypot(px, py);
}

function distToPolygonNm(lat, lon, rings) {
  for (const ring of rings) {
    if (inRing(lat, lon, ring)) return 0;
  }
  let best = Infinity;
  for (const ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      const [lon1, lat1] = ring[i];
      const [lon2, lat2] = ring[i + 1];
      const d = distToSegmentNm(lat, lon, lat1, lon1, lat2, lon2);
      if (d < best) best = d;
    }
  }
  return best;
}

function flToFt(fl) {
  return (fl == null ? 0 : +fl) * 100;
}

/** Parse filed/cruise altitude strings: "350", "FL350", "35000", 350 → FL number. */
export function parseCruiseFl(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number" && Number.isFinite(v)) {
    if (v >= 1000) return Math.round(v / 100);
    if (v > 0 && v <= 600) return Math.round(v);
    return null;
  }
  const s = String(v).trim().toUpperCase().replace(/\s+/g, "");
  if (!s) return null;
  const fl = s.match(/^FL?(\d{2,3})$/);
  if (fl) return parseInt(fl[1], 10);
  const n = parseInt(s.replace(/[^0-9]/g, ""), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  if (n >= 1000) return Math.round(n / 100);
  if (n <= 600) return n;
  return null;
}

/**
 * Probe altitude for separation: controller assigned → filed/cruise → present.
 */
export function resolveProbeFl(ac, opts = {}) {
  if (opts.assignedFl != null && Number.isFinite(+opts.assignedFl)) return +opts.assignedFl;
  const filed = parseCruiseFl(ac && (ac.cruise || ac.filedAlt || ac.fpAlt || ac.filed));
  if (filed != null) return filed;
  if (ac && ac.alt != null && Number.isFinite(+ac.alt)) return +ac.alt;
  if (ac && ac.fl != null && Number.isFinite(+ac.fl)) return +ac.fl;
  return 0;
}

/** Distance (NM) from the aircraft to the route legs a-b. */
function offRouteNm(lat, lon, pts) {
  let best = Infinity;
  for (let i = 0; i < pts.length - 1; i++) {
    best = Math.min(best, distToSegmentNm(lat, lon, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]));
  }
  return best;
}

const llOf = (x) => {
  const la = x.lat != null ? +x.lat : (x.latitude != null ? +x.latitude : NaN);
  const lo = x.lon != null ? +x.lon : (x.longitude != null ? +x.longitude : NaN);
  return Number.isFinite(la) && Number.isFinite(lo) ? [la, lo] : null;
};

/** Is the aircraft off its route and not heading back to it (vectors, deviating)? */
export function isOffRoute(ac, trk = null) {
  if (!ac || ac.routeFromHere || ac.lat == null || ac.lon == null) return false;
  const all = (ac.routeFixes || ac.route_fixes || []).map(llOf).filter(Boolean);
  const dir = trk != null ? +trk : (ac.hdg != null ? +ac.hdg : null);
  if (all.length < 2 || dir == null) return false;
  const lat = +ac.lat, lon = +ac.lon;
  if (offRouteNm(lat, lon, all) < OFF_ROUTE_NM) return false;
  // Pointing at any fix ahead (a shortcut direct) is on its way back.
  const ahead = fixEntriesAheadOfAircraft(ac.routeFixes || ac.route_fixes, lat, lon, ac.hdg != null ? +ac.hdg : null);
  return !ahead.map(llOf).filter(Boolean).some((f) => {
    const d = Math.abs(((bearingDeg(lat, lon, f[0], f[1]) - dir + 540) % 360) - 180);
    return d <= OFF_ROUTE_DEG;
  });
}

/**
 * Altitude (FL) at t minutes with `togo` NM left to the destination (null: not known).
 * target: the altitude it is cleared to. free: nothing is assigned, so it descends for its destination by itself.
 */
function altitudeProfile(startFl, target, { vs, free, rate }) {
  const r = rate / 100;
  const down = free && vs != null && vs < -VS_LEVEL;
  return (t, togo) => {
    let alt;
    if (down) alt = startFl - r * t;                                   // already on its way down
    else {
      const d = target - startFl;
      alt = Math.abs(d) <= r * t ? target : startFl + Math.sign(d) * r * t;
    }
    if (!free || togo == null) return Math.max(0, alt);
    const path = (togo / 3) * 10;                                      // 1,000 ft each 3 NM
    return Math.max(0, down ? Math.max(alt, Math.min(startFl, path)) : Math.min(alt, Math.max(path, startFl - 25 * t)));
  };
}

/**
 * Build time-tagged samples along the remaining route.
 * opts: assignedFl; interimFl (the aircraft levels off there); beyondInterim: true for the flight it would
 * make if it didn't stop at the interim (every sample is then projected, i.e. not cleared); vs (ft/min) and
 * trk (degrees true) measured from its last positions, when known; airport(icao) -> [lat, lon] (the hub's routeFixes leave
 * the airports out, and without the destination there is no descent to it and no approach control area).
 * ac.routeFromHere: routeFixes already start at the aircraft (a trial route), so none are dropped.
 * @returns {{lat,lon,tMin,altFl,projected,term}[]}  term: the airport whose approach control has it there
 */
export function buildProbeSamples(ac, opts = {}) {
  const lat = ac.lat != null ? +ac.lat : null;
  const lon = ac.lon != null ? +ac.lon : null;
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];

  const curFl = ac.alt != null ? +ac.alt : (ac.fl != null ? +ac.fl : 0);
  const projected = !!opts.beyondInterim;
  const vs = opts.vs != null && Number.isFinite(+opts.vs) ? +opts.vs : null;
  const trk = opts.trk != null ? +opts.trk : (ac.hdg != null ? +ac.hdg : null);
  const free = opts.assignedFl == null && opts.interimFl == null;
  let probeFl = opts.interimFl != null && !projected ? +opts.interimFl : resolveProbeFl(ac, opts);
  // Nothing assigned, and level somewhere below its filed altitude: it stays there.
  if (free && vs != null && Math.abs(vs) <= VS_LEVEL && curFl > 0) probeFl = Math.round(curFl / 10) * 10;
  const gs = Math.max(120, +(ac.gs || 0) || 400); // kt
  const nmPerMin = gs / 60;
  const maxNm = nmPerMin * LOOKAHEAD_MIN;
  // Unknown present altitude, or level at the target give or take the altimeter: level at the target.
  const startFl = curFl > 0 && Math.abs(curFl - probeFl) > LEVEL_FL ? curFl : probeFl;
  const toward = vs != null && Math.sign(vs) === Math.sign(probeFl - startFl) && Math.abs(vs) > VS_LEVEL;
  const down = free && vs != null && vs < -VS_LEVEL;
  const rate = toward || down ? Math.min(4000, Math.max(700, Math.abs(vs))) : CLIMB_FPM;
  const altAt = altitudeProfile(startFl, probeFl, { vs, free, rate });

  const pts = [[lat, lon]];
  let fixes = ac.routeFixes || ac.route_fixes || [];
  if (!Array.isArray(fixes)) fixes = [];
  const last = fixes.length ? fixes[fixes.length - 1] : null, first = fixes[0];
  const airport = (id, fix) => {
    if (!id) return null;
    if (fix && String(fix.name || "").toUpperCase() === String(id).toUpperCase() && llOf(fix)) return llOf(fix);
    const p = opts.airport ? opts.airport(String(id).toUpperCase()) : null;
    return Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1]) ? [+p[0], +p[1]] : null;
  };
  const arrLL = airport(ac.arr, last), depLL = airport(ac.dep, first), routed = fixes.some(llOf);
  const lost = isOffRoute(ac, trk);
  if (lost) fixes = [];
  else if (!ac.routeFromHere) fixes = fixEntriesAheadOfAircraft(fixes, lat, lon, ac.hdg != null ? +ac.hdg : null);
  for (const x of fixes) {
    const ll = llOf(x);
    if (!ll) continue;
    const prev = pts[pts.length - 1];
    if (haversineNm(prev[0], prev[1], ll[0], ll[1]) < 0.5) continue;
    pts.push(ll);
  }
  // From the last fix on to the airport.
  if (arrLL && routed && !lost && haversineNm(...pts[pts.length - 1], ...arrLL) >= 0.5) pts.push(arrLL);
  if (pts.length < 2 && trk != null) pts.push(destPoint(lat, lon, trk, nmPerMin * DR_MIN));

  let total = null;                                // NM left to the destination
  if (arrLL && !lost) {
    total = 0;
    for (let i = 0; i < pts.length - 1; i++) total += haversineNm(...pts[i], ...pts[i + 1]);
  }
  const at = (la, lo, nm) => {
    const tMin = nm / nmPerMin, altFl = altAt(tMin, total != null ? total - nm : null);
    let term = "";
    if (altFl < TERM_FL) {
      if (arrLL && haversineNm(la, lo, ...arrLL) < TERM_NM) term = String(ac.arr).toUpperCase();
      else if (depLL && haversineNm(la, lo, ...depLL) < TERM_NM) term = String(ac.dep).toUpperCase();
    }
    return { lat: la, lon: lo, tMin, altFl, projected, term };
  };
  // Where the altitude profile bends, so altitudes in between are exact.
  const bends = [(Math.abs(probeFl - startFl) / (rate / 100)) * nmPerMin];
  if (free && total != null) bends.push(total - (Math.max(startFl, probeFl) / 10) * 3);

  const samples = [at(lat, lon, 0)];
  let done = 0;
  for (let i = 0; i < pts.length - 1 && done < maxNm; i++) {
    const [aLat, aLon] = pts[i], [bLat, bLon] = pts[i + 1];
    const segNm = haversineNm(aLat, aLon, bLat, bLon);
    if (segNm < 0.1) continue;
    const brg = bearingDeg(aLat, aLon, bLat, bLon);
    const marks = [];
    for (let d = SAMPLE_NM; d < segNm; d += SAMPLE_NM) marks.push(d);
    for (const b of bends) if (b - done > 0.2 && b - done < segNm - 0.2) marks.push(b - done);
    marks.sort((x, y) => x - y);
    for (const d of marks) {
      if (done + d >= maxNm) break;
      const [la, lo] = destPoint(aLat, aLon, brg, d);
      samples.push(at(la, lo, done + d));
    }
    if (done + segNm <= maxNm) samples.push(at(bLat, bLon, done + segNm));
    else {
      const [la, lo] = destPoint(aLat, aLon, brg, maxNm - done);
      samples.push(at(la, lo, maxNm));
    }
    done += segNm;
  }
  return samples;
}

/** Interpolate sample path to a common clock time (minutes from now). */
function sampleAtTime(samples, tMin) {
  if (!samples || !samples.length) return null;
  if (tMin <= samples[0].tMin) return samples[0];
  const last = samples[samples.length - 1];
  if (tMin >= last.tMin) return last;
  for (let i = 1; i < samples.length; i++) {
    const a = samples[i - 1], b = samples[i];
    if (tMin > b.tMin) continue;
    const span = b.tMin - a.tMin;
    const u = span > 1e-6 ? (tMin - a.tMin) / span : 0;
    return {
      lat: a.lat + (b.lat - a.lat) * u,
      lon: a.lon + (b.lon - a.lon) * u,
      tMin,
      altFl: a.altFl + (b.altFl - a.altFl) * u,
      projected: !!(a.projected || b.projected),
      term: a.term && a.term === b.term ? a.term : "",
    };
  }
  return last;
}

/** Collect padded [[lat,lon],...] along samples covering [tStart,tEnd]. */
export function segmentCoords(samples, tStart, tEnd, padMin = SEG_PAD_MIN) {
  if (!samples || !samples.length) return [];
  const t0 = Math.max(0, tStart - padMin);
  const t1 = tEnd + padMin;
  const coords = [];
  const push = (lat, lon) => {
    if (!coords.length) coords.push([lat, lon]);
    else {
      const p = coords[coords.length - 1];
      if (Math.abs(p[0] - lat) > 1e-7 || Math.abs(p[1] - lon) > 1e-7) coords.push([lat, lon]);
    }
  };
  // Dense-ish samples along the conflict window for a smooth highlight.
  for (let t = t0; t <= t1 + 1e-9; t += DRAW_STEP_MIN) {
    const s = sampleAtTime(samples, t);
    if (s) push(s.lat, s.lon);
  }
  if (coords.length === 1) {
    const s2 = sampleAtTime(samples, Math.min(samples[samples.length - 1].tMin, t0 + 1));
    if (s2) push(s2.lat, s2.lon);
  }
  return coords;
}

function mergeSeg(entry, sev, muted, coords, other) {
  if (!coords || coords.length < 2) return;
  if (!entry.segments) entry.segments = [];
  // Prefer bright if overlapping same severity already muted
  const existing = entry.segments.find(s => s.sev === sev
    && Math.abs(s.coords[0][0] - coords[0][0]) < 0.05
    && Math.abs(s.coords[0][1] - coords[0][1]) < 0.05);
  if (existing) {
    if (existing.muted && !muted) existing.muted = false;
    if (coords.length > existing.coords.length) existing.coords = coords;
    if (!existing.with.includes(other)) existing.with.push(other);
    return;
  }
  entry.segments.push({ sev, muted: !!muted, coords, with: [other] });
}

/** Times u in [0,1] where |r + u*v| <= lim (2-D, NM), or null. */
function within(rx, ry, vx, vy, lim) {
  const A = vx * vx + vy * vy, B = rx * vx + ry * vy, C = rx * rx + ry * ry - lim * lim;
  if (A < 1e-9) return C <= 0 ? [0, 1] : null;
  const disc = B * B - A * C;
  if (disc < 0) return null;
  const q = Math.sqrt(disc), lo = Math.max(0, (-B - q) / A), hi = Math.min(1, (-B + q) / A);
  return lo <= hi ? [lo, hi] : null;
}

/** Times u in [0,1] where |z + u*w| < lim, or null. */
function withinVert(z, w, lim) {
  if (Math.abs(w) < 1e-9) return Math.abs(z) < lim - 1e-6 ? [0, 1] : null;
  const a = (-lim - z) / w, b = (lim - z) / w;
  const lo = Math.max(0, Math.min(a, b)), hi = Math.min(1, Math.max(a, b));
  return lo < hi - 1e-9 ? [lo, hi] : null;
}

/**
 * Pair two aircraft by their positions at the same clock times: less than 5 NM and 1,000 ft apart.
 * Returns null or {tMin, dist (closest, NM), muted, runs: [{tStart, tEnd, muted}]}.
 */
function pairConflicts(sa, sb) {
  if (!sa.length || !sb.length) return null;
  const tMax = Math.min(sa[sa.length - 1].tMin, sb[sb.length - 1].tMin);
  const gap = haversineNm(sa[0].lat, sa[0].lon, sb[0].lat, sb[0].lon);
  const speed = (s) => { const l = s[s.length - 1], k = s.length > 1 ? s[1] : l; return k.tMin > 0 ? haversineNm(s[0].lat, s[0].lon, k.lat, k.lon) / k.tMin : 0; };
  if (gap > RED_NM + 1 + (speed(sa) + speed(sb)) * tMax) return null;      // can't meet in time
  const times = [...new Set([0, tMax, ...sa.map((x) => x.tMin), ...sb.map((x) => x.tMin)])]
    .filter((t) => t <= tMax).sort((x, y) => x - y);
  const runs = [];
  let dist = Infinity, muted = true;
  const note = (t0, t1, d, m) => {
    dist = Math.min(dist, d);
    if (!m) muted = false;
    const r = runs[runs.length - 1];
    if (r && t0 - r.tEnd < 0.75) { r.tEnd = t1; if (!m) r.muted = false; } else runs.push({ tStart: t0, tEnd: t1, muted: m });
  };
  let t0 = times[0], a0 = sampleAtTime(sa, t0), b0 = sampleAtTime(sb, t0);
  if (times.length === 1) times.push(t0);
  for (let i = 1; i < times.length; i++) {
    const t1 = times[i], a1 = sampleAtTime(sa, t1), b1 = sampleAtTime(sb, t1);
    const k = 60 * Math.cos((a0.lat * Math.PI) / 180);
    const rx = (b0.lon - a0.lon) * k, ry = (b0.lat - a0.lat) * 60;
    const vx = (b1.lon - a1.lon) * k - rx, vy = (b1.lat - a1.lat) * 60 - ry;
    const z = b0.altFl - a0.altFl, w = b1.altFl - a1.altFl - z;
    const h = within(rx, ry, vx, vy, RED_NM), v = h && withinVert(z, w, VERT_FL);
    const lo = v ? Math.max(h[0], v[0]) : 1, hi = v ? Math.min(h[1], v[1]) : 0;
    const terminal = a0.term && a0.term === b0.term && a1.term === a0.term && b1.term === a0.term;
    if (lo <= hi && !terminal) {
      const A = vx * vx + vy * vy, u = Math.max(lo, Math.min(hi, A > 1e-9 ? -(rx * vx + ry * vy) / A : lo));
      note(t0 + (t1 - t0) * lo, t0 + (t1 - t0) * hi, Math.hypot(rx + u * vx, ry + u * vy), !!(a1.projected || b1.projected));
    }
    t0 = t1; a0 = a1; b0 = b1;
  }
  return runs.length ? { tMin: runs[0].tStart, dist, muted, runs } : null;
}

/**
 * Conflicts between two aircraft, each {clear, beyond} (beyond: samples past an interim altitude, or null).
 * Cleared altitudes first (bright); only when those are clear of each other, past the interim (muted).
 * Returns {hit, sa, sb} with the samples the hit was found on.
 */
function pairClearThenBeyond(a, b) {
  for (const [x, y] of [[a.clear, b.clear], [a.beyond, b.clear], [a.clear, b.beyond], [a.beyond, b.beyond]]) {
    const hit = x && y && pairConflicts(x, y);
    if (hit) return { hit, sa: x, sb: y };
  }
  return { hit: null };
}

/**
 * Remembers each aircraft's last few positions, for its real climb or descent rate and track.
 * note(list, now) with every traffic update; of(cs) returns {vs (ft/min), trk (degrees true)}, null when not known yet.
 */
export function createTrackLog() {
  const SPAN = 100000, MIN = 25000, log = new Map();
  return {
    note(list, now = Date.now()) {
      for (const a of list || []) {
        if (!a || !a.cs || a.lat == null || a.lon == null || a.alt == null) continue;
        const cs = a.cs.toUpperCase(), h = log.get(cs) || [], l = h[h.length - 1];
        if (l && l.lat === +a.lat && l.lon === +a.lon && now - l.t < 60000) continue;       // same report again
        h.push({ t: now, lat: +a.lat, lon: +a.lon, alt: +a.alt });
        while (h.length > 2 && now - h[0].t > SPAN) h.shift();
        log.set(cs, h);
      }
      for (const [cs, h] of log) if (now - h[h.length - 1].t > 300000) log.delete(cs);
    },
    of(cs) {
      const h = log.get(String(cs || "").toUpperCase());
      if (!h || h.length < 2) return null;
      const b = h[h.length - 1], a = h[0], dt = b.t - a.t;
      if (dt < MIN || dt > SPAN * 2) return null;
      const p = h[h.length - 2];
      const moved = haversineNm(p.lat, p.lon, b.lat, b.lon) > 0.5;
      return { vs: ((b.alt - a.alt) * 100) / (dt / 60000), trk: moved ? bearingDeg(p.lat, p.lon, b.lat, b.lon) : null };
    },
  };
}

/** Collapse discrete hit times into [tStart,tEnd] runs (gap ≤ 1 step). */
function timeRuns(hits) {
  if (!hits.length) return [];
  const sorted = hits.slice().sort((x, y) => x.t - y.t);
  const runs = [];
  let start = sorted[0].t, end = sorted[0].t, muted = !!sorted[0].muted, name = sorted[0].name;
  for (let i = 1; i < sorted.length; i++) {
    const h = sorted[i];
    if (h.t - end <= 1.5 && h.name === name) {
      end = h.t;
      if (!h.muted) muted = false;
    } else {
      runs.push({ tStart: start, tEnd: end, muted, name });
      start = end = h.t;
      name = h.name;
      muted = !!h.muted;
    }
  }
  runs.push({ tStart: start, tEnd: end, muted, name });
  return runs;
}

// ---- SUA cache ----
let suaPolys = [];
let suaLoaded = false;
let suaLoading = null;

function ingestSua(geo) {
  suaPolys = [];
  for (const f of (geo && geo.features) || []) {
    const p = f.properties || {};
    const g = f.geometry;
    if (!g) continue;
    const rings = [];
    if (g.type === "Polygon" && g.coordinates.length) rings.push(g.coordinates[0]);
    else if (g.type === "MultiPolygon") {
      g.coordinates.forEach(poly => poly.length && rings.push(poly[0]));
    }
    if (!rings.length) continue;
    suaPolys.push({
      rings,
      floorFt: p.floorFt != null ? +p.floorFt : 0,
      ceilFt: p.ceilFt != null ? +p.ceilFt : 60000,
      type: p.type || "",
      name: p.name || p.id || "",
    });
  }
  suaLoaded = suaPolys.length > 0;
  return suaPolys.length;
}

export function isSuaReady() { return suaLoaded; }

/** Loaded SAA polygons ({rings, floorFt, ceilFt, type, name}) for the GPD map. */
export function getSuaPolys() { return suaPolys; }

export function setSuaFeatures(geo) {
  return ingestSua(geo && geo.type === "FeatureCollection" ? geo : { features: geo || [] });
}

export async function loadSuaData(baseUrl = "") {
  if (suaLoaded) return suaPolys.length;
  if (suaLoading) return suaLoading;
  const root = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  suaLoading = (async () => {
    try {
      const r = await fetch(root + "data/sua.geojson.gz");
      if (r.ok && typeof DecompressionStream !== "undefined") {
        const stream = r.body.pipeThrough(new DecompressionStream("gzip"));
        const text = await new Response(stream).text();
        return ingestSua(JSON.parse(text));
      }
    } catch (_) { /* fall through */ }
    try {
      const r = await fetch(root + "data/sua.geojson");
      if (r.ok) return ingestSua(await r.json());
    } catch (_) { /* ignore */ }
    return 0;
  })().finally(() => { suaLoading = null; });
  return suaLoading;
}

function countSaaHits(samples, active, skip) {
  const seen = new Set(skip || []);              // SAA indexes already counted
  if (!suaLoaded || !samples.length || !active || !active.size) {
    return { count: 0, times: [], hits: [], seen };
  }
  let count = 0;
  const times = [];
  const hits = [];                 // first hit per SAA: {name, tMin, muted}
  for (const s of samples) {
    const altFt = flToFt(s.altFl);
    let hit = "";
    for (let i = 0; i < suaPolys.length; i++) {
      const poly = suaPolys[i];
      if (!active.has(poly.name)) continue;            // closed SAA
      if (skip && skip.has(i)) continue;
      if (altFt < poly.floorFt - 100 || altFt > poly.ceilFt + 100) continue;
      const d = distToPolygonNm(s.lat, s.lon, poly.rings);
      if (d <= SAA_NM) {
        hit = hit || poly.name || "SAA";
        if (!seen.has(i)) {
          seen.add(i);
          count++;
          hits.push({ name: poly.name || "SAA", tMin: s.tMin, muted: !!s.projected });
        }
      }
    }
    if (hit) times.push({ t: s.tMin, muted: !!s.projected, name: hit });
  }
  return { count, times, hits, seen };
}

/**
 * Probe a list of aircraft.
 * ctx.tracks: a createTrackLog() that has seen this traffic (optional). ctx.airport(icao) -> [lat, lon] (optional).
 * @returns {Map<string, {r,y,a,rMuted,yMuted,aMuted,status,offRoute,partners,problems,segments}>}
 *   problems: [{cs (partner callsign, or SAA name), sev:'r'|'y'|'a', tMin (minutes to the conflict), dist (NM), muted}],
 *   soonest first (Plans Display problem lines)
 *   segments: [{sev:'r'|'y'|'a', muted, coords:[[lat,lon],...], with: [partner callsign or SAA name]}]
 */
export function probeConflicts(aircraft, ctx = {}) {
  const assigned = ctx.assigned || {};
  const interims = ctx.interim || {};                 // cs -> interim altitude (FL)
  const stopProbe = ctx.stopProbe || new Set();
  const holdActive = ctx.holdActive || new Set();
  const frozen = ctx.frozen || new Set();
  const activeSaa = ctx.activeSaa || new Set();       // names of the SAAs the controller activated

  const streams = ctx.streams || {};                  // airport stream filters: {KATL: {arr: true, dep: false}}

  const list = (aircraft || []).filter(a => a && a.cs);
  const out = new Map();
  const acBy = new Map(list.map(a => [a.cs.toUpperCase(), a]));
  const streamed = (ca, cb) => {
    const a = acBy.get(ca), b = acBy.get(cb);
    const on = (k) => {
      const p = String((a && a[k]) || "").toUpperCase();
      return !!p && p === String((b && b[k]) || "").toUpperCase() && !!(streams[p] && streams[p][k]);
    };
    return (on("arr") || on("dep")) && haversineNm(+a.lat, +a.lon, +b.lat, +b.lon) > RED_NM;
  };

  const samplesBy = new Map();
  for (const a of list) {
    const cs = a.cs.toUpperCase();
    let status = null;
    if (frozen.has(cs)) status = "F";
    else if (holdActive.has(cs)) status = "H";
    else if (stopProbe.has(cs)) status = "S";
    else if (a.lat == null || a.lon == null) status = "X";

    out.set(cs, {
      r: 0, y: 0, a: 0,
      rMuted: false, yMuted: false, aMuted: false,
      status,
      partners: { r: [], y: [] },
      problems: [],
      segments: [],
    });

    if (status) continue;
    // On the ground (taxiing or parked, under 40 kt): not probed, or every aircraft at an airport would conflict.
    if (a.gs != null && Number.isFinite(+a.gs) && +a.gs < 40) continue;
    const trk = ctx.tracks ? ctx.tracks.of(cs) : null;
    const alts = { assignedFl: assigned[cs], interimFl: interims[cs], vs: trk && trk.vs, trk: trk && trk.trk, airport: ctx.airport };
    if (isOffRoute(a, alts.trk)) out.get(cs).offRoute = true;
    const past = alts.interimFl != null && resolveProbeFl(a, alts) !== +alts.interimFl;
    samplesBy.set(cs, {
      clear: buildProbeSamples(a, alts),
      beyond: past ? buildProbeSamples(a, { ...alts, beyondInterim: true }) : null,
    });
  }

  const keys = [...samplesBy.keys()];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const ca = keys[i], cb = keys[j];
      if (streamed(ca, cb)) continue;
      const { hit, sa, sb } = pairClearThenBeyond(samplesBy.get(ca), samplesBy.get(cb));
      if (!hit) continue;
      for (const [me, other, path] of [[ca, cb, sa], [cb, ca, sb]]) {
        const e = out.get(me);
        e.r++;
        e.partners.r.push(other);
        e.problems.push({ cs: other, sev: "r", tMin: hit.tMin, dist: hit.dist, muted: hit.muted });
        e.rMuted = hit.muted && (e.r === 1 || e.rMuted);
        for (const run of hit.runs) mergeSeg(e, "r", run.muted, segmentCoords(path, run.tStart, run.tEnd), other);
      }
    }
  }

  for (const [cs, samples] of samplesBy) {
    const saa = countSaaHits(samples.clear, activeSaa);
    const far = samples.beyond ? countSaaHits(samples.beyond, activeSaa, saa.seen) : null;
    const e = out.get(cs);
    e.a = saa.count + (far ? far.count : 0);
    e.aMuted = !saa.count && e.a > 0;
    for (const [s, path] of [[saa, samples.clear], [far, samples.beyond]]) {
      if (!s) continue;
      for (const h of s.hits) e.problems.push({ cs: h.name, sev: "a", tMin: h.tMin, muted: h.muted, saa: true });
      for (const run of timeRuns(s.times)) mergeSeg(e, "a", run.muted, segmentCoords(path, run.tStart, run.tEnd), run.name);
    }
    e.problems.sort((x, y) => x.tMin - y.tMin);
  }

  return out;
}

/** Worst GPD route severity for an aircraft: 'r'|'y'|'a'|null */
export function routeAlertSeverity(entry) {
  if (!entry || entry.status) return null;
  if (entry.r > 0) return "r";
  if (entry.y > 0) return "y";
  if (entry.a > 0) return "a";
  return null;
}
