/*
 * Cab View (cab-view.html): the pure parts of the 3D out-the-window view, tested by
 * scripts/test-cab-view.mjs. No DOM, no three.js.
 *
 *   localXY(arp)          lat/lon -> metres east (e) / north (n) of the airport reference point
 *   createTrack()         one aircraft's motion between VATSIM feed updates (about every 15 s):
 *                         dead-reckoned from its last position, ground speed and heading, never
 *                         further than HORIZON_S past it, with the jump at each new position
 *                         blended away over BLEND_S so targets don't teleport
 *   createSnapper(lines)  keeps taxiing aircraft on the pavement: the nearest taxiway / runway
 *                         centreline within reach, and its direction
 *   parseMetar(text)      wind, visibility (SM), cloud layers (ft AGL)
 *   sunPosition(ms, lat, lon)   sun elevation / azimuth in degrees (azimuth from true north, clockwise)
 *   aircraftClass(type, callsign)   which simple model draws an ICAO type, and its size in metres
 *   towerEye(icao, data, faaTowers, towers)   where the cab's eye is: lat, lon, metres above the field
 */

export const KT = 0.514444;           // m/s per knot
export const FT = 0.3048;             // m per foot
export const HORIZON_S = { ground: 6, air: 20 };   // how far past a position it is extrapolated
export const BLEND_S = 2.5;           // time constant for blending away the jump at a new position
const GROUND_KT = 45, GROUND_AGL_FT = 150;

export function localXY(arp) {
  const k = Math.cos(arp.lat * Math.PI / 180);
  return {
    toLocal: (lat, lon) => ({ e: (lon - arp.lon) * 111320 * k, n: (lat - arp.lat) * 110540 }),
    toLatLon: (e, n) => ({ lat: arp.lat + n / 110540, lon: arp.lon + e / (111320 * k) })
  };
}

const wrap360 = (d) => ((d % 360) + 360) % 360;
/** Signed smallest difference b - a in degrees (-180, 180]. */
export function angDiff(a, b) { const d = wrap360(b - a); return d > 180 ? d - 360 : d; }

/**
 * Motion of one aircraft. update(fix, now) with fix = {e, n, altFt, gs, hdg, t} (t = when the
 * feed says the position was made, ms); pose(now) -> {e, n, altFt, agl, hdg, pitch, bank, onGround}.
 * elevFt = field elevation (on the ground the model sits on it).
 */
export function createTrack(elevFt) {
  let fix = null, prev = null, vs = 0, turn = 0;
  let off = { e: 0, n: 0, alt: 0, hdg: 0 }, offAt = 0;

  function raw(now) {
    const onGround = fix.gs < GROUND_KT && fix.altFt - elevFt < GROUND_AGL_FT;
    const cap = onGround ? HORIZON_S.ground : HORIZON_S.air;
    const dt = Math.max(0, Math.min(cap, (now - fix.t) / 1000));
    const h = fix.hdg * Math.PI / 180, v = fix.gs * KT;
    return {
      e: fix.e + Math.sin(h) * v * dt,
      n: fix.n + Math.cos(h) * v * dt,
      altFt: onGround ? elevFt : fix.altFt + vs * dt,
      hdg: onGround ? fix.hdg : wrap360(fix.hdg + turn * dt),
      onGround
    };
  }

  function pose(now) {
    if (!fix) return null;
    const r = raw(now);
    const k = Math.exp(-Math.max(0, now - offAt) / 1000 / BLEND_S);
    const e = r.e + off.e * k, n = r.n + off.n * k;
    const altFt = r.onGround ? elevFt : Math.max(elevFt, r.altFt + off.alt * k);
    const hdg = wrap360(r.hdg + off.hdg * k);
    const v = Math.max(fix.gs * KT, 1);
    const pitch = r.onGround ? 0 : Math.max(-12, Math.min(15, Math.atan2(vs * FT, v) * 180 / Math.PI));
    // coordinated turn: tan(bank) = v * omega / g
    const bank = r.onGround ? 0 : Math.max(-30, Math.min(30, Math.atan(v * turn * Math.PI / 180 / 9.81) * 180 / Math.PI));
    return { e, n, altFt, agl: (altFt - elevFt) * FT, hdg, pitch, bank, onGround: r.onGround };
  }

  function update(f, now) {
    const before = fix ? pose(now) : null;
    if (fix && f.t <= fix.t) return;               // the same position again (the feed is often served twice)
    prev = fix; fix = { ...f };
    if (prev) {
      const dt = (fix.t - prev.t) / 1000;
      if (dt >= 3 && dt <= 90) {
        vs = (fix.altFt - prev.altFt) / dt;
        turn = Math.max(-3, Math.min(3, angDiff(prev.hdg, fix.hdg) / dt));
      } else { vs = 0; turn = 0; }
    }
    if (fix.gs < GROUND_KT && fix.altFt - elevFt < GROUND_AGL_FT) { vs = 0; turn = 0; }
    if (before) {
      const r = raw(now);
      const de = before.e - r.e, dn = before.n - r.n;
      // a big jump (a reconnect, a slew) is shown at once, not slid across the field
      if (Math.hypot(de, dn) < 600) off = { e: de, n: dn, alt: before.altFt - r.altFt, hdg: angDiff(r.hdg, before.hdg) };
      else off = { e: 0, n: 0, alt: 0, hdg: 0 };
      offAt = now;
    }
  }

  return { update, pose, get fix() { return fix; } };
}

