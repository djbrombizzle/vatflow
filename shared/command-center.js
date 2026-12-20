/**
 * Command Center (command-center.html): DOM-free logic modelled on the FAA
 * ATCSCC traffic flow tools: TSD flight filters and the Flight Count window,
 * Monitor/Alert sector loads (Active / Proposed against a MAP), the Flight
 * Schedule Monitor (arrival demand by arrival fix, ground delay program
 * modelling by ration-by-schedule), ATCSCC advisories (operations plan, ground
 * stop, GDP, reroute), airport status colours (fly.faa.gov legend), FEA
 * crossings, and Playbook / CDR search.
 *
 * Everything here is advisory and runs on the public VATSIM feed. Programs are
 * still issued from the FCA tools; nothing in this module pushes anything.
 * Tests: node scripts/test-command-center.mjs
 */
import { connectedWheelsUp } from "./demand-forecast.js";

export const NM_PER_DEG = 60;
const R_NM = 3440.065;
const toRad = (d) => (d * Math.PI) / 180;
const toDeg = (r) => (r * 180) / Math.PI;

/** The 35 OEP airports ("35 Primary Airports"). */
export const OEP35 = [
  "KATL", "KBOS", "KBWI", "KCLE", "KCLT", "KCVG", "KDCA", "KDEN", "KDFW", "KDTW", "KEWR", "KFLL",
  "PHNL", "KIAD", "KIAH", "KJFK", "KLAS", "KLAX", "KLGA", "KMCO", "KMDW", "KMEM", "KMIA", "KMSP",
  "KORD", "KPDX", "KPHL", "KPHX", "KPIT", "KSAN", "KSEA", "KSFO", "KSLC", "KSTL", "KTPA",
];

/** TSD zoom steps (display width in nm), as on the CCSD zoom panel. */
export const ZOOM_STEPS_NM = [12500, 8500, 5500, 3750, 2500, 1750, 1200, 800, 550, 375, 250, 150, 100, 75, 50];

/** Flight Count row colours, in the order filters are added. */
export const FILTER_COLORS = ["#e00000", "#0018e0", "#d000d0", "#008a00", "#e07000", "#008b8b", "#8b4513", "#7000c0"];

/** Preset TSD views (centre, width in nm). */
export const VIEWS = {
  CONUS: { label: "CONUS", center: [38.5, -97], widthNm: 2900 },
  NE: { label: "Northeast", center: [40.6, -75.2], widthNm: 520 },
  SE: { label: "Southeast", center: [31.5, -84], widthNm: 1000 },
  MW: { label: "Midwest", center: [41.5, -88], widthNm: 900 },
  W: { label: "West", center: [38, -117], widthNm: 1200 },
  NAT: { label: "North Atlantic / Europe", center: [50, -30], widthNm: 4600 },
  PAC: { label: "Pacific", center: [45, -175], widthNm: 5000 },
  CAR: { label: "Mexico / Caribbean", center: [21, -90], widthNm: 2600 },
  POLAR: { label: "Polar", center: [72, -100], widthNm: 4200 },
  WORLD: { label: "World", center: [30, 0], widthNm: 12500 },
};

/* ------------------------------------------------------------------ time */

