// Virtual D-Side: what a radar associate would point out, worked out from data VATFLOW already has.
//   LOA  altitude restrictions of the SOP tables and LOAs coming up on an aircraft's route
//   CONF aircraft assigned an altitude that meets the restriction, still level when they should be on the way down
//   DV   descend-via clearances the SOP gives to one of our sectors (a reminder, so off by default)
//   MIT  in-trail pairs projected to be closer than an active NTML restriction at its fix
//   RTE  flights filed over a route an active NTML restriction stopped ("via ALYNA STOP RRTE SNFLD")
//   CFR  departures an active NTML restriction needs released
// It only advises: nothing here sends, amends or uplinks. The EDST window is in vusalink/edst/index.html (D-SIDE),
// the feeds are in dside-live.js. Pure functions. Tests: node scripts/test-dside.mjs, replay: scripts/replay-dside.mjs

import { restrictionFix, engineClass } from "./zdc-sop-match.js";
import { destCovers, classCovered } from "./dside-ntml.js";

export const STEP_NM = 4;
export const DESCENT_NM_PER_1000 = 3;       // the usual 3:1 descent
export const DESCENT_PAD_NM = 5;            // and a little time to say it
export const CLIMB_FL_PER_MIN = 18;         // 1,800 fpm, to guess when a climb reaches a cap
// A pair projected under this share of the MIT is listed as a reminder: under 15 for a 20 MIT, under 23 for a 30 (Matt, Dec
// 2026). The same at any time ahead. Replaying a recorded event (KMCO, 9 Oct 2026) the projection was off by about 2 NM
// (median) up to 5 minutes ahead and 7 NM at 5-10, so pairs further out than MIT_FIRM_MIN show as less certain.
export const MIT_REMIND = 0.75;
export const MIT_FIRM_MIN = 10;
// An alert on screen stays until it is this far past the horizon, so one sitting on the line doesn't blink. A MIT alert
// stays, with the gap as it is now, until the gap is back to the whole restriction.
export const KEEP_MIN = 3;
export const MIT_LEAD_PAST_NM = 80;         // a leader this far past the fix no longer matters
export const CFR_LEAD_MS = 30 * 60000;      // restrictions starting this soon count

const toR = Math.PI / 180;
export function distNm(la1, lo1, la2, lo2) {
  const x = Math.sin((la2 - la1) * toR / 2) ** 2 + Math.cos(la1 * toR) * Math.cos(la2 * toR) * Math.sin((lo2 - lo1) * toR / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(x)));
}
export function inRings(lat, lon, rings) {
  return (rings || []).some((r) => {
    let c = false;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const [yi, xi] = r[i], [yj, xj] = r[j];
      if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c;
    }
    return c;
  });
}

/* ---------------------------------------------------------------- restriction text -> altitude */

const CLS = /\b(JETS?|TURBOJETS?|TP|TURBOPROPS?|PROPS?|PISTONS?)\b/i;
const LEVEL = "(FL ?\\d{3}|\\d{1,2},\\d{3}|\\d{2,3})(?!\\d|,\\d|\\s*(?:NM|KT|MIT|K\\b))";
const hundreds = (s) => {
  const t = String(s).toUpperCase().replace(/^FL ?/, "");
  return t.includes(",") ? Math.round(+t.replace(",", "") / 100) : +t;
};

/**
 * "BDRY AOB FL270" -> {op: "aob", fl: 270, fix: null}; "PIE @ FL270" -> {op: "at", fl: 270, fix: "PIE"};
 * "D/V" / "Descend via" -> {op: "via"}; text with no altitude we can check -> null.
 * A rule with a limit per class ("Jets AOB FL340; props AOB FL230") gives the one for `cls`.
 */
