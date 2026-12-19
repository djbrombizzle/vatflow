// Virtual D-Side: restrictions from vNAS (the hub's /hub/vnas-restrictions, see vnas-restrictions.js there), for centers without
// SOP / LOA tables of their own. Facilities type these in the vNAS Airspace Manager: sectors, airports, class, altitude and
// location are fields, but the conditions ("South of GRD", "Over CLT", "From ZTL 24") are free text. What isn't understood is
// never dropped in silence: a rule that can't be checked at all has `skip` (the reason, listed in the window), and one with a
// condition we can't read is shown as unsure with that condition.
// Pure functions. Tests: node scripts/test-dside.mjs

import { engineClass } from "./zdc-sop-match.js";
import { distNm, inRings } from "./dside-core.js";

export const APPROACH_NM = 40;              // an approach control's boundary, when the rule names no fix: about this far from the airport
const OVER_NM = 12;                         // "over CLT"
const OWNER_NM = 16;                        // the giving sector has to be this close to where the rule applies

const uniq = (l) => [...new Set(l)];
const pad2 = (s) => (/^\d$/.test(String(s)) ? "0" + s : String(s));
const isCenter = (id) => /^Z[A-Z]{2}$/.test(id || "");
const level = (s) => {
  if (/^LUFL$/i.test(String(s || "").trim())) return 180;                 // lowest usable flight level
  const m = String(s || "").toUpperCase().replace(/,/g, "").match(/^(FL)?\s*(\d{2,5})$/);
  if (!m) return null;
  const n = +m[2], h = m[1] || n < 1000 ? n : Math.round(n / 100);
  return h >= 10 && h <= 600 ? h : null;
};
const f3 = (h) => String(h).padStart(3, "0");

/* ---------------------------------------------------------------- one vNAS restriction -> a rule */

/** altitudeRestriction -> {op, fl, say?, soft?, any?: [levels]} or null. soft: on the way there at the fix, not level at it. */
export function vnasAlt(a) {
  if (!a) return null;
  const v = (a.altitudes || []).map(level), [x, y] = v;
  if (a.type === "DescendingVia") return { op: "via", fl: null };
  if (!v.length || v.some((n) => n == null)) return null;
  switch (a.type) {
    case "At": return { op: "at", fl: x };
    case "AtOrBelow": return { op: "aob", fl: x };
    case "AtOrAbove": return { op: "aoa", fl: x };
    case "AtOrBelowDescendingTo": return y == null ? { op: "aob", fl: x } : { op: "aob", fl: x, say: `AOB ${f3(x)}, DESCENDING ${f3(y)}` };
    case "DescendingTo": return { op: "aob", fl: x, say: `DESCENDING ${f3(x)}`, soft: true };
    case "ClimbingTo": return { op: "aob", fl: x, say: `CLIMBING ${f3(x)}` };
    case "AtOrAboveClimbingTo": return y == null ? { op: "aoa", fl: x } : { op: "aob", fl: y, say: `AOA ${f3(x)}, CLIMBING ${f3(y)}` };
    case "Between": return y == null ? null : { op: "aob", fl: Math.max(x, y), say: `${f3(Math.min(x, y))} TO ${f3(Math.max(x, y))}` };
    case "AnyOf": return { op: "at", fl: Math.max(...v), any: v, say: `AT ${v.map(f3).join(" OR ")}` };
    default: return null;
  }
}

const DIRS = { N: [1, 0], S: [-1, 0], E: [0, 1], W: [0, -1] };
const DIR = "(N|S|E|W)(?:ORTH|OUTH|AST|EST)?";

