/**
 * Aircraft List coding that needs some arithmetic (ERAM TI 6110.101, ACL View):
 *  - inappropriate altitude for direction of flight (IAFDOF, yellow altitude)
 *  - not RVSM equipped (coral box)
 *  - boundary crossing: where and when a flight crosses the center's boundary (Boundary Time sort, IAFDOF)
 *  - sort orders (3.2.4)
 *  - hold data (3.1.3.8, 3.2.2)
 * No DOM. Tests: node scripts/test-edst-acl-coding.mjs
 */

const R_NM = 3440.065, RAD = Math.PI / 180;

export function distNm(la1, lo1, la2, lo2) {
  const a = Math.sin(((la2 - la1) * RAD) / 2) ** 2
    + Math.cos(la1 * RAD) * Math.cos(la2 * RAD) * Math.sin(((lo2 - lo1) * RAD) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(a)));
}

export function bearing(la1, lo1, la2, lo2) {
  const y = Math.sin((lo2 - lo1) * RAD) * Math.cos(la2 * RAD);
  const x = Math.cos(la1 * RAD) * Math.sin(la2 * RAD)
    - Math.sin(la1 * RAD) * Math.cos(la2 * RAD) * Math.cos((lo2 - lo1) * RAD);
  return (Math.atan2(y, x) / RAD + 360) % 360;
}

/**
 * Wrong altitude for the direction of flight (IFR). course: magnetic, degrees. fl: flight level (350).
 * East (000-179): odd thousands to FL410, then 450, 490, 530... West (180-359): even thousands to FL400,
 * then 430, 470, 510... Not decided (false): no course, an altitude that isn't whole thousands, or below 3,000 ft.
 */
export function wrongAltitude(course, fl) {
  if (course == null || !Number.isFinite(+course) || fl == null || !Number.isFinite(+fl)) return false;
  fl = +fl;
  if (fl < 30 || fl % 10) return false;
  const east = ((+course % 360) + 360) % 360 < 180;
  const k = fl / 10;
  if (fl <= 410) return east ? k % 2 === 0 : k % 2 === 1;
  return east ? (fl - 450) % 40 !== 0 : (fl - 430) % 40 !== 0;
}

// FAA equipment suffixes with RVSM (AIM Table 5-1-3).
const RVSM_SUFFIX = new Set(["H", "W", "Z", "L"]);

/**
 * Known to have no RVSM approval: ICAO item 10a ("B738/M-SDE2FGHIRWY/LB1") has no W; without it, an FAA suffix
 * ("B738/G") outside H, W, Z, L. Unknown equipment is not flagged.
 */
export function isNonRvsm(icaoType, faaType) {
  const m = String(icaoType || "").toUpperCase().match(/-([A-Z0-9]+)(?:\/|$)/);
  if (m) return !m[1].includes("W");
  const t = String(faaType || "").trim().toUpperCase();
  if (/^[A-Z]\/[A-Z0-9]{2,4}$/.test(t)) return false;      // wake prefix, no suffix
  const s = t.match(/\/([A-Z])$/);
  return !!s && !RVSM_SUFFIX.has(s[1]);
}

/** Any of these flight levels in RVSM airspace (FL290-410). */
export function inRvsm(fls) {
  return (fls || []).some((f) => f != null && +f >= 290 && +f <= 410);
}

const STEP_NM = 5;

/**
 * First crossing of a boundary along a path.
 * from: {lat, lon}; path: [{lat, lon}...] ahead of it; inside(lat, lon) -> true / false / null (unknown).
 * Returns {nm, lat, lon, course (true), leaving} or null when it isn't crossed (it lands inside) or isn't known.
 * leavingOnly: the first time it leaves, even when it starts outside.
 */
export function boundaryCrossing(from, path, inside, { maxNm = 2000, leavingOnly = false } = {}) {
  if (!from || from.lat == null || from.lon == null) return null;
  let was = inside(+from.lat, +from.lon);
  if (was == null) return null;
  let la = +from.lat, lo = +from.lon, nm = 0;
  for (const f of path || []) {
    if (!f || f.lat == null || f.lon == null) continue;
    const la2 = +f.lat, lo2 = +f.lon, d = distNm(la, lo, la2, lo2);
    if (!Number.isFinite(d) || d < 0.1) continue;
    const n = Math.max(1, Math.ceil(d / STEP_NM)), crs = bearing(la, lo, la2, lo2);
    for (let i = 1; i <= n; i++) {
      const u = i / n, y = la + (la2 - la) * u, x = lo + (lo2 - lo) * u;
      const now = inside(y, x);
      if (now !== was) {
        if (!leavingOnly || was) return { nm: nm + d * u, lat: y, lon: x, course: crs, leaving: !!was };
        was = now;
      }
    }
    nm += d; la = la2; lo = lo2;
    if (nm > maxNm) break;
  }
  return null;
}

/** Sort orders of the Sort Menu, and the name in the title bar. */
export const SORTS = {
  acid: "ACID", boundary: "Boundary Time", cstatus: "Conflict Status", ctime: "Conflict Time",
  dest: "Destination", sector: "Sector",
};

