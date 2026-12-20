// Minimum Vectoring Altitude (MVA) checks for the Approach page: an MSAW-style heads-up when a vectored aircraft is,
// or is about to be, below the MVA. Pure: no DOM, no fetch.
//
// Data: data/mva/<FAC>.json, built by scripts/build-mva-data.mjs from the FAA's public MVA charts (AIXM 5.1,
// aeronav.faa.gov/MVA_Charts/AIXM/). A chart is {fus3, fus5}: FUS3 is the chart for 3 NM radar separation (terminal),
// FUS5 the one for 5 NM. Either can be null. Each sector is {n: name, ft: MVA (feet MSL), r: rings}, where r[0] is
// the outline and r[1..] are holes, each a flat [lon, lat, lon, lat, ...] list without the closing point.
//
// This is a reminder for the controller, not a safety system: the feed's altitude is the pilot's indicated altitude
// and lags, and CRC's own STARS may already show MSAW at some facilities.

// Feed altitudes wander by about this much; less than this below the MVA is not reported.
export const MVA_NOISE_FT = 100;
// Below this ground speed an aircraft is taken as on the ground (taxiing, or a feed glitch).
export const MVA_MIN_GS_KT = 60;
// SOON looks this far ahead, in steps of MVA_STEP_S, along the aircraft's track, speed and vertical speed.
export const MVA_LOOKAHEAD_S = 30;
export const MVA_STEP_S = 10;
// Landing traffic is left out within FINAL_NM of its arrival airport and under FINAL_AGL_FT above it:
// an aircraft on final is below the MVA by design.
export const FINAL_NM = 6;
export const FINAL_AGL_FT = 3000;
// Departures are left out within DEPARTURE_NM of their departure airport (climbing through the MVA after take-off).
export const DEPARTURE_NM = 3;

// ---------------------------------------------------------------------------------------------------------------
// AIXM parsing (used by the build script; here so it can be tested).

const tagRe = (local, flags = "g") => new RegExp(`<(?:[\\w.-]+:)?${local}(\\s[^>]*)?>([\\s\\S]*?)</(?:[\\w.-]+:)?${local}>`, flags);
const firstText = (xml, local) => {
  const m = tagRe(local, "").exec(xml);
  return m ? m[2].trim() : null;
};
const attr = (attrs, name) => {
  const m = new RegExp(`(?:^|\\s)(?:[\\w.-]+:)?${name}="([^"]*)"`).exec(attrs || "");
  return m ? m[1] : null;
};

// Which way round a posList is: "lonlat" or "latlon". The numbers decide when they can (a value over 90 is a
// longitude; in the US hemisphere latitudes are positive and longitudes negative); otherwise the srsName does
// (CRS84 = lon lat, EPSG:4326 = lat lon); otherwise lon lat, the order the FAA files use.
export function detectAxisOrder(nums, srsName = "") {
  let aBig = false, bBig = false, aNeg = true, bPos = true, aPos = true, bNeg = true;
  for (let i = 0; i + 1 < nums.length; i += 2) {
    const a = nums[i], b = nums[i + 1];
    if (Math.abs(a) > 90) aBig = true;
    if (Math.abs(b) > 90) bBig = true;
    if (a >= 0) aNeg = false; else aPos = false;
    if (b <= 0) bPos = false; else bNeg = false;
  }
  if (aBig && !bBig) return "lonlat";
  if (bBig && !aBig) return "latlon";
  if (aNeg && bPos) return "lonlat";
  if (aPos && bNeg) return "latlon";
  if (/EPSG(::|:)4326\b/i.test(srsName)) return "latlon";
  return "lonlat";
}

