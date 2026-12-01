/**
 * Match live flights against the ZDC SOP crossing restriction tables
 * (shared/zdc-sop-data.js). Pure functions — no DOM, no fetch — so
 * scripts/test-zdc-sop-match.mjs can run them under node.
 */
import { ROWS, CONFIGS, DESCEND_VIA } from "./zdc-sop-data.js";
import { AIRCRAFT_ENGINE } from "./mit-monitor.js";

/** Airports within this distance of a "+"/SATS primary count as its satellites. */
export const SAT_RADIUS_NM = 35;
/**
 * Beyond SAT_RADIUS_NM, a "+"/SATS row still applies to a field up to this far from the
 * named airport when the flight's route follows the row's routing ("EWR SATS GVE JAIKE#"
 * for a KMMU flight on the JAIKE STAR). The route, not a guess at which fields the TRACON
 * calls satellites, decides; the distance only keeps an unrelated far-off field out.
 */
export const ROUTE_SAT_RADIUS_NM = 150;

const AIRWAY_RE = /^[JQVTY]\d{1,4}$|^AR\d{1,3}$/;
const STAR_REV_RE = /^([A-Z]{3,5})\d[A-Z]?$/;
const FIX_RE = /^[A-Z]{2,5}$/;
const ANY_RE = /^(ANY|ALL TRANSITIONS|DIRECT)$/;

function icao(id) {
  const s = String(id || "").toUpperCase();
  return s.length === 3 ? "K" + s : s;
}

function haversineNm(a, b) {
  const R = 3440.065, toR = Math.PI / 180;
  const dLat = (b[0] - a[0]) * toR, dLon = (b[1] - a[1]) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a[0] * toR) * Math.cos(b[0] * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(h)));
}

/* ---------------- "For" column ---------------- */

const CLASS_OF = {
  JET: ["jet"], J: ["jet"], TP: ["turboprop"], PN: ["piston"], PROP: ["turboprop", "piston"],
};

/**
 * "DCA+" → {airports:["KDCA"], plus:true}; "EWR SATS" → satsOnly;
 * "PHL N SAT" → satsOnly + dir N; "ISP E" → satsOnly + dir E;
 * "N90" / "CAPE APs" → area around the listed airports.
 */
export function parseFor(forStr, qualifier = "") {
  const s = String(forStr || "").trim();
  const q = String(qualifier || "").toUpperCase().split(/\s+/).filter(Boolean);
  const out = { airports: [], plus: false, area: false, satsOnly: false, dir: null, classes: null, overflight: false };
  for (const part of q) {
    if (part === "O/F") { out.overflight = true; continue; }
    const cls = part.split("/").flatMap(p => CLASS_OF[p] || []);
    if (cls.length) out.classes = [...new Set([...(out.classes || []), ...cls])];
  }
  if (s === "N90") { out.airports = ["KJFK", "KLGA", "KEWR"]; out.plus = true; out.area = true; return out; }
  if (s === "CAPE APs") { out.airports = ["KHYA"]; out.plus = true; out.area = true; return out; }
  const m = s.match(/^([A-Z/]+?)(\+)?(?: (N|S|E))?(?: (SATS?))?$/);
  if (!m) return out;
  out.airports = m[1].split("/").map(icao);
  out.plus = !!m[2];
  if (m[3]) out.dir = m[3];
  if (m[4] || m[3]) { out.satsOnly = true; out.plus = true; }
  return out;
}

/**
 * Does `dest` fall under a parsed For? `geo.ll(icao)` → [lat, lon] | null;
 * `geo.primaries` = every airport named in the tables, so an airport that has
 * its own rows (KADW, KHEF) is never treated as another field's satellite;
 * `geo.satPrimaries` = airports listed with "+"/SATS, and a satellite belongs
 * to the nearest of those.
 * @returns {null | {how: "exact"|"satellite"}}
 */
