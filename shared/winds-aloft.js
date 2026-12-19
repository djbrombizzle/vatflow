/**
 * US winds aloft for enroute ETA adjustment. Fails safe to still air when data unavailable.
 *
 * Source: Open-Meteo pressure-level forecast winds (GFS/HRRR blend) on a grid over the US. It sends
 * CORS headers, so no proxy is needed. The AWC FB wind/temp tables this used to read were
 * discontinued in 2026 with the NAM retirement (the API now answers 400), and the public CORS
 * proxies they needed were down too. parseWindtemp is kept for old FB text (tests, replays).
 */

const OPEN_METEO = "https://api.open-meteo.com/v1/forecast";
/** Pressure level (hPa) -> standard-atmosphere altitude (ft), like the FB table columns. */
export const WIND_LEVELS = [[925, 2500], [850, 5000], [700, 10000], [600, 14000], [500, 18000],
  [400, 24000], [300, 30000], [250, 34000], [200, 39000]];
/** Grid points every 3° lat x 4° lon over the lower 48 (~180 nm apart; lookups reach 600 nm). */
export function windGrid() {
  const pts = [];
  for (let lat = 24; lat <= 48; lat += 3) for (let lon = -124; lon <= -68; lon += 4) pts.push([lat, lon]);
  return pts;
}

export function openMeteoWindsUrl(points) {
  const vars = [];
  for (const [p] of WIND_LEVELS) vars.push(`wind_speed_${p}hPa`, `wind_direction_${p}hPa`);
  return OPEN_METEO + "?latitude=" + points.map(p => p[0]).join(",") +
    "&longitude=" + points.map(p => p[1]).join(",") +
    "&hourly=" + vars.join(",") + "&wind_speed_unit=kn&forecast_hours=1&timezone=GMT";
}

/** Open-Meteo answer (one object, or an array for several points) -> { id: { lat, lon, levels } }. */
export function parseOpenMeteoWinds(json, points) {
  const arr = Array.isArray(json) ? json : [json];
  const out = {};
  arr.forEach((loc, i) => {
    const h = loc && loc.hourly;
    if (!h) return;
    const levels = {};
    for (const [p, ft] of WIND_LEVELS) {
      const spd = h[`wind_speed_${p}hPa`]?.[0], dir = h[`wind_direction_${p}hPa`]?.[0];
      if (spd == null || !isFinite(spd)) continue;
      levels[ft] = spd < 5 ? { dir: null, spd: 0 } : { dir: Math.round(dir) % 360, spd: Math.round(spd) };
    }
    if (!Object.keys(levels).length) return;
    const lat = points?.[i]?.[0] ?? loc.latitude, lon = points?.[i]?.[1] ?? loc.longitude;
    out[`G${lat}${lon}`] = { lat, lon, levels };
  });
  return out;
}

/** The hour an Open-Meteo answer is for, in ms (its times are GMT), or null. */
export function forecastTime(json) {
  const l = Array.isArray(json) ? json[0] : json, t = l && l.hourly && l.hourly.time && l.hourly.time[0];
  const ms = t ? Date.parse(t + (/Z$/.test(t) ? "" : "Z")) : NaN;
  return Number.isFinite(ms) ? ms : null;
}

/** A station's wind at an altitude, between the levels around it: {dir, spd}, or null. dir null: light. */
export function windAtAltitude(levels, altFt) {
  const L = Object.keys(levels || {}).map(Number).sort((a, b) => a - b);
  if (!L.length) return null;
  const hi = L.find((x) => x >= altFt), lo = L.filter((x) => x <= altFt).pop();
  const A = levels[lo != null ? lo : hi], B = levels[hi != null ? hi : lo];
  const k = lo != null && hi != null && hi > lo ? (altFt - lo) / (hi - lo) : 0;
  const uv = (w) => (w.dir == null ? [0, 0] : [w.spd * Math.sin(rad(w.dir)), w.spd * Math.cos(rad(w.dir))]);
  const a = uv(A), b = uv(B), u = a[0] + (b[0] - a[0]) * k, v = a[1] + (b[1] - a[1]) * k, spd = Math.round(Math.hypot(u, v));
  return spd < 5 ? { dir: null, spd } : { dir: Math.round(Math.atan2(u, v) * 180 / Math.PI + 360) % 360 || 360, spd };
}

let windStations = {};
let windInfo = { status: "off", count: 0, time: null };
let windHwCache = {};
let lookupAirport = () => null;

export function bindWindAirportLookup(fn) {
  lookupAirport = fn || lookupAirport;
}

export function getWindInfo() { return { ...windInfo }; }

/** Snapshot of stations with coordinates (id -> { lat, lon, levels }). */
export function getWindStations() {
  const out = {};
  for (const id in windStations) {
    const s = windStations[id];
    out[id] = { lat: s.lat, lon: s.lon, levels: { ...s.levels } };
  }
  return out;
}

/** Nearest FB station to a lat/lon, or null if none within 600 NM. */
export function nearestWindStation(lat, lon) {
  let best = null, bestId = null, bd = 1e9;
  for (const id in windStations) {
    const s = windStations[id];
    const d = gcDist(lat, lon, s.lat, s.lon);
    if (d < bd) { bd = d; best = s; bestId = id; }
  }
  if (!best || bd > 600) return null;
  return { id: bestId, lat: best.lat, lon: best.lon, levels: best.levels, distNm: bd };
}

function rad(d) { return d * Math.PI / 180; }

