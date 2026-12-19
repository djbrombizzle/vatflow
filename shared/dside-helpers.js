// Virtual D-Side helpers beyond the restrictions: how to fix a short gap, sector load, staffing changes, odd behavior,
// the line to say on the landline and the relief briefing. Each has its own switch in the window's OPTIONS.
// Pure (state goes in and comes out). Advice only. Tests: node scripts/test-dside.mjs

import { distNm, inRings, speedOf, CLIMB_FL_PER_MIN } from "./dside-core.js";

export const MAX_SPEED_FIX_KT = 40;       // more than this off one aircraft isn't a realistic speed assignment
export const OFF_ROUTE_NM = 30;           // directs and weather deviations stay well inside this
export const LOAD_STEP_MIN = 5, LOAD_MIN = 30;
export const GONE_MS = 60000;             // missing this long before it counts: feeds skip a beat now and then
export const NOTICE_MS = 15 * 60000;
export const CENTER_NAMES = { ZAB: "ALBUQUERQUE", ZAU: "CHICAGO", ZBW: "BOSTON", ZDC: "WASHINGTON", ZDV: "DENVER", ZFW: "FORT WORTH", ZHU: "HOUSTON",
  ZID: "INDY", ZJX: "JACKSONVILLE", ZKC: "KANSAS CITY", ZLA: "LOS ANGELES", ZLC: "SALT LAKE", ZMA: "MIAMI", ZME: "MEMPHIS", ZMP: "MINNEAPOLIS",
  ZNY: "NEW YORK", ZOA: "OAKLAND", ZOB: "CLEVELAND", ZSE: "SEATTLE", ZTL: "ATLANTA", ZWY: "NEW YORK RADIO", ZAN: "ANCHORAGE", ZHN: "HONOLULU", ZSU: "SAN JUAN" };

const fl = (h) => String(h).padStart(3, "0");
const hhmm = (t) => new Date(t).toISOString().slice(11, 16).replace(":", "");

/** A MIT alert {sep, need, lead, cs, left: minutes until the leader is at the fix or line} -> what would make it. */
export function mitFix(a) {
  const short = a.need - a.sep;
  if (!(short > 0)) return "";
  if (!(a.left >= 1)) return `NEEDS A VECTOR: ${short} NM SHORT`;
  const kt = Math.ceil(short / (a.left / 60) / 10) * 10;
  return kt <= MAX_SPEED_FIX_KT ? `SLOW ${kt} KT NOW TO MAKE IT` : `NEEDS A VECTOR: ${short} NM SHORT`;
}

/* ---------------------------------------------------------------- load */

function at(pr, nm) {
  if (nm > pr.total + 1) return null;                                // landed
  let best = pr.pts[0];
  for (const p of pr.pts) { if (p.d > nm) return nm - best.d < p.d - nm ? best : p; best = p; }
  return best;
}
/** Altitude (hundreds) in `min` minutes: climbing to its level, then 3:1 down to the destination. */
function levelAt(f, pr, min, nm) {
  const top = Math.max(f.cleared ?? f.filed ?? f.alt, f.trend < 0 ? 0 : f.alt);
  const up = f.alt < top && f.trend > 0 ? Math.min(top, f.alt + CLIMB_FL_PER_MIN * min) : f.alt;
  return Math.min(up, Math.max(0, pr.total - nm) * 3 + 20);
}
/**
 * Airborne aircraft per sector now and over the next 30 minutes. ships: [{f, pr}]; areas: [{num, rings, floor, ceiling}] or null.
 * mine: Set of sectors or null. [{name, now, in15, in30, peak, peakAt (minutes)}]: first the total (your sectors together, or the
 * center), then each sector. Aircraft below 11,000 ft are the approach controls'.
 */
