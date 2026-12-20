/**
 * Approach page: what the center wants from a TRACON, and what the TRACON was promised (pure).
 * Tests: node scripts/test-approach.mjs
 *
 * Reads the center's vNAS restrictions (hub /hub/vnas-restrictions?artcc=, the same list D-Side uses) from the TRACON's side:
 *   give    = rules the TRACON owns (owningFacilityId = TRACON): its departures have to be at an altitude at a fix or at the
 *             boundary, and in trail ("7MIT" in the notes).
 *   receive = rules the TRACON requests (requestingFacilityId = TRACON): arrivals the center has to hand over at an altitude.
 *             One that comes in high is flagged, so the controller can call the center.
 * Plus NTML miles-in-trail the TRACON itself provides. Advisory only: nothing is sent anywhere.
 * What isn't understood is listed (skipped), never guessed.
 */
import { vnasRule, groupMap, vnasClass, routeHas, condHolds } from "./dside-vnas.js";
import { distNm, inRings } from "./dside-core.js";
import { destCovers } from "./dside-ntml.js";

export const FIX_NEAR_NM = 4;          // "at the fix"
export const LOOK_NM = 40;             // checked this far before the fix
export const ALT_TOL_FT = 300;         // an "at" altitude is met within this
export const DESCENT_NM_PER_1000 = 3;  // 3:1
export const ENTRY_BACK_NM = 4;        // "just came in": outside the boundary this far back along the track
export const MIT_SLACK = 0.9;          // a trail under 90% of the miles is listed
export const TRACK_SAME_DEG = 30;      // two departures on about the same track

const rad = (d) => (d * Math.PI) / 180;
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
function bearing(la1, lo1, la2, lo2) {
  const y = Math.sin(rad(lo2 - lo1)) * Math.cos(rad(la2));
  const x = Math.cos(rad(la1)) * Math.sin(rad(la2)) - Math.sin(rad(la1)) * Math.cos(rad(la2)) * Math.cos(rad(lo2 - lo1));
  return ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
}
function back(f, nm) {
  const h = rad(f.hdg + 180);
  return [f.lat + (nm * Math.cos(h)) / 60, f.lon + (nm * Math.sin(h)) / (60 * Math.cos(rad(f.lat)))];
}
const ft = (fl) => fl * 100;
const fmtAlt = (x) => (x >= 18000 ? "FL" + String(Math.round(x / 100)).padStart(3, "0") : Math.round(x).toLocaleString("en-US"));

/** "7MIT", "7 MIT constant or increasing", "10 miles in trail" in a rule's notes -> 7 | 10, or null. */
export function mitOfNotes(notes) {
  for (const n of notes || []) {
    const m = String(n.message || n).toUpperCase().match(/\b(\d{1,2})\s*(?:MIT|MILES? IN TRAIL|NM IN TRAIL)\b/);
    if (m && +m[1] >= 3) return +m[1];
  }
  return null;
}

/** Landing course -> flow word: 315-045 NORTH, 045-135 EAST, 135-225 SOUTH, 225-315 WEST. */
export function flowOf(hdg) {
  if (!Number.isFinite(hdg)) return null;
  const h = ((hdg % 360) + 360) % 360;
  return h >= 315 || h < 45 ? "NORTH" : h < 135 ? "EAST" : h < 225 ? "SOUTH" : "WEST";
}
/** Does a rule's applicableFlows fit the flow? true, false, or null (no flow known, or a flow name without a direction). */
export function flowFits(flows, flow) {
  if (!flows || !flows.length) return true;
  if (!flow) return null;
  let known = false;
  for (const f of flows) {
    const m = String(f).toUpperCase().match(/\b(NORTH|SOUTH|EAST|WEST)\b|\b([NSEW])\s*FLOW\b|FLOW\s*([NSEW])\b/);
    if (!m) continue;
    known = true;
    const w = m[1] || { N: "NORTH", S: "SOUTH", E: "EAST", W: "WEST" }[m[2] || m[3]];
    if (w === flow) return true;
  }
  return known ? false : null;
}

/**
 * The hub's answer (one center) -> {give, receive, skipped, center}. Each rule is vnasRule's (alt, where, cond, airports, dir, from, to,
 * toSectors, text) plus {owner, speed, mit, flows}. Rules without an altitude are kept when they carry a MIT; others are dropped.
 */