const pad = (n, w = 2) => String(n).padStart(w, "0");
/** "1834Z" */
export function fmtZ(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`;
}
/** "171834" (day, hour, minute) */
export function ddhhmm(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCDate())}${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}`;
}
/** "17/1834Z" */
export function ddSlashHhmm(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}Z`;
}
/** "12/17/2026" */
export function mmddyyyy(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())}/${d.getUTCFullYear()}`;
}
/** "26/12/17 18:34" (advisory signature) */
export function signature(ms) {
  const d = new Date(ms);
  return `${pad(d.getUTCFullYear() % 100)}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

/**
 * A filed "HHMM" departure time as epoch ms: the occurrence nearest to now
 * (from 6 hours ago to 18 hours ahead). Null when it doesn't parse.
 */
export function hhmmToMs(hhmm, now) {
  const digits = String(hhmm || "").replace(/\D/g, "");
  if (!digits) return null;
  const s = digits.padStart(4, "0").slice(-4);
  let h = +s.slice(0, 2);
  const m = +s.slice(2);
  if (h === 24 && m === 0) h = 0; // pilots file midnight as 2400
  if (!/^\d{4}$/.test(s) || h > 23 || m > 59) return null;
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, m);
  if (t < now - 6 * 3600e3) t += 86400e3;
  else if (t > now + 18 * 3600e3) t -= 86400e3;
  return t;
}

/**
 * Next planning telcon: the ATCSCC plan is revisited every 2 hours. Telcons
 * here run at HH:15 on odd UTC hours (1115Z, 1315Z, ...).
 */
export function nextTelcon(now) {
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), 15);
  while (t <= now || new Date(t).getUTCHours() % 2 === 0) t += 3600e3;
  return t;
}

/* --------------------------------------------------------------- geometry */

export function distNm(la1, lo1, la2, lo2) {
  const dLa = toRad(la2 - la1), dLo = toRad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearingDeg(la1, lo1, la2, lo2) {
  const y = Math.sin(toRad(lo2 - lo1)) * Math.cos(toRad(la2));
  const x = Math.cos(toRad(la1)) * Math.sin(toRad(la2)) - Math.sin(toRad(la1)) * Math.cos(toRad(la2)) * Math.cos(toRad(lo2 - lo1));
  return (toDeg(Math.atan2(y, x)) + 360) % 360;
}

/** Great-circle interpolation between two [lat, lon] points, f in 0..1. */
export function gcInterp(a, b, f) {
  const d = distNm(a[0], a[1], b[0], b[1]) / R_NM;
  if (d < 1e-9) return [a[0], a[1]];
  const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
  const [p1, l1, p2, l2] = [toRad(a[0]), toRad(a[1]), toRad(b[0]), toRad(b[1])];
  const x = A * Math.cos(p1) * Math.cos(l1) + B * Math.cos(p2) * Math.cos(l2);
  const y = A * Math.cos(p1) * Math.sin(l1) + B * Math.cos(p2) * Math.sin(l2);
  const z = A * Math.sin(p1) + B * Math.sin(p2);
  return [toDeg(Math.atan2(z, Math.hypot(x, y))), toDeg(Math.atan2(y, x))];
}

export function pathLengthNm(path) {
  let n = 0;
  for (let i = 1; i < (path || []).length; i++) n += distNm(path[i - 1][0], path[i - 1][1], path[i][0], path[i][1]);
  return n;
}

/** The point `d` nm along a path: [lat, lon, track]. Past the end: the end. */
export function pointAlong(path, d) {
  if (!path || !path.length) return null;
  if (path.length === 1) return [path[0][0], path[0][1], 0];
  let left = Math.max(0, d);
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1], b = path[i];
    const seg = distNm(a[0], a[1], b[0], b[1]);
    if (left <= seg || i === path.length - 1) {
      const f = seg > 0 ? Math.min(1, left / seg) : 1;
      const p = gcInterp(a, b, f);
      return [p[0], p[1], bearingDeg(a[0], a[1], b[0], b[1])];
    }
    left -= seg;
  }
  return null;
}

/**
 * The rest of a route from where an aircraft is: [[lat, lon], ...path ahead].
 * Picks the segment the aircraft is closest to (by planar projection) and
 * keeps the points after it.
 */
export function trimPathFrom(path, lat, lon) {
  if (!path || path.length < 2) return path ? [[lat, lon], ...path.slice(-1)] : [[lat, lon]];
  const k = Math.cos(toRad(lat));
  let best = Infinity, idx = path.length - 1;
  for (let i = 1; i < path.length; i++) {
    const ax = path[i - 1][1] * k, ay = path[i - 1][0], bx = path[i][1] * k, by = path[i][0];
    const px = lon * k, py = lat;
    const dx = bx - ax, dy = by - ay, L2 = dx * dx + dy * dy;
    const u = L2 > 0 ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / L2)) : 0;
    const d = Math.hypot(ax + u * dx - px, ay + u * dy - py);
    if (d < best) {
      best = d;
      idx = i;
    }
  }
  return [[lat, lon], ...path.slice(idx)];
}

/** Ray-cast point-in-polygon on [lat, lon] rings (planar, fine at sector scale). */
export function pointInRing(lat, lon, ring) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [yi, xi] = ring[i], [yj, xj] = ring[j];
    if (yi > lat !== yj > lat && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Do segments p1-p2 and q1-q2 ([lat, lon]) cross? Planar test. */
export function segmentsCross(p1, p2, q1, q2) {
  const o = (a, b, c) => Math.sign((b[1] - a[1]) * (c[0] - a[0]) - (b[0] - a[0]) * (c[1] - a[1]));
  const d1 = o(q1, q2, p1), d2 = o(q1, q2, p2), d3 = o(p1, p2, q1), d4 = o(p1, p2, q2);
  return d1 !== d2 && d3 !== d4 && d1 !== 0 && d2 !== 0 && d3 !== 0 && d4 !== 0;
}

/* ---------------------------------------------------------------- flights */

const MIL_CS = /^(RCH|REACH|CNV|PAT|NAVY|ARMY|AF\d|USAF|VV|SPAR|SAM|EXEC|KING|DUKE|JAKE|TOPCAT|ROCKY|BOXER|EVAC|HOOK|VIPER|HAWK|COBRA|GOLD|RAIDR|MOOSE|CFC|CANFORCE|ASCOT|RRR)\d*/;
const MIL_TYPES = new Set([
  "C17", "C5", "C5M", "C130", "C30J", "K35R", "KC10", "KC46", "KC135", "E3TF", "E3CF", "E6", "P8", "B52", "B1", "B2",
  "F15", "F16", "F18", "F18S", "F18H", "F22", "F35", "A10", "T38", "T6", "C12", "C40", "C32", "C37A", "UH60", "H60", "V22",
]);

/** Is this a military flight? Callsign or aircraft type. */
export function isMilitary(f) {
  const cs = String(f.cs || "").toUpperCase();
  return MIL_CS.test(cs) || MIL_TYPES.has(String(f.type || "").toUpperCase());
}

function altFt(v) {
  const s = String(v ?? "").toUpperCase().replace(/^FL/, "");
  const n = parseInt(s.replace(/\D/g, ""), 10);
  if (!Number.isFinite(n)) return 0;
  return n < 1000 ? n * 100 : n;
}

/**
 * VATSIM v3 pilot (or prefile, with `prefile`) → the flight shape used here:
 * {cs, cid, lat, lon, alt, gs, hdg, air, dep, arr, type, tas, fpAlt, deptime, route, rules, prefile}.
 */
export function normFlight(p, { prefile = false } = {}) {
  const fp = p.flight_plan || {};
  const type = String(fp.aircraft_short || (fp.aircraft_faa || fp.aircraft || "").split("/").find((s) => s.length >= 2) || "")
    .toUpperCase()
    .replace(/^[HJLM]\//, "");
  return {
    cs: String(p.callsign || "").toUpperCase(),
    cid: p.cid,
    lat: prefile ? null : p.latitude,
    lon: prefile ? null : p.longitude,
    alt: prefile ? 0 : +p.altitude || 0,
    gs: prefile ? 0 : +p.groundspeed || 0,
    hdg: prefile ? 0 : +p.heading || 0,
    air: !prefile && (+p.groundspeed || 0) >= 50,
    dep: String(fp.departure || "").toUpperCase(),
    arr: String(fp.arrival || "").toUpperCase(),
    type,
    tas: +fp.cruise_tas || 0,
    fpAlt: altFt(fp.altitude),
    deptime: String(fp.deptime || ""),
    route: String(fp.route || ""),
    rules: String(fp.flight_rules || ""),
    prefile,
  };
}

/** "PHL" → "KPHL", Canadian "YYZ" → "CYYZ"; 4-letter codes and centers ("ZNY") are kept. */
export function normApt(code) {
  const c = String(code || "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(c) || /^Z[A-Z]{2}$/.test(c)) return c;
  return /^Y/.test(c) ? `C${c}` : `K${c}`;
}

/**
 * Does airport `apt` match a Flight Count spec ("ALL", "PHL", "KPHL",
 * "ZNY", several separated by spaces, slashes or commas)? A center needs
 * `artccOf(icao)`. "MIL" is handled by the caller (it is not an airport).
 */
export function aptMatches(apt, spec, artccOf) {
  const items = String(spec || "ALL").toUpperCase().split(/[\s,/]+/).filter(Boolean);
  if (!items.length || items.includes("ALL")) return true;
  const a = String(apt || "").toUpperCase();
  return items.some((it) => {
    if (/^Z[A-Z]{2}$/.test(it)) return !!artccOf && artccOf(a) === it;
    if (/^[A-Z]{3}$/.test(it)) return a === it || a === `K${it}` || (a.length === 4 && a.slice(1) === it && a[0] === "K");
    return a === it;
  });
}

/** Does flight `f` match filter {arr, dep, mil}? */
export function flightMatches(f, flt, artccOf) {
  if (flt.mil && !isMilitary(f)) return false;
  return aptMatches(f.arr, flt.arr, artccOf) && aptMatches(f.dep, flt.dep, artccOf);
}

/** Parse a typed filter, "ARR PHL", "DEP JFK", "PHL" (both ways) or "MIL". */
export function parseFilterSpec(text) {
  const t = String(text || "").trim().toUpperCase().split(/\s+/).filter(Boolean);
  if (!t.length) return [];
  if (t[0] === "MIL") return [{ arr: "ALL", dep: "ALL", mil: true }];
  if (t[0] === "ARR" && t[1]) return [{ arr: t.slice(1).join(" "), dep: "ALL" }];
  if (t[0] === "DEP" && t[1]) return [{ arr: "ALL", dep: t.slice(1).join(" ") }];
  if (t[0] === "FROM" && t[1]) return [{ arr: t[3] && t[2] === "TO" ? t[3] : "ALL", dep: t[1] }];
  const code = t.join(" ");
  return [
    { arr: "ALL", dep: code },
    { arr: code, dep: "ALL" },
  ];
}

/**
 * Flight Count rows: ALL/ALL first, then one per filter. Actv counts airborne
 * flights that match, Visib the ones of those that `visible(f)` says are on
 * screen. Each row carries its colour.
 */
export function flightCountRows(flights, filters, { artccOf, visible = () => true } = {}) {
  const air = flights.filter((f) => f.air);
  const row = (flt, color) => {
    const m = flt ? air.filter((f) => flightMatches(f, flt, artccOf)) : air;
    return {
      arr: flt ? (flt.mil ? "MIL" : flt.arr) : "ALL",
      dep: flt ? (flt.mil ? "MIL" : flt.dep) : "ALL",
      actv: m.length,
      visib: m.filter(visible).length,
      color,
    };
  };
  return [row(null, "#000"), ...filters.map((flt, i) => row(flt, flt.color || FILTER_COLORS[i % FILTER_COLORS.length]))];
}

/** Colour for a flight: the last matching filter wins (it is drawn on top). Null: no match. */
export function flightColor(f, filters, artccOf) {
  let c = null;
  filters.forEach((flt, i) => {
    if (flightMatches(f, flt, artccOf)) c = flt.color || FILTER_COLORS[i % FILTER_COLORS.length];
  });
  return c;
}

/* --------------------------------------------------------------- prediction */

const CLIMB_FPM = 2000;
const DESCENT_FT_PER_NM = 318; // 3 degrees

/**
 * When a flight (or prefile) takes off: airborne → null; on the ground →
 * filed time if still ahead, else now + taxi.
 */
/**
 * The proposed wheels-up time from the flight plan alone: the P-time, plus 10
 * minutes taxi for a prefile (as departureTime). A fixed reference for an
 * EDCT's delay: it does not move as the clock runs.
 */
export function proposedWheelsUp(f, now) {
  const filed = hhmmToMs(f.deptime, now);
  return filed == null ? null : filed + (f.prefile ? 10 * 60e3 : 0);
}

/**
 * Departure estimate for a GDP: the P-time, or now once it has passed. No taxi time:
 * a pilot gets the EDCT when they file and connect, and it applies from clearance on.
 */
export function gdpDepartureTime(f, now) {
  if (f.air) return null;
  const filed = hhmmToMs(f.deptime, now);
  return Math.max(filed == null ? now : filed, now);
}

/**
 * Wheels-up estimate. A pilot connected on the ground leaves on its own clock, not its P-time (VATSIM
 * P-times are often far off): now + the time still to go measured in past events (parked 24 min, at least
 * `taxiMin`; taxiing 8 min; shared/demand-forecast.js). A prefile: its P-time + 10 min, not before now.
 */
export function departureTime(f, now, taxiMin = 15) {
  if (f.air) return null;
  if (!f.prefile) return connectedWheelsUp(f.gs, now, taxiMin);
  const filed = hhmmToMs(f.deptime, now);
  if (filed == null) return now + taxiMin * 60e3;
  return Math.max(filed + 10 * 60e3, now);
}

/**
 * Just after take-off the groundspeed is far below cruise, and the whole route at that speed puts the ETA
 * hours late. Within 100 nm of the origin, or still climbing (below the filed altitude - 2000 ft, nearer
 * the origin than the destination), use at least 88% of the filed TAS (the TBFM climb haircut).
 */
export function climbAdjusted(f, depLL, arrLL) {
  if (!f.air || !(f.tas > 100) || (f.gs || 0) >= f.tas * 0.88 || f.lat == null) return f;
  const fromDep = depLL ? distNm(f.lat, f.lon, depLL[0], depLL[1]) : Infinity;
  const toArr = arrLL ? distNm(f.lat, f.lon, arrLL[0], arrLL[1]) : Infinity;
  const climbing = f.fpAlt > 6000 && f.alt < f.fpAlt - 2000 && fromDep < toArr && toArr > 60;
  return fromDep < 100 || climbing ? { ...f, gs: Math.round(f.tas * 0.88) } : f;
}

/**
 * Sample a flight's predicted position along `path` (airborne: from where it
 * is now; proposed: from the departure airport at its departure time) every
 * `stepMin` for `horizonMin`. Returns [{t, lat, lon, alt}] until it lands.
 */
export function predictTrack(f, path, { now, horizonMin = 120, stepMin = 3, taxiMin = 15 } = {}) {
  if (!path || path.length < 2) return [];
  const total = pathLengthNm(path);
  const etd = departureTime(f, now, taxiMin);
  const cruise = f.fpAlt || 35000;
  const tas = f.tas > 100 ? f.tas : 420;
  const out = [];
  for (let m = 0; m <= horizonMin; m += stepMin) {
    const t = now + m * 60e3;
    let d, alt;
    if (f.air) {
      const gs = Math.max(f.gs || 0, 140);
      d = (gs * m) / 60;
      alt = Math.min(cruise, f.alt + CLIMB_FPM * m);
      if (f.alt > cruise) alt = f.alt;
    } else {
      if (t < etd) continue;
      const mins = (t - etd) / 60e3;
      // 250 kt below 10,000 ft for the first 5 minutes, then cruise TAS.
      d = mins <= 5 ? (250 * mins) / 60 : (250 * 5) / 60 + (tas * (mins - 5)) / 60;
      alt = Math.min(cruise, CLIMB_FPM * mins);
    }
    if (d >= total) break;
    const p = pointAlong(path, d);
    alt = Math.min(alt, (total - d) * DESCENT_FT_PER_NM + 1500);
    out.push({ t, lat: p[0], lon: p[1], alt: Math.max(0, Math.round(alt)) });
  }
  return out;
}

/** ETA (ms) along a path from the start of the path (airborne: path starts at the aircraft). */
export function etaAlong(f, path, now, taxiMin = 15) {
  const total = pathLengthNm(path);
  if (!(total > 0)) return null;
  if (f.air) {
    const gs = Math.max(f.gs || 0, 140);
    // Slows down for the last 40 nm.
    return now + ((Math.max(0, total - 40) / gs + Math.min(total, 40) / Math.min(gs, 250)) * 3600e3);
  }
  const etd = departureTime(f, now, taxiMin);
  const tas = f.tas > 100 ? f.tas : 420;
  return etd + ((Math.min(total, 30) / 250 + Math.max(0, total - 70) / tas + Math.min(Math.max(total - 30, 0), 40) / 250) * 3600e3);
}

/**
 * Sector loads. `tracks`: [{cs, active, pts:[{t, lat, lon, alt}]}];
 * `locate(lat, lon, alt)` → sector id or null. Each flight counts once per
 * bin per sector it is in at any sample of that bin.
 * Returns Map id → {active:[n], proposed:[n], flights:[Set]}.
 */
export function sectorLoads(tracks, locate, { now, horizonMin = 120, binMin = 15 } = {}) {
  const nb = Math.ceil(horizonMin / binMin);
  const loads = new Map();
  const get = (id) => {
    if (!loads.has(id)) {
      loads.set(id, {
        active: new Array(nb).fill(0),
        proposed: new Array(nb).fill(0),
        flights: Array.from({ length: nb }, () => new Set()),
      });
    }
    return loads.get(id);
  };
  for (const tr of tracks) {
    const seen = new Set();
    for (const p of tr.pts) {
      const b = Math.floor((p.t - now) / (binMin * 60e3));
      if (b < 0 || b >= nb) continue;
      const id = locate(p.lat, p.lon, p.alt);
      if (!id) continue;
      const key = `${id}|${b}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const L = get(id);
      L[tr.active ? "active" : "proposed"][b]++;
      L.flights[b].add(tr.cs);
    }
  }
  return loads;
}

