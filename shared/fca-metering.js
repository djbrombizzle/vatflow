/**
 * Shared FCA metering — geometry, ETA engine, and sequencing (FCA Builder + Tower Departures).
 *
 * v2 clean slate. Core rules:
 *  - Inclusion: filed route (expanded via route-engine when nav data is loaded) must cross the FCA line.
 *  - ETAs come from a climb-profile model, never raw taxi groundspeed:
 *      250 kt below 10,000 ft, 290 kt from 10,000 to filed cruise, filed TAS at cruise,
 *      with winds aloft (AWC FB tables) applied to the cruise segment when available.
 *  - Airborne aircraft are FIXED constraints ordered by ETA. They are never delayed by the tool.
 *    If two airborne aircraft violate the constraint between themselves, they are flagged
 *    (`conflict`) for the controller — the timeline is not rewritten to pretend they'll comply.
 *  - Ground aircraft slot into real gaps between committed crossings. Air always wins.
 *  - "Ready now" releases: markReady() freezes an EDCT/CTA into fca.releases (synced with the FCA
 *    object). Non-ready ground traffic is advisory only and holds no slot, so a ready aircraft
 *    naturally claims any slot an unready one was projected into.
 *  - Frozen releases are immutable until the controller cancels or re-issues RDY. Airborne
 *    encroachment and missed CFR windows may flag a conflict, but never rewrite the times.
 */
import {
  bindAirports as bindRouteAirports,
  buildRoutePathLLs,
  buildRouteAnchorsForAircraft,
  isNavReady,
} from "./route-engine.js";
import { routeHeadwind, effectiveGs } from "./winds-aloft.js";
import { pointInArtcc, artccForPoint } from "./artcc-scope.js";

bindRouteAirports(
  icao => getAirport(icao),
  icao => hasAirport(icao),
);

export const NM_PER_DEG = 60;
export const LOOKAHEAD_NM = 2500;
/** Per-FCA route lookahead (nm). */
export function fcaLookaheadNm(fca) {
  const v = fca && parseFloat(fca.lookaheadNm);
  return (isFinite(v) && v > 50) ? v : LOOKAHEAD_NM;
}
export const DEMAND_WINDOW_MIN = 60;
export const DIR_LABEL = { any: "any dir", N: "NB", S: "SB", E: "EB", W: "WB" };

/* ---- operational constants ---- */
/** Legacy fallback groundspeed (kept for exports/back-compat only). */
export const DEFAULT_GROUND_GS = 250;
/**
 * Fallback seconds from "release issued" to realistic wheels-up, used when no
 * taxi estimator is installed or the estimate is unusable. See setTaxiEstimator.
 */
export const READY_BUFFER_SEC = 180;
/** CFR release window: -2/+1 minutes (compliance display). Times stay frozen after issue. */
export const COMPLIANCE_EARLY_MS = 2 * 60000;
export const COMPLIANCE_LATE_MS = 1 * 60000;
/** Climb profile. */
export const SPD_BELOW_10K = 250;      // kt below 10,000 ft
export const SPD_CLIMB = 290;          // kt from 10,000 ft to cruise
export const CLIMB_FPM_LOW = 2000;     // fpm below 10,000 ft
export const CLIMB_FPM_HIGH = 1500;    // fpm 10,000 ft -> cruise
/** Groundspeed threshold separating taxi from flight. */
export const AIR_MIN_GS = 50;
/** Separation conflict tolerance vs a frozen release (sec) — flag only, never bump. */
const FREEZE_TOL_SEC = 30;

const AIRPORTS = new Map();
let airportsReady = false;

const toRad = d => d * Math.PI / 180;
const toDeg = r => r * 180 / Math.PI;

/* ============================================================
   AIRPORT DATABASE
   ============================================================ */
export function getAirport(icao) {
  if (!icao) return null;
  const u = ("" + icao).toUpperCase();
  if (AIRPORTS.has(u)) return AIRPORTS.get(u);
  if (u.length === 3) return AIRPORTS.get("K" + u) || null;
  return null;
}
/** Every loaded airport as [icao, [lat, lon]] (GPD airport symbols). */
export function airportEntries() {
  return AIRPORTS.entries();
}
export function hasAirport(icao) {
  return !!getAirport(icao);
}
export function isAirportsReady() { return airportsReady; }
export function seedAirports(map) {
  if (!map) return;
  Object.entries(map).forEach(([k, v]) => AIRPORTS.set(k, v));
}

export function loadAirports(onReady) {
  const url = "https://cdn.jsdelivr.net/gh/vatsimnetwork/vatspy-data-project@master/VATSpy.dat";
  return fetch(url)
    .then(r => { if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); })
    .then(txt => {
      let inApt = false, n = 0;
      txt.split(/\r?\n/).forEach(line => {
        if (line.startsWith("[")) { inApt = /\[Airports\]/i.test(line); return; }
        if (!inApt || !line || line.startsWith(";")) return;
        const c = line.split("|");
        if (c.length >= 4) {
          const ic = c[0].trim().toUpperCase(), la = parseFloat(c[2]), lo = parseFloat(c[3]);
          if (ic && !isNaN(la) && !isNaN(lo)) { AIRPORTS.set(ic, [la, lo]); n++; }
        }
      });
      airportsReady = true;
      if (onReady) onReady(n);
      return n;
    });
}

/* ============================================================
   GEOMETRY
   ============================================================ */