export function destMatches(pf, dest, geo = {}) {
  const d = icao(dest);
  if (!d) return null;
  if (!pf.satsOnly && pf.airports.includes(d)) return { how: "exact" };
  if (!pf.plus || !geo.ll) return null;
  if (pf.airports.includes(d) && pf.satsOnly) return null;
  if (geo.primaries && geo.primaries.has(d) && !pf.airports.includes(d)) return null;
  const dll = geo.ll(d);
  if (!dll) return null;
  for (const p of pf.airports) {
    const pll = geo.ll(p);
    if (!pll || haversineNm(pll, dll) > SAT_RADIUS_NM) continue;
    if (pf.dir === "N" && !(dll[0] > pll[0])) continue;
    if (pf.dir === "S" && !(dll[0] < pll[0])) continue;
    if (pf.dir === "E" && !(dll[1] > pll[1])) continue;
    // Nearest primary wins (an EWR satellite is not also an LGA satellite).
    if (geo.satPrimaries) {
      const dist = haversineNm(pll, dll);
      let closer = false;
      for (const other of geo.satPrimaries) {
        if (other === p) continue;
        const oll = geo.ll(other);
        if (oll && haversineNm(oll, dll) < dist) { closer = true; break; }
      }
      if (closer) continue;
    }
    return { how: "satellite" };
  }
  return null;
}

/**
 * Can `dest` take a "+"/SATS/area row on its route alone? Not a field with its own rows,
 * and within ROUTE_SAT_RADIUS_NM of a named airport (and on the named side of it).
 */
export function routeDestEligible(pf, dest, geo = {}) {
  const d = icao(dest);
  if (!d || !pf.plus || !geo.ll) return false;
  if (pf.airports.includes(d)) return false;
  if (geo.primaries && geo.primaries.has(d)) return false;
  const dll = geo.ll(d);
  if (!dll) return false;
  return pf.airports.some(p => {
    const pll = geo.ll(p);
    if (!pll || haversineNm(pll, dll) > ROUTE_SAT_RADIUS_NM) return false;
    if (pf.dir === "N" && !(dll[0] > pll[0])) return false;
    if (pf.dir === "S" && !(dll[0] < pll[0])) return false;
    if (pf.dir === "E" && !(dll[1] > pll[1])) return false;
    return true;
  });
}

/** Every airport named in the For column (destMatches' geo.primaries). */
export function primaryAirports(rows = ROWS) {
  const set = new Set();
  for (const r of rows) parseFor(r[1], r[2]).airports.forEach(a => set.add(a));
  return set;
}

/** Airports listed with "+" or SATS (destMatches' geo.satPrimaries). */
export function satellitePrimaries(rows = ROWS) {
  const set = new Set();
  for (const r of rows) {
    const pf = parseFor(r[1], r[2]);
    if (pf.plus && !pf.area) pf.airports.forEach(a => set.add(a));
  }
  return set;
}

/* ---------------- "Routing" column ---------------- */

/**
 * "[HBUDA/THHMP] RAVNN# / ESL TIKEE#" →
 * {alternatives: [[{any:["HBUDA","THHMP"]}, {star:"RAVNN"}], [...]], notes, any, altBand, exceptVia}
 */
