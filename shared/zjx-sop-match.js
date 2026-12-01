/**
 * Match live flights against the ZJX SOP descent tables (shared/zjx-sop-data.js).
 * Route/destination matching is the ZDC matcher run over the ZJX rows; this
 * module adds the sector geometry the ZJX tables need, because most of their
 * rows name only a destination: a row applies when the route actually crosses
 * the sector whose table lists it. Pure functions, tested by
 * scripts/test-zjx-sop-match.mjs.
 */
import { ROWS, SECTOR_FALLBACK, GENERAL } from "./zjx-sop-data.js";
import { matchFlight as matchRows, primaryAirports, satellitePrimaries, engineClass, cruiseFeet } from "./zdc-sop-match.js";

export { engineClass, flightRoutePoints } from "./zdc-sop-match.js";

export const zjxPrimaries = () => primaryAirports(ROWS);
export const zjxSatPrimaries = () => satellitePrimaries(ROWS);

/** SOP rows for one flight (see zdc-sop-match.js matchFlight). */
export function matchFlight(flight, ctx = {}) {
  return matchRows(flight, { ...ctx, rows: ctx.rows || ROWS, config: undefined });
}

/* ---------------- sector geometry ---------------- */

/**
 * ZJX sector polygons from the repo's sector GeoJSON (one or more strata) →
 * {byStratum: {LOW|HIGH|UTA: [{sector, rings}]}, bySector: Map(sector → rings)}.
 * Rings are [[lat, lon], …]. bySector merges every stratum, since a route
 * descending through ZJX meets a sector's airspace at whatever altitude.
 */
export function zjxSectorShapes(geojsons) {
  const byStratum = {}, bySector = new Map();
  for (const g of geojsons) {
    for (const f of (g && g.features) || []) {
      const p = f.properties || {};
      if (String(p.artcc || "").toUpperCase() !== "ZJX" || !f.geometry) continue;
      const sector = String(p.sector || "").padStart(2, "0");
      const polys = f.geometry.type === "MultiPolygon" ? f.geometry.coordinates
        : f.geometry.type === "Polygon" ? [f.geometry.coordinates] : [];
      const rings = polys.map(poly => poly[0].map(([lon, lat]) => [lat, lon]));
      const stratum = String(p.stratum || "").toUpperCase();
      (byStratum[stratum] = byStratum[stratum] || []).push({ sector, rings });
      if (!bySector.has(sector)) bySector.set(sector, []);
      bySector.get(sector).push(...rings);
    }
  }
  for (const [sec, list] of Object.entries(SECTOR_FALLBACK)) {
    if (bySector.has(sec)) continue;
    const rings = list.flatMap(s => bySector.get(s) || []);
    if (rings.length) bySector.set(sec, rings);
  }
  return { byStratum, bySector };
}

function inRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i], [yj, xj] = ring[j];
    if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInRings(ll, rings) {
  return !!ll && rings.some(r => inRing(ll[0], ll[1], r));
}