/**
 * lines = [{p: [e0, n0, e1, n1, ...], w}] (taxiway and runway centrelines, metres; w = width).
 * snap(e, n, hdg) -> {e, n, hdg} on the nearest centreline within w / 2 + 12 m, else null. The
 * heading follows the line in whichever direction is nearer the aircraft's own.
 */
export function createSnapper(lines, cell = 120) {
  const grid = new Map(), segs = [];
  const key = (i, j) => i + "," + j;
  for (const l of lines) {
    const reach = l.w / 2 + 12;
    for (let k = 0; k + 3 < l.p.length; k += 2) {
      const s = { ax: l.p[k], ay: l.p[k + 1], bx: l.p[k + 2], by: l.p[k + 3], reach };
      if (s.ax === s.bx && s.ay === s.by) continue;
      segs.push(s);
      const i0 = Math.floor((Math.min(s.ax, s.bx) - reach) / cell), i1 = Math.floor((Math.max(s.ax, s.bx) + reach) / cell);
      const j0 = Math.floor((Math.min(s.ay, s.by) - reach) / cell), j1 = Math.floor((Math.max(s.ay, s.by) + reach) / cell);
      for (let i = i0; i <= i1; i++) for (let j = j0; j <= j1; j++) {
        const kk = key(i, j);
        if (!grid.has(kk)) grid.set(kk, []);
        grid.get(kk).push(s);
      }
    }
  }
  function snap(e, n, hdg) {
    const list = grid.get(key(Math.floor(e / cell), Math.floor(n / cell)));
    if (!list) return null;
    let best = null, bestD = Infinity;
    for (const s of list) {
      const dx = s.bx - s.ax, dy = s.by - s.ay, L2 = dx * dx + dy * dy;
      const t = Math.max(0, Math.min(1, ((e - s.ax) * dx + (n - s.ay) * dy) / L2));
      const px = s.ax + t * dx, py = s.ay + t * dy, d = Math.hypot(e - px, n - py);
      if (d > s.reach) continue;
      // prefer a line running the way the aircraft points (at a crossing, the one it's on)
      const lh = Math.atan2(dx, dy) * 180 / Math.PI;
      const off = Math.min(Math.abs(angDiff(lh, hdg)), Math.abs(angDiff(lh + 180, hdg)));
      const score = d + off * 0.4;
      if (score < bestD) { bestD = score; best = { e: px, n: py, lh }; }
    }
    if (!best) return null;
    const h = Math.abs(angDiff(best.lh, hdg)) <= 90 ? best.lh : best.lh + 180;
    return { e: best.e, n: best.n, hdg: wrap360(h) };
  }
  return { snap, size: segs.length };
}

