/**
 * EDST R/Y/A conflict probe — aircraft-to-aircraft and aircraft-to-SAA.
 *
 * R (red):    A–A within 5 NM and less than 1,000 ft apart
 * Y (yellow): not used (only a 5 NM / 1,000 ft loss of separation is a conflict)
 * A (orange): within 3 NM of an ACTIVE Special Activity Airspace (SAA). SAAs are
 *             closed unless the controller activates them (ctx.activeSaa).
 *
 * Altitude: each aircraft climbs or descends from its present altitude toward its
 * assigned altitude (else filed/cruise) at CLIMB_FPM, so two aircraft that will be
 * thousands of feet apart where their routes cross don't alert.
 *
 * Bright = on the altitudes the aircraft is cleared for: present to the assigned altitude (else filed),
 * or only as far as the interim altitude while it has one.
 * Muted = only if it goes on past an interim altitude, a change it isn't cleared for yet.
 *
 * Route: the fixes ahead of the aircraft. The hub sends the whole filed route, so passed fixes are dropped.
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
const YELLOW_NM = RED_NM;      // no yellow band: a conflict is 5 NM / 1,000 ft only
const SAA_NM = 3;
// Conflict only if |Δalt| < 1,000 ft: RVSM (1,000 ft) must not alert.
const VERT_FT = 1000;
const CLIMB_FPM = 2000;        // modeled climb / descent rate toward the probe altitude
const SAMPLE_NM = 8;           // route sample spacing
const LOOKAHEAD_NM = 120;      // max route look-ahead
const TIME_STEP_MIN = 0.5;     // synchronized probe time step (minutes)
const SEG_PAD_MIN = 1.5;       // pad conflict segments along-track (minutes)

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

/**
 * Build time-tagged samples along the remaining route.
 * opts: assignedFl; interimFl (the aircraft levels off there); beyondInterim: true for the flight it would
 * make if it didn't stop at the interim (every sample is then projected, i.e. not cleared).
 * ac.routeFromHere: routeFixes already start at the aircraft (a trial route), so none are dropped.
 * @returns {{lat,lon,tMin,altFl,projected}[]}
 */
export function buildProbeSamples(ac, opts = {}) {
  const lat = ac.lat != null ? +ac.lat : null;
  const lon = ac.lon != null ? +ac.lon : null;
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) return [];

  const curFl = ac.alt != null ? +ac.alt : (ac.fl != null ? +ac.fl : 0);
  const projected = !!opts.beyondInterim;
  const probeFl = opts.interimFl != null && !projected ? +opts.interimFl : resolveProbeFl(ac, opts);
  const gs = Math.max(120, +(ac.gs || 0) || 400); // kt
  const nmPerMin = gs / 60;
  // Altitude at t minutes: from present toward the probe altitude at CLIMB_FPM (unknown present: level at probe).
  const startFl = curFl > 0 ? curFl : probeFl;
  const rate = CLIMB_FPM / 100;
  const altAt = (t) => {
    const d = probeFl - startFl;
    return Math.abs(d) <= rate * t ? probeFl : startFl + Math.sign(d) * rate * t;
  };

  const pts = [[lat, lon]];
  let fixes = ac.routeFixes || ac.route_fixes || [];
  if (Array.isArray(fixes) && !ac.routeFromHere) {
    fixes = fixEntriesAheadOfAircraft(fixes, lat, lon, ac.hdg != null ? +ac.hdg : null);
  }
  if (Array.isArray(fixes)) {
    for (const x of fixes) {
      const la = x.lat != null ? +x.lat : (x.latitude != null ? +x.latitude : null);
      const lo = x.lon != null ? +x.lon : (x.longitude != null ? +x.longitude : null);
      if (la == null || lo == null || !Number.isFinite(la) || !Number.isFinite(lo)) continue;
      const prev = pts[pts.length - 1];
      if (haversineNm(prev[0], prev[1], la, lo) < 0.5) continue;
      pts.push([la, lo]);
    }
  }
  if (pts.length < 2 && ac.hdg != null) {
    pts.push(destPoint(lat, lon, +ac.hdg, Math.min(LOOKAHEAD_NM, 40)));
  }

  const samples = [];
  let traveled = 0;
  let tMin = 0;
  samples.push({ lat, lon, tMin: 0, altFl: altAt(0), projected });

  for (let i = 0; i < pts.length - 1; i++) {
    const [aLat, aLon] = pts[i];
    const [bLat, bLon] = pts[i + 1];
    const segNm = haversineNm(aLat, aLon, bLat, bLon);
    if (segNm < 0.1) continue;
    const brg = bearingDeg(aLat, aLon, bLat, bLon);
    let along = 0;
    while (along + SAMPLE_NM < segNm && traveled < LOOKAHEAD_NM) {
      along += SAMPLE_NM;
      traveled += SAMPLE_NM;
      tMin = traveled / nmPerMin;
      const [sLat, sLon] = destPoint(aLat, aLon, brg, along);
      samples.push({ lat: sLat, lon: sLon, tMin, altFl: altAt(tMin), projected });
      if (traveled >= LOOKAHEAD_NM) break;
    }
    traveled += segNm - along;
    tMin = traveled / nmPerMin;
    if (traveled <= LOOKAHEAD_NM) {
      samples.push({ lat: bLat, lon: bLon, tMin, altFl: altAt(tMin), projected });
    }
    if (traveled >= LOOKAHEAD_NM) break;
  }
  // Insert the level-off point so interpolated altitudes are exact.
  const tLevel = Math.abs(probeFl - startFl) / rate;
  const k = samples.findIndex((x) => x.tMin > tLevel);
  if (tLevel > 0 && k > 0) {
    const a = samples[k - 1], b = samples[k], u = (tLevel - a.tMin) / (b.tMin - a.tMin);
    samples.splice(k, 0, {
      lat: a.lat + (b.lat - a.lat) * u, lon: a.lon + (b.lon - a.lon) * u, tMin: tLevel, altFl: probeFl, projected,
    });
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
  for (let t = t0; t <= t1 + 1e-9; t += TIME_STEP_MIN) {
    const s = sampleAtTime(samples, t);
    if (s) push(s.lat, s.lon);
  }
  if (coords.length === 1) {
    const s2 = sampleAtTime(samples, Math.min(samples[samples.length - 1].tMin, t0 + 1));
    if (s2) push(s2.lat, s2.lon);
  }
  return coords;
}