export function parseRouting(routing) {
  let s = String(routing || "").trim();
  const notes = [];
  let any = false, altBand = null, exceptVia = null, cond = null;

  s = s.replace(/\(([^)]*)\)/g, (_, inner) => {
    const t = inner.trim().toUpperCase();
    if (ANY_RE.test(t)) { any = true; return " "; }
    const ex = t.match(/^ANY EXCEPT VIA ([A-Z]+)$/);
    if (ex) { any = true; exceptVia = ex[1]; return " "; }
    notes.push(inner.trim());
    if (/^DIRECT/.test(t)) any = true;
    return " ";
  });

  s = s.replace(/\[([^\]]*)\]/g, (_, inner) => {
    const t = inner.trim().toUpperCase();
    if (ANY_RE.test(t)) { any = true; return " "; }
    // Facility status: [ZNY CLSD], [ZNY CLSD/ZBW OPEN], [ZNY CLSD/N90 OPEN].
    if (/^[A-Z0-9]{3} (CLSD|OPEN)(\s*\/\s*[A-Z0-9]{3} (CLSD|OPEN))*$/.test(t)) {
      cond = t.split(/\s*\/\s*/).map(c => { const [fac, st] = c.split(" "); return { fac, open: st === "OPEN" }; });
      notes.push(inner.trim());
      return " ";
    }
    const band = t.match(/^(\d{3})?(-|\+)(\d{3})?$/);
    if (band) {
      altBand = band[2] === "+" ? { min: +band[1] * 100, max: null }
        : { min: band[1] ? +band[1] * 100 : null, max: band[3] ? +band[3] * 100 : null };
      if (band[2] === "-" && band[1] && !band[3]) altBand = { min: null, max: +band[1] * 100 };
      notes.push(`Filed ${inner.trim()}`);
      return " ";
    }
    const fixes = t.split(/\s*\/\s*/);
    if (fixes.every(f => /^[A-Z]{3,5}$/.test(f)) && !fixes.some(f => /^Z[A-Z]{2}$/.test(f)) && t !== "NE" && t !== "SW" && t !== "S" && t !== "A2") {
      return ` ${fixes.join("/")} `;
    }
    notes.push(inner.trim());
    return " ";
  });

  const alternatives = s.split(/\s\/\s/).map(alt => alt.trim().split(/\s+/).filter(Boolean).map(tok => {
    const opts = tok.split("/").filter(Boolean).map(o => {
      if (o.endsWith("#")) return { star: o.slice(0, -1) };
      const rev = o.match(STAR_REV_RE);
      if (rev && /^[A-Z]{3,5}\d$/.test(o)) return { star: rev[1] };
      if (AIRWAY_RE.test(o)) return { airway: o };
      return { fix: o };
    });
    return opts;
  })).filter(a => a.length);

  return { alternatives, notes, any: any && !alternatives.length ? true : any, altBand, exceptVia, cond };
}

/* ---------------- facility staffing ---------------- */

const CTR_PREFIX = {
  ZNY: ["NY", "NYC", "ZNY"], ZBW: ["BOS", "ZBW"], ZDC: ["DC", "WAS", "ZDC"], ZID: ["IND", "ZID"],
  ZTL: ["ATL", "ZTL"], ZJX: ["JAX", "ZJX"], ZOB: ["CLE", "ZOB"], ZMA: ["MIA", "ZMA"], ZHU: ["HOU", "ZHU"],
};
const APP_PREFIX = { N90: ["N90", "NY", "NYC", "JFK", "LGA", "EWR"], TPA: ["TPA"] };

/**
 * Facilities staffed in a VATSIM v3 controllers[] list: a Set of ARTCCs
 * (ZNY, ZBW, ZDC, ZID, ZTL, ZJX, ZOB; any *_CTR) and N90 (NY-area APP/DEP). Observers and ATIS don't count.
 */
export function onlineFacilities(controllers) {
  const on = new Set();
  for (const c of controllers || []) {
    const cs = String((c && c.callsign) || "").toUpperCase();
    const m = cs.match(/^([A-Z0-9]+)(?:_[A-Z0-9]+)*_(APP|DEP|CTR)$/);
    if (!m || (c.facility != null && c.facility < 2)) continue;
    const table = m[2] === "CTR" ? CTR_PREFIX : APP_PREFIX;
    for (const [fac, prefixes] of Object.entries(table)) if (prefixes.includes(m[1])) on.add(fac);
  }
  return on;
}

/* ---------------- flight side ---------------- */

/**
 * Filed route → {tokens, stars (STAR base names), points (name → order, filed
 * tokens then `extraFixes` from route expansion), filed (filed tokens only),
 * pos(name) (where a fix or STAR falls along the route, for ordering)}.
 * `extraFixes` must be in route order (route-engine anchors) for pos() to
 * put expanded fixes such as a STAR's crossing fix in flying order.
 */