function place(t) {
  t = t.replace(/\(.*?\)/g, " ").replace(/\s+/g, " ").trim();
  if (/^[A-Z]{3}$|^[A-Z]{5}$/.test(t)) return { fix: t };
  if (/\b(?:APP|APCH|APPROACH|TRACON) (?:BOUNDARY|BDRY)$/.test(t)) return { bdry: true };
  let m = t.match(/^([A-Z]{3}) (\d{1,3}) ?DME$/);
  if (m) return { fix: m[1], nm: +m[2], dir: "" };
  m = t.match(/^(\d{1,3})\s*(?:NM|MILES?)?\s*(?:FROM\s+|(NORTH|SOUTH|EAST|WEST|[NS][EW]|[NSEW])\s+(?:OF\s+)?)?([A-Z]{3}|[A-Z]{5}|K[A-Z]{3})$/);
  return m ? { fix: m[3], nm: +m[1], dir: m[2] ? (m[2].length > 2 ? m[2][0] : m[2]) : "" } : null;
}
/**
 * "OZZZI" -> {fix}; "35NM FROM CAE", "80NM S OF BNA", "75 NE EEN", "GQO 30 DME" -> {fix, nm, dir}; "BOUNDARY" / "TCP" -> {bdry: true};
 * "TROYZ or 40 NE BAL" -> the first, with the others in `or`. null when any part of it isn't understood.
 */
export function vnasWhere(l) {
  if (!l) return null;
  if (l.type !== "Fix") return { bdry: true };
  const all = String(l.location || "").toUpperCase().split(/\/|\bOR\b/).map(place);
  return all.some((x) => !x) ? null : all.length > 1 ? { ...all[0], or: all.slice(1) } : all[0];
}