export function loadForecast(ships, { areas, mine, inside }) {
  const n = LOAD_MIN / LOAD_STEP_MIN + 1, sec = new Map(), total = Array(n).fill(0);
  for (const { f, pr } of ships) {
    const kt = speedOf(f);
    for (let i = 0; i < n; i++) {
      const min = i * LOAD_STEP_MIN, nm = kt * min / 60, p = at(pr, nm);
      if (!p) break;
      const h = i ? levelAt(f, pr, min, nm) : f.alt;
      if (h < 110) continue;
      const in_ = areas ? areas.filter((a) => h >= (a.floor || 0) && h <= (a.ceiling ?? 600) && inRings(p.lat, p.lon, a.rings)).map((a) => a.num) : [];
      const s = in_[0];
      if (s) { if (!sec.has(s)) sec.set(s, Array(n).fill(0)); sec.get(s)[i]++; }
      if (mine ? s && mine.has(s) : inside(p.lat, p.lon)) total[i]++;
    }
  }
  const row = (name, c) => { const peak = Math.max(...c); return { name, now: c[0], in15: c[3], in30: c[6], peak, peakAt: c.indexOf(peak) * LOAD_STEP_MIN }; };
  return [row(mine ? "YOURS" : "CENTER", total),
    ...[...sec].filter(([s]) => !mine || mine.has(s)).map(([s, c]) => row(s, c)).sort((a, b) => b.peak - a.peak || a.name.localeCompare(b.name))];
}
/** Sectors that will pass `limit`: notices. */
export function loadNotices(rows, limit, now) {
  const list = rows.length > 1 ? rows.slice(1) : rows;
  return list.filter((r) => r.peak >= limit).map((r) => ({ key: `load|${r.name}`, kind: "LOAD",
    text: `${/^\d/.test(r.name) ? "SECTOR " + r.name : r.name}: ${r.now} NOW, ${r.peak}${r.peakAt ? " AT " + hhmm(now + r.peakAt * 60000) : ""}` }));
}

/* ---------------------------------------------------------------- staffing */

/** vNAS controllers -> Map(callsign -> {artcc, sectors}) of the centers in `want`, without `me`. */
export function staffing(controllers, want, me) {
  const m = new Map();
  for (const c of controllers || []) {
    const id = String(c.artccId || "").toUpperCase().replace(/^K(?=Z)/, ""), cs = String((c.vatsimData && c.vatsimData.callsign) || "").toUpperCase();
    if (!want.has(id) || !cs || cs === me) continue;
    const sectors = (c.positions || []).filter((p) => p && p.isActive && p.eramData && p.eramData.sectorId != null).map((p) => String(p.eramData.sectorId).padStart(2, "0"));
    if (sectors.length) m.set(cs, { artcc: id, sectors: [...new Set(sectors)].sort() });
  }
  return m;
}
/**
 * Changes since the last pass. state: {known: Map, gone: Map(callsign -> first missed)} or null (the first look is the baseline).
 * heading(artcc): aircraft going there soon. Returns {state, notices}.
 */
export function staffChanges(state, cur, { artcc, now, heading }) {
  if (!state) return { state: { known: new Map(cur), gone: new Map() }, notices: [] };
  const known = new Map(state.known), gone = new Map(state.gone), notices = [];
  const add = (cs, what, text) => notices.push({ key: `staff|${cs}|${what}|${Math.floor(now / 60000)}`, kind: "STAFF", text, until: now + NOTICE_MS });
  const list = (s) => (s.length ? ` (SECTOR${s.length > 1 ? "S" : ""} ${s.join(" ")})` : "");
  for (const [cs, c] of cur) {
    gone.delete(cs);
    if (!known.has(cs)) add(cs, "open", `${cs} OPENED${list(c.sectors)}`);
    else if (known.get(cs).sectors.join() !== c.sectors.join()) add(cs, "sectors", `${cs} NOW WORKS${list(c.sectors)}`);
    known.set(cs, c);
  }
  for (const [cs, c] of [...known]) {
    if (cur.has(cs)) continue;
    if (!gone.has(cs)) { gone.set(cs, now); continue; }
    if (now - gone.get(cs) < GONE_MS) continue;
    known.delete(cs); gone.delete(cs);
    const left = [...cur.values()].some((x) => x.artcc === c.artcc), n = c.artcc === artcc ? 0 : heading(c.artcc);
    add(cs, "closed", `${cs} CLOSED${list(c.sectors)}${left || c.artcc === artcc ? "" : `: NOBODY LEFT AT ${c.artcc}`}${!left && n ? `, ${n} AIRCRAFT HEADED THERE` : ""}`);
  }
  return { state: { known, gone }, notices };
}

/* ---------------------------------------------------------------- odd behavior */

export const CODES = { 7500: "HIJACK", 7600: "LOST COMM", 7700: "EMERGENCY" };