export function parseAltRule(text, cls = null) {
  let s = String(text || "").trim();
  if (/^(D\/V|DESCEND VIA)/i.test(s)) return { op: "via", fl: null, fix: null };
  if (/non-radar|established|direct limit|control for/i.test(s)) return null;      // the altitude there is a condition
  const parts = s.split(/\s*;\s*|\s+\/\s+/);
  if (parts.filter((p) => CLS.test(p)).length > 1) {
    if (!cls) return null;
    const jet = cls === "jet";
    const mine = parts.find((p) => { const m = p.match(CLS); return m && /JET/i.test(m[1]) === jet; });
    if (!mine) return null;
    s = mine;
  }
  s = s.replace(/^[JP]:\s*/, "").replace(new RegExp(CLS.source, "gi"), " ").replace(/\s+/g, " ").trim();
  const m = s.match(new RegExp(`(AOB|AOA|@|\\bAT)\\s*${LEVEL}`, "i"));
  let op, fl;
  if (m) { op = /AOB/i.test(m[1]) ? "aob" : /AOA/i.test(m[1]) ? "aoa" : "at"; fl = hundreds(m[2]); }
  else {
    const d = s.match(new RegExp(`(?:DSDG|descending to)\\s*${LEVEL}`, "i")) || s.match(/^(FL ?\d{3})(?:\s*\(.*)?$/i);
    if (!d) return null;
    op = "aob"; fl = hundreds(d[1]);
  }
  if (!(fl >= 10 && fl <= 600)) return null;
  return { op, fl, fix: restrictionFix(s) };
}

/**
 * Does the aircraft already satisfy it? f: {alt, filed, cleared, trend} in hundreds of feet (trend: climbing > 0).
 *   "met"     nothing to do
 *   "due"     its assigned altitude is known and doesn't meet the rule
 *   "verify"  the EDST doesn't know what was assigned
 */
export function altStatus(rule, f) {
  const { op, fl } = rule, { alt, filed, cleared, trend } = f;
  if (op === "via") return "verify";
  if (rule.any && rule.any.includes(cleared ?? (trend === 0 ? alt : null))) return "met";       // "AT 240 OR 260"
  if (cleared != null) {
    const ok = op === "aob" ? cleared <= fl : op === "aoa" ? cleared >= fl : cleared === fl || (cleared < fl && alt < fl);
    return ok ? "met" : "due";
  }
  if (op === "aoa") return alt >= fl - 2 || (filed != null && filed >= fl && trend > 0) ? "met" : "verify";
  const low = alt <= fl + 2;
  if (low && filed != null && filed <= fl) return "met";
  if (low && trend != null && trend <= 0) return "met";
  return "verify";
}

/** NM from now until something has to be said, for a rule that applies `d` NM ahead. */
export function actNm(rule, f, d) {
  if (rule.op === "via") return d - 30;
  if (rule.soft && f.alt > rule.fl) return d - 15;                      // on the way down there, not level: just said in time
  const tod = (from) => d - Math.max(0, from - rule.fl) / 10 * DESCENT_NM_PER_1000 - DESCENT_PAD_NM;
  if (rule.op === "aoa" || f.alt > rule.fl) return tod(f.alt);
  // Below it and climbing: it can go up and come back down, unless there's no room. Then it has to stop at the limit.
  const through = (rule.fl - f.alt) / CLIMB_FL_PER_MIN * speedOf(f) / 60;
  return Math.max(Math.min(through, d), tod(Math.max(f.cleared ?? f.filed ?? 0, rule.fl)));
}

/* ---------------------------------------------------------------- path */

/** Ground speed for projections: a climbing departure will be faster than it is now. */
export function speedOf(f) {
  const gs = +f.gs || 0;
  return f.alt < 180 && f.trend > 0 ? Math.max(gs, 380) : Math.max(gs, 150);
}

/**
 * The route ahead, sampled. f.ahead: [{name, lat, lon}] nearest first.
 * {pts: [{d, lat, lon, in}], fixD: Map(fix -> nm), entry, exit, inNow}
 * entry: nm to our center (0 when inside); exit: nm to the first time it leaves it; null when it doesn't.
 */
export function project(f, inside) {
  const pts = [], fixD = new Map();
  let la = f.lat, lo = f.lon, d = 0;
  const add = (lat, lon, at) => pts.push({ d: at, lat, lon, in: inside(lat, lon) === true });
  add(la, lo, 0);
  for (const p of f.ahead || []) {
    if (p.lat == null || p.lon == null) continue;
    const leg = distNm(la, lo, p.lat, p.lon), n = Math.max(1, Math.ceil(leg / STEP_NM));
    for (let i = 1; i <= n; i++) add(la + (p.lat - la) * i / n, lo + (p.lon - lo) * i / n, d + leg * i / n);
    d += leg; la = p.lat; lo = p.lon;
    if (p.name && !fixD.has(p.name)) fixD.set(p.name, d);
  }
  const ei = pts.findIndex((p) => p.in);
  let xi = -1;
  if (ei >= 0) xi = pts.findIndex((p, i) => i > ei && !p.in);
  return { pts, fixD, total: d, entry: ei < 0 ? null : pts[ei].d, entryI: ei, exit: xi < 0 ? null : pts[xi].d, exitI: xi, inNow: pts[0].in };
}

/** The point about `nm` before (negative) or after sample i. */
function near(pr, i, nm) {
  const want = pr.pts[i].d + nm;
  let best = pr.pts[i];
  for (const p of pr.pts) if (Math.abs(p.d - want) < Math.abs(best.d - want)) best = p;
  return best;
}

/** Where the path leaves a sector after being in it: nm, or null. */
function leaves(pr, rings) {
  let was = false;
  for (const p of pr.pts) {
    const now = inRings(p.lat, p.lon, rings);
    if (was && !now) return p.d;
    was = now;
  }
  return null;
}

/* ---------------------------------------------------------------- sectors */

const pad2 = (s) => (/^\d$/.test(String(s)) ? "0" + s : String(s));
/** Our sectors as a Set of two-digit numbers, or null for the whole center. */
export function sectorSet(list) {
  if (!list || !list.length) return null;
  return new Set(list.map(pad2));
}
/** "78" -> ["78"], "17/34" -> ["17", "34"], "ZMA" -> [] */
const recv = (to) => { const l = String(to || "").split("/"); return l.every((x) => /^\d\d?$/.test(x)) ? l.map(pad2) : []; };

/**
 * Is this SOP row ours to do? The giving sector is ours and the receiving one isn't.
 * Rows between two sectors one controller works go away, so does every internal row when working the whole center.
 * inner: watching a center, not working it: every sector's rows.
 */
export function rowIsOurs(row, mine, inner = false) {
  const to = recv(row[5]);
  if (!mine) return inner || !to.length;
  if (!mine.has(pad2(row[0]))) return false;
  return !(to.length && to.every((s) => mine.has(s)));
}

/* ---------------------------------------------------------------- LOA */

// Qualifiers of an LOA rule that are shown but can't be checked ("not over LAL", "west of DAWWN", "from ZTL20").
const QUAL = /\b(not (?:over|routed|via)|(?:west|east|north|south|[NSEW]) of|from Z[A-Z]{2} ?\d|entering|except|unless|when|if)\b/i;

const fmtFl = (h) => (h == null ? "" : String(h).padStart(3, "0"));
const OPW = { aob: "AOB", aoa: "AOA", at: "AT" };

function loaText(rule, where) {
  if (rule.op === "via") return "DESCEND VIA";
  return `${where === "BDRY" ? "BDRY" : where} ${rule.say || `${OPW[rule.op]} ${fmtFl(rule.fl)}`}`;
}

/**
 * The restriction a flight has to meet next, or [].
 * env: {artcc, mine, shapes: Map(sector -> rings), hit(f, pr) -> Set of sectors it passes, sop(f) -> [{row, fix, quality,
 *   typeUnknown}], loa(f) -> [{item, typeUnknown}], artccAt(lat, lon), open(fac) -> bool, horizonMin, sopId}
 */
export function loaAlerts(f, pr, env) {
  if (pr.entry == null) return [];
  const kt = speedOf(f), min = (nm) => nm / kt * 60, cls = engineClass(f.type);
  if (min(pr.entry) > env.horizonMin + KEEP_MIN) return [];
  const kept = (key) => (env.shown && env.shown(f.callsign, key) ? KEEP_MIN : 0);
  const note = (state, rule, where, act) => env.trace && env.trace(f.callsign, { state, text: loaText(rule, where), act, cat: rule.op === "via" ? "DV" : "LOA" });
  const out = new Map();
  const add = (rule, d, where, src, extra = {}) => {
    const st = altStatus(rule, f), act = min(actNm(rule, f, d));
    if (st === "met") {
      // Assigned, but should have started down by now and hasn't: the pilot missed it, or it was never sent.
      if (f.cleared != null && rule.op !== "via" && rule.op !== "aoa" && f.alt > rule.fl + 3 && f.trend === 0 && act <= 0 && !out.has("conf")) {
        out.set("conf", { key: `conf|${where}|${rule.fl}`, cat: "CONF", cs: f.callsign, act: 0, at: min(d), status: "due", src: [src], cleared: f.cleared, alt: f.alt,
          text: `NOT DESCENDING: ASSIGNED ${fmtFl(f.cleared)}, STILL ${fmtFl(f.alt)}`, unsure: false, off: "", full: `For ${loaText(rule, where)}. ${extra.full || ""}` });
      }
      note("met", rule, where, act);
      return;
    }
    const key = rule.op === "via" ? "loa|via" : `loa|${where}|${rule.op}|${rule.fl}${extra.off ? "|" + extra.off : ""}`;
    if (Math.max(act, min(pr.entry)) > env.horizonMin + kept(key)) { note("later", rule, where, act); return; }
    const prev = out.get(key);
    if (prev) { if (!prev.src.includes(src)) prev.src.push(src); prev.unsure = prev.unsure && !!extra.unsure; return; }
    out.set(key, { key, cat: rule.op === "via" ? "DV" : "LOA", cs: f.callsign, act, at: min(d), status: st, text: loaText(rule, where),
      src: [src], cleared: f.cleared, alt: f.alt, unsure: !!extra.unsure, off: extra.off || "", to: extra.to || "", full: extra.full || "" });
  };
  const fixPoint = (fix) => {
    if (!fix) return null;
    if (pr.fixD.has(fix)) return { d: pr.fixD.get(fix), where: fix };
    return { d: null };                              // named, but behind it or not on its route
  };

  const hit = env.hit ? env.hit(f, pr) : null;
  for (const m of env.sop ? env.sop(f) : []) {
    const row = m.row, from = pad2(row[0]);
    if (!rowIsOurs(row, env.mine, env.inner)) continue;
    if (hit && !hit.has(from)) continue;
    const rule = parseAltRule(row[4], cls);
    if (!rule) continue;
    const fp = fixPoint(m.fix || rule.fix);
    let d, where;
    if (fp) { if (fp.d == null) continue; ({ d, where } = fp); }
    else {
      const rings = env.shapes && env.shapes.get(from);
      d = /^Z[A-Z]{2}$/.test(row[5]) ? pr.exit : rings ? leaves(pr, rings) : pr.exit;
      where = "BDRY";
      if (d == null) continue;
    }
    add(rule, d, where, `${env.sopId || "SOP"} ${from}${row[5] ? ">" + row[5] : ""}`,
      { unsure: m.quality !== "full" || m.typeUnknown, to: row[5], full: `${row[0]} ${row[1]} ${row[3]}: ${row[4]}${[row[6], row[7]].filter(Boolean).map((x) => ` (${x})`).join("")}` });
  }

  for (const m of env.loa ? env.loa(f) : []) {
    const it = m.item, from = String(it.from || "").toUpperCase(), to = String(it.to || "").toUpperCase();
    const cond = `${it.title} ${it.restr || ""}`.match(/\b(Z[A-Z]{2}|N90) (?:offline|closed)\b/i);
    if (cond && (cond[1].toUpperCase() === env.artcc || env.open(cond[1].toUpperCase()))) continue;
    const rule = parseAltRule(it.restr, cls);
    if (!rule) continue;
    const unsure = m.typeUnknown || QUAL.test(`${it.title} ${it.restr}`);
    const src = `${it.doc} ${it.ref}`, full = `${it.title}. ${it.text || ""}`;
    const fp = fixPoint(rule.fix);
    if (fp && fp.d == null) continue;
    if (from === env.artcc) {
      // Out: the route really goes from here into that facility, through a sector of ours.
      if (/^Z[A-Z]{2}$/.test(to)) {
        if (pr.exitI < 0) continue;
        const next = near(pr, pr.exitI, 10), id = env.artccAt(next.lat, next.lon);
        if (id ? id !== to : to !== "ZWY") continue;
      }
      const d = fp ? fp.d : pr.exit;
      if (d == null) continue;
      if (env.mine && env.shapes) {
        const p = near(pr, pr.exitI >= 0 ? pr.exitI : pr.pts.length - 1, -8);
        if (![...env.mine].some((s) => inRings(p.lat, p.lon, env.shapes.get(s)))) continue;
      }
      add(rule, d, fp ? fp.where : "BDRY", src, { unsure, to, full });
    } else if (to === env.artcc && /^Z[A-Z]{2}$/.test(from)) {
      // In: ours to issue only when nobody is there to give it.
      if (pr.inNow || env.open(from)) continue;
      const b = near(pr, pr.entryI, -10);
      if (env.artccAt(b.lat, b.lon) !== from) continue;
      if (env.mine && env.shapes) {
        const p = near(pr, pr.entryI, 8);
        if (![...env.mine].some((s) => inRings(p.lat, p.lon, env.shapes.get(s)))) continue;
      }
      add(rule, fp ? fp.d : pr.entry, fp ? fp.where : "BDRY", src, { unsure, off: from, full });
    }
  }
  for (const m of env.vnas ? env.vnas(f, pr) : []) add(m.rule, m.d, m.where, m.src, m.extra);       // dside-vnas.js
  return [...out.values()].sort((a, b) => a.act - b.act);
}

/* ---------------------------------------------------------------- MIT */

const fromCovers = (p, f, env) => !p.from || destCovers(p.from.airports, f.dep) || p.from.artccs.includes(env.depArtcc(f.dep));

/** Along the whole filed route: where it leaves our center (a point), and the samples after that. null: it doesn't. */
export function handover(f, inside) {
  const pts = [];
  let prev = null;
  for (const a of f.all || []) {
    const n = prev ? Math.max(1, Math.ceil(distNm(prev.lat, prev.lon, a.lat, a.lon) / STEP_NM)) : 1;
    for (let i = 1; i <= n; i++) pts.push(prev ? { lat: prev.lat + (a.lat - prev.lat) * i / n, lon: prev.lon + (a.lon - prev.lon) * i / n } : { lat: a.lat, lon: a.lon });
    prev = a;
  }
  const i = pts.findIndex((p) => inside(p.lat, p.lon) === true);
  const j = i < 0 ? -1 : pts.findIndex((p, k) => k > i && inside(p.lat, p.lon) !== true);
  return j < 0 ? null : { at: pts[j], after: pts.slice(j) };
}

/**
 * The controller of the next center who gets the flight: the first sector after the line that somebody is known to work.
 * areas: [{num, rings, floor, ceiling}]; owners: Map(sector -> who). Sectors combined onto a position share its owner, and a
 * sector nobody is known to work is passed over. At the cruise altitude first, then whatever lies there at any altitude.
 */
export function receiver(after, areas, owners, fl) {
  for (const banded of [true, false]) {
    for (const p of after) {
      for (const a of areas) {
        if (!owners.has(a.num) || (banded && !((a.floor ?? 0) <= fl && fl <= (a.ceiling ?? 600)))) continue;
        if (inRings(p.lat, p.lon, a.rings)) return owners.get(a.num);
      }
    }
  }
  return null;
}

/** Is the restriction in force at time t, or (soon) about to start? */
export function inForce(r, t) { return t >= (r.startAt || 0) && t < (r.stopAt || Infinity); }

/**
 * NTML restrictions this center provides: {alerts, streams: [{id, text, kind, nm, remind, flights, pairs, under, min, ...}]}.
 * flights: airborne, still to leave our center over it; pairs: those projected within the horizon; under: below `remind`;
 * min: the smallest projected gap {sep, cs, lead, where}.
 * ships: [{f, pr, passes}] (passes: its route goes through our center). Spacing is the in-trail distance when
 * the leader reaches the restriction's fix or the edge of our center, whichever comes first (that is where we hand the
 * stream over), at their present ground speeds; a leader already past it: the distance between them now.
 */
export function mitAlerts(ships, items, env) {
  const alerts = [], streams = [];
  for (const it of items) {
    if (it.providing !== env.artcc || it.stopAt <= env.now) continue;
    const st = { id: it.id, text: it.p.text, to: it.requesting, kind: it.p.kind, nm: it.p.nm || null, remind: it.p.nm ? Math.round(it.p.nm * MIT_REMIND) : null,
      flights: 0, pairs: 0, under: 0, min: null,
      startAt: it.startAt, stopAt: it.stopAt, active: it.startAt <= env.now };
    streams.push(st);
    if (it.p.kind !== "mit") continue;
    const secs = it.p.sectors || [], nx = secs.length ? env.nextCenter && env.nextCenter(secs[0].artcc) : null;
    if (secs.length && !nx) { st.kind = "raw"; continue; }         // no sector shapes for that center
    const groups = new Map(), worst = new Map();
    for (const s of ships) {
      const { f, pr } = s;
      if (!s.passes || !destCovers(it.p.dests, f.arr) || !fromCovers(it.p, f, env)) continue;
      const c = classCovered(it.p, engineClass(f.type));
      if (c === false) continue;
      if (secs.length) {                                            // "to the controller working ZJX 78": spacing at our line
        const ho = handover(f, env.inside);
        const who = ho && receiver(ho.after, nx.areas, nx.owners, f.filed || f.alt);
        const sec = who != null && secs.find((x) => nx.owners.get(x.sector) === who);
        if (!sec) continue;
        const left = pr.entry == null, d = left ? -distNm(f.lat, f.lon, ho.at.lat, ho.at.lon) : pr.exit;
        if (d == null || d < -MIT_LEAD_PAST_NM) continue;
        const kt = speedOf(f), g = it.p.asOne ? "*" : who, th = Math.max(0, d) / kt * 60;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push({ s, f, pr, where: `TO ${sec.artcc}${sec.sector}`, d, kt, t: d / kt * 60, th, unsure: c == null });
        continue;
      }
      for (const pt of it.p.points) {
        const on = (f.all || []).find((a) => a.name === pt);
        if (!on) continue;
        const d = pr.fixD.has(pt) ? pr.fixD.get(pt) : -distNm(f.lat, f.lon, on.lat, on.lon);
        if (d < -MIT_LEAD_PAST_NM) break;
        const left = pr.entry == null, line = pr.exit != null && pr.exit < d;
        const h = left ? 0 : Math.max(0, line ? pr.exit : d);      // nm to where we hand it over
        const kt = speedOf(f), g = it.p.asOne ? "*" : pt;
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push({ s, f, pr, where: line ? env.artcc + " LINE" : pt, d, kt, t: d / kt * 60, th: h / kt * 60, unsure: c == null });
        break;
      }
    }
    for (const list of groups.values()) {
      list.sort((a, b) => a.th - b.th || a.d - b.d);                              // in the order we hand them over
      st.flights += list.filter((x) => x.d > 0 && x.pr.entry != null).length;
      for (let i = 1; i < list.length; i++) {
        const lead = list[i - 1], x = list[i];
        if (x.d <= 0 || x.pr.entry == null) continue;                          // past the fix, or already out of our center
        if (!inForce(it, env.now + x.th * 60000)) continue;
        const keep = !!(env.shown && env.shown(x.f.callsign, `mit|${it.id}`)), far = env.horizonMin + (keep ? KEEP_MIN : 0);
        if (x.pr.entry / x.kt * 60 > far || lead.th > far) continue;
        if (env.mine && env.shapes && !x.pr.pts.some((p) => p.in && [...env.mine].some((s) => inRings(p.lat, p.lon, env.shapes.get(s))))) continue;
        const sep = Math.max(0, (x.d - x.kt * lead.th / 60) - (lead.d - lead.kt * lead.th / 60));
        st.pairs++;
        if (!st.min || sep < st.min.sep) st.min = { sep, cs: x.f.callsign, lead: lead.f.callsign, where: x.where };
        if (sep < st.remind) st.under++;
        if (Math.round(sep) >= (keep ? it.p.nm : st.remind)) continue;
        // One per aircraft and restriction, whoever is ahead: a pair that swaps order isn't a new problem.
        if (worst.has(x.f.callsign) && worst.get(x.f.callsign) <= x.th) continue;
        worst.set(x.f.callsign, x.th);
        alerts.push({ key: `mit|${it.id}`, cat: "MIT", cs: x.f.callsign, lead: lead.f.callsign,
          act: Math.max(0, x.pr.entry / x.kt * 60), at: x.th, left: lead.th, to: it.requesting, sep: Math.round(sep), need: it.p.nm,
          status: lead.th < MIT_FIRM_MIN ? "due" : "verify",
          text: `${x.where}: ${Math.round(sep)} NM BEHIND ${lead.f.callsign}, NEED ${it.p.nm}`,
          src: [`NTML ${it.requesting}:${it.providing}`], unsure: x.unsure || lead.unsure || !!it.p.note, full: it.p.text });
      }
    }
  }
  return { alerts, streams };
}

const base = (w) => String(w).replace(/^([A-Z]{3,5})\d$/, "$1");
/** Is every word of `words` (fixes, airways, a STAR whatever its number) on the flight's route? */
export function onRoute(f, words) {
  const toks = new Set(String(f.route || "").toUpperCase().split(/[\s.]+/).map((t) => base(t.split("/")[0])));
  for (const a of f.all || []) toks.add(a.name);
  return words.every((w) => toks.has(base(w)));
}

/**
 * Flights on a stopped route: {alerts, found: Map(item id -> count)}. ships: airborne; ground: departures of our center.
 * Not for one that has the new route too, or that is already past the first stopped fix.
 */
export function rerouteAlerts(ships, ground, items, env) {
  const alerts = [], found = new Map();
  for (const it of items) {
    if (it.p.kind !== "reroute" || it.providing !== env.artcc || it.stopAt <= env.now) continue;
    found.set(it.id, 0);
    const onto = it.p.onto.map((w) => w.join(" ")).join(" OR ");
    const check = (f, pr) => {
      if (!destCovers(it.p.dests, f.arr) || !fromCovers(it.p, f, env)) return;
      const c = classCovered(it.p, engineClass(f.type));
      if (c === false) return;
      const off = it.p.off.find((w) => onRoute(f, w));
      if (!off || it.p.onto.some((w) => onRoute(f, w))) return;
      const kt = speedOf(f), fix = off.find((w) => (f.all || []).some((a) => a.name === w));
      let act = 0, at = null;
      if (pr) {
        if (pr.entry == null || (fix && !pr.fixD.has(fix))) return;
        const d = Math.min(fix ? pr.fixD.get(fix) : Infinity, pr.exit ?? Infinity);
        act = pr.entry / kt * 60; at = Number.isFinite(d) ? d / kt * 60 : null;
        if (act > env.horizonMin) return;
        if (env.mine && env.shapes && !pr.pts.some((p) => p.in && [...env.mine].some((s) => inRings(p.lat, p.lon, env.shapes.get(s))))) return;
      } else if (env.mine && env.shapes && ![...env.mine].some((s) => inRings(f.lat, f.lon, env.shapes.get(s)))) return;
      // In force when it gets there; a departure: now, or about to start.
      if (pr ? !inForce(it, env.now + (at || 0) * 60000) : it.startAt > env.now + CFR_LEAD_MS) return;
      found.set(it.id, found.get(it.id) + 1);
      alerts.push({ key: `rte|${it.id}`, cat: "RTE", cs: f.callsign, act, at, ground: !pr, status: "due", to: it.requesting, via: off.join(" "),
        text: `${off.join(" ")} STOPPED: REROUTE ${onto}`, src: [`NTML ${it.requesting}:${it.providing}`],
        unsure: c == null || !!it.p.note, full: it.p.text });
    };
    for (const s of ships) if (s.passes) check(s.f, s.pr);
    for (const f of ground) if (env.depArtcc(f.dep) === env.artcc) check(f, null);
  }
  return { alerts, found };
}

/** Departures that need a release. ground: [{callsign, dep, arr, type, lat, lon}]; env.depArtcc(icao). */
export function cfrAlerts(ground, items, env) {
  const out = [];
  for (const it of items) {
    if (it.p.kind !== "cfr" || it.providing !== env.artcc) continue;
    if (it.startAt > env.now + CFR_LEAD_MS || it.stopAt <= env.now) continue;
    for (const f of ground) {
      if (!destCovers(it.p.dests, f.arr)) continue;
      const c = classCovered(it.p, engineClass(f.type));
      if (c === false) continue;
      if (!(destCovers(it.p.from.airports, f.dep) || it.p.from.artccs.includes(env.depArtcc(f.dep)))) continue;
      if (env.mine && env.shapes && ![...env.mine].some((s) => inRings(f.lat, f.lon, env.shapes.get(s)))) continue;
      out.push({ key: `cfr|${it.id}`, cat: "CFR", cs: f.callsign, act: Math.max(0, (it.startAt - env.now) / 60000), at: null, to: it.requesting,
        status: "verify", text: `${f.dep} TO ${f.arr} CALL FOR RELEASE`, src: [`NTML ${it.requesting}:${it.providing}`],
        unsure: c == null || !!it.p.note, full: it.p.text });
    }
  }
  return out;
}

/* ---------------------------------------------------------------- all of it */

/**
 * flights: airborne [{callsign, dep, arr, type, altitude (filed text), filed, alt, cleared, trend, gs, lat, lon,
 * ahead, all, passes}]; env.cats: {LOA, DV, CONF, MIT, RTE, CFR} false hides one; ground: on the ground; items: NTML [{id, requesting, providing, startAt, stopAt, p}].
 * Returns {alerts (soonest first), streams, traffic: every flight in the center or entering it within the horizon
 * [{cs, type, dep, arr, alt, filed, entry (minutes, 0 = inside), noRoute}]}. Each flight gets its next LOA restriction only; `more` counts the later ones.
 */
export function buildDside({ flights = [], ground = [], items = [] }, env) {
  const alerts = [], ships = [], traffic = [], next = new Map();
  // What the list of all aircraft says about one without an alert: its next restriction and when, or one it already meets.
  env = { ...env, trace: (cs, n) => {
    if (env.cats && env.cats[n.cat] === false) return;
    const p = next.get(cs);
    if (!p || (n.state === "later" && (p.state !== "later" || n.act < p.act))) next.set(cs, n);
  } };
  const want = (a) => !(env.cats && env.cats[a.cat] === false) && !(env.acked && env.acked(a.cs, a.key));
  for (const f of flights) {
    const pr = project(f, env.inside);
    ships.push({ f, pr, passes: f.passes !== false });
    const entry = pr.entry == null ? null : pr.entry / speedOf(f) * 60;
    if (entry != null && entry <= env.horizonMin) traffic.push({ cs: f.callsign, type: String(f.type || "").replace(/^[HJ]\//, "").split("/")[0], dep: f.dep, arr: f.arr,
      alt: f.alt, filed: f.filed, entry, noRoute: !(f.ahead && f.ahead.length) });
    const la = loaAlerts(f, pr, env).filter(want), l = la.filter((a) => a.cat !== "CONF");
    alerts.push(...la.filter((a) => a.cat === "CONF"));
    if (l.length) alerts.push({ ...l[0], more: l.length - 1 });
  }
  const m = mitAlerts(ships, items, env), byCs = new Map();
  for (const a of m.alerts.filter(want)) {           // the soonest fix only: GRNCH after ZJAYX is the same gap
    const b = byCs.get(a.cs);
    const rank = (x) => x.at - (env.shown && env.shown(x.cs, x.key) ? KEEP_MIN : 0);      // don't swap between two fixes
    if (!b || rank(a) < rank(b)) byCs.set(a.cs, a);
  }
  const rr = rerouteAlerts(ships, ground, items, env);
  for (const s of m.streams) if (rr.found.has(s.id)) s.flights = rr.found.get(s.id);
  alerts.push(...byCs.values(), ...rr.alerts.filter(want), ...cfrAlerts(ground, items, env).filter(want));
  alerts.sort((a, b) => a.act - b.act || a.cs.localeCompare(b.cs));
  for (const x of traffic) x.next = next.get(x.cs) || null;
  traffic.sort((a, b) => a.entry - b.entry || a.cs.localeCompare(b.cs));
  return { alerts, streams: m.streams, traffic, ships };
}

/* ---------------------------------------------------------------- acknowledge / snooze */

/** store: {callsign: {key: until ms, or -1 for good}}. */
export function isAcked(store, cs, key, now = Date.now()) {
  const u = store[cs] && store[cs][key];
  return u === -1 || (u > 0 && u > now);
}
export function setAck(store, cs, key, until = -1) { (store[cs] = store[cs] || {})[key] = until; return store; }