function mergeSeg(entry, sev, muted, coords) {
  if (!coords || coords.length < 2) return;
  if (!entry.segments) entry.segments = [];
  // Prefer bright if overlapping same severity already muted
  const existing = entry.segments.find(s => s.sev === sev
    && Math.abs(s.coords[0][0] - coords[0][0]) < 0.05
    && Math.abs(s.coords[0][1] - coords[0][1]) < 0.05);
  if (existing) {
    if (existing.muted && !muted) existing.muted = false;
    if (coords.length > existing.coords.length) existing.coords = coords;
    return;
  }
  entry.segments.push({ sev, muted: !!muted, coords });
}

function considerHit(bestRed, bestYel, d, muted, t, a, b) {
  function better(best, dist, isMuted, time, pa, pb) {
    const hit = {
      dist, muted: isMuted, tStart: time, tEnd: time,
      latA: pa.lat, lonA: pa.lon, latB: pb.lat, lonB: pb.lon,
    };
    if (!best) return hit;
    // Prefer bright over muted
    if (best.muted && !isMuted) return hit;
    if (!best.muted && isMuted) {
      // still extend time window if this muted hit is contiguous? skip for best
      return best;
    }
    if (dist < best.dist) {
      return { ...hit, tStart: Math.min(best.tStart, time), tEnd: Math.max(best.tEnd, time) };
    }
    // Same severity band — expand the conflict time window
    best.tStart = Math.min(best.tStart, time);
    best.tEnd = Math.max(best.tEnd, time);
    return best;
  }
  if (d <= RED_NM) return [better(bestRed, d, muted, t, a, b), bestYel];
  if (d <= YELLOW_NM) return [bestRed, better(bestYel, d, muted, t, a, b)];
  return [bestRed, bestYel];
}

/**
 * Pair two aircraft by comparing positions at the same clock times.
 * Returns best red/yellow hits with conflict time windows for segment highlight.
 */
function pairConflicts(sa, sb) {
  let bestRed = null;
  let bestYel = null;
  // All conflict time hits for contiguous segment ranges (per severity)
  const redTimes = [];
  const yelTimes = [];
  if (!sa.length || !sb.length) return { red: null, yellow: null, redTimes, yelTimes };

  const tMax = Math.min(sa[sa.length - 1].tMin, sb[sb.length - 1].tMin);
  for (let t = 0; t <= tMax + 1e-9; t += TIME_STEP_MIN) {
    const a = sampleAtTime(sa, t);
    const b = sampleAtTime(sb, t);
    if (!a || !b) continue;
    const vert = Math.abs(flToFt(a.altFl) - flToFt(b.altFl));
    if (vert >= VERT_FT) continue;
    const d = haversineNm(a.lat, a.lon, b.lat, b.lon);
    const muted = !!(a.projected || b.projected);
    if (d <= RED_NM) {
      redTimes.push({ t, muted, a, b, d });
      [bestRed, bestYel] = considerHit(bestRed, bestYel, d, muted, t, a, b);
    } else if (d <= YELLOW_NM) {
      yelTimes.push({ t, muted, a, b, d });
      [bestRed, bestYel] = considerHit(bestRed, bestYel, d, muted, t, a, b);
    }
  }
  return { red: bestRed, yellow: bestYel, redTimes, yelTimes };
}

/**
 * Conflicts between two aircraft, each {clear, beyond} (beyond: samples past an interim altitude, or null).
 * Cleared altitudes first (bright); only when those are clear of each other, past the interim (muted).
 * Returns {hit, sa, sb} with the samples the hit was found on.
 */