/**
 * Monitor/Alert colour for a bin: red when active flights alone exceed the
 * MAP, yellow when active + proposed do, green otherwise.
 */
export function alertLevel(active, proposed, map) {
  if (active > map) return "red";
  if (active + proposed > map) return "yellow";
  return "green";
}

/**
 * Alerting elements, worst first: [{id, level, firstAlert, peak, map, bins:[{active, proposed, level}]}].
 * `mapFor(id)` gives each element's MAP.
 */
export function alertList(loads, mapFor) {
  const rank = { red: 2, yellow: 1, green: 0 };
  const out = [];
  for (const [id, L] of loads) {
    const map = mapFor(id);
    const bins = L.active.map((a, i) => ({ active: a, proposed: L.proposed[i], level: alertLevel(a, L.proposed[i], map) }));
    const worst = bins.reduce((w, b) => (rank[b.level] > rank[w] ? b.level : w), "green");
    if (worst === "green") continue;
    out.push({
      id,
      level: worst,
      map,
      firstAlert: bins.findIndex((b) => b.level !== "green"),
      peak: Math.max(...bins.map((b) => b.active + b.proposed)),
      bins,
    });
  }
  return out.sort((a, b) => rank[b.level] - rank[a.level] || a.firstAlert - b.firstAlert || b.peak - a.peak);
}

