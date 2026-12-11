/**
 * Approach finals monitor: how many aircraft each final approach controller is
 * working, counted per runway.
 *
 * Geometry: each arrival runway end's extended centerline, from the threshold out
 * FINAL_NM. An airborne arrival is
 *   ON FINAL  inside the final corridor (FINAL_HALF_NM either side, widening a
 *             little with distance), tracking within FINAL_TRACK_DEG of the
 *             runway, below FINAL_MAX_FT;
 *   JOINING   inside the final controller's box (JOIN_HALF_NM either side, out to
 *             FINAL_NM + JOIN_EXTRA_NM, below JOIN_MAX_FT) and heading toward the
 *             runway's side of the field (a base leg or an intercept);
 *   FEEDING   any other arrival inside FEED_NM of the field: it is coming to one
 *             of the finals next (side taken from where it is).
 * Closely spaced parallels (KMCO 36L/36R are 1,500 ft apart) take the aircraft on
 * the nearer centerline.
 *
 * Runway ends are grouped into final controllers by side: ends landing the same
 * way are split at the widest lateral gap (KMCO north flow: 36L/36R west, 35L/35R
 * east). FINAL_SECTORS names them where the SOP does (KMCO G and M).
 *
 * Spacing: aircraft on the same final in order from the threshold; the gap to the
 * one ahead is compared with 3 nm (4 behind a heavy, 6 behind a super), and a
 * gap that is shrinking (more than COMPRESS_KT faster than the one ahead) is flagged
 * before it goes under.
 */

export const FINAL_NM = 20;              // the final box runs this far out from the threshold
export const FINAL_HALF_NM = 1.2;        // half-width of the corridor at the threshold (an ILS localizer is ±1.5 nm at 10 nm)
export const FINAL_WIDEN = 0.04;         // plus this much per nm out
export const FINAL_TRACK_DEG = 35;       // tracking within this of the final course
export const FINAL_MAX_FT = 6000;
export const JOIN_HALF_NM = 6;           // the controller's box either side of the outer centerline
export const JOIN_EXTRA_NM = 5;
export const JOIN_MAX_FT = 9000;
export const FEED_NM = 45;               // arrivals inside this are coming to a final next
export const COMPRESS_KT = 25;
export const BUSY_AT = 4;                // a controller with this many on final + joining is busy
export const SATURATED_AT = 7;           // and with this many, saturated

/* SOP names for the final controllers, by field and side */
export const FINAL_SECTORS = {
  KMCO: { W: "G", E: "M" },
};

const R = Math.PI / 180;
const NM_PER_DEG = 60;

/* local flat coordinates (nm east, nm north) of a point from an origin */
export function toXY(origin, lat, lon) {
  return [(lon - origin[1]) * NM_PER_DEG * Math.cos(origin[0] * R), (lat - origin[0]) * NM_PER_DEG];
}
const angDiff = (a, b) => Math.abs((((a - b) % 360) + 540) % 360 - 180);

/** Wake class from the aircraft type: J super, H heavy, M otherwise. */
export function wakeOf(type) {
  const t = String(type || "").toUpperCase();
  if (/^A38/.test(t) || t === "A225") return "J";
  if (/^(A30|A31|A33|A34|A35|B74|B76|B77|B78|MD11|DC10|IL76|IL96|A124|B52|C5|C17|KC10|K35R|A400)/.test(t)) return "H";
  return "M";
}
/** Minimum gap behind `lead` for `trail` on the same final, nm. */
export function requiredGap(lead, trail) {
  const l = wakeOf(lead), t = wakeOf(trail);
  if (l === "J") return t === "J" ? 4 : 6;
  if (l === "H") return t === "H" || t === "J" ? 4 : 5;
  return 3;
}

/**
 * Runway ends -> final geometry: [{ id, thr: [lat, lon], hdg, ll }] plus each one's
 * position across the flow, grouped into final controllers.
 *   ends  [[id, lat, lon, hdg, lenFt]] (VATSMART st.ends) — thresholds with true headings
 *   arr   arrival runway ids in use (they pick the flow; every end landing that way is laid out, inUse marks these),
 *         or [] to use flowHdg
 *   flowHdg  when arr is empty: the heading of the flow to use (the busiest one is picked by the caller)
 * Returns { finals: [{ id, thr, hdg, side, sector }], sectors: [{ key, name, side, rwys }] }.
 */