export function traconRules(j, tracon) {
  const groups = groupMap(j && j.airportGroups), out = { give: [], receive: [], skipped: [], center: (j && j.artcc) || null };
  for (const r of (j && j.restrictions) || []) {
    const give = r.owningFacilityId === tracon, rec = r.requestingFacilityId === tracon;
    if (!give && !rec) continue;
    const rule = vnasRule(r, r.owningFacilityId, groups);
    rule.owner = r.owningFacilityId;
    rule.speed = r.speedRestriction && r.speedRestriction.units !== "Mach" ? (r.speedRestriction.speeds || [])[0] || null : null;
    rule.mit = mitOfNotes(r.notes);
    rule.flows = r.applicableFlows || [];
    // A rule for every flight of a TRACON ("A80 Atlanta" with no group): the TRACON's own airports.
    if (rule.skip && /airports not known|no airport/.test(rule.skip) && rule.mit) { delete rule.skip; rule.anyAirport = true; }
    if (rule.skip === "no altitude" && rule.mit) delete rule.skip;
    if (!rule.skip && rule.where && rule.where.nm) rule.skip = "distance from a fix not checked: " + (r.locationRestriction || {}).location;
    if (rule.skip) { if (rule.skip !== "no altitude") out.skipped.push({ text: rule.text, why: rule.skip, give }); continue; }
    (give ? out.give : out.receive).push(rule);
  }
  return out;
}

/** fixes.json / navaids.json -> resolve(name) -> [lat, lon] (the candidate nearest `near`) | null. */
export function makeResolver(tables, near) {
  return (name) => {
    for (const t of tables) {
      const c = t && t[name];
      if (c && c.length) return near ? c.reduce((b, p) => (distNm(p[0], p[1], near[0], near[1]) < distNm(b[0], b[1], near[0], near[1]) ? p : b)) : c[0];
    }
    return null;
  };
}

/** Does the rule apply to this flight? true, false, or null (can't tell: shown as "?"). env: {flowOf(icao), resolve} */
function applies(r, f, env, airports) {
  const apt = r.dir === "dep" ? f.dep : f.arr;
  if (r.anyAirport ? !airports.has(apt) : r.airports.size && !r.airports.has(apt)) return false;
  if (r.dir !== "dep" && r.dir !== "arr") return false;
  const cls = vnasClass(r.types, f.type);
  if (cls === false) return false;
  const rt = new Set(String(f.route || "").toUpperCase().split(/[\s.\/]+/).filter(Boolean));
  if (f.dep) rt.add(f.dep); if (f.arr) rt.add(f.arr);
  const has = routeHas(rt);
  if (r.cond.any.length && !r.cond.any.some((alt) => alt.every(has))) return false;
  let sure = cls !== null && !r.cond.rest;
  const fl = flowFits(r.flows, env.flowOf ? env.flowOf(apt) : null);
  if (fl === false) return false;
  if (fl === null) sure = false;
  for (const t of r.cond.tests) {
    const h = condHolds(t, { ...f, filed: f.filedFt ? f.filedFt / 100 : null, alt: f.alt / 100 }, [{ lat: f.lat, lon: f.lon }], env.resolve, has);
    if (h === false) return false;
    if (h == null) sure = false;
  }
  return sure ? true : null;
}

/** How far off the rule an altitude is: >0 too high, <0 too low, 0 fine. */
export function offBy(alt, rule) {
  const a = rule.alt;
  if (!a || a.fl == null) return 0;
  if (a.any) return a.any.some((x) => Math.abs(alt - ft(x)) <= ALT_TOL_FT) ? 0 : alt - ft(Math.max(...a.any));
  const want = ft(a.fl);
  if (a.op === "at") return Math.abs(alt - want) <= ALT_TOL_FT ? 0 : alt - want;
  if (a.op === "aob") return alt > want + ALT_TOL_FT ? alt - want : 0;
  if (a.op === "aoa") return alt < want - ALT_TOL_FT ? alt - want : 0;
  return 0;
}