/* ------------------------------------------------------------ FSM / GDP */

const STAR_RE = /^[A-Z]{3,5}\d[A-Z]?$/;
const AIRWAY_RE = /^(?:[ABGJLMNPQRTVWY]|U[LMNPQT])\d{1,4}[A-Z]?$/;

/**
 * The arrival fix FSM colours a flight by: the STAR's name without its
 * number (OOSHN5 → OOSHN), else the last named fix before the destination,
 * else "OTHER".
 */
export function arrivalFixOf(route, arr = "") {
  const toks = String(route || "")
    .toUpperCase()
    .split(/\s+/)
    .flatMap((t) => t.split("."))
    .map((t) => t.replace(/\/.*$/, ""))
    .filter((t) => t && t !== "DCT" && t !== arr && t !== arr.slice(1));
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i];
    if (AIRWAY_RE.test(t)) continue;
    if (STAR_RE.test(t)) return t.replace(/\d[A-Z]?$/, "");
    if (/^[A-Z]{2,5}$/.test(t)) return t;
    break;
  }
  return "OTHER";
}

/**
 * Departure fix for FSM colouring: the SID name without its number, else the
 * first fix of the route, else "OTHER".
 */
export function departureFixOf(route, dep = "") {
  const toks = String(route || "")
    .toUpperCase()
    .split(/\s+/)
    .flatMap((t) => t.split("."))
    .map((t) => t.replace(/\/.*$/, ""))
    .filter((t) => t && t !== "DCT" && t !== dep && t !== dep.slice(1));
  for (const t of toks) {
    if (AIRWAY_RE.test(t)) continue;
    if (STAR_RE.test(t)) return t.replace(/\d[A-Z]?$/, "");
    if (/^[A-Z]{2,5}$/.test(t)) return t;
    break;
  }
  return "OTHER";
}