export function flightRoutePoints(route, extraFixes = []) {
  const raw = String(route || "").toUpperCase().replace(/[\n\r]/g, " ").split(/\s+/).filter(Boolean);
  const tokens = [];
  for (const t of raw) {
    for (const part of t.split(".")) {
      const tok = part.split("/")[0].replace(/[^A-Z0-9]/g, "");
      if (tok && tok !== "DCT") tokens.push(tok);
    }
  }
  const stars = new Set();
  const points = new Map();
  tokens.forEach((t, i) => {
    const rev = t.match(STAR_REV_RE);
    if (rev) stars.add(rev[1]);
    if (!points.has(t)) points.set(t, i);
  });
  const filed = new Set(points.keys());
  let n = tokens.length;
  for (const f of extraFixes) {
    const k = String(f || "").toUpperCase();
    if (k && !points.has(k)) points.set(k, n++);
  }
  // Route order: the expanded fix list when there is one, else the filed tokens.
  const seq = new Map();
  const ordered = extraFixes.length ? extraFixes.map(f => String(f || "").toUpperCase()) : tokens;
  ordered.forEach((k, i) => { if (k && !seq.has(k)) seq.set(k, i); });
  const len = ordered.length;
  const pos = name => {
    if (seq.has(name)) return seq.get(name);
    const i = tokens.findIndex(t => t === name || (t.match(STAR_REV_RE) || [])[1] === name);
    if (i < 0) return Infinity;
    // A filed token the expansion did not name (a STAR, an airway): scale its
    // place in the filed route onto the expanded route.
    return tokens.length ? (i / tokens.length) * len : i;
  };
  return { tokens, stars, points, filed, pos, routeLen: len };
}

/** "B738" / "H/B744/L" → "jet" | "turboprop" | "piston" | null. */
export function engineClass(type) {
  const parts = String(type || "").toUpperCase().split("/");
  const base = parts.length > 1 && /^[LMHJS]$/.test(parts[0]) ? parts[1] : parts[0];
  return AIRCRAFT_ENGINE[base] || null;
}

/** "35000" / "FL350" / "350" → feet, or null. */
export function cruiseFeet(alt) {
  const s = String(alt || "").toUpperCase().replace(/^FL/, "").replace(/[^0-9]/g, "");
  if (!s) return null;
  const n = +s;
  return n < 1000 ? n * 100 : n;
}

/* ---------------- restriction side ---------------- */

/** "J: BUBBI @ 150" / "AOB FL230 DSDG 210 (J)" → class limit from the restriction text. */
function restrictionClasses(restr) {
  const s = String(restr || "").toUpperCase();
  if (/^J:|\(J\)\s*$/.test(s)) return ["jet"];
  if (/^P:|\(P\)\s*$/.test(s)) return ["turboprop", "piston"];
  return null;
}

/**
 * The crossing fix a restriction names ("BUBBI @ 150" → BUBBI), if any. Also
 * reads the ZJX SOP's wording: "20 NM S of JURDI @ FL240", "Abeam BATTN AOB
 * FL270", "Over or abeam CAPOH @ FL270".
 */
export function restrictionFix(restr) {
  const s = String(restr || "").toUpperCase().replace(/^[JP]:\s*/, "");
  const m = s.match(/^(?:BDRY \()?(?:(?:OVER OR )?ABEAM\s+)?(?:\d+\s*(?:NM)?\s*[NSEW]{1,2}\s+(?:OF\s+)?)?([A-Z]{3,5})(?:\/[A-Z]{3,5})?\)?\s+(?:@|AOB|AT|ABEAM)/);
  if (!m || ["BDRY", "AOB", "DSDG", "ABEAM"].includes(m[1])) return null;
  return m[1];
}

/**
 * Fixes a restriction is crossed at, when it is a plain "FIX[/FIX] @|AOB|AT …"
 * ("JAMIE/EWOOD @ 100" → JAMIE, EWOOD). Empty for boundary, abeam and offset
 * restrictions, which do not need the route to pass the fix.
 */
export function crossingFixes(restr) {
  const s = String(restr || "").toUpperCase().replace(/^[JP]:\s*/, "");
  const m = s.match(/^([A-Z]{3,5}(?:\/[A-Z]{3,5})*)\s+(?:@|AOB\b|AT\b)/);
  if (!m || /^(BDRY|AOB|DSDG|ABEAM|OVER)$/.test(m[1])) return [];
  return m[1].split("/");
}