/** Path points with extra points every ~`stepDeg` so a short cut through a sector corner counts. */
export function densify(path, stepDeg = 0.15) {
  const out = [];
  for (let i = 0; i < path.length; i++) {
    const a = path[i];
    if (!a) continue;
    out.push(a);
    const b = path[i + 1];
    if (!b) continue;
    const n = Math.floor(Math.max(Math.abs(b[0] - a[0]), Math.abs(b[1] - a[1])) / stepDeg);
    for (let k = 1; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
  }
  return out;
}

/** Sectors (keys of bySector) the path passes through. */
export function sectorsOnPath(path, bySector) {
  const pts = densify(path);
  const hit = new Set();
  for (const [sec, rings] of bySector) if (pts.some(p => pointInRings(p, rings))) hit.add(sec);
  return hit;
}

/** First point where the path enters `rings` from outside, or null. */
export function entryPoint(path, rings) {
  const pts = densify(path, 0.05);
  for (let i = 1; i < pts.length; i++) {
    if (!pointInRings(pts[i - 1], rings) && pointInRings(pts[i], rings)) return pts[i];
  }
  return null;
}

/* ---------------- General Procedures ---------------- */

/** Feet → "odd" / "even" (by thousands: FL370 odd, 11,000 odd, FL360 even), or null. */
export function altParity(feet) {
  if (!Number.isFinite(feet) || feet <= 0) return null;
  return Math.round(feet / 1000) % 2 ? "odd" : "even";
}

/**
 * Sectors a route passes through at the altitude it is likely to be at: climb from the departure and descent
 * into the arrival at ~300 ft per NM, cruise otherwise. A sector counts once ~3 track points fall inside one of
 * its chart areas (LOW / HIGH / UTA) whose band holds that altitude.
 * track: [[lat, lon], …] densified (~2 NM); areas: [{num, rings, floor, ceiling}] (hundreds of feet);
 * cruise: feet; depLL / arrLL: [lat, lon] or null.
 */
export function sectorsAtAltitude(track, areas, cruise, depLL, arrLL) {
  const nm = (a, b) => {
    const r = Math.PI / 180, dLat = (b[0] - a[0]) * r, dLon = (b[1] - a[1]) * r;
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(dLon / 2) ** 2;
    return 3440 * 2 * Math.asin(Math.sqrt(h));
  };
  const top = cruise || 35000;
  const boxes = areas.map(a => {
    let s = 90, n = -90, w = 180, e = -180;
    for (const r of a.rings) for (const [la, lo] of r) { s = Math.min(s, la); n = Math.max(n, la); w = Math.min(w, lo); e = Math.max(e, lo); }
    return { a, s, n, w, e };
  });
  const count = new Map();
  for (const p of track) {
    let alt = top;
    if (depLL) alt = Math.min(alt, nm(depLL, p) * 300);
    if (arrLL) alt = Math.min(alt, nm(arrLL, p) * 300);
    const h = alt / 100;
    for (const { a, s, n, w, e } of boxes) {
      if (p[0] < s || p[0] > n || p[1] < w || p[1] > e) continue;
      if (h < (a.floor || 0) || h > (a.ceiling ?? 600)) continue;
      if (a.rings.some(r => inRing(p[0], p[1], r))) count.set(a.num, (count.get(a.num) || 0) + 1);
    }
  }
  return new Set([...count].filter(([, c]) => c >= 3).map(([k]) => k));
}

/**
 * General Procedures (zjx-sop-data.js GENERAL) that apply to one flight.
 * flight: {dep, arr, type, altitude}
 * ctx: {hit: Set of sectors (sectorsAtAltitude), tokens: Set of route tokens (filed + expanded),
 *       viaArtcc(id) → true/false/null, dir: "nb" | "sb" | null, artccDir(id) → "to" | "from" | null}
 *       arrInZjx: boolean (destination inside ZJX)
 * Returns [{item, need: "odd"|"even"|null, why: string, filedOk: boolean|null}]
 */
export function matchGeneral(flight, ctx, items = GENERAL) {
  const dep = String(flight.dep || "").toUpperCase(), arr = String(flight.arr || "").toUpperCase();
  const cruise = cruiseFeet(flight.altitude);
  const cls = engineClass(flight.type);
  const hitGroup = g => g.some(s => ctx.hit.has(s));
  const out = [];
  for (const item of items) {
    if (item.live === false) continue;
    if (item.cross) {
      const n = item.cross.filter(hitGroup).length;
      if (item.pairwise ? n < 2 : n < item.cross.length) continue;
    }
    if (item.dep && !item.dep.includes(dep)) continue;
    if (item.arr && !item.arr.includes(arr)) continue;
    if (item.fixes && !item.fixes.some(f => ctx.tokens.has(f))) continue;
    if (item.acft && cls && !(item.acft === "jet" ? cls === "jet" : cls === "turboprop")) continue;
    if (cruise != null && ((item.minAlt && cruise < item.minAlt) || (item.maxAlt && cruise > item.maxAlt))) continue;
    if (item.artcc && ctx.viaArtcc(item.artcc) !== true) continue;
    if (item.north && ctx.dir !== "nb") continue;
    if (item.arrZjx && ctx.arrInZjx === false) continue;
    let need = null, why = "";
    if (item.parity && item.parity.nb && ctx.dir) {
      need = item.parity[ctx.dir];
      why = ctx.dir === "nb" ? "northbound" : "southbound";
    } else if (item.parity && item.parity.to && item.artcc) {
      const d = ctx.artccDir(item.artcc);
      if (d) { need = item.parity[d]; why = d === "to" ? `to ${item.artcc}` : `from ${item.artcc}`; }
    }
    // Odd/even for direction holds up to FL410 (above it the non-RVSM 2,000 ft steps apply); a filed
    // altitude under 3,000 ft is not a cruise altitude worth checking.
    const filed = cruise != null && cruise >= 3000 && cruise <= 41000 ? altParity(cruise) : null;
    out.push({ item, need, why, filedOk: need && filed ? filed === need : null });
  }
  return out;
}