export function haversineNm(la1, lo1, la2, lo2) {
  const R = 3440.065, dLa = toRad(la2 - la1), dLo = toRad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

export function bearing(la1, lo1, la2, lo2) {
  const y = Math.sin(toRad(lo2 - lo1)) * Math.cos(toRad(la2));
  const x = Math.cos(toRad(la1)) * Math.sin(toRad(la2)) - Math.sin(toRad(la1)) * Math.cos(toRad(la2)) * Math.cos(toRad(lo2 - lo1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

export function gcLine(a, b) {
  const lat1 = toRad(a[0]), lon1 = toRad(a[1]), lat2 = toRad(b[0]), lon2 = toRad(b[1]);
  const d = 2 * Math.asin(Math.sqrt(Math.sin((lat2 - lat1) / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin((lon2 - lon1) / 2) ** 2));
  if (!isFinite(d) || d === 0) return [a.slice(), b.slice()];
  const n = Math.max(2, Math.min(48, Math.round(haversineNm(a[0], a[1], b[0], b[1]) / 120)));
  const out = [];
  for (let i = 0; i <= n; i++) {
    const f = i / n, S = Math.sin(d), Aa = Math.sin((1 - f) * d) / S, Bb = Math.sin(f * d) / S;
    const x = Aa * Math.cos(lat1) * Math.cos(lon1) + Bb * Math.cos(lat2) * Math.cos(lon2);
    const y = Aa * Math.cos(lat1) * Math.sin(lon1) + Bb * Math.cos(lat2) * Math.sin(lon2);
    const z = Aa * Math.sin(lat1) + Bb * Math.sin(lat2);
    out.push([toDeg(Math.atan2(z, Math.sqrt(x * x + y * y))), toDeg(Math.atan2(y, x))]);
  }
  return out;
}

function toLocal(lat, lon, lat0, lon0) {
  return [(lon - lon0) * NM_PER_DEG * Math.cos(toRad(lat0)), (lat - lat0) * NM_PER_DEG];
}
function localToLatLon(x, y, lat0, lon0) {
  return [lat0 + y / NM_PER_DEG, lon0 + x / (NM_PER_DEG * Math.cos(toRad(lat0)))];
}

/* ============================================================
   FLIGHT-PLAN PARSING / FORMATTING
   ============================================================ */
export function parseRouteTokens(route) {
  if (!route) return [];
  return route.toUpperCase().replace(/[\n\r]/g, " ").split(/\s+/).filter(Boolean).filter(t => t !== "DCT");
}

export function parseAlt(a) {
  if (a == null) return 0;
  a = ("" + a).toUpperCase().replace(/\s|FL/g, "");
  const n = parseInt(a, 10);
  if (isNaN(n)) return 0;
  return n < 1000 ? n * 100 : n;
}

export function ptimeToMs(dep) {
  if (!dep) return null;
  dep = ("" + dep).replace(/\D/g, "").padStart(4, "0").slice(0, 4);
  const h = +dep.slice(0, 2), m = +dep.slice(2, 4);
  if (isNaN(h) || isNaN(m) || h > 23 || m > 59) return null;
  const now = new Date(), nowMs = now.getTime();
  let ms = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), h, m, 0);
  if (ms - nowMs > 12 * 36e5) ms -= 864e5;
  else if (nowMs - ms > 12 * 36e5) ms += 864e5;
  return ms;
}

export function fmtZulu(ms) {
  const d = new Date(ms);
  return String(d.getUTCHours()).padStart(2, "0") + String(d.getUTCMinutes()).padStart(2, "0") + "Z";
}

export function fmtPtime(deptime) {
  if (!deptime) return "—";
  const s = ("" + deptime).replace(/\D/g, "").padStart(4, "0").slice(0, 4);
  if (s.length !== 4) return "—";
  const h = +s.slice(0, 2), m = +s.slice(2, 4);
  if (h > 23 || m > 59) return "—";
  return s + "Z";
}

export function fpFields(fp) {
  fp = fp || {};
  return {
    dep: (fp.departure || "").toUpperCase(),
    arr: (fp.arrival || "").toUpperCase(),
    type: fp.aircraft_short || fp.aircraft_faa || "",
    tas: parseInt(fp.cruise_tas, 10) || 0,
    fpAlt: parseAlt(fp.altitude),
    deptime: fp.deptime || "",
    route: fp.route || "",
  };
}

/* ============================================================
   FCA FILTERS
   ============================================================ */
export function fcaMatchesAlt(fca, alt) {
  const min = (fca.minFL != null) ? fca.minFL * 100 : -1;
  const max = (fca.maxFL != null) ? fca.maxFL * 100 : 1e9;
  return alt >= min && alt <= max;
}
/** ICAO/IATA-tolerant airport code comparison: "MIA" matches "KMIA" and vice versa. */
export function airportCodesMatch(a, b) {
  a = (a || "").toUpperCase().trim();
  b = (b || "").toUpperCase().trim();
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length === 4 && b.length === 3 && a.slice(1) === b) return true;
  if (b.length === 4 && a.length === 3 && b.slice(1) === a) return true;
  return false;
}
export function fcaMatchesDest(fca, arr) {
  if (!fca.dests || !fca.dests.length) return true;
  return fca.dests.some(d => airportCodesMatch(d, arr));
}
export function fcaMatchesOrigin(fca, dep) {
  if (!fca.origins || !fca.origins.length) return true;
  return fca.origins.some(d => airportCodesMatch(d, dep));
}
/** ARTCC scope: the FCA applies only to aircraft physically inside one of the
 *  scoped centers (ground aircraft judged at their departure field). Fails
 *  OPEN when boundary data isn't loaded — missing map data must never hide
 *  traffic from a program. Blank scope = applies everywhere. */
export function fcaMatchesScope(fca, p) {
  if (!fca.scope || !fca.scope.length) return true;
  let lat = p.lat, lon = p.lon;
  if (lat == null || lon == null) {
    const ap = getAirport(p.dep);
    if (ap) { lat = ap[0]; lon = ap[1]; }
  }
  if (lat == null || lon == null) return true;
  let anyKnown = false;
  for (const id of fca.scope) {
    const r = pointInArtcc(id, lat, lon);
    if (r === true) return true;
    if (r !== null) anyKnown = true;
  }
  return anyKnown ? false : true;   // no boundary data at all -> fail open
}

/** Expanded-route fix names for a pilot (STAR/SID legs, airway intermediates).
 *  Position-independent (full route from origin), so results memoize on the
 *  route text itself. Null when nav data isn't loaded. */
const routeFixNameCache = new Map();
function routeFixNames(p) {
  if (!isNavReady() || !p) return null;
  const key = (p.dep || "") + "|" + (p.arr || "") + "|" + (p.route || "");
  let set = routeFixNameCache.get(key);
  if (set) return set;
  try {
    const { anchors } = buildRouteAnchorsForAircraft(p, { includeNow: false });
    set = new Set((anchors || []).map(a => ("" + a.name).toUpperCase()));
  } catch (_) { set = new Set(); }
  if (routeFixNameCache.size > 4000) routeFixNameCache.clear();
  routeFixNameCache.set(key, set);
  return set;
}

/** Route-fix filter: meter only aircraft whose route contains one of these
 *  fixes — matched against the FILED tokens first (a token naming a procedure
 *  derived from the fix counts: "LAIRI" catches a filed "LAIRI4"), and when
 *  that misses, against the EXPANDED route, so a fix INSIDE a filed arrival
 *  matches too ("ESSSO" catches anyone filed on the PAATS4). Accepts either
 *  a pilot object or a raw route string (token match only for strings). */
export function fcaMatchesFix(fca, pOrRoute) {
  if (!fca.fixes || !fca.fixes.length) return true;
  const route = typeof pOrRoute === "string" ? pOrRoute : ((pOrRoute && pOrRoute.route) || "");
  const toks = parseRouteTokens(route).map(t => t.replace(/\/.*$/, ""));
  const tokenHit = fca.fixes.some(fx => {
    fx = ("" + fx).toUpperCase();
    return toks.some(t => t === fx || t.replace(/\d[A-Z]?$/, "") === fx);
  });
  if (tokenHit) return true;
  if (pOrRoute && typeof pOrRoute === "object") {
    const names = routeFixNames(pOrRoute);
    if (names) return fca.fixes.some(fx => names.has(("" + fx).toUpperCase()));
  }
  return false;
}
export function dirOfHeading(h) {
  h = ((h % 360) + 360) % 360;
  if (h >= 315 || h < 45) return "N";
  if (h < 135) return "E";
  if (h < 225) return "S";
  return "W";
}
export function fcaMatchesDir(_fca, _hdg) {
  return true;
}

function angleDiff(a, b) {
  return Math.abs(((a - b) + 540) % 360 - 180);
}

function flowBearing(fca) {
  const d = fca.dir || "any";
  if (d === "any") return null;
  return { N: 0, E: 90, S: 180, W: 270 }[d] ?? null;
}

/* ============================================================
   FCA LINE GEOMETRY
   ============================================================ */
function nearestPointOnFca(lat, lon, pts) {
  let best = null, bd = 1e9;
  for (let i = 0; i < pts.length - 1; i++) {
    const lat0 = pts[i][0], lon0 = pts[i][1];
    const A = toLocal(pts[i][0], pts[i][1], lat0, lon0);
    const B = toLocal(pts[i + 1][0], pts[i + 1][1], lat0, lon0);
    const P = toLocal(lat, lon, lat0, lon0);
    const abx = B[0] - A[0], aby = B[1] - A[1];
    const len2 = abx * abx + aby * aby;
    let t = len2 > 0 ? ((P[0] - A[0]) * abx + (P[1] - A[1]) * aby) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const px = A[0] + t * abx, py = A[1] + t * aby;
    const distNm = Math.hypot(px - P[0], py - P[1]);
    if (distNm < bd) {
      bd = distNm;
      const ll = localToLatLon(px, py, lat0, lon0);
      best = { lat: ll[0], lon: ll[1], distNm };
    }
  }
  return best;
}

/** Perpendicular distance (nm) from a position to the FCA polyline. */
export function lineDistToFca(lat, lon, fca) {
  if (lat == null || lon == null || !fca?.points?.length) return null;
  const near = nearestPointOnFca(lat, lon, fca.points);
  return near ? near.distNm : null;
}

export function isCrossingAhead(p, cross) {
  // Heading vs bearing-to-crossing. Kept for diagnostics / tests — sequence
  // membership must NOT use this (holds and vectors fail it every outbound leg).
  if (!cross || cross.lat == null || p.lat == null || p.lon == null) return true;
  if (p.phase !== "air" || (p.gs || 0) < AIR_MIN_GS) return true;
  const hdg = p.hdg;
  if (hdg == null) return true;
  const brg = bearing(p.lat, p.lon, cross.lat, cross.lon);
  return angleDiff(hdg, brg) <= 95;
}

/** Aircraft already on the exit side of a directional FCA, moving away. */
export function hasPassedFca(p, fca) {
  if (p.phase !== "air" || (p.gs || 0) < AIR_MIN_GS) return false;
  const flow = flowBearing(fca);
  if (flow == null || !fca.points || fca.points.length < 2) return false;
  const near = nearestPointOnFca(p.lat, p.lon, fca.points);
  if (!near || near.distNm < 2) return false;
  const toAc = bearing(near.lat, near.lon, p.lat, p.lon);
  const onExitSide = angleDiff(toAc, flow) < 85;
  const headingExit = angleDiff(p.hdg || 0, flow) < 85;
  return onExitSide && headingExit;
}

export function projectCrossing(p, pts) {
  const lat0 = p.lat, lon0 = p.lon;
  const h = toRad(p.hdg || 0);
  const dir = [Math.sin(h), Math.cos(h)];
  let best = null;
  for (let i = 0; i < pts.length - 1; i++) {
    const A = toLocal(pts[i][0], pts[i][1], lat0, lon0);
    const B = toLocal(pts[i + 1][0], pts[i + 1][1], lat0, lon0);
    const seg = [B[0] - A[0], B[1] - A[1]];
    const denom = dir[0] * seg[1] - dir[1] * seg[0];
    if (Math.abs(denom) < 1e-9) continue;
    const t = (A[0] * seg[1] - A[1] * seg[0]) / denom;
    const u = (A[0] * dir[1] - A[1] * dir[0]) / denom;
    if (t > 0 && u >= 0 && u <= 1) {
      if (!best || t < best.dist) {
        const px = dir[0] * t, py = dir[1] * t;
        const ll = localToLatLon(px, py, lat0, lon0);
        best = { dist: t, lat: ll[0], lon: ll[1] };
      }
    }
  }
  return (best && best.dist <= LOOKAHEAD_NM) ? best : null;
}

function segInt(P1, P2, A, B) {
  const r = [P2[0] - P1[0], P2[1] - P1[1]], s = [B[0] - A[0], B[1] - A[1]];
  const den = r[0] * s[1] - r[1] * s[0];
  if (Math.abs(den) < 1e-9) return null;
  const qp = [A[0] - P1[0], A[1] - P1[1]];
  const t = (qp[0] * s[1] - qp[1] * s[0]) / den, u = (qp[0] * r[1] - qp[1] * r[0]) / den;
  if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return { t, x: P1[0] + t * r[0], y: P1[1] + t * r[1] };
  return null;
}

export function buildPathLLs(anchors) {
  let path = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const seg = gcLine(anchors[i], anchors[i + 1]);
    if (i > 0) seg.shift();
    path = path.concat(seg);
  }
  return path;
}

export function pathCrossing(path, fca) {
  let cum = 0, best = null;
  for (let k = 0; k < path.length - 1; k++) {
    const a = path[k], b = path[k + 1];
    const legLen = haversineNm(a[0], a[1], b[0], b[1]);
    if (legLen < 0.01) continue;
    const legCourse = bearing(a[0], a[1], b[0], b[1]);
    const P2 = toLocal(b[0], b[1], a[0], a[1]);
    for (let i = 0; i < fca.points.length - 1; i++) {
      const A = toLocal(fca.points[i][0], fca.points[i][1], a[0], a[1]);
      const B = toLocal(fca.points[i + 1][0], fca.points[i + 1][1], a[0], a[1]);
      const x = segInt([0, 0], P2, A, B);
      if (x) {
        const dist = cum + x.t * legLen;
        if (!best || dist < best.dist) {
          const ll = localToLatLon(x.x, x.y, a[0], a[1]);
          best = { dist, lat: ll[0], lon: ll[1], course: legCourse };
        }
      }
    }
    cum += legLen;
  }
  return best;
}

export function plannedAnchors(p, origin, dst) {
  const anchors = [origin];
  parseRouteTokens(p.route).forEach(t => {
    const c = t.replace(/\/.*$/, "");
    if (c.length >= 3 && AIRPORTS.has(c) && c !== p.dep && c !== p.arr) anchors.push(AIRPORTS.get(c));
  });
  anchors.push(dst);
  return anchors;
}

function pilotOrigin(p) {
  if (p.lat != null && p.lon != null) return [p.lat, p.lon];
  const apt = getAirport(p.dep);
  return apt ? apt.slice() : null;
}

function routePathForCrossing(p, opts = {}) {
  const dst = opts.destination || getAirport(p.arr);
  if (!dst) return null;
  const airborne = opts.includeNow && p.lat != null && p.lon != null && p.phase === "air" && (p.gs || 0) >= AIR_MIN_GS;

  if (isNavReady()) {
    // Never pass current position as `origin` — that labels it as the departure
    // anchor and the expansion backtracks through the entire filed route.
    // buildRoutePathLLs trims to a NOW anchor itself when includeNow is set.
    const pts = buildRoutePathLLs(p, { destination: dst, includeNow: airborne });
    if (pts.length >= 2) return buildPathLLs(pts);
  }
  const origin = opts.origin || (airborne ? [p.lat, p.lon] : pilotOrigin(p));
  if (!origin) return null;
  return buildPathLLs(plannedAnchors(p, origin, dst));
}

/** First crossing of the FCA along the filed route (remaining route when airborne). */
function findRouteCrossing(p, fca) {
  const airborne = p.phase === "air" && (p.gs || 0) >= AIR_MIN_GS;
  const path = routePathForCrossing(p, { includeNow: airborne });
  if (!path || path.length < 2) return null;
  const best = pathCrossing(path, fca);
  if (!best || best.dist > fcaLookaheadNm(fca)) return null;
  return { ...best, path };
}

function validRouteCrossing(p, fca, cross) {
  if (!cross) return false;
  if (p.phase === "air" && (p.gs || 0) >= AIR_MIN_GS) {
    // Route still crosses ahead — keep in sequence regardless of current heading.
    // Gating on heading dropped aircraft on hold outbound legs / vectors away
    // from the line, then re-added them when they turned back inbound.
    return !hasPassedFca(p, fca);
  }
  return true;
}

function validAirCrossing(p, fca, cross) {
  return validRouteCrossing(p, fca, cross);
}

/* ============================================================
   ETA ENGINE — climb profile + winds
   ============================================================ */
/** Filed TAS with a sane fallback estimated from cruise altitude. */
export function tasOrDefault(p) {
  const tas = parseInt(p.tas, 10) || 0;
  if (tas >= 60) return tas;
  const cruise = p.fpAlt || p.alt || 0;
  if (cruise >= 28000) return 440;
  if (cruise >= 15000) return 300;
  return 170;
}

/**
 * Seconds to cover distNm starting at fromAltFt, climbing to cruiseAltFt:
 * 250 kt below 10k (2000 fpm), 290 kt to cruise (1500 fpm), then filed TAS
 * corrected for the mean route headwind at cruise altitude.
 * Fails safe to still air when winds are unavailable.
 */
export function profileTransitSec(distNm, fromAltFt, cruiseAltFt, tasKt, path) {
  let remaining = Math.max(0, distNm);
  let alt = Math.max(0, fromAltFt || 0);
  const cruise = Math.max(alt, cruiseAltFt || 0);
  let hw = null;
  try { hw = path ? routeHeadwind(path, cruise) : null; } catch (_) { hw = null; }
  const cruiseGs = Math.max(120, effectiveGs(Math.max(120, tasKt || 0), hw));
  let t = 0;

  // Segment A — below 10,000 ft
  const topA = Math.min(10000, cruise);
  if (alt < topA) {
    const climbSec = ((topA - alt) / CLIMB_FPM_LOW) * 60;
    const gsA = SPD_BELOW_10K;
    const dA = gsA * climbSec / 3600;
    if (dA >= remaining) return t + (remaining / gsA) * 3600;
    t += climbSec; remaining -= dA; alt = topA;
  }

  // Segment B — 10,000 ft to cruise
  if (alt < cruise) {
    const climbSec = ((cruise - alt) / CLIMB_FPM_HIGH) * 60;
    const gsB = Math.max(150, effectiveGs(SPD_CLIMB, hw == null ? null : hw * 0.7));
    const dB = gsB * climbSec / 3600;
    if (dB >= remaining) return t + (remaining / gsB) * 3600;
    t += climbSec; remaining -= dB;
  }

  // Segment C — cruise
  return t + (remaining / cruiseGs) * 3600;
}

/** Predicted groundspeed at the FCA crossing (used for MIT->time conversion). */
function predictedCrossSpeed(p, path) {
  const cruise = p.fpAlt || p.alt || 0;
  let hw = null;
  try { hw = path ? routeHeadwind(path, cruise) : null; } catch (_) { hw = null; }
  return Math.max(120, effectiveGs(tasOrDefault(p), hw));
}

/** Legacy simple time = distance / speed. */
export function crossingEtaSec(distNm, gs) {
  const spd = gs > 0 ? gs : DEFAULT_GROUND_GS;
  return (distNm / spd) * 3600;
}
export function groundTransitSec(dist, gs) {
  return crossingEtaSec(dist, gs || DEFAULT_GROUND_GS);
}
/** No-op kept for old callers; winds are now imported directly. */
export function setWindAltProvider(_fn) {}

/** Is this airborne aircraft still in its departure climb? */
function isClimbingDeparture(p) {
  const cruise = p.fpAlt || 0;
  const arrApt = getAirport(p.arr);
  if (arrApt && p.lat != null && haversineNm(p.lat, p.lon, arrApt[0], arrApt[1]) < 120) return false; // descending near dest
  const depApt = getAirport(p.dep);
  if (depApt && p.lat != null) {
    const dDep = haversineNm(p.lat, p.lon, depApt[0], depApt[1]);
    if (dDep < 150 && (cruise === 0 || (p.alt || 0) < cruise - 2000)) return true;
  }
  if ((p.alt || 0) < 10000 && cruise > 12000) return true;
  return false;
}

/**
 * Estimate where/when a GROUND aircraft crosses the FCA along its filed route.
 * transitSec/etaSec = pure flight transit from wheels-up (no ready buffer, no deptime).
 */
export function groundCrossing(p, fca, _nowMs) {
  const cross = findRouteCrossing(p, fca);
  if (!cross || !validRouteCrossing(p, fca, cross)) return null;
  const transitSec = profileTransitSec(cross.dist, 0, p.fpAlt || 0, tasOrDefault(p), cross.path);
  const gs = transitSec > 0 ? (cross.dist / transitSec) * 3600 : DEFAULT_GROUND_GS; // avg speed, keeps eta = dist/gs identity
  return {
    dist: cross.dist,
    cross: { lat: cross.lat, lon: cross.lon },
    course: cross.course,
    gs,
    etaSec: transitSec,
    transitSec,
    crossSpd: predictedCrossSpeed(p, cross.path),
    origin: pilotOrigin(p),
  };
}

/** Tower: same route geometry — release-now, no filed departure time. */
export function towerGroundCrossing(p, fca, _nowMs) {
  return groundCrossing(p, fca, _nowMs);
}

function buildAirCandidate(p, fca) {
  const cross = findRouteCrossing(p, fca);
  if (!cross || !validAirCrossing(p, fca, cross)) return null;
  const dist = cross.dist; // along remaining route — not straight-line
  const cruise = p.fpAlt || p.alt || 0;
  let eta, crossSpd;
  if (isClimbingDeparture(p)) {
    eta = profileTransitSec(dist, p.alt || 0, cruise, tasOrDefault(p), cross.path);
    crossSpd = predictedCrossSpeed(p, cross.path);
  } else {
    const gs = Math.max(100, p.gs || 0);
    eta = (dist / gs) * 3600;
    crossSpd = gs;
  }
  return {
    p, phase: "air", dist,
    lineDist: lineDistToFca(p.lat, p.lon, fca),
    eta, cross: { lat: cross.lat, lon: cross.lon }, spd: p.gs || 0,
    crossSpd, transitSec: eta,
  };
}

/**
 * Taxi-time estimator, injected by the page (see shared/taxi-estimate.js).
 * Unset — or throwing, or returning nonsense — leaves the flat READY_BUFFER_SEC
 * that this engine used before estimation existed.
 */
let taxiEstimator = null;

/** @param {null|(p: object, nowMs: number) => number} fn — seconds until wheels-up */
export function setTaxiEstimator(fn) {
  taxiEstimator = typeof fn === "function" ? fn : null;
}

/** Estimated seconds from now to wheels-up for a ground aircraft. */
export function readyBufferSec(p, nowMs) {
  if (!taxiEstimator) return READY_BUFFER_SEC;
  try {
    const sec = taxiEstimator(p, nowMs);
    return isFinite(sec) && sec > 0 ? sec : READY_BUFFER_SEC;
  } catch (e) {
    return READY_BUFFER_SEC;
  }
}

/**
 * Ground earliest wheels-up (sec from now). Ready = now + taxi estimate; else
 * honor a future filed deptime.
 *
 * The estimate applies only on the ready path — the one RDY takes. Unissued
 * flights keep planning against the flat buffer so the board's advisory delays
 * do not move around underneath a controller who has not issued anything.
 */
function earliestOffSec(p, nowMs, ready) {
  if (ready) return readyBufferSec(p, nowMs);
  const dep = ptimeToMs(p.deptime);
  if (dep != null && dep > nowMs + READY_BUFFER_SEC * 1000) return (dep - nowMs) / 1000;
  return READY_BUFFER_SEC;
}

function buildGroundCandidate(p, fca, nowMs, ready) {
  const g = groundCrossing(p, fca, nowMs);
  if (!g) return null;
  const off = earliestOffSec(p, nowMs, ready);
  return {
    p, phase: "gnd", dist: g.dist,
    lineDist: lineDistToFca(p.lat, p.lon, fca),
    eta: off + g.transitSec,          // earliest possible crossing, sec from now
    offSec: off,
    cross: g.cross, spd: g.gs,
    crossSpd: g.crossSpd, transitSec: g.transitSec,
    ready: !!ready,
  };
}

/** A connected pilot sitting on the ground is not really departing half a day from now. */
export const MAX_GROUND_OFF_SEC = 6 * 3600;

/**
 * Unconstrained profile ETA (sec from now). Same climb/GS model as live strips,
 * without rate/MIT slotting or a frozen RDY CTA.
 *
 * Ground: a filed deptime is only trusted inside MAX_GROUND_OFF_SEC. ptimeToMs
 * snaps a bare HHMM to the nearest ±12h, so a stale filed time otherwise anchors
 * the freeze most of a day out and the recorded error is meaningless.
 */
export function plannedProfileEta(p, fca, nowMs) {
  nowMs = nowMs != null ? nowMs : Date.now();
  const isAir = p.phase === "air" && (p.gs || 0) >= AIR_MIN_GS;
  if (isAir) {
    const c = buildAirCandidate(p, fca);
    if (!c || c.eta == null) return null;
    return { etaSec: c.eta, dist: c.dist, plannedFrom: "air", cross: c.cross };
  }
  let c = buildGroundCandidate(p, fca, nowMs, false);
  if (!c || c.eta == null) return null;
  if ((c.offSec || 0) > MAX_GROUND_OFF_SEC) {
    c = buildGroundCandidate(p, fca, nowMs, true);   // ready=true -> taxi estimate
    if (!c || c.eta == null) return null;
  }
  return { etaSec: c.eta, dist: c.dist, plannedFrom: "gnd", cross: c.cross };
}

/* ============================================================
   SEPARATION + SLOTTING
   ============================================================ */
/** Required time behind the previous crosser for candidate c, at the line. */
export function sepSeconds(fca, c) {
  if (fca.mode === "mit") {
    const mit = fca.mit || 0;
    const spd = (c && (c.crossSpd || c.spd)) || (c && c.p && c.p.gs) || DEFAULT_GROUND_GS;
    return mit > 0 ? (mit / Math.max(120, spd)) * 3600 : 0;
  }
  return (fca.mode === "rate" && fca.rate > 0) ? 3600 / fca.rate : 0;
}

/** Earliest t >= c.eta clear of every committed crossing by sep. */
function slotAgainstCommitted(c, committed, sep) {
  let t = c.eta;
  const EPS = 1e-6;
  const list = committed.slice().sort((a, b) => a - b);
  for (let guard = 0; guard < 1000; guard++) {
    let moved = false;
    for (const ct of list) {
      if (Math.abs(t - ct) < sep - EPS) { t = ct + sep; moved = true; }
    }
    if (!moved) break;
  }
  return t;
}

function isManualSeq(fca) {
  return fca.manualSeq === true && Array.isArray(fca.order) && fca.order.length > 0;
}

/* ============================================================
   RELEASES — "ready now" frozen EDCTs
   ============================================================ */
function releasesOf(fca) {
  if (!fca.releases || typeof fca.releases !== "object") fca.releases = {};
  return fca.releases;
}
export function getRelease(fca, callsign) {
  const r = fca && fca.releases;
  return (r && r[callsign]) || null;
}
export function isReady(fca, callsign) {
  return !!getRelease(fca, callsign);
}

/** Committed crossing times (sec from now): all airborne + all OTHER frozen releases. */
function committedTimes(fca, pilots, nowMs, exceptCallsign) {
  const times = collectAirFcaCandidates(fca, pilots).map(c => c.eta);
  const rel = fca.releases || {};
  for (const [cs, r] of Object.entries(rel)) {
    if (cs === exceptCallsign) continue;
    if (r && r.ctaMs != null) times.push((r.ctaMs - nowMs) / 1000);
  }
  return times;
}

/** Earliest FCA crossing (sec from now) honoring an optional wheels-up floor. */
function readyCrossingFloorSec(c, nowMs, readyMs) {
  const transit = c.transitSec || 0;
  if (readyMs != null && isFinite(readyMs)) {
    return Math.max((readyMs - nowMs) / 1000, 0) + transit;
  }
  return readyBufferSec(c && c.p, nowMs) + transit;
}

/**
 * Mark a ground aircraft ready: compute earliest slot vs airborne + other frozen
 * releases (advisory traffic holds nothing) and freeze it into fca.releases.
 * opts.readyMs — earliest wheels-up / CFR time (Option A floor).
 *
 * The newly issued aircraft absorbs any spacing delay. Other frozen releases are
 * never rewritten here (snapshot-restored even if a nested sequence refresh tries).
 * Returns the release record or null if no crossing.
 */
export function markReady(fca, callsign, pilots, nowMs, opts) {
  nowMs = nowMs != null ? nowMs : Date.now();
  const readyMs = opts && opts.readyMs != null ? opts.readyMs : null;
  const p = (pilots || []).find(x => x.callsign === callsign);
  if (!p) return null;
  const c = buildGroundCandidate(p, fca, nowMs, true);
  if (!c) return null;
  const sep = sepSeconds(fca, c);
  const floor = readyCrossingFloorSec(c, nowMs, readyMs);
  const cFloor = { ...c, eta: floor };

  // Snapshot sibling freezes — this issue must not move them.
  const others = {};
  for (const [cs, r] of Object.entries(releasesOf(fca))) {
    if (cs !== callsign && r && r.ctaMs != null) others[cs] = { ...r };
  }

  // Always clear of airborne + other frozen CTAs; THIS aircraft takes the delay.
  let slot = slotAgainstCommitted(
    cFloor,
    committedTimes(fca, pilots, nowMs, callsign),
    sep
  );

  if (isManualSeq(fca)) {
    // Also respect the controller's strip order position (without moving freezes).
    const seq = computeSequence(fca, pilots, [], { includeEdct: true, nowMs });
    const item = seq.items.find(x => x.p && x.p.callsign === callsign && x.phase === "gnd");
    if (item) slot = Math.max(slot, item.sched);
  }

  // A re-issue after a cancel must outrank the cancel's tombstone, whatever the clocks say.
  const clearedMs = (fca.releaseClears && fca.releaseClears[callsign]) || 0;
  const rel = {
    ctaMs: Math.round(nowMs + slot * 1000),
    edctMs: Math.round(nowMs + (slot - c.transitSec) * 1000),
    transitSec: Math.round(c.transitSec),
    assignedMs: Math.max(nowMs, clearedMs + 1),
  };
  if (readyMs != null && isFinite(readyMs)) {
    rel.readyMs = readyMs;
    if (rel.edctMs < readyMs) {
      const bump = readyMs - rel.edctMs;
      rel.edctMs = readyMs;
      rel.ctaMs += bump;
    }
  }
  releasesOf(fca)[callsign] = rel;

  // Belt-and-suspenders: restore any sibling freeze that a nested refresh mutated.
  for (const [cs, snap] of Object.entries(others)) {
    const cur = fca.releases[cs];
    if (!cur || cur.edctMs !== snap.edctMs || cur.ctaMs !== snap.ctaMs) {
      fca.releases[cs] = snap;
    }
  }
  return rel;
}

/**
 * Slot swap preview: what two issued CFR releases in the same FCA would become
 * if they traded crossing slots (CTA). Each new release time follows from that
 * aircraft's own transit (release = new CTA - transit), so the set of slots at
 * the line, and with it the FCA spacing, stays the same. Not possible when
 * either new release would be in the past or before that aircraft's ready
 * time (ART floor). Changes nothing.
 * Returns {ok, error?, a: {cs, old, edctMs, ctaMs}, b: {...}} or null.
 */
export function previewSwap(fca, csA, csB, nowMs) {
  nowMs = nowMs != null ? nowMs : Date.now();
  const rels = fca && fca.releases;
  const a = rels && rels[csA], b = rels && rels[csB];
  if (!a || !b || csA === csB || a.ctaMs == null || b.ctaMs == null) return null;
  // Transit from the record's own CTA - release (exact; transitSec is rounded), so swapping back restores the times.
  const transitMs = r => (r.edctMs != null && isFinite(r.edctMs) ? r.ctaMs - r.edctMs : (r.transitSec || 0) * 1000);
  const side = (cs, r, cta) => ({ cs, old: r.edctMs, ctaMs: cta, edctMs: Math.round(cta - transitMs(r)), readyMs: r.readyMs });
  const out = { ok: true, a: side(csA, a, b.ctaMs), b: side(csB, b, a.ctaMs) };
  for (const x of [out.a, out.b]) {
    if (x.readyMs != null && isFinite(x.readyMs) && x.edctMs < x.readyMs - 1000) {
      return { ...out, ok: false, error: `${x.cs} can't take that slot: its release would be ${fmtZulu(x.edctMs)}, before its ready time ${fmtZulu(x.readyMs)}.` };
    }
    if (x.edctMs < nowMs - 1000) {
      return { ...out, ok: false, error: `${x.cs} can't take that slot: its release would be ${fmtZulu(x.edctMs)}, already past.` };
    }
  }
  return out;
}

/**
 * Slot swap: apply previewSwap. Returns {ok: true, a, b} with the new release
 * records, or {ok: false, error} (nothing changed).
 */
export function swapReleases(fca, csA, csB, nowMs) {
  nowMs = nowMs != null ? nowMs : Date.now();
  const pv = previewSwap(fca, csA, csB, nowMs);
  if (!pv) return { ok: false, error: "Both aircraft need an issued CFR in the same FCA." };
  if (!pv.ok) return { ok: false, error: pv.error };
  const rels = fca.releases;
  const a = rels[csA], b = rels[csB];
  const na = { ...a, ctaMs: pv.a.ctaMs, edctMs: pv.a.edctMs };
  const nb = { ...b, ctaMs: pv.b.ctaMs, edctMs: pv.b.edctMs };
  // Later than both old records and any cancel, so every client's merge keeps the swap.
  const clears = (fca.releaseClears && typeof fca.releaseClears === "object") ? fca.releaseClears : {};
  const stamp = (r, cs) => Math.max(nowMs, (r.assignedMs || 0) + 1, (clears[cs] || 0) + 1);
  na.assignedMs = stamp(a, csA);
  nb.assignedMs = stamp(b, csB);
  na.swappedWith = csB; nb.swappedWith = csA;
  na.swappedMs = nb.swappedMs = nowMs;
  rels[csA] = na;
  rels[csB] = nb;
  return { ok: true, a: na, b: nb };
}

/** How long a cancelled release's tombstone is kept (longer than any client keeps a stale copy in use). */
export const RELEASE_CLEAR_KEEP_MS = 24 * 3600000;

/**
 * Remove a release and leave a tombstone (fca.releaseClears[callsign] = cleared time).
 * Without it, another client that still holds the release merges it back in
 * (mergeReleaseMaps unions) and its next push brings the release time back.
 */
function dropRelease(fca, callsign, nowMs) {
  const rel = fca.releases[callsign];
  delete fca.releases[callsign];
  if (!fca.releaseClears || typeof fca.releaseClears !== "object" || Array.isArray(fca.releaseClears)) fca.releaseClears = {};
  const now = nowMs != null ? nowMs : Date.now();
  // Later than the release it cancels, even if this clock runs behind the issuer's.
  fca.releaseClears[callsign] = Math.max(now, ((rel && rel.assignedMs) || 0) + 1, fca.releaseClears[callsign] || 0);
}

export function clearReady(fca, callsign, nowMs) {
  if (fca && fca.releases && fca.releases[callsign]) {
    dropRelease(fca, callsign, nowMs);
    return true;
  }
  return false;
}

/** Union of two tombstone maps, latest clear per callsign, old ones pruned. */
export function mergeReleaseClears(a, b, nowMs) {
  const now = nowMs != null ? nowMs : Date.now();
  const out = {};
  for (const m of [a, b]) {
    if (!m || typeof m !== "object" || Array.isArray(m)) continue;
    for (const [cs, t] of Object.entries(m)) {
      if (typeof t !== "number" || !isFinite(t) || now - t > RELEASE_CLEAR_KEEP_MS) continue;
      if (!(out[cs] >= t)) out[cs] = t;
    }
  }
  return out;
}

/** Drop releases that were cancelled after they were issued. */
function applyReleaseClears(f) {
  const clears = f.releaseClears;
  if (!clears || typeof clears !== "object" || Array.isArray(clears)) { delete f.releaseClears; return f; }
  for (const cs of Object.keys(f.releases)) {
    const rel = f.releases[cs];
    if (clears[cs] != null && ((rel && rel.assignedMs) || 0) <= clears[cs]) delete f.releases[cs];
  }
  return f;
}

/**
 * Merge release maps so a stale cloud upsert cannot wipe a sibling freeze.
 * Per callsign, keep the record with the later assignedMs; keep either side's
 * exclusive entries so concurrent RDY issues union instead of last-write-wins.
 */
export function mergeReleaseMaps(a, b) {
  const out = {};
  const keys = new Set([
    ...Object.keys(a && typeof a === "object" ? a : {}),
    ...Object.keys(b && typeof b === "object" ? b : {}),
  ]);
  for (const cs of keys) {
    const ra = a && a[cs], rb = b && b[cs];
    if (ra && rb) {
      out[cs] = ((ra.assignedMs || 0) >= (rb.assignedMs || 0)) ? { ...ra } : { ...rb };
    } else if (ra) {
      out[cs] = { ...ra };
    } else if (rb) {
      out[cs] = { ...rb };
    }
  }
  return out;
}

/** Apply remote FCA fields onto a local copy while unioning releases. */
export function mergeRemoteFca(local, remote) {
  if (!remote) return local ? normalizeReleaseShape(local) : null;
  if (!local || local.id !== remote.id) return normalizeReleaseShape(remote);
  const merged = { ...remote };
  merged.releases = mergeReleaseMaps(local.releases, remote.releases);
  merged.releaseClears = mergeReleaseClears(local.releaseClears, remote.releaseClears);
  return normalizeReleaseShape(merged);
}

function normalizeReleaseShape(f) {
  if (!f) return f;
  if (!f.releases || typeof f.releases !== "object" || Array.isArray(f.releases)) f.releases = {};
  return applyReleaseClears(f);
}

/**
 * Inspect a frozen release for a still-on-ground candidate.
 * Issued EDCT/CTA never move — cancel or re-issue RDY to change them.
 * Airborne encroachment or a missed compliance window only flags conflict.
 * Returns true if the release record changed (always false under freeze-on-issue).
 */
function refreshRelease(fca, c, airTimes, nowMs) {
  const rel = getRelease(fca, c.p.callsign);
  if (!rel || rel.ctaMs == null) return false;
  const sep = sepSeconds(fca, c);
  const t = (rel.ctaMs - nowMs) / 1000;
  if (nowMs > (rel.edctMs || 0) + COMPLIANCE_LATE_MS) {
    c.conflict = true;
    return false;
  }
  for (const at of airTimes || []) {
    if (Math.abs(t - at) < sep - FREEZE_TOL_SEC) {
      c.conflict = true;
      break;
    }
  }
  return false;
}

/* ============================================================
   CANDIDATE COLLECTION
   ============================================================ */
export function isConnectedPilot(p) {
  return p && !p.prefile;
}

/** A ground aircraft is a departure candidate only if it is physically AT its
 *  filed departure airport. A landed arrival still carries the same flight
 *  plan and phase "gnd" — without this gate it gets re-metered as if it were
 *  about to fly the whole route again from the origin. */
export function isAtDepartureAirport(p) {
  if (p.lat == null || p.lon == null) return true;            // no position — can't judge
  const depApt = getAirport(p.dep);
  if (depApt) return haversineNm(p.lat, p.lon, depApt[0], depApt[1]) <= 10;
  const arrApt = getAirport(p.arr);
  if (arrApt) return haversineNm(p.lat, p.lon, arrApt[0], arrApt[1]) > 10;  // at minimum, not parked at the destination
  return true;
}

/**
 * Diagnostic: why is this aircraft in (or not in) this FCA's sequence?
 * Walks the same gates as candidate collection, in order, and reports the
 * first one that rejects. Returns { included, reason, detail, distNm? }.
 */
export function explainFcaExclusion(fca, p) {
  const R = (included, reason, detail, extra) => ({ included, reason, detail: detail || "", ...(extra || {}) });
  if (!fca || !fca.points || fca.points.length < 2) return R(false, "no-line", "FCA has no drawn line.");
  if (!fca.enabled) return R(false, "disabled", "FCA is disabled.");
  if ((fca.excluded || []).includes(p.callsign)) return R(false, "excluded", "Manually removed from this FCA.");
  if (!fcaMatchesDest(fca, p.arr)) {
    return R(false, "dest-filter", `Destination ${p.arr || "????"} not in filter [${(fca.dests || []).join(" ")}].`);
  }
  if (!fcaMatchesOrigin(fca, p.dep)) {
    return R(false, "origin-filter", `Departure ${p.dep || "????"} not in filter [${(fca.origins || []).join(" ")}].`);
  }
  if (!fcaMatchesFix(fca, p)) {
    return R(false, "fix-filter", `Route (filed or expanded) does not contain [${(fca.fixes || []).join(" ")}].`);
  }
  if (!fcaMatchesScope(fca, p)) {
    return R(false, "scope", `Aircraft is outside the FCA scope [${(fca.scope || []).join(" ")}].`);
  }
  const isAir = p.phase === "air" && (p.gs || 0) >= AIR_MIN_GS;
  const altNow = p.alt || 0, altFp = p.fpAlt || 0;
  const altOk = isAir ? (fcaMatchesAlt(fca, altNow) || fcaMatchesAlt(fca, altFp)) : fcaMatchesAlt(fca, altFp);
  if (!altOk) {
    const band = `${fca.minFL != null ? "FL" + fca.minFL : "SFC"}–${fca.maxFL != null ? "FL" + fca.maxFL : "UNL"}`;
    return R(false, "alt-filter", `Current FL${Math.round(altNow / 100)} / filed FL${Math.round(altFp / 100)} outside ${band}.`);
  }
  if (p.phase === "gnd" && !isConnectedPilot(p)) return R(false, "prefile", "Prefiles are not metered.");
  if (p.phase === "gnd" && !isAtDepartureAirport(p)) {
    const depApt = getAirport(p.dep);
    const away = depApt && p.lat != null ? Math.round(haversineNm(p.lat, p.lon, depApt[0], depApt[1])) : null;
    return R(false, "arrived", `On the ground ${away != null ? away + "nm" : "far"} from filed departure ${p.dep || "????"} — flight has already operated.`);
  }
  if (!getAirport(p.arr)) return R(false, "no-dest-apt", `Destination ${p.arr || "????"} not in the airport DB — route can't be built.`);
  if (p.phase === "gnd" && !pilotOrigin(p)) return R(false, "no-origin", `Departure ${p.dep || "????"} not in the airport DB.`);
  const path = routePathForCrossing(p, { includeNow: isAir });
  if (!path || path.length < 2) return R(false, "no-path", "Route could not be resolved into a path.");
  const cross = pathCrossing(path, fca);
  if (!cross) return R(false, "no-crossing", "Resolved route never crosses the FCA line.");
  const cap = fcaLookaheadNm(fca);
  if (cross.dist > cap) {
    return R(false, "beyond-lookahead", `Crossing is ${Math.round(cross.dist)}nm along route — beyond the ${Math.round(cap)}nm lookahead.`, { distNm: cross.dist });
  }
  // Do not exclude for heading-vs-crossing ("crossing-behind") — holds/vectors
  // turn away from the line without leaving the program.
  if (isAir && hasPassedFca(p, fca)) return R(false, "passed", "Already through the directional FCA, moving away.");
  return R(true, "included", `Crosses in ${Math.round(cross.dist)}nm.`, { distNm: cross.dist });
}

function collectAirFcaCandidates(fca, pilots) {
  const ex = new Set(fca.excluded || []);
  const cand = [];
  for (const p of pilots || []) {
    if (p.phase !== "air" || (p.gs || 0) < AIR_MIN_GS) continue;
    if (ex.has(p.callsign)) continue;
    if (!fcaMatchesDest(fca, p.arr)) continue;
    if (!fcaMatchesOrigin(fca, p.dep)) continue;
    if (!fcaMatchesFix(fca, p)) continue;
    if (!fcaMatchesScope(fca, p)) continue;
    if (!fcaMatchesAlt(fca, p.alt || 0) && !fcaMatchesAlt(fca, p.fpAlt || 0)) continue;
    const ac = buildAirCandidate(p, fca);
    if (ac) cand.push(ac);
  }
  return cand;
}

function collectGroundFcaCandidates(fca, pilots, nowMs, counters) {
  const ex = new Set(fca.excluded || []);
  const seen = new Set();
  const cand = [];
  for (const p of pilots || []) {
    if (p.phase !== "gnd" || !isConnectedPilot(p)) continue;      // no prefiles — VATSIM prefile presence is unreliable
    if (!isAtDepartureAirport(p)) continue;                        // landed arrivals are not departures
    if (seen.has(p.callsign)) continue;
    seen.add(p.callsign);
    if (ex.has(p.callsign)) { if (counters) counters.excluded++; continue; }
    if (!fcaMatchesDest(fca, p.arr)) continue;
    if (!fcaMatchesOrigin(fca, p.dep)) continue;
    if (!fcaMatchesFix(fca, p)) continue;
    if (!fcaMatchesScope(fca, p)) continue;
    if (!fcaMatchesAlt(fca, p.fpAlt || 0)) continue;
    const c = buildGroundCandidate(p, fca, nowMs, isReady(fca, p.callsign));
    if (c) cand.push(c);
  }
  return cand;
}

/* ============================================================
   SCHEDULING
   ============================================================ */
/**
 * Air = fixed constraints ordered by ETA (conflicts flagged, not "fixed").
 * Ready ground = frozen releases (immutable after issue).
 * Advisory ground = slotted around everything committed, holds nothing.
 */
function scheduleAuto(air, gnd, fca, nowMs, out, carryoverTimes) {
  // --- airborne: fixed, ordered by ETA ---
  air.sort((a, b) => a.eta - b.eta);
  for (let i = 0; i < air.length; i++) {
    const c = air[i];
    c.sched = c.eta;
    c.frozen = true;
    if (i > 0) {
      const gap = c.eta - air[i - 1].eta;
      const need = sepSeconds(fca, c);
      if (need > 0 && gap < need - 1) {
        c.conflict = true;
        c.conflictShortSec = need - gap;
        out.conflicts++;
      }
    }
  }
  const airTimes = air.map(c => c.sched).concat(carryoverTimes || []);

  // --- ready ground: frozen releases ---
  const ready = gnd.filter(c => c.ready && getRelease(fca, c.p.callsign));
  const advisory = gnd.filter(c => !ready.includes(c));
  ready.sort((a, b) => (getRelease(fca, a.p.callsign).ctaMs) - (getRelease(fca, b.p.callsign).ctaMs));
  for (const c of ready) {
    if (refreshRelease(fca, c, airTimes, nowMs)) out.releasesChanged = true;
    const rel = getRelease(fca, c.p.callsign);
    c.sched = (rel.ctaMs - nowMs) / 1000;
    c.edctMs = rel.edctMs;
    c.frozen = true;
  }

  // --- advisory ground: float around air + frozen releases ---
  const committed = airTimes.concat(ready.map(c => c.sched));
  advisory.sort((a, b) => a.eta - b.eta);
  for (const c of advisory) {
    c.sched = slotAgainstCommitted(c, committed, sepSeconds(fca, c));
    c.frozen = false;
    committed.push(c.sched);
  }

  return [...air, ...ready, ...advisory].sort((a, b) => a.sched - b.sched);
}

/** Manual override: controller-set order, times chained by separation.
 *  Frozen releases are pinned at their issued CTA/EDCT and never rewritten. */
export function scheduleCandidates(cand, fca, manualOrder, candById, nowMs, out) {
  nowMs = nowMs != null ? nowMs : Date.now();
  const sepFor = c => sepSeconds(fca, c);
  if (manualOrder && manualOrder.length) {
    const ordered = [];
    let prev = -1e9;      // full chain (advisory included) — floors ADVISORY aircraft
    let prevHard = -1e9;  // air + frozen releases only — floors FROZEN conflict checks
    for (const cs of manualOrder) {
      const c = candById.get(cs);
      if (!c) continue;
      const sepC = sepFor(c);
      const rel = (c.phase === "gnd" && fca) ? getRelease(fca, cs) : null;
      if (rel && rel.ctaMs != null) {
        // Issued EDCT is a hard freeze — display the committed times only.
        const t = (rel.ctaMs - nowMs) / 1000;
        if (prevHard + sepC - t > FREEZE_TOL_SEC || prev + sepC - t > FREEZE_TOL_SEC
            || (nowMs > (rel.edctMs || 0) + COMPLIANCE_LATE_MS)) {
          c.conflict = true;
          if (out) out.conflicts++;
        }
        c.sched = t;
        c.frozen = true;
        c.ready = true;
        c.edctMs = rel.edctMs;
        prevHard = Math.max(prevHard, t);
      } else {
        c.sched = Math.max(c.eta, prev + sepC);
        c.frozen = false;
        if (c.phase === "air") prevHard = Math.max(prevHard, c.sched);
      }
      prev = Math.max(prev, c.sched);
      ordered.push(c);
    }
    return ordered;
  }
  // fallback (unused by auto path — kept for API compatibility)
  const sorted = cand.slice().sort((a, b) => a.eta - b.eta);
  let prev = -1e9;
  for (const c of sorted) { c.sched = Math.max(c.eta, prev + sepFor(c)); prev = c.sched; }
  return sorted;
}

function finalizeItems(ordered, out, nowMs) {
  ordered.forEach(c => {
    c.delay = c.sched - c.eta;
    c.ctaMs = nowMs + c.sched * 1000;
    if (c.phase === "gnd") {
      if (c.edctMs == null) c.edctMs = c.ctaMs - (c.transitSec || 0) * 1000;
      out.nGnd++;
    } else {
      out.nAir++;
    }
  });
  out.items = ordered;
}

export function buildManualOrder(manualOrder, candById, _fca) {
  let order = (manualOrder || []).filter(cs => candById.has(cs));
  const inOrder = new Set(order);
  const sortNew = (a, b) => {
    const ca = candById.get(a), cb = candById.get(b);
    if (ca.phase !== cb.phase) return ca.phase === "air" ? -1 : 1;
    return ca.eta - cb.eta || ca.dist - cb.dist;
  };
  const newcomers = [...candById.keys()].filter(cs => !inOrder.has(cs)).sort(sortNew);
  for (const cs of newcomers) {
    const c = candById.get(cs);
    let idx = order.findIndex(o => sortNew(o, cs) > 0);
    if (idx < 0) idx = order.length;
    order.splice(idx, 0, cs);
  }
  return order;
}

export function resolveManualOrder(fca, candById, _pilots, _prefiles, _nowMs) {
  if (isManualSeq(fca)) {
    return buildManualOrder(fca.order, candById, fca);
  }
  return buildManualOrder([], candById, fca);
}

export function reorderFcaGlobalOrder(fca, pilots, prefiles, fromCs, toCs, opts = {}) {
  const seq = computeSequence(fca, pilots, prefiles, {
    includeEdct: true,
    nowMs: opts.nowMs != null ? opts.nowMs : Date.now(),
  });
  const order = Array.isArray(fca.order) && fca.order.length
    ? fca.order.slice()
    : seq.items.map(c => c.p.callsign);
  const from = order.indexOf(fromCs);
  const to = order.indexOf(toCs);
  if (from < 0 || to < 0 || from === to) return order;
  const [m] = order.splice(from, 1);
  order.splice(to, 0, m);
  return order;
}

/* ============================================================
   MAIN SEQUENCE
   ============================================================ */
export function computeSequence(fca, pilots, prefiles, opts = {}) {
  const includeEdct = opts.includeEdct !== false;
  const nowMs = opts.nowMs != null ? opts.nowMs : Date.now();
  const out = {
    items: [], demand: 0, mode: fca.mode || "rate", rate: fca.rate || 0, mit: fca.mit || 0,
    minit: 0, excluded: 0, nAir: 0, nGnd: 0, nowMs, conflicts: 0, releasesChanged: false,
  };
  if (!fca.points || fca.points.length < 2) return out;

  const ex = new Set(fca.excluded || []);
  for (const p of pilots || []) {
    if (ex.has(p.callsign) && p.phase === "air" && (p.gs || 0) >= AIR_MIN_GS) out.excluded++;
  }

  const air = collectAirFcaCandidates(fca, pilots);
  const airCs = new Set(air.map(c => c.p.callsign));

  // Releases of departed aircraft: consume only once the aircraft is genuinely
  // tracked as an airborne candidate (its own ETA takes over the slot). If it
  // departed but is NOT tracked (feed lag, filter edge, disconnect), the frozen
  // CTA stays committed until well past crossing so queued delays never collapse.
  const carryoverTimes = [];
  if (fca.releases) {
    const byCs = new Map((pilots || []).map(p => [p.callsign, p]));
    for (const cs of Object.keys(fca.releases)) {
      const rel = fca.releases[cs];
      const pl = byCs.get(cs);
      const airborneNow = pl && pl.phase === "air";
      if (airborneNow && airCs.has(cs)) { dropRelease(fca, cs, nowMs); out.releasesChanged = true; continue; }
      if (airborneNow || !pl) {
        if (rel && rel.ctaMs != null && nowMs > rel.ctaMs + 10 * 60000) {
          dropRelease(fca, cs, nowMs); out.releasesChanged = true;  // long past crossing
        } else if (rel && rel.ctaMs != null) {
          carryoverTimes.push((rel.ctaMs - nowMs) / 1000);          // slot stays protected
        }
      }
    }
  }

  const counters = { excluded: 0 };
  const gnd = includeEdct ? collectGroundFcaCandidates(fca, pilots, nowMs, counters) : [];
  out.excluded += counters.excluded;

  const cand = [...air, ...gnd];
  const candById = new Map();
  cand.forEach(c => candById.set(c.p.callsign, c));

  let ordered;
  if (isManualSeq(fca)) {
    out.manual = true;
    const order = buildManualOrder(fca.order, candById, fca);
    out.order = order;
    ordered = scheduleCandidates(cand, fca, order, candById, nowMs, out);
  } else {
    ordered = scheduleAuto(air, gnd, fca, nowMs, out, carryoverTimes);
  }
  finalizeItems(ordered, out, nowMs);

  if (out.mode === "rate" && fca.rate > 0) out.minit = 3600 / fca.rate;
  else if (out.mode === "mit" && cand.length) {
    const sp = cand[Math.floor(cand.length / 2)].crossSpd || 450;
    out.minit = ((fca.mit || 0) / sp) * 3600;
  }
  out.demand = cand.filter(c => c.eta <= DEMAND_WINDOW_MIN * 60).length;
  return out;
}

/* ============================================================
   TOWER DEPARTURES
   ============================================================ */
/** Airports whose owning ARTCC differs from (or straddles) the polygon result. */
export const ARTCC_AIRPORT_OVERRIDES = { KMCO: "ZJX", KTPA: "ZMA", KPHL: "ZNY" };

/** Which ARTCC owns this airport? Overrides win; otherwise polygon containment
 *  of the field. null when unknown (no data / no airport position). */
export function airportArtcc(icao) {
  icao = ("" + icao).toUpperCase();
  if (ARTCC_AIRPORT_OVERRIDES[icao]) return ARTCC_AIRPORT_OVERRIDES[icao];
  const ap = getAirport(icao);
  if (!ap) return null;
  return artccForPoint(ap[0], ap[1]);
}

/** Does this aircraft's departure belong to the given ARTCC? Overrides win;
 *  otherwise geographic containment of the aircraft (or its dep field). */
export function depMatchesArtcc(p, artcc) {
  artcc = ("" + artcc).toUpperCase();
  const dep = (p.dep || "").toUpperCase();
  const ov = ARTCC_AIRPORT_OVERRIDES[dep];
  if (ov) return ov === artcc;
  let lat = p.lat, lon = p.lon;
  if (lat == null || lon == null) {
    const ap = getAirport(dep);
    if (ap) { lat = ap[0]; lon = ap[1]; }
  }
  if (lat == null || lon == null) return false;
  return pointInArtcc(artcc, lat, lon) === true;   // strict: no boundary data -> no match
}

/** Ground-departure shape, independent of which field/ARTCC is asked for. */
function isDepartureShape(p) {
  if (!isConnectedPilot(p)) return false;
  if ((p.gs || 0) > 60 && (p.alt || 0) > 300) return false;
  return true;
}

/** Potomac TRACON cluster — ARTCC dashboard PCT filter. */
export const PCT_ARTCC = "ZDC";
export const PCT_AIRPORTS = ["KDCA", "KIAD", "KBWI", "KRIC"];

export function isPctField(code) {
  return (code || "").toUpperCase() === "PCT";
}

/** True when an FCA can meter departures from a PCT field (origins blank = all deps). */
export function fcaTouchesPctDepartures(f) {
  if (!f) return false;
  const hit = code => PCT_AIRPORTS.some(apt => airportCodesMatch(code, apt));
  if (!f.origins?.length) return true;
  return f.origins.some(hit);
}

export function pctDepartureMatch(dep) {
  return PCT_AIRPORTS.some(apt => airportCodesMatch(dep, apt));
}

export function isDepartureCandidate(p, depIcao) {
  if (isPctField(depIcao)) {
    return isDepartureShape(p) && pctDepartureMatch(p.dep);
  }
  return isDepartureShape(p) && airportCodesMatch(p.dep, depIcao);
}

export function computeTowerDepartures(depIcao, fcas, pilots, _prefiles, opts = {}) {
  const nowMs = Date.now();
  const dep = (depIcao || "").toUpperCase();
  // Custom matcher (IDST / My Dashboard multi-scope) — depIcao may be "*" / "".
  if (typeof opts.matchDep === "function") {
    const matches = p => opts.matchDep(p);
    const seen = new Set();
    let total = 0;
    for (const p of pilots || []) {
      if (!isDepartureShape(p) || !matches(p)) continue;
      if (seen.has(p.callsign)) continue;
      seen.add(p.callsign);
      total++;
    }
    const byCallsign = new Map();
    const activeFcas = (fcas || []).filter(f => f.enabled && f.points && f.points.length >= 2);
    for (const fca of activeFcas) {
      const seq = computeSequence(fca, pilots, [], { includeEdct: true, nowMs });
      for (let i = 0; i < seq.items.length; i++) {
        const c = seq.items[i];
        if (c.phase !== "gnd") continue;
        if (!isDepartureShape(c.p) || !matches(c.p)) continue;
        const prev = i > 0 ? seq.items[i - 1] : null;
        const row = {
          callsign: c.p.callsign,
          dep: c.p.dep,
          arr: c.p.arr,
          type: c.p.type || "",
          fpAlt: c.p.fpAlt || 0,
          gs: c.p.gs || 0,
          fcaId: fca.id,
          fcaName: fca.name,
          fcaColor: fca.color,
          gapMin: prev ? (c.sched - prev.sched) / 60 : 0,
          delayMin: c.delay / 60,
          ctaMs: c.ctaMs,
          edctMs: c.edctMs,
          transitSec: c.transitSec,
          dist: c.dist,
          globalSeq: i + 1,
          sched: c.sched,
          eta: c.eta,
          ready: !!c.ready,
          frozen: !!c.frozen,
        };
        const old = byCallsign.get(row.callsign);
        if (!old || row.edctMs > old.edctMs) byCallsign.set(row.callsign, row);
      }
    }
    const departures = [...byCallsign.values()].sort((a, b) => a.edctMs - b.edctMs || a.callsign.localeCompare(b.callsign));
    return { departures, nowMs, total, metered: departures.length, artccMode: false, pctMode: false, customMatch: true };
  }
  if (!dep) return { departures: [], nowMs };
  const pctMode = isPctField(dep);
  // ARTCC-wide mode: a Zxx key that isn't an airport shows departures from
  // EVERY field inside that center's boundary (with airport overrides).
  const artccMode = !pctMode && (opts.artcc === true ||
    (opts.artcc !== false && /^Z[A-Z]{2}$/.test(dep) && !hasAirport(dep)));
  const matches = pctMode
    ? (p => pctDepartureMatch(p.dep))
    : artccMode
      ? (p => depMatchesArtcc(p, dep))
      : (p => airportCodesMatch(p.dep, dep));

  const seen = new Set();
  let total = 0;
  for (const p of pilots || []) {
    if (!isDepartureShape(p) || !matches(p)) continue;
    if (seen.has(p.callsign)) continue;
    seen.add(p.callsign);
    total++;
  }

  const byCallsign = new Map();
  const activeFcas = (fcas || []).filter(f => f.enabled && f.points && f.points.length >= 2);

  for (const fca of activeFcas) {
    const seq = computeSequence(fca, pilots, [], { includeEdct: true, nowMs });
    for (let i = 0; i < seq.items.length; i++) {
      const c = seq.items[i];
      if (c.phase !== "gnd") continue;
      if (!isDepartureShape(c.p) || !matches(c.p)) continue;
      const prev = i > 0 ? seq.items[i - 1] : null;
      const row = {
        callsign: c.p.callsign,
        dep: c.p.dep,
        arr: c.p.arr,
        type: c.p.type || "",
        fpAlt: c.p.fpAlt || 0,
        gs: c.p.gs || 0,
        fcaId: fca.id,
        fcaName: fca.name,
        fcaColor: fca.color,
        gapMin: prev ? (c.sched - prev.sched) / 60 : 0,
        delayMin: c.delay / 60,
        ctaMs: c.ctaMs,
        edctMs: c.edctMs,
        transitSec: c.transitSec,
        dist: c.dist,
        globalSeq: i + 1,
        sched: c.sched,
        eta: c.eta,
        ready: !!c.ready,
        frozen: !!c.frozen,
      };
      const old = byCallsign.get(row.callsign);
      if (!old || row.edctMs > old.edctMs) byCallsign.set(row.callsign, row);
    }
  }

  const departures = [...byCallsign.values()].sort((a, b) => a.edctMs - b.edctMs || a.callsign.localeCompare(b.callsign));
  return { departures, nowMs, total, metered: departures.length, artccMode, pctMode };
}