/** Hide rows handed between two sectors one controller owns in this plan. */
export function rowVisibleInConfig(row, configKey) {
  const cfg = CONFIGS[configKey];
  if (!cfg || !cfg.groups) return true;
  const from = ownerOf(row[0], configKey), to = ownerOf(row[5], configKey);
  return !(to && from === to);
}

/** Owning sector of a sector in a plan ("54" in 3-way → "12"), or null for non-sectors. */
export function ownerOf(sector, configKey) {
  const s = /^\d$/.test(sector) ? "0" + sector : sector;
  if (!/^\d\d$/.test(s)) return null;
  const cfg = CONFIGS[configKey];
  if (!cfg || !cfg.groups) return s;
  for (const [owner, list] of Object.entries(cfg.groups)) if (list.includes(s)) return owner;
  return s;
}

/* ---------------- matching ---------------- */

const parsedCache = new WeakMap();
function parsedRow(row) {
  let p = parsedCache.get(row);
  if (!p) { p = { pf: parseFor(row[1], row[2]), rt: parseRouting(row[3]) }; parsedCache.set(row, p); }
  return p;
}

function scoreAlternative(alt, fp, airwayByNeighbours = false) {
  let matched = 0, filedHits = 0, starReq = 0, starOk = 0, starConflict = false, firstIdx = Infinity;
  // For a row matched on its route alone, an airway in the routing ("PXT V16 ENO") counts
  // as flown when the fixes either side of it are on the route, however the flight got
  // between them. Exact-destination rows keep needing the airway itself (V44 rows are for
  // aircraft filed on V44, not jets on the CAMRN STAR through the same fixes).
  const onRoute = opts => opts.some(o => (o.star ? fp.stars.has(o.star) : fp.points.has(o.fix || o.airway)));
  const viaNeighbours = i => {
    const prev = alt[i - 1], next = alt[i + 1];
    return !!(prev && next && !prev.some(o => o.star || o.airway) && !next.some(o => o.airway) && onRoute(prev) && onRoute(next));
  };
  for (let gi = 0; gi < alt.length; gi++) {
    const opts = alt[gi];
    let hit = false;
    for (const o of opts) {
      if (o.star) {
        if (fp.stars.has(o.star)) {
          hit = true;
          filedHits++;
          firstIdx = Math.min(firstIdx, fp.pos(o.star));
        }
      } else {
        const k = o.fix || o.airway;
        if (fp.points.has(k)) {
          hit = true;
          if (fp.filed.has(k)) filedHits++;
          firstIdx = Math.min(firstIdx, fp.pos(k));
        }
      }
      if (hit) break;
    }
    if (!hit && airwayByNeighbours && opts.every(o => o.airway) && viaNeighbours(gi)) hit = true;
    const isStar = opts.some(o => o.star);
    if (isStar) { starReq++; if (hit) starOk++; }
    if (hit) matched++;
  }
  // A different STAR filed into the same field rules the row out.
  if (starReq && !starOk && fp.stars.size) starConflict = true;
  return { matched, filedHits, total: alt.length, starReq, starOk, starConflict, firstIdx };
}

/**
 * All restriction rows that apply to one flight.
 * @param {{callsign, dep, arr, route, type, altitude}} flight
 * @param {{ll, primaries, satPrimaries, config, extraFixes, rows}} ctx
 * @returns {Array<{row, index, quality:"full"|"partial", how, notes:string[], typeUnknown:boolean, order:number, fix:string|null}>}
 */