function fracSm(s) {
  // "10", "1/2", "1 1/2", "M1/4", "P6"
  s = s.replace(/^[MP]/, "");
  const m = /^(\d+)\s+(\d+)\/(\d+)$/.exec(s);
  if (m) return +m[1] + m[2] / m[3];
  const f = /^(\d+)\/(\d+)$/.exec(s);
  if (f) return f[1] / f[2];
  return +s;
}

/** -> {windDir, windKt, gustKt, visSm, layers: [{cover, ftAgl}], ceilingFt, raw} */
export function parseMetar(text) {
  const raw = String(text || "").trim().split("\n")[0];
  const out = { windDir: null, windKt: null, gustKt: null, visSm: 10, layers: [], ceilingFt: null, raw };
  const w = /\s(\d{3}|VRB)(\d{2,3})(?:G(\d{2,3}))?KT\b/.exec(raw);
  if (w) { out.windDir = w[1] === "VRB" ? null : +w[1]; out.windKt = +w[2]; out.gustKt = w[3] ? +w[3] : null; }
  const v = /\s((?:\d+\s)?[MP]?\d+(?:\/\d+)?)SM\b/.exec(raw);
  if (v) out.visSm = fracSm(v[1]);
  else {
    const m = /\s(\d{4})\s/.exec(raw.replace(/^\S+\s\S+\s/, " "));
    if (m && !/KT/.test(m[1])) out.visSm = m[1] === "9999" ? 10 : +m[1] / 1609.34;
  }
  if (/\sCAVOK\b/.test(raw)) out.visSm = 10;
  const re = /\s(FEW|SCT|BKN|OVC|VV)(\d{3})/g;
  let c;
  while ((c = re.exec(raw))) {
    const L = { cover: c[1], ftAgl: +c[2] * 100 };
    out.layers.push(L);
    if (out.ceilingFt === null && (L.cover === "BKN" || L.cover === "OVC" || L.cover === "VV")) out.ceilingFt = L.ftAgl;
  }
  return out;
}

/** Sun elevation and azimuth (degrees; azimuth clockwise from true north). Good to ~0.5 degree. */
export function sunPosition(ms, lat, lon) {
  const rad = Math.PI / 180;
  const d = ms / 86400000 + 2440587.5 - 2451545.0;
  const g = wrap360(357.529 + 0.98560028 * d) * rad;
  const q = wrap360(280.459 + 0.98564736 * d);
  const L = (q + 1.915 * Math.sin(g) + 0.020 * Math.sin(2 * g)) * rad;
  const eps = (23.439 - 0.00000036 * d) * rad;
  const ra = Math.atan2(Math.cos(eps) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(eps) * Math.sin(L));
  const gmst = wrap360((18.697374558 + 24.06570982441908 * d) * 15);
  const ha = (gmst + lon) * rad - ra;
  const la = lat * rad;
  const el = Math.asin(Math.sin(la) * Math.sin(dec) + Math.cos(la) * Math.cos(dec) * Math.cos(ha));
  const az = Math.atan2(-Math.sin(ha), Math.cos(la) * Math.tan(dec) - Math.sin(la) * Math.cos(ha));
  return { elevation: el / rad, azimuth: wrap360(az / rad) };
}