function pairClearThenBeyond(a, b) {
  let sa = a.clear, sb = b.clear, hit = pairConflicts(sa, sb);
  if (!hit.red && !hit.yellow) {
    for (const [x, y] of [[a.beyond, b.clear], [a.clear, b.beyond], [a.beyond, b.beyond]]) {
      if (!x || !y) continue;
      const h = pairConflicts(x, y);
      if (h.red || h.yellow) { hit = h; sa = x; sb = y; break; }
    }
  }
  return { hit, sa, sb };
}

/** Earliest conflict time (minutes from now) in a list of hits. */
function firstTime(hits) {
  return hits.length ? Math.min(...hits.map((h) => h.t)) : 0;
}

/** Collapse discrete hit times into [tStart,tEnd] runs (gap ≤ 1 step). */
function timeRuns(hits) {
  if (!hits.length) return [];
  const sorted = hits.slice().sort((x, y) => x.t - y.t);
  const runs = [];
  let start = sorted[0].t, end = sorted[0].t, muted = !!sorted[0].muted;
  for (let i = 1; i < sorted.length; i++) {
    const h = sorted[i];
    if (h.t - end <= TIME_STEP_MIN * 1.5) {
      end = h.t;
      if (!h.muted) muted = false;
    } else {
      runs.push({ tStart: start, tEnd: end, muted });
      start = end = h.t;
      muted = !!h.muted;
    }
  }
  runs.push({ tStart: start, tEnd: end, muted });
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
    let hit = false;
    for (let i = 0; i < suaPolys.length; i++) {
      const poly = suaPolys[i];
      if (!active.has(poly.name)) continue;            // closed SAA
      if (skip && skip.has(i)) continue;
      if (altFt < poly.floorFt - 100 || altFt > poly.ceilFt + 100) continue;
      const d = distToPolygonNm(s.lat, s.lon, poly.rings);
      if (d <= SAA_NM) {
        hit = true;
        if (!seen.has(i)) {
          seen.add(i);
          count++;
          hits.push({ name: poly.name || "SAA", tMin: s.tMin, muted: !!s.projected });
        }
      }
    }
    if (hit) times.push({ t: s.tMin, muted: !!s.projected });
  }
  return { count, times, hits, seen };
}

/**
 * Probe a list of aircraft.
 * @returns {Map<string, {r,y,a,rMuted,yMuted,aMuted,status,partners,problems,segments}>}
 *   problems: [{cs (partner callsign, or SAA name), sev:'r'|'y'|'a', tMin (minutes to the conflict), muted}],
 *   soonest first (Plans Display problem lines)
 *   segments: [{sev:'r'|'y'|'a', muted, coords:[[lat,lon],...]}]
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
    const alts = { assignedFl: assigned[cs], interimFl: interims[cs] };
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
      if (hit.red) {
        const ea = out.get(ca), eb = out.get(cb);
        ea.r++; eb.r++;
        ea.partners.r.push(cb); eb.partners.r.push(ca);
        const tr = firstTime(hit.redTimes);
        ea.problems.push({ cs: cb, sev: "r", tMin: tr, muted: !!hit.red.muted });
        eb.problems.push({ cs: ca, sev: "r", tMin: tr, muted: !!hit.red.muted });
        if (hit.red.muted) {
          if (ea.r === 1) ea.rMuted = true;
          if (eb.r === 1) eb.rMuted = true;
        } else {
          ea.rMuted = false; eb.rMuted = false;
        }
        for (const run of timeRuns(hit.redTimes)) {
          mergeSeg(ea, "r", run.muted, segmentCoords(sa, run.tStart, run.tEnd));
          mergeSeg(eb, "r", run.muted, segmentCoords(sb, run.tStart, run.tEnd));
        }
      } else if (hit.yellow) {
        const ea = out.get(ca), eb = out.get(cb);
        ea.y++; eb.y++;
        ea.partners.y.push(cb); eb.partners.y.push(ca);
        const ty = firstTime(hit.yelTimes);
        ea.problems.push({ cs: cb, sev: "y", tMin: ty, muted: !!hit.yellow.muted });
        eb.problems.push({ cs: ca, sev: "y", tMin: ty, muted: !!hit.yellow.muted });
        if (hit.yellow.muted) {
          if (ea.y === 1) ea.yMuted = true;
          if (eb.y === 1) eb.yMuted = true;
        } else {
          ea.yMuted = false; eb.yMuted = false;
        }
        for (const run of timeRuns(hit.yelTimes)) {
          mergeSeg(ea, "y", run.muted, segmentCoords(sa, run.tStart, run.tEnd));
          mergeSeg(eb, "y", run.muted, segmentCoords(sb, run.tStart, run.tEnd));
        }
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
      for (const run of timeRuns(s.times)) mergeSeg(e, "a", run.muted, segmentCoords(path, run.tStart, run.tEnd));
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