function gcDist(la1, lo1, la2, lo2) {
  const R = 3440.065;
  const dLa = rad(la2 - la1), dLo = rad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(rad(la1)) * Math.cos(rad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function decodeFB(g) {
  if (!g || !/^\d{4}/.test(g)) return null;
  if (g.slice(0, 4) === "9900") return { dir: null, spd: 0 };
  let dd = parseInt(g.slice(0, 2), 10), ss = parseInt(g.slice(2, 4), 10);
  if (isNaN(dd) || isNaN(ss)) return null;
  if (dd > 36) { dd -= 50; ss += 100; }
  return { dir: (dd * 10) % 360, spd: ss };
}

export function parseWindtemp(text) {
  const stations = {};
  const lines = String(text).split(/\r?\n/);
  let levels = null;
  for (const raw of lines) {
    const line = raw.replace(/\t/g, " ");
    if (/\bFT\b/.test(line) && /\d{4,5}/.test(line)) {
      levels = [];
      let m; const re = /\d{4,5}/g;
      while ((m = re.exec(line))) levels.push({ alt: +m[0], center: m.index + m[0].length / 2 });
      continue;
    }
    if (!levels) continue;
    const idm = line.match(/^\s*([A-Z0-9]{3})\s/);
    if (!idm) continue;
    const lev = {};
    let m; const gre = /\S+/g;
    gre.lastIndex = idm[0].length - 1;
    while ((m = gre.exec(line))) {
      const tok = m[0], center = m.index + tok.length / 2;
      let best = null, bd = 1e9;
      for (const L of levels) {
        const d = Math.abs(L.center - center);
        if (d < bd) { bd = d; best = L; }
      }
      if (best) { const w = decodeFB(tok); if (w) lev[best.alt] = w; }
    }
    if (Object.keys(lev).length) stations[idm[1]] = { levels: lev };
  }
  return stations;
}

export function parseAltFt(a) {
  if (a == null) return 35000;
  const s = String(a).toUpperCase().replace(/[^0-9]/g, "");
  if (!s) return 35000;
  let n = parseInt(s, 10);
  if (n <= 600) n *= 100;
  return n < 1000 ? 35000 : n;
}

function bearingDeg(a1, o1, a2, o2) {
  const y = Math.sin(rad(o2 - o1)) * Math.cos(rad(a2));
  const x = Math.cos(rad(a1)) * Math.sin(rad(a2)) - Math.sin(rad(a1)) * Math.cos(rad(a2)) * Math.cos(rad(o2 - o1));
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function nearestWind(lat, lon, altFt) {
  let best = null, bd = 1e9;
  for (const id in windStations) {
    const s = windStations[id];
    const d = gcDist(lat, lon, s.lat, s.lon);
    if (d < bd) { bd = d; best = s; }
  }
  if (!best || bd > 600) return null;
  let lvl = null, ld = 1e9;
  for (const a in best.levels) {
    const d = Math.abs(+a - altFt);
    if (d < ld) { ld = d; lvl = best.levels[a]; }
  }
  return lvl;
}

/** Mean headwind (kt) along path; + = headwind. */
export function routeHeadwind(points, altFt) {
  if (!points || points.length < 2 || !Object.keys(windStations).length) return null;
  const key = points.map(p => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join("|") + "|" + Math.round(altFt / 1000);
  if (key in windHwCache) return windHwCache[key];
  let sum = 0, cnt = 0;
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i], b = points[i + 1];
    const course = bearingDeg(a[0], a[1], b[0], b[1]);
    const lat = (a[0] + b[0]) / 2, lon = (a[1] + b[1]) / 2;
    const w = nearestWind(lat, lon, altFt);
    if (w && w.dir != null && w.spd) { sum += w.spd * Math.cos(rad(w.dir - course)); cnt++; }
    else if (w && w.spd === 0) cnt++;
  }
  const v = cnt ? sum / cnt : null;
  windHwCache[key] = v;
  return v;
}

/**
 * Full wind vector at a point: { dirDeg, spdKt }, direction the wind blows
 * FROM. Callers solving for true airspeed need this rather than the headwind
 * component below, because any crosswind understates TAS once the cross term
 * is dropped. Null when no station is in range.
 */
export function pointWind(lat, lon, altFt) {
  const w = nearestWind(lat, lon, altFt);
  if (!w) return null;
  if (w.dir == null) return w.spd === 0 ? { dirDeg: 0, spdKt: 0 } : null;
  return { dirDeg: w.dir, spdKt: w.spd };
}

/** Seed stations directly (tests, offline replay). Mirrors seedAirports. */
export function seedWindStations(map) {
  if (!map) return;
  for (const id in map) windStations[id] = map[id];
  windHwCache = {};
  windInfo = { status: "ok", count: Object.keys(windStations).length, time: Date.now() };
}

/** Headwind at a single point along a course (kt). */
export function pointHeadwind(lat, lon, courseDeg, altFt) {
  const w = nearestWind(lat, lon, altFt);
  if (!w || w.dir == null) return w && w.spd === 0 ? 0 : null;
  return w.spd * Math.cos(rad(w.dir - courseDeg));
}

export async function fetchWinds() {
  windInfo.status = "loading";
  const pts = windGrid();
  let out = {}, valid = null;
  try {
    const r = await fetch(openMeteoWindsUrl(pts));
    if (r.ok) {
      const j = await r.json();
      out = parseOpenMeteoWinds(j, pts);
      valid = forecastTime(j);
    }
  } catch (e) { /* still air */ }
  const count = Object.keys(out).length;
  if (count) { windStations = out; windHwCache = {}; }
  // okAt: last good answer. valid: the hour the forecast is for.
  windInfo = { status: count > 0 ? "ok" : "error", count, time: Date.now(), okAt: count ? Date.now() : windInfo.okAt || null, valid: count ? valid : windInfo.valid || null };
  return windInfo;
}

export function effectiveGs(tas, headwind) {
  if (headwind == null) return tas;
  return Math.max(tas * 0.4, Math.min(tas * 1.6, tas - headwind));
}