// posList text -> flat [lon, lat, ...] without a repeated closing point.
function ringOf(text, srsName) {
  const nums = text.trim().split(/\s+/).map(Number);
  if (nums.length < 6 || nums.some((v) => !Number.isFinite(v))) return null;
  const flip = detectAxisOrder(nums, srsName) === "latlon";
  const out = [];
  for (let i = 0; i + 1 < nums.length; i += 2) out.push(flip ? nums[i + 1] : nums[i], flip ? nums[i] : nums[i + 1]);
  const n = out.length;
  if (n >= 4 && out[0] === out[n - 2] && out[1] === out[n - 1]) out.length = n - 2;
  return out.length >= 6 ? out : null;
}

// A ring element (exterior / interior) -> flat ring. posList, or a run of <pos> elements.
function ringIn(xml, srsDefault) {
  const pl = tagRe("posList", "").exec(xml);
  if (pl) return ringOf(pl[2], attr(pl[1], "srsName") || srsDefault);
  const pos = [...xml.matchAll(tagRe("pos"))].map((m) => m[2].trim());
  return pos.length ? ringOf(pos.join(" "), srsDefault) : null;
}

const FEET = { FT: 1, FL: 100, M: 1 / 0.3048 };

// AIXM 5.1 MVA file -> [{n, ft, ref, uom, raw, rings: [outline, ...holes]}], one entry per polygon patch.
// Namespace prefixes differ between files, so everything is matched on local names. `ft` is null when the unit
// is unknown; `ref` is the minimumLimitReference as written (MSL in every FAA file seen so far).
export function parseMvaAixm(xmlText) {
  const out = [];
  for (const m of xmlText.matchAll(tagRe("Airspace"))) {
    const xml = m[2];
    const name = firstText(xml, "name") || "";
    const lim = tagRe("minimumLimit", "").exec(xml);
    const raw = lim ? lim[2].trim() : null;
    const uom = lim ? (attr(lim[1], "uom") || "FT").toUpperCase() : null;
    const val = raw != null && raw !== "" ? Number(raw) : NaN;
    const ft = Number.isFinite(val) && FEET[uom] ? Math.round(val * FEET[uom]) : null;
    const ref = firstText(xml, "minimumLimitReference");
    const srs = attr(/<(?:[\w.-]+:)?Surface(\s[^>]*)?>/.exec(xml)?.[1], "srsName") || "";
    for (const p of xml.matchAll(tagRe("PolygonPatch"))) {
      const ext = tagRe("exterior", "").exec(p[2]);
      const outline = ext && ringIn(ext[2], srs);
      if (!outline) continue;
      const holes = [...p[2].matchAll(tagRe("interior"))].map((h) => ringIn(h[2], srs)).filter(Boolean);
      out.push({ n: name, ft, ref, uom, raw, rings: [outline, ...holes] });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Point in sector.

function inFlatRing(x, y, r) {
  let c = false;
  for (let i = 0, j = r.length - 2; i < r.length; j = i, i += 2) {
    const xi = r[i], yi = r[i + 1], xj = r[j], yj = r[j + 1];
    if (yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) c = !c;
  }
  return c;
}

const boxes = new WeakMap();
function boxOf(s) {
  let b = boxes.get(s);
  if (!b) {
    b = [Infinity, Infinity, -Infinity, -Infinity];
    const r = s.r[0];
    for (let i = 0; i < r.length; i += 2) {
      if (r[i] < b[0]) b[0] = r[i];
      if (r[i + 1] < b[1]) b[1] = r[i + 1];
      if (r[i] > b[2]) b[2] = r[i];
      if (r[i + 1] > b[3]) b[3] = r[i + 1];
    }
    boxes.set(s, b);
  }
  return b;
}

export function inSector(s, lat, lon) {
  const b = boxOf(s);
  if (lon < b[0] || lon > b[2] || lat < b[1] || lat > b[3]) return false;
  if (!inFlatRing(lon, lat, s.r[0])) return false;
  for (let k = 1; k < s.r.length; k++) if (inFlatRing(lon, lat, s.r[k])) return false;
  return true;
}

// The sector containing the point, or null. Where sectors overlap (shared edges, chart errors) the highest MVA wins.
export function mvaAt(sectors, lat, lon) {
  let best = null;
  for (const s of sectors || []) if (inSector(s, lat, lon) && (!best || s.ft > best.ft)) best = s;
  return best;
}

// The FUS3 sector where the point is inside the FUS3 chart, else the FUS5 one: {sector, ft, fus} or null.
export function chartMvaAt(chart, lat, lon) {
  const s3 = mvaAt(chart?.fus3, lat, lon);
  if (s3) return { sector: s3, ft: s3.ft, fus: 3 };
  const s5 = mvaAt(chart?.fus5, lat, lon);
  return s5 ? { sector: s5, ft: s5.ft, fus: 5 } : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Alerts.

const R_NM = 3440.065;
const rad = (d) => (d * Math.PI) / 180;
export function distNm(lat1, lon1, lat2, lon2) {
  const a = Math.sin(rad(lat2 - lat1) / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(rad(lon2 - lon1) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}
// Flat-earth step: fine for the half mile or so SOON looks ahead.
function project(lat, lon, hdg, nm) {
  return [lat + (nm * Math.cos(rad(hdg))) / 60, lon + (nm * Math.sin(rad(hdg))) / (60 * Math.cos(rad(lat)))];
}

// Why a flight is not checked: "ground", "final", "departure", or null when it is.
export function mvaExempt(f, airports = {}) {
  if (f.onGround || !(f.gs >= MVA_MIN_GS_KT)) return "ground";
  const arr = f.arr && airports[f.arr];
  if (arr && distNm(f.lat, f.lon, arr.lat, arr.lon) <= FINAL_NM && f.alt - (arr.elevFt || 0) < FINAL_AGL_FT) return "final";
  const dep = f.dep && airports[f.dep];
  if (dep && distNm(f.lat, f.lon, dep.lat, dep.lon) <= DEPARTURE_NM) return "departure";
  return null;
}

// flights: [{cs, lat, lon, alt (ft MSL), gs (kt), hdg (deg true), vs (ft/min or null), arr, dep, onGround}]
// chart: {fus3, fus5}; opts.airports: {ICAO: {lat, lon, elevFt}} for the final / departure exclusions.
// Returns [{cs, mva, alt, below, sector, fus, kind, in}], BELOW first, then SOON by time:
//   BELOW: now under the MVA by more than MVA_NOISE_FT (below = feet under; in = 0).
//   SOON: will be within MVA_LOOKAHEAD_S (in = seconds; mva / sector / below are at that point, alt is now).
export function mvaAlerts(flights, chart, opts = {}) {
  const airports = opts.airports || {};
  const out = [];
  for (const f of flights || []) {
    if (!Number.isFinite(f?.lat) || !Number.isFinite(f?.lon) || !Number.isFinite(f?.alt)) continue;
    if (mvaExempt(f, airports)) continue;
    const now = chartMvaAt(chart, f.lat, f.lon);
    if (now && f.alt < now.ft - MVA_NOISE_FT) {
      out.push({ cs: f.cs, mva: now.ft, alt: f.alt, below: now.ft - f.alt, sector: now.sector.n, fus: now.fus, kind: "BELOW", in: 0 });
      continue;
    }
    if (!Number.isFinite(f.hdg)) continue;
    const vs = Number.isFinite(f.vs) ? f.vs : 0;
    for (let t = MVA_STEP_S; t <= MVA_LOOKAHEAD_S; t += MVA_STEP_S) {
      const [lat, lon] = project(f.lat, f.lon, f.hdg, (f.gs * t) / 3600);
      const alt = f.alt + (vs * t) / 60;
      const m = chartMvaAt(chart, lat, lon);
      if (m && alt < m.ft - MVA_NOISE_FT) {
        out.push({ cs: f.cs, mva: m.ft, alt: f.alt, below: Math.round(m.ft - alt), sector: m.sector.n, fus: m.fus, kind: "SOON", in: t });
        break;
      }
    }
  }
  return out.sort((a, b) => (a.kind === b.kind ? a.in - b.in || b.below - a.below : a.kind === "BELOW" ? -1 : 1));
}