/** NM from the filed route, or null when it can't be told (no route, near the ends where vectors are normal). */
export function offRoute(f) {
  const a = f.all || [];
  if (a.length < 3) return null;
  const p = a[0], q = a[a.length - 1];
  if (distNm(f.lat, f.lon, p.lat, p.lon) < 60 || distNm(f.lat, f.lon, q.lat, q.lon) < 80) return null;
  const k = Math.cos(f.lat * Math.PI / 180) * 60;
  let best = Infinity;
  for (let i = 1; i < a.length; i++) {
    const x1 = (a[i - 1].lon - f.lon) * k, y1 = (a[i - 1].lat - f.lat) * 60, x2 = (a[i].lon - f.lon) * k, y2 = (a[i].lat - f.lat) * 60;
    const dx = x2 - x1, dy = y2 - y1, len = dx * dx + dy * dy, t = len ? Math.max(0, Math.min(1, -(x1 * dx + y1 * dy) / len)) : 0;
    best = Math.min(best, Math.hypot(x1 + t * dx, y1 + t * dy));
  }
  return best;
}
const brg = (la1, lo1, la2, lo2) => {
  const r = Math.PI / 180, y = Math.sin((lo2 - lo1) * r) * Math.cos(la2 * r);
  const x = Math.cos(la1 * r) * Math.sin(la2 * r) - Math.sin(la1 * r) * Math.cos(la2 * r) * Math.cos((lo2 - lo1) * r);
  return (Math.atan2(y, x) / r + 360) % 360;
};
/** Is it pointed at a later fix of its route (a direct), or at the destination? Then being off the filed line is normal. */
export function headedBack(f, tol = 15) {
  return f.hdg != null && (f.all || []).some((a) => {
    if (distNm(f.lat, f.lon, a.lat, a.lon) < 10) return true;
    const d = Math.abs(brg(f.lat, f.lon, a.lat, a.lon) - f.hdg) % 360;
    return Math.min(d, 360 - d) <= tol;
  });
}
/**
 * Emergency codes (ODD), and aircraft that were on their filed route and have left it by OFF_ROUTE_NM, not towards a later fix
 * (OFFR), in our airspace. ours(f): is it in it now? on: Map(callsign -> {route, off}: the route it was seen on and since when it is off it), kept between passes: one
 * that was never on its filed route has been rerouted without an amendment, which is common and no surprise. Said for 5 minutes.
 */
export function oddAlerts(flights, { ours, on = new Map(), now = 0 }) {
  const out = [];
  for (const f of flights) {
    const d = f.alt >= 180 ? offRoute(f) : null;
    if (d != null && d < 8) on.set(f.callsign, { route: f.route, off: null });
    if (!ours(f)) continue;
    const base = { cat: "ODD", cs: f.callsign, act: 0, at: null, status: "due", src: ["VATSIM FEED"], unsure: false, full: "" };
    if (CODES[f.code]) { out.push({ ...base, key: `code|${f.code}`, top: true, text: `SQUAWKING ${f.code} ${CODES[f.code]}` }); continue; }
    const w = on.get(f.callsign);
    if (!(d != null && d >= OFF_ROUTE_NM && w && w.route === f.route) || headedBack(f)) continue;
    w.off = w.off ?? now;
    if (now - w.off < 5 * 60000) out.push({ ...base, cat: "OFFR", key: "offroute", status: "verify", text: `${Math.round(d)} NM OFF FILED ROUTE`, full: `Filed: ${f.route}` });
  }
  return out;
}
/**
 * Aircraft that vanished from the feed while in our airspace. state: Map(callsign -> {alt, gs, near (NM to destination), at (last seen)}).
 * here: [{callsign, alt, gs, near, ours}]; every: Set of all callsigns in the feed. Returns {state, notices}.
 */
export function disconnects(state, here, every, now) {
  const next = new Map(), notices = [];
  for (const f of here) if (f.ours) next.set(f.callsign, { alt: f.alt, near: f.near, at: now });
  for (const [cs, s] of state || []) {
    if (next.has(cs) || every.has(cs)) continue;
    if (now - s.at < GONE_MS / 2) { next.set(cs, s); continue; }
    if (s.alt < 60 || (s.near != null && s.near < 25 && s.alt < 110)) continue;       // landed
    notices.push({ key: `disc|${cs}|${s.at}`, kind: "ODD", text: `${cs} DISCONNECTED AT ${fl(s.alt)}`, until: now + NOTICE_MS });
  }
  return { state: next, notices };
}

/* ---------------------------------------------------------------- frequency */

const UNICOM = 122.8;
/**
 * In our airspace but not on our frequency, and on it but gone. freqs: {mine: MHz, of(callsign) -> [MHz] or null (not known)}.
 * since(callsign): minutes it has been in our airspace. ours(f), gone(f): NM outside our center or 0.
 */