/**
 * Arrivals the center has to deliver (receive rules), and departures the TRACON has to deliver at a fix (give rules).
 * flights: [{callsign, type, lat, lon, alt, gs, hdg, dep, arr, route, filedFt}] (airborne), rings: the TRACON boundary.
 * env: {resolve, flowOf(icao), rate(cs) -> fpm | null, airports: Set of the TRACON's airports}
 * Returns [{callsign, kind: "HIGH" | "LOW" | "WILL_BE_HIGH" | "WILL_BE_LOW", rule, where, want, alt, off, sure, call, text}].
 */
export function crossingAlerts(flights, rules, rings, env) {
  const out = [], airports = env.airports || new Set();
  const all = [...rules.receive.map((r) => [r, "receive"]), ...rules.give.map((r) => [r, "give"])];
  for (const f of flights || []) {
    if (!Number.isFinite(f.lat) || !Number.isFinite(f.alt)) continue;
    const inside = inRings(f.lat, f.lon, rings);
    for (const [r, side] of all) {
      if (!r.alt || r.alt.fl == null) continue;
      if (side === "receive" ? r.dir !== "arr" : r.dir !== "dep") continue;
      const ok = applies(r, f, env, airports);
      if (ok === false) continue;
      const fixes = r.where && r.where.fix && !r.where.nm ? [r.where, ...(r.where.or || [])].filter((w) => w.fix && !w.nm) : [];
      let where = null, nm = null, now = false;
      if (fixes.length) {
        for (const w of fixes) {
          const ll = env.resolve(w.fix);
          if (!ll) continue;
          const d = distNm(f.lat, f.lon, ll[0], ll[1]);
          const toward = Number.isFinite(f.hdg) && angDiff(f.hdg, bearing(f.lat, f.lon, ll[0], ll[1])) < 60;
          if (d <= FIX_NEAR_NM) { where = w.fix; nm = d; now = true; break; }
          if (d <= LOOK_NM && toward && (nm == null || d < nm)) { where = w.fix; nm = d; }
        }
        if (!where) continue;
      } else if (r.where && r.where.bdry || !r.where) {
        // At the boundary: an arrival that just came in, or a departure about to leave.
        if (!rings.length || !Number.isFinite(f.hdg)) continue;
        if (side === "receive") {
          const [bl, bo] = back(f, ENTRY_BACK_NM);
          if (!inside || inRings(bl, bo, rings)) continue;
          where = "BDRY"; now = true;
        } else continue;                          // departures at the boundary: climbAlerts (handoffFt) covers them
      } else continue;
      const want = r.alt;
      let off = offBy(f.alt, r), kind = null;
      if (now) { if (off) kind = off > 0 ? "HIGH" : "LOW"; }
      else {
        const fpm = env.rate ? env.rate(f.callsign) : null, min = f.gs > 60 ? (nm / f.gs) * 60 : null;
        const at = fpm != null && min != null ? f.alt + fpm * min : f.alt;
        const o = offBy(at, r);
        // Too high to make it at 3:1, and not descending enough to make it anyway.
        if (o > 0 && (f.alt - ft(want.fl)) / 1000 * DESCENT_NM_PER_1000 > nm && (side === "receive" ? true : false)) { kind = "WILL_BE_HIGH"; off = o; }
        else if (o < 0 && side === "give") { kind = "WILL_BE_LOW"; off = o; }
      }
      if (!kind) continue;
      const who = side === "receive" ? `${r.owner}${r.from.length ? " " + r.from.join("/") : ""}` : `${r.to}${r.toSectors.length ? " " + r.toSectors.join("/") : ""}`;
      const wantTxt = want.say || `${want.op === "at" ? "AT" : want.op.toUpperCase()} ${fmtAlt(ft(want.fl))}`;
      const by = Math.abs(Math.round(off / 100) * 100).toLocaleString("en-US");
      const text = side === "receive"
        ? `${f.callsign} ${where === "BDRY" ? "CAME IN" : now ? "AT " + where : where + " IN " + Math.round(nm) + " NM"} ${fmtAlt(f.alt)}: LOA ${wantTxt}, ${by} FT ${off > 0 ? "HIGH" : "LOW"}${now ? "" : " AT 3:1"}. CALL ${who}`
        : `${f.callsign} ${now ? "AT " + where : where + " IN " + Math.round(nm) + " NM"} ${fmtAlt(f.alt)}: ${r.to} WANTS ${wantTxt}, ${by} FT ${off > 0 ? "HIGH" : "LOW"}`;
      out.push({ callsign: f.callsign, kind, side, rule: r, where, want: ft(want.fl), alt: f.alt, off, sure: ok === true, call: who, text: ok === true ? text : text + " (?)" });
    }
  }
  // One per flight and side: the worst.
  const best = new Map();
  for (const a of out) { const k = a.callsign + a.side, b = best.get(k); if (!b || Math.abs(a.off) > Math.abs(b.off)) best.set(k, a); }
  return [...best.values()].sort((a, b) => (a.kind.startsWith("WILL") - b.kind.startsWith("WILL")) || Math.abs(b.off) - Math.abs(a.off));
}