/** Carrier for FSM colouring: the 3-letter ICAO prefix of an airline callsign, else "GA". */
export function carrierOf(cs) {
  const m = /^([A-Z]{3})\d/.exec(String(cs || "").toUpperCase());
  return m ? m[1] : "GA";
}

/**
 * A flight on the ground near its destination and not at its departure
 * field has arrived (it must not count as a proposed departure again).
 */
export function hasArrived(f, depLL, arrLL, radiusNm = 8) {
  if (f.air || f.lat == null || !arrLL) return false;
  if (distNm(f.lat, f.lon, arrLL[0], arrLL[1]) > radiusNm) return false;
  return !depLL || distNm(f.lat, f.lon, depLL[0], depLL[1]) > radiusNm;
}

/**
 * Release-time compliance for an EDCT (GDP, FAA window -5/+5 min) or a CFR
 * (FCA call for release, VATFLOW window -2/+1 min). `wheelsUp` is when the
 * flight was seen getting airborne (null if not seen). Returns
 * {code, text}: WAITING, DUE, PAST, COMPLIANT, EARLY, LATE, AIRBORNE.
 */
export function releaseCompliance({ t, now, air = false, wheelsUp = null, earlyMin = 5, lateMin = 5 }) {
  const lo = t - earlyMin * 60e3, hi = t + lateMin * 60e3;
  if (air || wheelsUp != null) {
    if (wheelsUp == null) return { code: "AIRBORNE", text: "airborne (departure not seen)" };
    if (wheelsUp < lo) return { code: "EARLY", text: `early ${Math.round((t - wheelsUp) / 60e3)} min` };
    if (wheelsUp > hi) return { code: "LATE", text: `late ${Math.round((wheelsUp - t) / 60e3)} min` };
    return { code: "COMPLIANT", text: "departed in window" };
  }
  if (now < lo) return { code: "WAITING", text: `in ${Math.round((t - now) / 60e3)} min` };
  if (now <= hi) return { code: "DUE", text: "window open" };
  return { code: "PAST", text: `window passed ${Math.round((now - hi) / 60e3)} min ago` };
}

/**
 * Count arrivals into bins: [{t, total, byKey:{key: n}, flights:[...]}].
 * `arrivals`: [{eta, key, ...}].
 */
export function demandBins(arrivals, { start, binMin = 60, count = 12 } = {}) {
  const bins = Array.from({ length: count }, (_, i) => ({ t: start + i * binMin * 60e3, total: 0, byKey: {}, flights: [] }));
  for (const a of arrivals) {
    const i = Math.floor((a.eta - start) / (binMin * 60e3));
    if (i < 0 || i >= count) continue;
    const b = bins[i];
    b.total++;
    b.byKey[a.key] = (b.byKey[a.key] || 0) + 1;
    b.flights.push(a);
  }
  return bins;
}

/**
 * Estimated arrival delay at an airport landing `aar` an hour: arrivals in
 * ETA order each take the next landing slot. Returns {maxMin, avgMin} over
 * flights with an ETA inside the next `windowMin`.
 */
export function arrivalDelay(etas, aar, now, windowMin = 120) {
  if (!(aar > 0)) return { maxMin: 0, avgMin: 0 };
  const gap = 3600e3 / aar;
  const list = etas.filter((t) => t >= now - 10 * 60e3 && t <= now + windowMin * 60e3).sort((a, b) => a - b);
  let next = -Infinity, max = 0, sum = 0;
  for (const t of list) {
    const land = Math.max(t, next);
    const d = (land - t) / 60e3;
    max = Math.max(max, d);
    sum += d;
    next = land + gap;
  }
  return { maxMin: Math.round(max), avgMin: list.length ? Math.round(sum / list.length) : 0 };
}