export function finalsLayout(ends = [], arr = [], flowHdg = null, airport = "") {
  const all = ends.filter(e => e && e[0] && e[1] != null).map(e => ({ id: e[0], thr: [e[1], e[2]], hdg: e[3] }));
  /* every end landing the flow is drawn and counted (an aircraft lined up on 36R is on 36R even when the ATIS
     only lists 36L), so the arrival runways only pick the flow; inUse marks the ones listed */
  const flows = arr.length ? all.filter(e => arr.includes(e.id)).map(e => e.hdg) : flowHdg != null ? [flowHdg] : [];
  const use = all.filter(e => flows.some(h => angDiff(e.hdg, h) <= 30));
  for (const e of use) e.inUse = !arr.length || arr.includes(e.id);
  if (!use.length) return { finals: [], sectors: [] };
  /* group by landing direction, then split each direction at its widest lateral gap */
  const dirs = [];
  for (const e of use) {
    const d = dirs.find(x => angDiff(x.hdg, e.hdg) <= 30);
    if (d) d.ends.push(e); else dirs.push({ hdg: e.hdg, ends: [e] });
  }
  const origin = use[0].thr;
  const finals = [], sectors = [];
  for (const d of dirs) {
    /* lateral position: distance right of the landing direction */
    const u = [Math.sin(d.hdg * R), Math.cos(d.hdg * R)];
    for (const e of d.ends) { const p = toXY(origin, e.thr[0], e.thr[1]); e.lat = p[0] * u[1] - p[1] * u[0]; }
    d.ends.sort((a, b) => a.lat - b.lat);
    let cut = -1, gap = 0;
    for (let i = 1; i < d.ends.length; i++) {
      const g = d.ends[i].lat - d.ends[i - 1].lat;
      if (g > gap && g > 0.4) { gap = g; cut = i; }
    }
    const groups = cut < 0 ? [d.ends] : [d.ends.slice(0, cut), d.ends.slice(cut)];
    /* name each group by its compass side: left of the landing direction first */
    const sideOf = (grp, i) => {
      if (groups.length === 1) return "";
      const leftDeg = (d.hdg + (i === 0 ? -90 : 90) + 360) % 360;
      return ["N", "E", "S", "W"][Math.round(leftDeg / 90) % 4];
    };
    groups.forEach((grp, i) => {
      const side = sideOf(grp, i);
      const names = FINAL_SECTORS[airport] || {};
      const word = { N: "North", E: "East", S: "South", W: "West" }[side] || "";
      const name = names[side] ? `${names[side]} (${word.toLowerCase()})` : word ? `${word} final` : "Final";
      const key = (side || "F") + Math.round(d.hdg / 10);
      sectors.push({ key, name, side, hdg: d.hdg, rwys: grp.map(e => e.id) });
      for (const e of grp) finals.push({ id: e.id, thr: e.thr, hdg: e.hdg, side, sector: key, lat: e.lat, inUse: e.inUse });
    });
  }
  return { finals, sectors };
}

/** Where an aircraft is relative to one final: { along, cross } nm (along > 0 = out on the approach side). */
export function relToFinal(f, lat, lon) {
  const p = toXY(f.thr, lat, lon), u = [Math.sin(f.hdg * R), Math.cos(f.hdg * R)];
  return { along: -(p[0] * u[0] + p[1] * u[1]), cross: p[0] * u[1] - p[1] * u[0] };
}

/**
 * Classify the airborne arrivals against the finals.
 *   flights  [{ callsign, type, lat, lon, alt, gs, hdg, status }] (VATSMART sit.flights)
 *   aptLL    the field
 * Returns { finals: [{ ...final, on: [ac], joining: [ac] }], sectors: [{ ...sector, on, joining, feeding, total, level }],
 *   feeding: [ac], counts: { on, joining, feeding } } with ac = { callsign, type, wake, alt, gs, hdg, along, cross, rwy,
 *   state, gap, need, tight, compress, etaMin, lat, lon }.
 */