const CLASSES = {
  heavy:     { len: 64, span: 61, fusD: 6.0, engines: 2, wing: "low",  tail: "normal", prop: false },
  quad:      { len: 70, span: 66, fusD: 6.5, engines: 4, wing: "low",  tail: "normal", prop: false },
  narrow:    { len: 38, span: 35, fusD: 4.0, engines: 2, wing: "low",  tail: "normal", prop: false },
  regional:  { len: 31, span: 27, fusD: 3.0, engines: 2, wing: "low",  tail: "normal", prop: false },
  rearjet:   { len: 33, span: 24, fusD: 3.0, engines: 2, wing: "low",  tail: "t",      prop: false, rear: true },
  turboprop: { len: 24, span: 26, fusD: 2.7, engines: 2, wing: "high", tail: "t",      prop: true },
  bizjet:    { len: 18, span: 17, fusD: 2.0, engines: 2, wing: "low",  tail: "t",      prop: false, rear: true },
  ga:        { len: 8.5, span: 11, fusD: 1.3, engines: 1, wing: "high", tail: "normal", prop: true },
  heli:      { len: 13, span: 11, fusD: 2.0, engines: 0, wing: "none", tail: "normal", prop: false }
};

const TYPE_RULES = [
  ["quad", /^(A34[0-6]|A38\d|A388|B74\d|B74[R-S]|B748|IL96|A124|C5M?|AN22|A400)$/],
  ["heavy", /^(A30[0-9B]|A310|A33\d|A35\d|A35K|B76\d|B77\d|B77[LW]|B78\d|B78X|B779|MD11|DC10|L101|K35R|KC10|C17|A339|A332|A333|A359)$/],
  ["rearjet", /^(MD8\d|MD90|DC9\d?|B712|F100|F70|CRJ\d|CRJX|E135|E145|E35L|E45X|GLF\d|F28)$/],
  ["regional", /^(E1[79]\d|E75[LS]|E170|E175|E190|E195|E290|E295|BCS[13]|RJ\d\d|B461|B462|B463|AJ27|SU95)$/],
  ["narrow", /^(A31\d|A32\d|A19N|A20N|A21N|B73\d|B37M|B38M|B39M|B3XM|B75\d|B72\d|C919|T204|TU54)$/],
  ["turboprop", /^(AT[4-7]\d|AT[4-7][0-9A-Z]|DH8[A-D]|DHC[67]|SF34|JS[34]\d|B190|D328|SW4|C212|CN35|F50|L410|SB20|SH36|C130|C30J)$/],
  ["bizjet", /^(C25[A-C]|C5[0-6][0-9A-Z]?|C6[58]\d?|C68A|C700|C750|CL30|CL35|CL60|GL5T|GL7T|GLEX|GA[5-8]C|E50P|E55P|E545|E550|LJ\d\d|FA\d[0-9X]|F2TH|F900|H25[A-C]|PC24|HDJT|SF50|PRM1|BE40)$/],
  ["heli", /^(H\d\d\d?|EC\d\d\d?|B06|B407|B429|AS\d\d\d?|R22|R44|R66|S76|S92|A109|A119|A139|A169|AW\d\d\d|UH\d\d?|H60|MI8|BK17)$/]
];