export function matchFlight(flight, ctx = {}) {
  const rows = ctx.rows || ROWS;
  const fp = flightRoutePoints(flight.route, ctx.extraFixes || []);
  const cls = engineClass(flight.type);
  const cruise = cruiseFeet(flight.altitude);
  const geo = { ll: ctx.ll, primaries: ctx.primaries, satPrimaries: ctx.satPrimaries };
  const out = [];

  // Pass 1: rows whose destination, aircraft class and altitude band fit.
  const cands = [];
  rows.forEach((row, index) => {
    if (ctx.config && !rowVisibleInConfig(row, ctx.config)) return;
    const { pf, rt } = parsedRow(row);
    // Rows for when a neighbour is closed or open apply only when the live
    // staffing agrees (ctx.facilityOpen); without staffing data they stay.
    if (rt.cond && ctx.facilityOpen && !rt.cond.every(c => ctx.facilityOpen(c.fac) === c.open)) return;
    let how = "exact";
    if (!pf.overflight) {
      const dm = destMatches(pf, flight.arr, geo);
      if (dm) how = dm.how;
      // Not a satellite by distance: a "+"/SATS row can still apply when the route
      // follows its routing (checked in pass 2).
      else if (rt.alternatives.length && routeDestEligible(pf, flight.arr, geo)) how = "route";
      else return;
    }
    const classes = restrictionClasses(row[4]) || pf.classes;
    let typeUnknown = false;
    if (classes) {
      if (cls && !classes.includes(cls)) return;
      if (!cls) typeUnknown = true;
    }
    if (rt.altBand && cruise != null) {
      if (rt.altBand.min != null && cruise < rt.altBand.min) return;
      if (rt.altBand.max != null && cruise > rt.altBand.max) return;
    }
    if (rt.exceptVia && fp.points.has(rt.exceptVia)) return;
    cands.push({ row, index, pf, rt, how, typeUnknown });
  });

  // Pass 2: route fit. A partial match must hit at least one of the fixes that
  // set its routing apart from the other rows on the same STAR (OXMAN vs WOZEE
  // into LINNG#), so a shared STAR alone never pulls in a sibling routing.
  const starAlts = [];
  for (const c of cands) for (const alt of c.rt.alternatives) {
    const stars = alt.flat().filter(o => o.star).map(o => o.star);
    if (stars.length) starAlts.push({ c, alt, stars });
  }
  const names = opts => opts.map(o => o.star || o.fix || o.airway);
  const hasAny = (alt, list) => alt.some(g => names(g).some(n => list.includes(n)));

  for (const c of cands) {
    const { row, index, pf, rt, how, typeUnknown } = c;
    let quality = null, order = Infinity;
    if (!rt.alternatives.length) {
      if (pf.overflight) continue;
      quality = "full";
      order = fp.routeLen;
    } else {
      let best = null;
      for (const alt of rt.alternatives) {
        const sc = scoreAlternative(alt, fp, how === "route");
        if (sc.starConflict) continue;
        const ratio = sc.matched / sc.total;
        // A partial match needs at least one hit on the route as filed, not
        // only on fixes picked up by expanding its airways and STAR.
        let q = sc.matched === sc.total ? "full" : sc.filedHits > 0 && ratio >= 0.5 ? "partial" : null;
        const stars = alt.flat().filter(o => o.star).map(o => o.star);
        // A sibling that is the STAR alone (ROBUC#) names no route to tell apart.
        const sibs = stars.length ? starAlts.filter(s => s.alt !== alt && s.alt.length > 1 && s.stars.some(x => stars.includes(x))) : [];
        const distinct = sibs.length ? alt.filter(g => !sibs.every(s => hasAny(s.alt, names(g)))) : [];
        const filedDistinct = distinct.some(g => names(g).some(n => fp.filed.has(n) || fp.stars.has(n)));
        if (q === "partial" && distinct.length && !distinct.some(g => names(g).some(n => fp.points.has(n) || fp.stars.has(n)))) q = null;
        if (!q) continue;
        if (!best || (q === "full" && best.q !== "full") || (q === best.q && ratio > best.ratio)) {
          best = { q, ratio, idx: sc.firstIdx, stars, hasDistinct: distinct.length > 0, filedDistinct };
        }
      }
      if (!best) continue;
      if (pf.overflight && best.q !== "full") continue;
      // Matched on its route alone: the whole routing has to be flown. Before the route
      // is expanded (no extraFixes) a filed partial keeps it as a candidate.
      if (how === "route" && best.q !== "full" && ctx.extraFixes && ctx.extraFixes.length) continue;
      quality = best.q;
      order = best.idx;
      c.star = best;
    }
    let fix = restrictionFix(row[4]);
    // A restriction crossed at fixes this route never passes (TERKS @ 140 on
    // the OUTLA STAR's other transition) is not this aircraft's. Needs the
    // expanded route, since a STAR's fixes are not in the filed string.
    const xf = crossingFixes(row[4]);
    if (xf.length && ctx.extraFixes && ctx.extraFixes.length) {
      const onRoute = xf.filter(x => fp.pos(x) !== Infinity);
      if (!onRoute.length) continue;
      fix = onRoute[0];
    }
    // Order by where the restriction applies: its crossing fix when the route
    // names it, the end of the route for descend-via, else its routing.
    if (fix && fp.pos(fix) !== Infinity) order = fp.pos(fix);
    else if (/^D\/V/.test(row[4])) order = fp.routeLen + 1;
    out.push({ row, index, quality, how, notes: [...rt.notes], typeUnknown, order, fix, star: c.star || null });
  }

  // When the filed route names the fix that picks one routing onto a STAR
  // (BRIGS JIIMS#), drop sibling routings onto the same STAR that only match
  // through fixes the route expansion added (ZJAAY JIIMS#).
  const filedPick = new Set();
  for (const m of out) if (m.star && m.star.filedDistinct) m.star.stars.forEach(x => filedPick.add(x));
  for (let i = out.length - 1; i >= 0; i--) {
    const st = out[i].star;
    if (st && st.hasDistinct && !st.filedDistinct && st.stars.some(x => filedPick.has(x))) out.splice(i, 1);
  }
  out.forEach(m => { delete m.star; });

  out.sort((a, b) => (a.order - b.order) || (a.quality === b.quality ? 0 : a.quality === "full" ? -1 : 1) || a.index - b.index);
  return orderBySectorChain(out);
}