/**
 * The altitude the center wants a departure at when it leaves the TRACON (a give rule at the boundary or with no location),
 * for climbAlerts' handoffFt. Returns (f) -> feet | null.
 */
export function handoffFtFor(rules, env) {
  const bdry = rules.give.filter((r) => r.dir === "dep" && r.alt && r.alt.fl != null && (!r.where || r.where.bdry) && (r.alt.op === "aoa" || r.alt.op === "at"));
  return (f) => {
    let best = null;
    for (const r of bdry) if (applies(r, f, env, env.airports || new Set()) !== false) best = Math.max(best || 0, ft(r.alt.fl));
    return best;
  };
}

/**
 * Departures in trail: pairs from the same airports going the same way, closer than the miles the center wants.
 * deps: airborne departures from the TRACON's airports (inside the TRACON). limits: [{nm, label, match(f) -> bool}].
 * Returns [{lead, trail, nm, want, label, text}].
 */
export function trailAlerts(deps, limits) {
  const out = [];
  for (const L of limits) {
    const list = deps.filter((f) => Number.isFinite(f.hdg) && L.match(f));
    for (let i = 0; i < list.length; i++) for (let k = i + 1; k < list.length; k++) {
      const a = list[i], b = list[k];
      if (angDiff(a.hdg, b.hdg) > TRACK_SAME_DEG) continue;
      const d = distNm(a.lat, a.lon, b.lat, b.lon);
      if (d >= L.nm * MIT_SLACK) continue;
      // The one ahead: further along the shared track.
      const brg = bearing(a.lat, a.lon, b.lat, b.lon), bAhead = angDiff(brg, a.hdg) < 90;
      const lead = bAhead ? b : a, trail = bAhead ? a : b;
      out.push({ lead: lead.callsign, trail: trail.callsign, nm: Math.round(d * 10) / 10, want: L.nm, label: L.label,
        text: `${trail.callsign} ${(Math.round(d * 10) / 10).toFixed(1)} NM BEHIND ${lead.callsign}: ${L.label} ${L.nm} MIT` });
    }
  }
  const seen = new Set();
  return out.filter((x) => { const k = x.lead + x.trail; if (seen.has(k)) return false; seen.add(k); return true; }).sort((a, b) => a.nm / a.want - b.nm / b.want);
}

/** Trail limits for the TRACON: give rules with a MIT, and NTML items the TRACON provides. items: hub NTML items with `p` = parseRestriction. */
export function trailLimits(rules, items, tracon, env) {
  const out = [];
  for (const r of rules.give) {
    if (!r.mit || r.dir !== "dep") continue;
    out.push({ nm: r.mit, label: `${r.to}${r.toSectors.length ? " " + r.toSectors.join("/") : ""} (LOA)`, match: (f) => applies(r, f, env, env.airports || new Set()) !== false });
  }
  for (const x of items || []) {
    const p = x.p;
    if (!p || p.kind !== "mit" || x.providing !== tracon) continue;
    const via = (p.points || []).filter(Boolean);
    out.push({ nm: p.nm, label: `${x.requesting || "NTML"} (NTML ${p.dests.join("/")}${via.length ? " VIA " + via.join("/") : ""})`,
      match: (f) => (!p.dests.length || destCovers(p.dests, f.arr)) && (!p.from || !p.from.airports.length || destCovers(p.from.airports, f.dep))
        && (!via.length || via.some((v) => new RegExp(`(^|[\\s.])${v}\\d?([\\s.]|$)`).test(String(f.route || "").toUpperCase())))
        && !(p.noProps && /^(C1|C2|PA|BE|SR|DA|PC12)/.test(f.type || "")) });
  }
  return out;
}