/** -> {cls, ...dimensions} for an ICAO type code; airline callsigns with no known type get a narrowbody. */
export function aircraftClass(type, callsign) {
  const t = String(type || "").toUpperCase().replace(/^[HJ]\//, "").replace(/\/.*$/, "").trim();
  for (const [cls, re] of TYPE_RULES) if (re.test(t)) return { cls, ...CLASSES[cls] };
  const airline = /^[A-Z]{3}\d/.test(String(callsign || "").toUpperCase());
  const cls = t ? (airline ? "narrow" : "ga") : (airline ? "narrow" : "ga");
  return { cls, ...CLASSES[cls] };
}

/**
 * The detailed model for an ICAO type (data/models/types, scripts/blender/build-type-models.py), or null.
 * index = data/models/types/index.json: {types: [codes with a file], alias: {code: code with a file}}.
 */
export function typeModelCode(type, index) {
  if (!index) return null;
  const t = String(type || "").toUpperCase().replace(/^[HJ]\//, "").replace(/\/.*$/, "").trim();
  if (!t) return null;
  if ((index.types || []).includes(t)) return t;
  const a = (index.alias || {})[t];
  return a && (index.types || []).includes(a) ? a : null;
}

/** Whether to draw the detailed model: its size on screen, from distance (m) and field of view (deg), over a threshold. */
export function nearDetail(distM, fovDeg, lenM, minPx = 60, viewPx = 900) {
  const px = (lenM / Math.max(1, distM)) / (2 * Math.tan((fovDeg * Math.PI / 180) / 2)) * viewPx;
  return px >= minPx;
}

// tail colours of airlines often seen on VATSIM in the US; data/logos/index.json adds its own per airline
const TAILS = {
  DAL: "#0b2a5b", AAL: "#9aa4ad", UAL: "#1a3c7a", SWA: "#304cb2", JBU: "#0033a0", ASA: "#01426a",
  SKW: "#2c3e50", RPA: "#1f3a63", ENY: "#5c6670", NKS: "#ffd200", FFT: "#2f7d32", AAY: "#f58025",
  FDX: "#4d148c", UPS: "#5f3a1d", BAW: "#0a2240", DLH: "#05164d", AFR: "#002157", KLM: "#00a1de",
  ACA: "#d22630", WJA: "#00aaa5", EDV: "#c8102e", JIA: "#1c3f94", GJS: "#1a3c7a", MXY: "#003c71"
};
/** The tail of an aircraft we can't tie to an airline (private, made up, or not in the lists). */
export const DEFAULT_TAIL = "#2f5f9e";

/** The airline's ICAO code from a callsign ("DAL123" -> "DAL"), or null (registrations, made-up names). */
export function airlineCode(callsign) {
  const m = /^([A-Z]{3})\d/.exec(String(callsign || "").toUpperCase().trim());
  return m ? m[1] : null;
}

export function tailColor(callsign, logos) {
  const p = airlineCode(callsign);
  if (!p) return DEFAULT_TAIL;
  const l = logos && logos.airlines && logos.airlines[p];
  return (l && l.tail) || TAILS[p] || DEFAULT_TAIL;
}

/**
 * The tail logo for a callsign from data/logos/index.json ({airlines: {DAL: {file, w, h, tail, ...}}}), or null:
 * no airline code, or an airline with no logo there (a made-up one keeps the plain default tail).
 * -> {code, url, aspect, tail}
 */
export function tailLogo(callsign, logos, base = "data/logos/") {
  const p = airlineCode(callsign);
  const l = p && logos && logos.airlines && logos.airlines[p];
  if (!l || !l.file || !(l.w > 0) || !(l.h > 0)) return null;
  return { code: p, url: base + l.file, aspect: l.w / l.h, tail: l.tail || TAILS[p] || DEFAULT_TAIL };
}

/**
 * Where a logo goes on a fin: from the fin's vertices (model space: y up, nose toward -z), the logo's
 * width / height and an optional per-airline size. -> {y, z, w, h} (centre and size, metres) or null.
 */
export function finLogoPlace(pos, aspect, size = 1) {
  let y0 = Infinity, y1 = -Infinity;
  for (let i = 1; i < pos.length; i += 3) { if (pos[i] < y0) y0 = pos[i]; if (pos[i] > y1) y1 = pos[i]; }
  const H = y1 - y0;
  if (!(H > 0.3)) return null;
  const chordAt = (y) => {
    const band = H * 0.04;
    let z0 = Infinity, z1 = -Infinity;
    for (let i = 0; i < pos.length; i += 3) {
      if (Math.abs(pos[i + 1] - y) > band) continue;
      if (pos[i + 2] < z0) z0 = pos[i + 2];
      if (pos[i + 2] > z1) z1 = pos[i + 2];
    }
    return z1 > z0 ? [z0, z1] : null;
  };
  // the fin's base is where it leaves the fuselage: skip the lowest part (fillet, dorsal)
  const yc = y0 + H * 0.56;
  const mid = chordAt(yc);
  if (!mid) return null;
  let h = H * 0.5 * size, w = h * aspect;
  const maxW = (mid[1] - mid[0]) * 0.78 * size;
  if (w > maxW) { w = maxW; h = w / aspect; }
  // keep the top inside the (swept, narrower) chord higher up
  const top = chordAt(yc + h / 2);
  if (top && w > (top[1] - top[0]) * 1.05) { w = (top[1] - top[0]) * 1.05; h = w / aspect; }
  const zc = top ? ((mid[0] + mid[1]) / 2 + (top[0] + top[1]) / 2) / 2 : (mid[0] + mid[1]) / 2;
  return { y: yc, z: zc, w, h };
}

/**
 * Where the eye is, first found: the cab's tuned tower list (towers[icao]: floorFtMsl), the
 * airport data's tower (OpenStreetMap: heightM / floorFtMsl), the FAA's nearest control tower
 * within 3 nm ([lat, lon, aglFt, topFtMsl]), else a 30 m mast at the reference point.
 * -> {lat, lon, eyeM (above the field), headingTrue, src}
 */
export function towerEye(icao, data, faaTowers, towers) {
  const e = eyeOf(icao, data, faaTowers, towers);
  // no tuned heading: face the middle of the airport (from a tower at the middle, north)
  if (!e.headingTrue && data && data.arp) {
    const dn = (data.arp.lat - e.lat) * 110540, de = (data.arp.lon - e.lon) * 111320 * Math.cos(e.lat * Math.PI / 180);
    if (Math.hypot(dn, de) > 150) e.headingTrue = Math.round(wrap360(Math.atan2(de, dn) * 180 / Math.PI));
  }
  return e;
}

function eyeOf(icao, data, faaTowers, towers) {
  const elev = data && isFinite(data.elevFt) ? data.elevFt : 0;
  const t = towers && towers[icao];
  const eyeAbove = (floorFtMsl) => Math.max(8, (floorFtMsl - elev) * FT + 1.7);
  const hdg = (data && data.tower && data.tower.headingTrue) || (t && t.headingTrue) || 0;
  if (t && isFinite(t.floorFtMsl)) return { lat: t.lat, lon: t.lon, eyeM: eyeAbove(t.floorFtMsl), headingTrue: t.headingTrue || hdg, src: t.src || "tower list" };
  const ot = data && data.tower;
  if (ot && isFinite(ot.lat)) {
    const eyeM = isFinite(ot.floorFtMsl) && ot.floorFtMsl > elev ? eyeAbove(ot.floorFtMsl) : isFinite(ot.heightM) ? ot.heightM * 0.88 + 1.7 : 30;
    return { lat: ot.lat, lon: ot.lon, eyeM, headingTrue: hdg, src: ot.src || "OpenStreetMap" };
  }
  const arp = data && data.arp;
  if (arp && faaTowers) {
    let best = null, bestD = 3;
    for (const f of faaTowers) {
      const d = Math.hypot((f[0] - arp.lat) * 60, (f[1] - arp.lon) * 60 * Math.cos(arp.lat * Math.PI / 180));
      if (d < bestD) { bestD = d; best = f; }
    }
    // the obstacle height is the top of the tower; the cab floor is a few metres below it
    if (best) return { lat: best[0], lon: best[1], eyeM: Math.max(8, best[2] * FT - 6), headingTrue: hdg, src: "FAA obstacle file" };
  }
  return { lat: arp ? arp.lat : 0, lon: arp ? arp.lon : 0, eyeM: 30, headingTrue: hdg, src: "airport centre" };
}

/** The pilots worth drawing: within nm of the field and below ceilingFt above it. */
export function nearbyPilots(feed, arp, elevFt, nm = 25, aboveFt = 12000) {
  const k = Math.cos(arp.lat * Math.PI / 180);
  return ((feed && feed.pilots) || []).filter((p) => {
    const d = Math.hypot((p.latitude - arp.lat) * 60, (p.longitude - arp.lon) * 60 * k);
    return d <= nm && p.altitude - elevFt <= aboveFt;
  });
}