/** Soonest conflict of a probe entry: minutes, or Infinity. */
export function conflictTime(e) {
  return (e && e.problems || []).reduce((t, p) => Math.min(t, p.tMin != null ? +p.tMin : Infinity), Infinity);
}

/**
 * Sort a list (new array). ctx: conflict(cs) -> probe entry; boundaryMin(a) -> minutes or null;
 * sector(cs) -> other owner's sector, "" = ours; mine(a) -> true for our own aircraft.
 * Ties, and aircraft without the value, go by callsign (without: last). mineFirst: our aircraft on top.
 */
export function sortAcl(list, key, { mineFirst = false, conflict, boundaryMin, sector, mine } = {}) {
  const c = (a) => (conflict && conflict(a.cs)) || null;
  const val = {
    acid: () => 0,
    boundary: (a) => { const m = boundaryMin ? boundaryMin(a) : null; return m == null ? Infinity : m; },
    ctime: (a) => conflictTime(c(a)),
    cstatus: (a) => { const e = c(a); return !e || e.status ? 3 : e.r ? 0 : e.y ? 1 : e.a ? 2 : 3; },
    dest: (a) => String(a.arr || "\uffff"),
    sector: (a) => String((sector && sector(a.cs)) || ""),
  }[key];
  const cmp = (x, y) => (x < y ? -1 : x > y ? 1 : 0);
  return list.map((a) => ({ a, g: mineFirst && mine && !mine(a) ? 1 : 0, v: val ? val(a) : 0,
    t: key === "cstatus" ? conflictTime(c(a)) : 0 }))
    .sort((x, y) => x.g - y.g || (val ? cmp(x.v, y.v) || cmp(x.t, y.t) || cmp(x.a.cs || "", y.a.cs || "") : 0))
    .map((x) => x.a);
}

export const EFC_WARN_MS = 5 * 60000;

/** EFC "1530" (or 1530) as a time: the 1530 nearest to now (an EFC is never more than 12 h away). null: none. */
export function efcMs(hhmm, now = Date.now()) {
  if (hhmm == null || hhmm === "") return null;
  const s = String(hhmm).padStart(4, "0");
  if (!/^([01]\d|2[0-3])[0-5]\d$/.test(s)) return null;
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +s.slice(0, 2), +s.slice(2));
  if (t - now > 12 * 3600000) t -= 24 * 3600000;
  else if (now - t > 12 * 3600000) t += 24 * 3600000;
  return t;
}

/** "soon" from 5 minutes before the EFC, "past" after it, else "". h.efcAt: ms. */
export function efcState(h, now = Date.now()) {
  if (!h || h.efcAt == null) return "";
  if (now >= h.efcAt) return "past";
  return h.efcAt - now <= EFC_WARN_MS ? "soon" : "";
}

/** Hold data in the Route field: "LUNNI SW RT STD EFC 1530", "LUNNI AS PUBLISHED". */
export function holdText(h) {
  if (!h) return "";
  const out = [h.fix === "PRESENT POSITION" ? "PRESENT POS" : h.fix || ""];
  if (h.pub) out.push("AS PUBLISHED");
  else out.push(h.dir || "", h.turn || "", h.leg || "");
  if (h.efc) out.push("EFC " + String(h.efc).padStart(4, "0"));
  return out.filter(Boolean).join(" ");
}

/**
 * Has the aircraft reached its holding fix? all: the fixes of its route [{name, lat, lon}]; ahead: those still ahead.
 * Within 3 NM of the fix, or past it (on the route but no longer ahead). Present position: yes. A fix that isn't in
 * the route data says nothing.
 */
export function holdReached(h, a, all, ahead) {
  if (!h) return false;
  if (h.fix === "PRESENT POSITION") return true;
  if (!a || a.lat == null || a.lon == null) return false;
  const find = (l) => (l || []).find((x) => String(x.name || "").toUpperCase() === h.fix);
  const f = find(all), p = f && f.lat != null ? f : h;
  if (p.lat != null && p.lon != null && distNm(+a.lat, +a.lon, +p.lat, +p.lon) <= 3) return true;
  return !!f && !find(ahead);
}

/** Filed altitude as a flight level: "350", "FL350", "35000". null: none. */
export function filedFl(v) {
  const n = parseInt(String(v == null ? "" : v).replace(/\D/g, ""), 10);
  if (!(n > 0)) return null;
  return n >= 1000 ? Math.round(n / 100) : n <= 600 ? n : null;
}

/**
 * Does a route change end the hold? tokens: the new route's words; fixes: its fixes when known (else null).
 * hadFix: the fix was written in the old route (a STAR fix isn't, so its absence says nothing).
 */
export function rerouteEndsHold(h, tokens, fixes, hadFix) {
  if (!h) return false;
  if (h.fix === "PRESENT POSITION") return true;
  const has = (l) => (l || []).some((x) => String((x && x.name) || x || "").toUpperCase() === h.fix);
  if (has(tokens) || has(fixes)) return false;
  return !!fixes || !!hadFix;
}