/**
 * Model a ground delay program by ration-by-schedule.
 *
 * arrivals: [{cs, dep, eta, etd, active, depCenter?, depDistNm?}]
 * opts: {aar, start, end, now, scope:{mode:'all'|'centers'|'distance', centers:[...], distanceNm}}
 *
 * Arrival slots run every 60/aar minutes from `start`; each slot covers the
 * time up to the next one. A flight whose own slot is free keeps its ETA (no
 * delay, so an airport under its rate delays nobody); otherwise it gets the
 * next free slot. Flights are taken in ETA order. Exempt flights (airborne, outside the scope, or departing within
 * `exemptDepMin` minutes) keep their ETA and use the first free slot at or after
 * it. Controlled flights get the first free slot at or after their ETA. Their
 * delay moves the departure: EDCT = ETD + delay. Flights with an ETA outside
 * the program are not touched. A delay under `minDelayMin` is not assigned (the
 * flight keeps its times): it is inside the EDCT compliance window anyway.
 */
export function modelGdp(arrivals, { aar, start, end, now, scope = { mode: "all" }, exemptDepMin = 0, minDelayMin = 0, locked = {} } = {}) {
  const gap = 3600e3 / Math.max(1, aar);
  const inProgram = arrivals.filter((a) => a.eta >= start && a.eta < end).sort((a, b) => a.eta - b.eta);
  const centers = new Set((scope.centers || []).map((c) => String(c).toUpperCase()));
  const inScope = (a) =>
    scope.mode === "centers"
      ? centers.has(String(a.depCenter || "").toUpperCase())
      : scope.mode === "distance"
        ? a.depDistNm != null && a.depDistNm <= (scope.distanceNm || 0)
        : true;
  const used = new Set();
  const slotAtOrAfter = (t) => {
    const own = Math.max(0, Math.floor((t - start) / gap + 1e-9));
    let k = own;
    while (used.has(k)) k++;
    used.add(k);
    return k === own ? t : start + k * gap;
  };
  const rows = [];
  // Locked EDCTs (already issued) first: the flight keeps its EDCT and the slot it lands in.
  const isLocked = (a) => !a.active && a.etd != null && locked[a.cs] != null;
  for (const a of inProgram) {
    if (!isLocked(a)) continue;
    const edct = +locked[a.cs];
    const delay = Math.max(0, edct - a.etd);
    const cta = a.eta + delay;
    used.add(Math.max(0, Math.floor((cta - start) / gap + 1e-9)));
    rows.push({ ...a, exempt: false, locked: true, cta, delayMin: Math.round(delay / 60e3), edct });
  }
  // Exempt flights next: they are where they are.
  const isExempt = (a) => !isLocked(a) && (a.active || !inScope(a) || (a.etd != null && a.etd - now < exemptDepMin * 60e3));
  for (const a of inProgram) {
    if (!isExempt(a)) continue;
    slotAtOrAfter(a.eta);
    rows.push({ ...a, exempt: true, cta: a.eta, delayMin: 0, edct: null });
  }
  for (const a of inProgram) {
    if (isExempt(a) || isLocked(a)) continue;
    let cta = slotAtOrAfter(a.eta);
    let delay = Math.max(0, cta - a.eta);
    if (delay < minDelayMin * 60e3) { cta = a.eta; delay = 0; }
    rows.push({
      ...a,
      exempt: false,
      cta,
      delayMin: Math.round(delay / 60e3),
      edct: a.etd != null ? Math.max(a.etd + delay, now) : null,
    });
  }
  rows.sort((a, b) => a.cta - b.cta);
  const ctl = rows.filter((r) => !r.exempt);
  const total = ctl.reduce((s, r) => s + r.delayMin, 0);
  const nSlots = Math.ceil((end - start) / gap - 1e-9);
  const openSlots = [];
  for (let k = 0; k < nSlots; k++) if (!used.has(k)) openSlots.push(start + k * gap);
  return {
    flights: rows,
    openSlots,
    controlled: ctl.length,
    exempt: rows.length - ctl.length,
    totalDelayMin: total,
    maxDelayMin: ctl.reduce((m, r) => Math.max(m, r.delayMin), 0),
    avgDelayMin: ctl.length ? Math.round(total / ctl.length) : 0,
  };
}

/* ------------------------------------------------------- airport status */

export const STATUS_LEGEND = [
  { color: "green", text: "General arrival/departure delays are 15 minutes or less." },
  { color: "yellow", text: "Departures are experiencing taxi delays of 16 to 45 minutes and/or arrivals are experiencing airborne holding delays of 16 to 45 minutes." },
  { color: "red", text: "Departures are experiencing taxi delays greater than 45 minutes and/or arrivals are experiencing airborne holding delays greater than 45 minutes." },
  { color: "orange", text: "Traffic destined to this airport is being delayed at its departure point. Check your departure airport to see if your flight may be affected." },
  { color: "blue", text: "Closed airport." },
];

/**
 * fly.faa.gov-style airport status: {color, reason}.
 * in: {closed, groundStop, gdp, delayMin} (delayMin: worst of taxi-out and airborne delay).
 */
export function airportStatus({ closed = false, groundStop = false, gdp = false, delayMin = 0 } = {}) {
  if (closed) return { color: "blue", reason: "CLOSED" };
  if (delayMin > 45) return { color: "red", reason: `DELAYS ${delayMin} MIN` };
  if (groundStop) return { color: "orange", reason: "GROUND STOP" };
  if (gdp) return { color: "orange", reason: "GROUND DELAY PROGRAM" };
  if (delayMin > 15) return { color: "yellow", reason: `DELAYS ${delayMin} MIN` };
  return { color: "green", reason: "NORMAL" };
}

/* ------------------------------------------------------------- FEA / FCA */

/**
 * First time each track enters an FEA inside its altitude band.
 * fea: {kind:'line'|'polygon', pts:[[lat, lon]], altLo, altHi} (feet; 0/0 = any).
 * Returns [{cs, active, t, alt}] sorted by time.
 */