export function classifyFinals(layout, flights = [], aptLL) {
  const finals = layout.finals.map(f => ({ ...f, on: [], joining: [] }));
  const feeding = [];
  for (const fl of flights) {
    if (fl.status !== "AIRBORNE" || fl.lat == null) continue;
    let best = null;
    for (const f of finals) {
      const r = relToFinal(f, fl.lat, fl.lon);
      const half = FINAL_HALF_NM + FINAL_WIDEN * Math.max(0, r.along);
      const aligned = angDiff(fl.hdg || 0, f.hdg) <= FINAL_TRACK_DEG;
      if (r.along > -0.5 && r.along <= FINAL_NM && Math.abs(r.cross) <= half && aligned && (fl.alt || 0) <= FINAL_MAX_FT) {
        if (!best || best.state !== "on" || Math.abs(r.cross) < Math.abs(best.cross)) best = { f, state: "on", ...r };
        continue;
      }
      if (best && best.state === "on") continue;
      /* joining: in the box, low enough, and not flying away from the runway */
      const inBox = r.along > 0 && r.along <= FINAL_NM + JOIN_EXTRA_NM && Math.abs(r.cross) <= JOIN_HALF_NM && (fl.alt || 0) <= JOIN_MAX_FT;
      const away = angDiff(fl.hdg || 0, (f.hdg + 180) % 360) < 60;      // outbound on the downwind is still "feeding"
      if (inBox && !away) {
        const score = Math.abs(r.cross) + Math.max(0, r.along - FINAL_NM);
        if (!best || score < best.score) best = { f, state: "joining", score, ...r };
      }
    }
    const ac = {
      callsign: fl.callsign, type: fl.type || "", wake: wakeOf(fl.type), alt: fl.alt || 0, gs: fl.gs || 0, hdg: fl.hdg || 0,
      lat: fl.lat, lon: fl.lon, eta: fl.eta || null,
    };
    if (best) {
      Object.assign(ac, { along: best.along, cross: best.cross, rwy: best.f.id, sector: best.f.sector, state: best.state });
      ac.etaMin = best.along / Math.max(120, ac.gs || 0) * 60;
      best.f[best.state === "on" ? "on" : "joining"].push(ac);
    } else if (aptLL) {
      const p = toXY(aptLL, fl.lat, fl.lon), dist = Math.hypot(p[0], p[1]);
      if (dist > FEED_NM) continue;
      Object.assign(ac, { state: "feeding", dist });
      /* the sector on its side of the field: the one whose finals are nearest it laterally */
      let s = null, sd = Infinity;
      for (const f of finals) {
        const r = relToFinal(f, fl.lat, fl.lon);
        if (Math.abs(r.cross) < sd) { sd = Math.abs(r.cross); s = f; }
      }
      ac.sector = s ? s.sector : null; ac.rwy = s ? s.id : null;
      feeding.push(ac);
    }
  }
  /* spacing on each final, from the threshold out */
  for (const f of finals) {
    f.on.sort((a, b) => a.along - b.along);
    f.joining.sort((a, b) => a.along - b.along);
    f.on.forEach((ac, i) => {
      if (!i) { ac.gap = null; return; }
      const lead = f.on[i - 1];
      ac.gap = ac.along - lead.along;
      ac.need = requiredGap(lead.type, ac.type);
      ac.tight = ac.gap < ac.need - 0.05;
      ac.compress = !ac.tight && ac.gs - lead.gs > COMPRESS_KT && ac.gap < ac.need + 1.5;
      ac.lead = lead.callsign;
    });
  }
  const sectors = layout.sectors.map(s => {
    const fs = finals.filter(f => f.sector === s.key);
    const on = fs.reduce((n, f) => n + f.on.length, 0), joining = fs.reduce((n, f) => n + f.joining.length, 0);
    const feed = feeding.filter(a => a.sector === s.key).length;
    const total = on + joining;
    return { ...s, on, joining, feeding: feed, total, level: total >= SATURATED_AT ? "sat" : total >= BUSY_AT ? "busy" : "ok",
      tight: fs.reduce((n, f) => n + f.on.filter(a => a.tight).length, 0), compress: fs.reduce((n, f) => n + f.on.filter(a => a.compress).length, 0) };
  });
  const counts = { on: finals.reduce((n, f) => n + f.on.length, 0), joining: finals.reduce((n, f) => n + f.joining.length, 0), feeding: feeding.length };
  return { finals, sectors, feeding, counts };
}

/**
 * The flow in use when no runways are set: the landing direction with the most
 * aircraft lined up on its finals (ties: the first end listed). Returns a heading or null.
 */
export function busiestFlow(ends = [], flights = [], aptLL = null) {
  const dirs = [];
  for (const e of ends) if (!dirs.some(h => angDiff(h, e[3]) <= 30)) dirs.push(e[3]);
  let best = null, bestN = -1;
  for (const h of dirs) {
    const lay = finalsLayout(ends, [], h);
    const c = classifyFinals(lay, flights, aptLL).counts;
    const n = c.on * 2 + c.joining;
    if (n > bestN) { best = h; bestN = n; }
  }
  return best;
}

/** Keep a short history of counts per sector: hist = [{ t, by: { key: total } }], trimmed to keepMin. */
export function pushFinalsHistory(hist, sectors, now, keepMin = 60) {
  const last = hist[hist.length - 1];
  const by = Object.fromEntries(sectors.map(s => [s.key, s.total]));
  if (last && now - last.t < 10000) last.by = by;
  else hist.push({ t: now, by });
  while (hist.length && now - hist[0].t > keepMin * 60000) hist.shift();
  return hist;
}