// Words that look like a navaid or a fix.
const WORDS = new Set("ALL ANY AND FOR THE OFF OUT VIA AOA AOB NOT ALT RWY SAT MIT NON LOW DME APP DEP ARR USE NORTH SOUTH UNDER ABOVE BELOW STARS AREAS OTHER TRACK ROUTE PROPS FIXES LEVEL".split(" "));
const CODE = /^(?:[A-Z]{3}[\d#]?|[A-Z]{5}[\d#]?|[A-Z]{1,2}\d{1,3}|K[A-Z]{3})$/;
/** One alternative of a coded route -> its parts ("GRAYT#/LAYKS#": either), or null when it isn't one. */
function coded(alt, loose) {
  let t = alt.replace(/\b(DCT|DEST(?:INATION)?|DEPARTURES|ARRIVALS)\b/g, " ").replace(/^\s*VIA\s+/, "").replace(/\b([A-Z]{3}|[A-Z]{5})((?:\/(?:[A-Z]{3}|[A-Z]{5}))*) STAR\b/g, (m, a, b) => (a + b).split("/").map((x) => x + "#").join("/"))
    .replace(/# STAR\b/g, "#").split(/[.\s]+/).filter(Boolean);
  if (!loose && t.some((x) => x.split("/").some((y) => !CODE.test(y) || WORDS.has(y)))) return null;
  return t.map((x) => x.split("/").map((y) => y.replace(/^([A-Z]{3}|[A-Z]{5})\d$/, "$1#")).join("/"));       // ROLLN2: any revision
}
/** Is a part of a coded route in the filed route? tokens: Set of its fixes, airways, procedures and airports. */
export function routeHas(tokens) {
  const one = (t) => (t.endsWith("#") ? [...tokens].some((x) => x.length === t.length && x.startsWith(t.slice(0, -1)) && /\d$/.test(x)) : tokens.has(t));
  return (t) => t.split("/").some(one);
}

/**
 * The free-text "route" of a rule -> {any: [[parts], ...alternatives], tests: [{kind, ...}], rest: what isn't understood}.
 * A coded route ("..IRQ.OSPRI#", "GNDLF#, HOBBT#", "ALB GDM V431 LOBBY", "KKILR STAR") must be in the filed route.
 */
export function vnasCondition(text) {
  const out = { any: [], tests: [], rest: "" };
  let s = ` ${String(text || "").toUpperCase().replace(/(\d),(\d{3})/g, "$1$2").replace(/\s+/g, " ").trim()} `;
  if (/^ (ALL|GENERAL|DCT|AS FILED|DIRECT DESTINATION|DEPARTURES|ARRIVALS|.*\bDEST) $/.test(s)) return out;
  if (/^ (?:K[A-Z]{3})(?:, ?K[A-Z]{3})* $/.test(s)) { out.tests.push({ kind: "land", at: s.trim().split(/, ?/) }); return out; }
  // Not filed on that STAR, or on none. Whether the flight couldn't take it we can't tell, so it stays unsure.
  const un = s.match(/^ (?:UNABLE|NOT ON|NON) (?:([A-Z]{3}|[A-Z]{5})#? )?STAR $/);
  if (un) { out.tests.push({ kind: "lacks", proc: un[1] ? un[1] + "#" : "" }); return out; }
  const alts = s.split(/,|\bOR\b| \/ /).filter((x) => x.trim()), loose = /#|\.\./.test(s), parts = alts.map((x) => coded(x, loose));
  if (parts.length && parts.every((x) => x && x.length)) { out.any = parts; return out; }
  s = s.replace(/(\d) ?FT\b/g, "$1");
  const eat = (re, fn) => { s = s.replace(re, (...m) => { fn && fn(m); return " "; }); };
  // The sector it comes from is a field of its own. "Landing" isn't: a departure rule lists where the flight leaves from.
  eat(/\bFROM Z[A-Z]{2} ?(?:AREA )?\d{1,2}(?:\/\d{1,2})*\b/g);
  eat(/\bLANDING ((?:K[A-Z0-9]{3}|[A-Z]\d{2}|\d[A-Z]\d)(?:(?:, ?| )(?:K[A-Z0-9]{3}|[A-Z]\d{2}|\d[A-Z]\d))*) /g, (m) => out.tests.push({ kind: "land", at: m[1].split(/[, ]+/) }));
  eat(/\b(AOA|AOB|AT OR ABOVE|AT OR BELOW|ABOVE|BELOW|ALT ?≥|≥|ALT ?≤|≤) ?(FL ?\d{3}|\d{2,5})/g, (m) => {
    const h = level(m[2].replace(" ", "")); if (h) out.tests.push({ kind: "alt", up: /AOA|ABOVE|≥/.test(m[1]), fl: h });
  });
  eat(/\b(\d{4,5}) AND (ABOVE|BELOW)\b/g, (m) => out.tests.push({ kind: "alt", up: m[2] === "ABOVE", fl: level(m[1]) }));
  eat(new RegExp(`\\b(?:OVER|ON|AT) (?:AND|OR) ${DIR} OF ([A-Z]{3}|[A-Z]{5}) (?!LINE|-)`, "g"), (m) => out.tests.push({ kind: "side", dir: m[1], fix: m[2], over: true }));
  eat(new RegExp(`\\b(?:ROUTED |TRANSITIONING |LANDING )?${DIR} OF ([A-Z]{3}|[A-Z]{5}) (?!LINE|-)`, "g"), (m) => out.tests.push({ kind: "side", dir: m[1], fix: m[2] }));
  eat(/\b(?:ROUTED )?(?:OVER|OVERFLYING) ([A-Z]{3}|[A-Z]{5}) /g, (m) => out.tests.push({ kind: "over", fix: m[1] }));
  eat(/\b([VQJT]\d{1,3}) /g, (m) => { if (!/\bOF |BETWEEN/.test(s)) out.any.push([m[1]]); else out.rest += m[1] + " "; });
  out.rest = (out.rest + s).replace(/\bAND\b|[,()]/g, " ").replace(/\s+/g, " ").trim();
  if (out.rest) out.rest = String(text).toUpperCase().trim();
  return out;
}

const RNAV = new Set([..."YCIVSGREFLZ"]);
/** Filed equipment suffix: true RNAV, false not, null unknown. */
function isRnav(type) { const m = String(type || "").toUpperCase().match(/\/([A-Z])$/); return m ? RNAV.has(m[1]) : null; }

/** Does the class list fit? true, false, or null (type not known). */
export function vnasClass(list, type) {
  const want = new Set(list || []);
  const nav = want.has("Rnav") !== want.has("NonRnav") ? isRnav(type) : undefined;
  if (nav !== undefined && nav !== null && nav !== want.has("Rnav")) return false;
  if (nav === null && !want.has("Rnav")) return null;                                // nearly everyone on VATSIM is RNAV
  const eng = [["Jets", "jet"], ["Turboprops", "turboprop"], ["Hptps", "turboprop"], ["Props", "piston"]].filter(([k]) => want.has(k)).map(([, v]) => v);
  if (!eng.length) return true;
  const c = engineClass(type);
  return c == null ? null : eng.includes(c === "prop" ? "piston" : c);
}

/** Airport group names, as different people type them: "KDTW Sats" / "DTW Satellites". */
const groupKey = (n) => String(n || "").toUpperCase().replace(/\bSATELLITES\b/g, "SATS").replace(/\s+/g, " ").trim().replace(/^K(?=[A-Z]{3}\b)/, "");
export const groupMap = (list) => new Map((list || []).map((g) => [groupKey(g.name), g.airportIds]));
const ids = (a) => { const x = String(a).toUpperCase().trim(); return /^[A-Z]{3}$/.test(x) ? [x, (x[0] === "Y" ? "C" : "K") + x] : [x]; };

/** One restriction of center `artcc` -> a rule; with `skip` when it can't be checked. groups: Map(NAME -> airports). */
export function vnasRule(r, artcc, groups) {
  const alt = vnasAlt(r.altitudeRestriction), where = vnasWhere(r.locationRestriction), cond = vnasCondition(r.route);
  const list = r.applicableAirports || [], airports = new Set();
  const label = [], put = (l) => l.forEach((x) => ids(x).forEach((y) => airports.add(y)));
  for (const a of list) {
    const id = String(a).toUpperCase().replace(/\s+/g, " ").trim(), g = groups.get(groupKey(id)), one = id.replace(/\+$/, "");
    if (g) put(g);
    else if (/^(?:[A-Z0-9]{3,4})$/.test(one)) put([one]);
    else if (/ OVERFLIGHTS$/.test(id) && /^K?[A-Z]{3} /.test(id)) cond.tests.push({ kind: "over", fix: id.split(" ")[0].slice(-3) });
    else if (!/ALTITUDE RESTRICTIONS$/.test(id)) label.push(id);
  }
  // "S46 Arrivals": which airports is in the rule's own group ("Paine/Seattle Area Arrivals", "MARNR#"), or in its route ("KSEA, KBFI").
  if (label.length && !airports.size && r.flightType !== "Overflights") {
    const gn = String(r.groupName || "").toUpperCase().trim(), g = groups.get(groupKey(gn)) || groups.get(groupKey(gn + " STAR")), land = cond.tests.find((t) => t.kind === "land");
    if (g) put(g); else if (land) put(land.at);
    if (airports.size && /^[A-Z]{3,5}#$/.test(gn) && !cond.any.length) cond.any.push([gn]);
  }
  const to = r.requestingFacilityId, ty = r.flightType;
  const rule = { id: r.id, from: (r.owningSectorIds || []).map(pad2), to, toSectors: (r.requestingSectorIds || []).map(pad2), alt, where, cond, airports,
    dir: ty === "Departures" ? "dep" : ty === "Overflights" ? "over" : "arr", types: r.applicableAircraftTypes || [], flows: r.applicableFlows || [],
    text: [list.join(" "), r.route, r.locationRestriction && (r.locationRestriction.location || r.locationRestriction.type), altText(r.altitudeRestriction),
      r.speedRestriction && (r.speedRestriction.speeds || []).join("-") + " KT", r.routeRestriction && r.routeRestriction.route,
      ...(r.notes || []).map((n) => n.message)].filter(Boolean).join(" · ") };
  const skip = r.owningFacilityId !== artcc ? "other" : !r.altitudeRestriction ? "no altitude"
    : !alt ? (/bound$/.test(r.altitudeRestriction.type) ? "direction of flight" : "altitude not understood")
    : r.locationRestriction && !where ? "location not understood: " + r.locationRestriction.location
    : label.length && !airports.size ? "airports not known: " + label.join(", ")
    : !airports.size && rule.dir !== "over" ? "no airport"
    : "";
  return skip ? { ...rule, skip } : rule;
}
function altText(a) {
  if (!a) return "";
  const r = vnasAlt(a);
  return r ? r.say || (r.op === "via" ? "DESCEND VIA" : `${r.op === "at" ? "AT" : r.op.toUpperCase()} ${f3(r.fl)}`) : String(a.type).replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase();
}

/** The hub's answer -> {rules, skipped: [{text, why}], other, at}. `other`: rules another facility has to meet. */
export function vnasRules(j) {
  const groups = groupMap(j.airportGroups);
  const all = (j.restrictions || []).map((r) => vnasRule(r, j.artcc, groups));
  return { rules: all.filter((r) => !r.skip), skipped: all.filter((r) => r.skip && r.skip !== "other" && r.skip !== "no altitude").map((r) => ({ text: r.text, why: r.skip, from: r.from, to: r.to })),
    noAlt: all.filter((r) => r.skip === "no altitude").length, other: all.filter((r) => r.skip === "other").length, at: j.lastUpdatedAt || null, stale: !!j.stale };
}

/* ---------------------------------------------------------------- rules x one flight */

const near = (pr, d) => pr.pts.reduce((b, p) => (Math.abs(p.d - d) < Math.abs(b.d - d) ? p : b), pr.pts[0]);
const closest = (pts, ll) => pts.reduce((b, p) => { const d = distNm(p.lat, p.lon, ll[0], ll[1]); return d < b.nm ? { p, nm: d } : b; }, { p: null, nm: Infinity });

/** Is the condition true for this flight? true, false, or null (can't tell). path: the whole route, sampled; has: routeHas. */
export function condHolds(t, f, path, resolve, has) {
  if (t.kind === "lacks") return (t.proc ? has(t.proc) : /(?:^|[\s.])[A-Z]{3,5}\d\s*$/.test(String(f.route || "").toUpperCase())) ? false : null;
  if (t.kind === "land") return t.at.includes(f.arr);
  if (t.kind === "alt") { const h = f.filed ?? f.alt; return t.up ? h >= t.fl : h <= t.fl; }
  const ll = resolve(t.fix);
  if (!ll || !path.length) return null;
  const { p, nm } = closest(path, ll);
  if (t.kind === "over") return nm <= OVER_NM;
  if (t.over && nm <= OVER_NM) return true;
  if (nm > 250) return null;
  const [a, b] = DIRS[t.dir], off = a * (p.lat - ll[0]) + b * (p.lon - ll[1]) * Math.cos(ll[0] * Math.PI / 180);
  return nm < 3 ? null : off > 0;
}

/**
 * The rules a flight has to meet: [{rule: {op, fl, say, soft, any}, d, where, src, extra}] for loaAlerts.
 * env: {artcc, mine, inner, shapes: Map(sector -> rings), strata: Map(sector -> "low" | "high" | "both"), artccAt(lat, lon), resolve(name) -> [lat, lon] | null, dest: [lat, lon] | null, path}
 */
export function matchVnas(f, pr, rules, env) {
  const out = [], rt = new Set(String(f.route || "").toUpperCase().split(/[\s.\/]+/));
  for (const a of f.all || []) if (a.name) rt.add(a.name);
  for (const x of [f.dep, f.arr]) if (x) rt.add(x);
  const has = routeHas(rt);
  const exitTo = () => { if (pr.exitI < 0) return null; const p = near(pr, pr.exit + 10); return env.artccAt(p.lat, p.lon); };
  let exit;
  for (const r of rules) {
    if (r.dir === "dep" ? !r.airports.has(f.dep) : r.airports.size && !r.airports.has(f.arr)) continue;
    if (r.dir === "over" && env.ends && !r.airports.size && (env.ends(f.arr) === true)) continue;     // lands here: not an overflight
    const own = r.to === env.artcc;
    if (own) { if (!env.inner && !env.mine) continue; if (env.mine && r.toSectors.length && r.toSectors.every((s) => env.mine.has(s))) continue; }
    if (env.mine && r.from.length && !r.from.some((s) => env.mine.has(s))) continue;
    const cls = vnasClass(r.types, f.type);
    if (cls === false) continue;
    if (r.cond.any.length && !r.cond.any.some((alt) => alt.every(has))) continue;
    let unsure = cls == null || !!r.cond.rest, bad = false;
    for (const t of r.cond.tests) { const h = condHolds(t, f, env.path, env.resolve, has); if (h === false) { bad = true; break; } if (h == null) unsure = true; }
    if (bad) continue;
    // Where it applies.
    let d = null, where = "BDRY", about = false;
    if (isCenter(r.to) && !own) { if (exit === undefined) exit = exitTo(); if (exit !== r.to) continue; }
    const spots = r.where ? [r.where, ...(r.where.or || [])].filter((w) => w.fix) : [];
    if (spots.length) {
      const hits = spots.map((w) => spot(w, pr, env.resolve)).filter(Boolean).sort((a, b) => a.d - b.d);
      if (!hits.length) continue;
      ({ d, where } = hits[0]);
    } else if (isCenter(r.to) && !own) d = pr.exit;
    else if (own) {
      const pass = r.from.map((s) => [s, leaving(pr, env.shapes && env.shapes.get(s))]).filter(([s, x]) => x != null && inStratum(env.strata, s, heightAt(f, pr, x))).map(([, x]) => x);
      if (!pass.length) continue;
      d = Math.min(...pass); where = r.from.length === 1 ? `LEAVING ${r.from[0]}` : "SECTOR LINE";
    } else {
      // Into an approach control with no fix named, and we have no shape of it: an estimate, said as one.
      if (r.dir !== "arr" || !env.dest) continue;
      const i = pr.pts.findIndex((p) => distNm(p.lat, p.lon, env.dest[0], env.dest[1]) <= APPROACH_NM);
      if (i <= 0) continue;
      d = pr.pts[i].d; where = `${r.to} LINE`; about = true;
    }
    if (d == null) continue;
    // The giving sector is there (any altitude: the outlines have none). Sectors we have no outline of can't be checked.
    const rings = r.from.map((s) => env.shapes && env.shapes.get(s)).filter(Boolean);
    if (rings.length && rings.length === r.from.length) {
      const pts = pr.pts.filter((p) => p.d >= d - OWNER_NM && p.d <= d + 4);
      if (!pts.some((p) => rings.some((x) => inRings(p.lat, p.lon, x)))) continue;
    } else if (r.from.length) unsure = true;
    out.push({ r, d, where, about, unsure });
  }
  return settle(out, env);
}

/** Where the path meets a named place: {d, where} or null. */
function spot(w, pr, resolve) {
  if (w.nm == null) return pr.fixD.has(w.fix) ? { d: pr.fixD.get(w.fix), where: w.fix } : null;
  const ll = resolve(w.fix);
  if (!ll) return null;
  // The first point that close, coming from outside, on the side it names.
  const i = pr.pts.findIndex((p) => distNm(p.lat, p.lon, ll[0], ll[1]) <= w.nm);
  if (i <= 0) return null;
  const p = pr.pts[i], c = Math.cos(ll[0] * Math.PI / 180);
  if ([...w.dir].some((k) => DIRS[k][0] * (p.lat - ll[0]) + DIRS[k][1] * (p.lon - ll[1]) * c < 0)) return null;
  return { d: p.d, where: `${w.nm} NM ${w.dir ? w.dir + " OF" : "FROM"} ${w.fix}` };
}

/** Roughly how high (hundreds of feet) it is after d NM: climbing to its filed altitude, 3:1 down to the destination. */
function heightAt(f, pr, d) {
  const top = Math.max(f.filed || 0, f.alt || 0) || 350;
  return Math.min(top, (f.alt || 0) + d * 2.5, Math.max(0, pr.total - d) / 3 * 10 + 30);
}
/** Could it be in that sector there? Only a sector that is low (or high) everywhere, and a flight well above (below) it, says no. */
function inStratum(strata, s, h) {
  const k = strata && strata.get(s);
  return !k || (k === "low" ? h <= 290 : k === "high" ? h >= 190 : true);
}

/** Where the path leaves an outline after being in it. */
function leaving(pr, rings) {
  let was = false;
  for (const p of pr.pts) { const now = !!rings && inRings(p.lat, p.lon, rings); if (was && !now) return p.d; was = now; }
  return null;
}

/**
 * One answer per place: a rule we are sure of beats the ones with a condition we can't read; of several unsure ones the least demanding is
 * listed, with the others named. Rules that only differ by the runway flow (ATL EAST / WEST) become one: "AT 120 (ATL WEST) OR 140 (ATL EAST)".
 */
function settle(hits, env) {
  const by = new Map();
  for (const h of hits) {
    const k = `${h.r.to}|${h.where}|${h.r.alt.op === "via"}`;
    if (!by.has(k)) by.set(k, []);
    by.get(k).push(h);
  }
  const out = [];
  for (const l of by.values()) {
    const sure = l.filter((h) => !h.unsure), pick = sure.length ? sure : l;
    const flows = uniq(pick.map((h) => h.r.flows.join("/")).filter(Boolean));
    pick.sort((a, b) => (b.r.alt.fl ?? 0) - (a.r.alt.fl ?? 0));
    const groups = flows.length > 1 || !sure.length ? [pick] : uniq(pick.map((h) => altKey(h.r.alt))).map((k) => pick.filter((h) => altKey(h.r.alt) === k));
    for (const g of groups) {
      const h = g[0], levels = uniq(g.map((x) => altKey(x.r.alt)));
      const alt = levels.length < 2 ? h.r.alt : { ...h.r.alt, any: uniq(g.flatMap((x) => x.r.alt.any || [x.r.alt.fl])),
        say: uniq(g.map((x) => `${x.r.alt.say || (x.r.alt.op === "at" ? "AT " : x.r.alt.op.toUpperCase() + " ") + f3(x.r.alt.fl)}${x.r.flows.length ? ` (${x.r.flows.join("/")})` : ""}`)).join(" OR ") };
      const unsure = h.unsure || levels.length > 1, cond = uniq(g.map((x) => x.r.cond.rest).filter(Boolean));
      out.push({ rule: alt, d: h.d, where: h.where, src: `vNAS ${h.r.from.slice(0, 4).join("/") || env.artcc}>${h.r.to}${h.r.toSectors.length && h.r.toSectors.length < 4 ? " " + h.r.toSectors.join("/") : ""}`,
        extra: { unsure: unsure || h.about, to: h.r.to, full: [cond.length ? "Only if: " + cond.join("; ") : "", h.about ? `Boundary estimated ${APPROACH_NM} NM from the airport` : "",
          ...uniq(g.map((x) => x.r.text)).slice(0, 4)].filter(Boolean).join(". ") } });
    }
  }
  return out;
}
const altKey = (a) => `${a.op}|${a.fl}|${a.say || ""}`;