/**
 * Group rows by giving sector in the order the aircraft meets them: a sector
 * that hands the aircraft to another sector on this list comes before it
 * (59 → 54 → ORF). Unlinked sectors keep route order; a loop falls back to it.
 */
export function orderBySectorChain(rows) {
  const norm = s => (/^\d$/.test(s) ? "0" + s : s);
  const groups = new Map();
  rows.forEach((m, i) => {
    const g = norm(m.row[0]);
    if (!groups.has(g)) groups.set(g, { first: i, rows: [] });
    groups.get(g).rows.push(m);
  });
  if (groups.size < 2) return rows;
  const indeg = new Map([...groups.keys()].map(g => [g, 0]));
  const next = new Map([...groups.keys()].map(g => [g, new Set()]));
  for (const m of rows) {
    const g = norm(m.row[0]), r = norm(m.row[5]);
    if (r !== g && groups.has(r) && !next.get(g).has(r)) { next.get(g).add(r); indeg.set(r, indeg.get(r) + 1); }
  }
  const out = [];
  const left = new Set(groups.keys());
  while (left.size) {
    let pick = null;
    for (const g of left) if (indeg.get(g) === 0 && (!pick || groups.get(g).first < groups.get(pick).first)) pick = g;
    if (!pick) for (const g of left) if (!pick || groups.get(g).first < groups.get(pick).first) pick = g;
    left.delete(pick);
    for (const r of next.get(pick)) indeg.set(r, indeg.get(r) - 1);
    out.push(...groups.get(pick).rows);
  }
  return out;
}

/** Descend-via bottom altitude rows (Ch 5 Sec 2) for the STAR the flight filed. */
export function descendViaFor(flight) {
  const fp = flightRoutePoints(flight.route);
  const arr = icao(flight.arr);
  return DESCEND_VIA.filter(d => {
    if (d.apt !== arr || !fp.stars.has(d.star)) return false;
    if (!d.via) return true;
    const vias = d.via.split("/");
    const hasAnyVia = DESCEND_VIA.some(o => o !== d && o.apt === d.apt && o.star === d.star);
    if (!hasAnyVia) return true;
    return vias.some(v => fp.points.has(v));
  });
}