export function feaCrossings(tracks, fea) {
  const lo = fea.altLo || 0, hi = fea.altHi || 99999;
  const out = [];
  for (const tr of tracks) {
    const pts = tr.pts;
    for (let i = 0; i < pts.length; i++) {
      const p = pts[i];
      if (p.alt < lo || p.alt > hi) continue;
      let hit = false;
      if (fea.kind === "polygon") hit = fea.pts.length > 2 && pointInRing(p.lat, p.lon, fea.pts);
      else if (i > 0) {
        const q = pts[i - 1];
        for (let k = 1; k < fea.pts.length && !hit; k++) hit = segmentsCross([q.lat, q.lon], [p.lat, p.lon], fea.pts[k - 1], fea.pts[k]);
      }
      if (hit) {
        out.push({ cs: tr.cs, active: tr.active, t: p.t, alt: p.alt, dep: tr.dep, arr: tr.arr });
        break;
      }
    }
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Count events ({t, active}) into `n` bins of `binMin` from `start`. */
export function binEvents(events, start, binMin, n) {
  const bins = Array.from({ length: n }, () => ({ active: 0, proposed: 0 }));
  for (const e of events) {
    const i = Math.floor((e.t - start) / (binMin * 60e3));
    if (i >= 0 && i < n) bins[i][e.active ? "active" : "proposed"]++;
  }
  return bins;
}

/* ---------------------------------------------------------- playbook / CDR */

/** Plays whose name, area, facilities or route destinations/origins contain `q`. */
export function searchPlays(plays, q) {
  const s = String(q || "").trim().toUpperCase();
  if (!s) return plays;
  return plays.filter(
    (p) =>
      p.name.toUpperCase().includes(s) ||
      String(p.area || "").toUpperCase().includes(s) ||
      (p.facilities || []).includes(s) ||
      (p.routes || []).some((r) => r.dest.split(/\s+/).includes(s) || r.origin.split(/\s+/).includes(s) || r.dest.split(/\s+/).includes(normApt(s))),
  );
}

/**
 * Search CDRs. `byOrig`: {ORIG: {DEST: [[code, depFix, route, navEqp, coordReq, play]]}}.
 * q: {code, orig, dest, fix, route, play}: every field given must match (contains).
 */
export function searchCdrs(byOrig, q = {}) {
  const has = (v, want) => !want || String(v || "").toUpperCase().includes(String(want).toUpperCase().trim());
  const out = [];
  for (const orig in byOrig) {
    if (q.orig && !has(orig, normApt(q.orig)) && !has(orig, q.orig)) continue;
    for (const dest in byOrig[orig]) {
      if (q.dest && !has(dest, normApt(q.dest)) && !has(dest, q.dest)) continue;
      for (const [code, depFix, route, navEqp, coord, play] of byOrig[orig][dest]) {
        if (!has(code, q.code) || !has(depFix, q.fix) || !has(route, q.route) || !has(play, q.play)) continue;
        out.push({ code, orig, dest, depFix, route, navEqp, coord, play });
      }
    }
  }
  return out;
}

/* -------------------------------------------------------------- advisories */

/** Next advisory number for the UTC day: list of {num, at}. */
export function nextAdvisoryNumber(advisories, now) {
  const day = new Date(now).toISOString().slice(0, 10);
  const today = advisories.filter((a) => new Date(a.at).toISOString().slice(0, 10) === day);
  return today.reduce((m, a) => Math.max(m, a.num || 0), 0) + 1;
}

/** Drop empty lines (fields with nothing to say), keep one blank line before EFFECTIVE TIME. */
const finish = (lines) =>
  lines
    .filter((l) => l && !/^[A-Z ]+: *$/.test(l))
    .map((l) => (l.startsWith("EFFECTIVE TIME") ? `\n${l}` : l))
    .join("\n");
const head = (num, fac, now, title) => `ATCSCC ADVZY ${pad(num, 3)} ${fac} ${mmddyyyy(now)} ${title}`;
const wrap = (label, text, width = 68) => {
  const ind = " ".repeat(label.length);
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  for (const w of words) {
    if (cur && (cur + " " + w).length > width - label.length) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? `${cur} ${w}` : w;
  }
  lines.push(cur);
  return lines.map((l, i) => (i ? ind : label) + l).join("\n");
};

/**
 * CDM ground delay program advisory (proposed or actual).
 * m: modelGdp result. o: {num, airport, artcc, now, aar, start, end, scopeText, reason, remarks, proposed}
 */
export function gdpAdvisory(m, o) {
  const apt = o.airport.replace(/^K/, "");
  const lines = [
    head(o.num, `${apt}/${o.artcc || "DCC"}`, o.now, `CDM ${o.proposed ? "PROPOSED " : ""}GROUND DELAY PROGRAM`),
    `CTL ELEMENT: ${apt}`,
    `ELEMENT TYPE: APT`,
    `ADL TIME: ${fmtZ(o.now)}`,
    `DELAY ASSIGNMENT MODE: DAS`,
    `ARRIVALS ESTIMATED FOR: ${ddSlashHhmm(o.start)} - ${ddSlashHhmm(o.end)}`,
    `${o.proposed ? "ANTICIPATED " : ""}PROGRAM RATE: ${o.aar}`,
    wrap("FLIGHTS INCLUDED: ", o.scopeText || "ALL CONTIGUOUS US DEPARTURES"),
    `DELAY ASSIGNMENT TABLE APPLIES TO: ${o.artcc || "ALL"}`,
    `${o.proposed ? "ANTICIPATED " : ""}MAXIMUM DELAY: ${m.maxDelayMin}`,
    `${o.proposed ? "ANTICIPATED " : ""}AVERAGE DELAY: ${m.avgDelayMin}`,
    `FLIGHTS CONTROLLED: ${m.controlled}   EXEMPT: ${m.exempt}`,
    wrap("IMPACTING CONDITION: ", o.reason || "VOLUME / VOLUME"),
    wrap("COMMENTS: ", o.remarks || ""),
    o.proposed ? `USER UPDATES MUST BE RECEIVED BY: ${fmtZ(o.start - 30 * 60e3)}` : "",
    "",
    `EFFECTIVE TIME: ${ddhhmm(o.now)} - ${ddhhmm(o.end)}`,
    `SIGNATURE: ${signature(o.now)}`,
  ];
  return finish(lines);
}

/** CDM ground stop advisory. o: {num, airport, artcc, now, until, facilities, reason, probability, flights} */
export function groundStopAdvisory(o) {
  const apt = o.airport.replace(/^K/, "");
  const lines = [
    head(o.num, `${apt}/${o.artcc || "DCC"}`, o.now, "CDM GROUND STOP"),
    `CTL ELEMENT: ${apt}`,
    `ELEMENT TYPE: APT`,
    `ADL TIME: ${fmtZ(o.now)}`,
    `GROUND STOP PERIOD: ${ddSlashHhmm(o.now)} - ${ddSlashHhmm(o.until)}`,
    wrap("DEP FACILITIES INCLUDED: ", `(MANUAL) ${(o.facilities || ["ALL"]).join(" ")}`),
    o.flights != null ? `FLIGHTS INCLUDED: ${o.flights}` : "",
    `PROBABILITY OF EXTENSION: ${(o.probability || "MEDIUM").toUpperCase()}`,
    wrap("IMPACTING CONDITION: ", o.reason || "WEATHER / THUNDERSTORMS"),
    wrap("COMMENTS: ", o.remarks || ""),
    "",
    `EFFECTIVE TIME: ${ddhhmm(o.now)} - ${ddhhmm(o.until)}`,
    `SIGNATURE: ${signature(o.now)}`,
  ];
  return finish(lines);
}

/** Reroute advisory from a play or a list of routes. o: {num, now, name, area, reason, action, facilities, start, end, routes:[{origin, filters, dest, route}]} */
export function rerouteAdvisory(o) {
  const col = (s, w) => String(s || "").padEnd(w).slice(0, Math.max(w, String(s || "").length));
  const routes = o.routes || [];
  const ow = Math.max(4, ...routes.map((r) => `${r.origin}${r.filters ? " " + r.filters : ""}`.length)) + 2;
  const dw = Math.max(4, ...routes.map((r) => (r.dest || "").length)) + 2;
  const tmi = `RR${o.fac || "DCC"}${pad(o.num, 3)}`;
  return [
    head(o.num, o.fac || "DCC", o.now, `ROUTE ${o.action || "RQD"}/PLAYBOOK`),
    `NAME: ${o.name}`,
    wrap("CONSTRAINED AREA: ", o.area || o.name),
    wrap("REASON: ", o.reason || "WEATHER"),
    wrap("INCLUDE TRAFFIC: ", o.include || "AS SPECIFIED BELOW"),
    wrap("FACILITIES INCLUDED: ", (o.facilities || []).join("/")),
    `FLIGHT STATUS: ALL_FLIGHTS`,
    `VALID: ETD ${ddhhmm(o.start)} TO ${ddhhmm(o.end)}`,
    `TMI ID: ${tmi}`,
    "ROUTES:",
    "",
    `${col("ORIG", ow)}${col("DEST", dw)}ROUTE`,
    `${col("----", ow)}${col("----", dw)}-----`,
    ...routes.map((r) => `${col(`${r.origin}${r.filters ? " " + r.filters : ""}`, ow)}${col(r.dest || "", dw)}${r.route}`),
    "",
    `EFFECTIVE TIME: ${ddhhmm(o.start)} - ${ddhhmm(o.end)}`,
    `SIGNATURE: ${signature(o.now)}`,
  ].join("\n");
}

/**
 * Operations plan. o: {num, now, validFrom, validTo, terminal:[str], enroute:[str],
 * sections:[{title, items:[{when, text}]}], telcon, participation}
 */
export function opsPlanAdvisory(o) {
  const L = [
    head(o.num, "DCC", o.now, "OPERATIONS PLAN"),
    `VALID FOR ${ddhhmm(o.validFrom)} THRU ${ddhhmm(o.validTo)}`,
    "",
    "TERMINAL CONSTRAINTS:",
    ...(o.terminal && o.terminal.length ? o.terminal : ["NONE"]),
    "",
    "ENROUTE CONSTRAINTS:",
    ...(o.enroute && o.enroute.length ? o.enroute : ["NONE"]),
    "",
  ];
  (o.sections || []).forEach((s, i) => {
    L.push(`${i + 1}. ${s.title}`);
    for (const it of s.items) L.push(`${String(it.when || "").padEnd(14)}-${it.text}`);
    L.push("");
  });
  L.push("*** SUBMIT NEW OPERATIONS PLAN AGENDA ITEMS VIA OIS PAGE ***", "");
  L.push(`NEXT PLANNING TELCON: ${ddhhmm(o.telcon)}`);
  L.push(`PARTICIPATION REQUIRED BY: ${o.participation || "ALL CENTERS"}`);
  L.push("");
  L.push(`${ddhhmm(o.validFrom)}-${ddhhmm(o.validTo)}`);
  L.push(`${signature(o.now)}`);
  return L.join("\n");
}

/** A free-text advisory (FYI / informational). */
export function freeAdvisory(o) {
  return [head(o.num, o.fac || "DCC", o.now, (o.title || "INFORMATIONAL").toUpperCase()), "", String(o.text || "").toUpperCase(), "", `SIGNATURE: ${signature(o.now)}`].join("\n");
}