export function freqAlerts(flights, freqs, { ours, since, gone }) {
  const out = [], same = (a, b) => Math.abs(a - b) < 0.0015;
  for (const f of flights) {
    const l = freqs.of(f.callsign);
    if (!l || !l.length) continue;                                     // not known: say nothing
    const on = l.some((x) => same(x, freqs.mine));
    const base = { cat: "FREQ", cs: f.callsign, act: 0, at: null, src: ["VATSIM FREQUENCIES"], unsure: false, full: "" };
    if (!on && ours(f) && f.alt >= 180 && since(f.callsign) >= 2) {
      const u = l.some((x) => same(x, UNICOM));
      out.push({ ...base, key: "freq|in", status: u ? "due" : "verify", text: `IN YOUR AIRSPACE, ON ${u ? "UNICOM" : l.map((x) => x.toFixed(3)).join(" ")}` });
    } else if (on && gone(f) >= 15) out.push({ ...base, key: "freq|out", status: "due", text: `LEFT YOUR AIRSPACE, STILL ON YOUR FREQUENCY` });
  }
  return out;
}

/* ---------------------------------------------------------------- words */

/** The line to say to ask for an exception. us: {artcc, sector: "78" | ""}. "" when there is nothing to ask. */
export function coordScript(a, us) {
  const who = (id) => CENTER_NAMES[id] ? CENTER_NAMES[id] + (id === "ZWY" ? "" : " CENTER") : id;
  const we = `${CENTER_NAMES[us.artcc] || us.artcc}${us.sector ? " SECTOR " + us.sector : " CENTER"}`;
  const to = a.to ? (/^\d/.test(a.to) ? "SECTOR " + a.to : who(a.to)) : "";
  if (!to) return "";
  if (a.cat === "LOA") return a.off ? "" : `${to}, ${we}, APREQ ${a.cs} AT ${a.cleared != null || a.alt != null ? "FL" + fl(a.cleared ?? a.alt) : "PRESENT ALTITUDE"}`;
  if (a.cat === "RTE") return `${to}, ${we}, APREQ ${a.cs} AS FILED VIA ${a.via}`;
  if (a.cat === "CFR") return `${to}, ${we}, REQUEST RELEASE ${a.cs}, ${a.text.replace(" CALL FOR RELEASE", "")}`;
  if (a.cat === "MIT") return `${to}, ${we}, APREQ ${a.cs} ${a.sep} IN TRAIL OF ${a.lead}`;
  return "";
}

/** The relief briefing as plain text lines. x: {now, artcc, scope, freq, staff: Map, streams, alerts, holds, load, notices} */
export function briefing(x) {
  const out = [`${x.artcc} ${x.scope}${x.freq ? " " + x.freq : ""} - RELIEF BRIEFING ${hhmm(x.now)}Z`];
  const sec = (t, l, none) => { out.push("", t); out.push(...(l.length ? l : [none]).map((s) => "  " + s)); };
  const by = new Map();
  for (const [cs, c] of x.staff || []) { if (!by.has(c.artcc)) by.set(c.artcc, []); by.get(c.artcc).push(`${cs} ${c.sectors.join(" ")}`); }
  sec("ONLINE AROUND YOU", [...by].sort().map(([id, l]) => `${id}: ${l.join(", ")}`), "NOBODY SEEN ON VNAS");
  sec("NTML TO PROVIDE", (x.streams || []).map((s) => `${s.text} ${hhmm(s.startAt)}-${hhmm(s.stopAt)} ${s.to}${s.active ? "" : " (NOT STARTED)"}`), "NONE");
  sec("HOLDS", (x.holds || []).map((h) => `${h.cs} ${h.fix}${h.efc ? " EFC " + h.efc : ""}`), "NONE ENTERED IN THE EDST");
  if (x.load && x.load.length) sec("LOAD", x.load.slice(0, 6).map((r) => `${/^\d/.test(r.name) ? "SECTOR " + r.name : r.name}: ${r.now} NOW, ${r.in15} IN 15, ${r.in30} IN 30`), "");
  sec(`OPEN ITEMS (${(x.alerts || []).length})`, (x.alerts || []).slice(0, 12).map((a) => `${a.cs} ${a.text}`), "NONE");
  if (x.notices && x.notices.length) sec("RECENT", x.notices.map((n) => n.text), "");
  return out.join("\n");
}

/** Most urgent first: emergencies, then what is due within 5 minutes, then the rest of the next 5 minutes, then by time. */
export function rank(alerts) {
  const r = (a) => (a.top ? 0 : a.act <= 5 ? (a.status === "due" ? 1 : 2) : 3);
  return [...alerts].sort((a, b) => r(a) - r(b) || a.act - b.act || a.cs.localeCompare(b.cs));
}
