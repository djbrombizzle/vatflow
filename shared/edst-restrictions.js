// Restrictions View of the EDST (ERAM TI 6110.101 3.2.5.3): the LOA and SOP crossing restrictions VATFLOW already has
// (ZJX and ZDC SOP descent tables, and the LOAs between them and their neighbors), for a whole center or one flight.
// Pure: positions, boundaries and staffing come in through ctx. Tests: node scripts/test-edst-restrictions.mjs
import { ROWS as ZJX_ROWS, SECTORS as ZJX_SECTORS, SECTOR_REF as ZJX_REF, SECTOR_FALLBACK, SOP_ID as ZJX_SOP } from "./zjx-sop-data.js";
import { ROWS as ZDC_ROWS, SECTORS as ZDC_SECTORS, SECTOR_REF as ZDC_REF, SOP_ID as ZDC_SOP } from "./zdc-sop-data.js";
import { matchFlight, primaryAirports, satellitePrimaries, parseRouting, crossingFixes, engineClass, onlineFacilities } from "./zdc-sop-match.js";
import { densify, pointInRings } from "./zjx-sop-match.js";
import { matchReference, artccId } from "./zdc-reference-match.js";
import { REF_DOCS as ZJX_DOCS, REF_ITEMS as ZJX_ITEMS } from "./zjx-reference-data.js";
import { REF_DOCS as ZDC_DOCS, REF_ITEMS as ZDC_ITEMS } from "./zdc-reference-data.js";
import { vnasRule, vnasAlt, vnasClass, groupMap, routeHas, condHolds } from "./dside-vnas.js";

const SOP = {
  ZJX: { rows: ZJX_ROWS, sectors: ZJX_SECTORS, ref: ZJX_REF, id: ZJX_SOP, shapes: "data/vzjx-sectors.geojson" },
  ZDC: { rows: ZDC_ROWS, sectors: ZDC_SECTORS, ref: ZDC_REF, id: ZDC_SOP, shapes: "data/vzdc-sectors.geojson" },
};
const CATS = /^(Arrival|Departure|Overflight|Clearance)/;
const DOCS = new Map([...ZDC_DOCS, ...ZJX_DOCS].map((d) => [d.id, d]));
// LOA rules, once each: the ZJX-ZDC LOA is in both sets.
const LOA = (() => {
  const seen = new Set(), out = [];
  for (const it of [...ZJX_ITEMS, ...ZDC_ITEMS]) {
    if (!it.live || !it.restr || !it.from || !it.to || !CATS.test(it.cat || "")) continue;
    const k = [it.from, it.to, it.title, it.restr].join("|");
    if (!seen.has(k)) { seen.add(k); out.push(it); }
  }
  return out;
})();
const short = (a) => String(a || "").replace(/^K(?=[A-Z0-9]{3}$)/, "");
const up = (s) => String(s || "").toUpperCase();

export { onlineFacilities };

/** Path of the sector shapes a center's SOP table needs, or null. */
export const shapesPath = (artcc) => (SOP[artcc] ? SOP[artcc].shapes : null);
/** {sector: name} for the centers with an SOP table. */
export const sectorsOf = (artcc) => (SOP[artcc] ? SOP[artcc].sectors : {});

/** Sector GeoJSON -> Map(sector -> rings [[lat, lon], ...]), all altitudes together. */
export function sectorRings(artcc, geojson) {
  const out = new Map();
  for (const f of (geojson && geojson.features) || []) {
    const g = f.geometry, num = String((f.properties || {}).sector || "").padStart(2, "0");
    if (!g) continue;
    const polys = g.type === "MultiPolygon" ? g.coordinates : g.type === "Polygon" ? [g.coordinates] : [];
    if (!out.has(num)) out.set(num, []);
    out.get(num).push(...polys.map((p) => p[0].map(([lon, lat]) => [lat, lon])));
  }
  if (artcc === "ZJX") for (const [s, list] of Object.entries(SECTOR_FALLBACK)) {
    const rings = out.has(s) ? [] : list.flatMap((x) => out.get(x) || []);
    if (rings.length) out.set(s, rings);
  }
  return out;
}

const CLASS_WORD = { jet: /^(?:JETS?|J)\b:?/, turboprop: /^(?:TURBOPROPS?|TP|PROPS?|P)\b:?/, piston: /^(?:PISTONS?|PN|PROPS?|P)\b:?/ };
const ANY_CLASS = /^(?:JETS?|J|TURBOPROPS?|TP|PROPS?|PISTONS?|PN|P)(?::|\s)/;

/**
 * "MAATY @ 11,000" -> {fix: "MAATY", fl: 110, spd: null}; "BDRY AOB FL230" -> {fix: "", fl: 230}. The parts of a
 * restriction the crossing menu can be filled in with. Anything that leaves room for doubt (different altitudes by
 * sector, an aircraft class we don't know) gives fl null: the controller reads it and picks.
 * names: the fixes ahead on the route, to choose between "JAMIE/EWOOD @ 100".
 */
export function parseCrossing(text, type = "", names = []) {
  const none = { fix: "", fl: null, spd: null };
  let parts = up(text).split(/\s*;\s*|,\s+(?=(?:TP|PROPS?|JETS?|PN)\b)/).map((s) => s.trim()).filter(Boolean);
  const classed = parts.filter((s) => ANY_CLASS.test(s));
  if (classed.length) {
    const re = CLASS_WORD[engineClass(type) || ""];
    parts = re ? classed.filter((s) => re.test(s)).slice(0, 1).map((s) => s.replace(re, "").trim()) : [];
  }
  // Another altitude for some aircraft or another sector, or a climb ("or lower requested"): not ours to fill in.
  if (parts.some((s) => /\((?:[^)]*\s)?(?:@|AOB|AT)\s*(?:FL)?\d[^)]*\)|\/ FL\d|^Z[A-Z]{2}\d\d:|\bOR (?:REQ|LOWER)/.test(s))) return none;
  const found = [];
  for (const part of parts) for (const c of part.split(/\s+\/\s+/)) {
    const m = /(?:^|\s)(?:@|AOB|AT)\s*(FL)?(\d{1,2},\d{3}|\d{2,5})(?:\/(\d{3})\s*KT?)?(?!\d|,\d|\s*(?:KT|NM|MIT))/.exec(c);
    if (!m) continue;
    const n = +m[2].replace(",", ""), fl = n >= 1000 ? Math.round(n / 100) : n;
    if (fl < 10 || fl > 600) continue;
    const bdry = /^BDRY \(([A-Z]{3,5})\)/.exec(c), xf = bdry ? [bdry[1]] : crossingFixes(c);
    found.push({ fix: xf.find((f) => names.includes(f)) || "", fl, spd: m[3] ? +m[3] : null });
  }
  if (!found.length) return none;
  const onRoute = found.filter((f) => f.fix && names.includes(f.fix));
  const pick = onRoute.length ? onRoute : found;
  return pick.every((f) => f.fl === pick[0].fl) ? pick[0] : none;
}

const sopEntry = (artcc, row, index) => ({
  id: "S" + index, src: "SOP", doc: SOP[artcc].id, ref: SOP[artcc].ref[row[0]] || "", from: row[0], to: row[5] || "",
  apt: row[8] || row[1], acft: row[2] || "", via: row[3] || "", text: row[4],
  note: [row[6], row[7]].filter(Boolean).join(" \u00b7 "), imposed: true, row,
});
const loaEntry = (artcc, it, index) => ({
  id: "L" + index, src: "LOA", doc: (DOCS.get(it.doc) || {}).title || it.doc, ref: it.ref || "", from: it.from, to: it.to,
  apt: [(it.dep || []).map(short).join("/"), (it.arr || []).map(short).join("/")].map((s, i) => (s ? (i ? "" : "from ") + s : "")).filter(Boolean).join(" "),
  acft: it.acft && it.acft !== "any" && it.acft !== "all" ? up(it.acft) : "", via: (it.fixes || []).join(" "), text: it.restr,
  note: it.title || "", imposed: artccId(it.from) === artcc, item: it,
});

/* ---- vNAS (the hub's /hub/vnas-restrictions): what a center typed in the vNAS Airspace Manager */
const f3 = (n) => String(n).padStart(3, "0");
const words = (s) => String(s || "").replace(/([a-z])([A-Z])/g, "$1 $2").toUpperCase();
function vnasAltText(a) {
  if (!a) return "";
  const r = vnasAlt(a);
  if (!r) return [words(a.type), ...(a.altitudes || [])].join(" ");
  return r.say || (r.op === "via" ? "DESCEND VIA" : `${r.op === "at" ? "AT" : up(r.op)} ${f3(r.fl)}`);
}
function vnasSpdText(s) {
  if (!s || !(s.speeds || []).length) return "";
  const t = { At: "AT", AtOrBelow: "AOB", AtOrAbove: "AOA" }[s.type] || words(s.type);
  return `${t} ${s.speeds.join("-")}${/mach/i.test(s.units) ? " MACH" : "KT"}`;
}
const TYPE_WORD = { Jets: "JET", Turboprops: "TP", Hptps: "HPTP", Props: "PROP", Rnav: "RNAV", NonRnav: "NON-RNAV" };
/** Our own sectors as "24/25", another facility as "A80 1L". */
const unit = (fac, secs, artcc) => (fac === artcc && secs.length ? secs.join("/") : [fac, secs.join("/")].filter(Boolean).join(" "));
function vnasEntry(r, artcc, groups, index) {
  const rule = vnasRule(r, artcc, groups), loc = r.locationRestriction, fix = loc && (loc.type === "Fix" ? loc.location : words(loc.type));
  return { id: "V" + index, src: "vNAS", doc: "vNAS Airspace Manager", ref: r.groupName || "",
    from: unit(r.owningFacilityId, rule.from, artcc), to: unit(rule.to, rule.toSectors, artcc),
    apt: [rule.dir === "dep" ? "from" : rule.dir === "over" ? "overflights" : "", (r.applicableAirports || []).map(short).join("/")].filter(Boolean).join(" "),
    acft: rule.types.map((t) => TYPE_WORD[t] || up(t)).join(" "), via: r.route || "",
    text: [fix, vnasAltText(r.altitudeRestriction), vnasSpdText(r.speedRestriction), r.routeRestriction && r.routeRestriction.route ? "VIA " + r.routeRestriction.route : ""].filter(Boolean).join(" ") || "SEE NOTES",
    note: [rule.flows.join("/"), ...(r.notes || []).map((n) => (n.classification && n.classification !== "General" ? n.classification + ": " : "") + n.message)].filter(Boolean).join(" \u00b7 "),
    imposed: r.owningFacilityId === artcc, vnas: rule };
}
const vnasLists = new Map();
/** Adds a center's vNAS restrictions (the hub's answer) to its list. Returns how many. */
export function setVnas(artcc, j) {
  const groups = groupMap(j.airportGroups);
  vnasLists.set(artcc, (j.restrictions || []).map((r, i) => vnasEntry(r, artcc, groups, i)));
  cache.delete(artcc);
  return vnasLists.get(artcc).length;
}

const cache = new Map();
/**
 * Every restriction of a center. imposed: true = our center (or sector) has to meet it, false = a neighbor has to
 * before handing the aircraft to us.
 */
export function allRestrictions(artcc) {
  if (!cache.has(artcc)) {
    const sop = SOP[artcc] ? SOP[artcc].rows.map((r, i) => sopEntry(artcc, r, i)) : [];
    const loa = LOA.map((it, i) => [it, i]).filter(([it]) => artccId(it.from) === artcc || artccId(it.to) === artcc)
      .map(([it, i]) => loaEntry(artcc, it, i));
    cache.set(artcc, sop.concat(loa, vnasLists.get(artcc) || []));
  }
  return cache.get(artcc);
}

/** sector: "78" (gives or receives). q: words that must all appear (airport, fix, facility, altitude). */
export function filterRestrictions(list, { sector = "", q = "" } = {}) {
  const words = up(q).split(/\s+/).filter(Boolean).map((w) => (/^K[A-Z]{3}$/.test(w) ? w.slice(1) : w));
  return list.filter((r) => {
    if (sector && !String(r.from).split("/").includes(sector) && !String(r.to).split("/").includes(sector)) return false;
    if (!words.length) return true;
    const hay = up([r.from, r.to, r.apt, r.acft, r.via, r.text, r.note, r.doc, r.row ? r.row[1] : ""].join(" "));
    return words.every((w) => hay.includes(w));
  });
}

const geoCache = new Map();
function sopGeo(artcc) {
  if (!geoCache.has(artcc)) geoCache.set(artcc, { primaries: primaryAirports(SOP[artcc].rows), satPrimaries: satellitePrimaries(SOP[artcc].rows) });
  return geoCache.get(artcc);
}
const offlineCond = (text) => /\b(Z[A-Z]{2}|N90) (offline|closed|clsd)\b/i.exec(text || "");

/**
 * The restrictions that apply to one flight, and are still ahead of it.
 * flight: {dep, arr, route, type, altitude, rules}
 * ctx: {path: [{name, lat, lon}] whole route from the airport, ahead: [{name, lat, lon}] fixes still ahead,
 *       here: [lat, lon] when airborne (else null), ll(icao) -> [lat, lon] | null,
 *       inArtcc(id, lat, lon) -> true | false | null, rings: Map from sectorRings (or null), online: Set of ARTCCs | null}
 * Returns entries of allRestrictions plus {crossing: parseCrossing(...), partial: the route only partly matches}.
 */
export function restrictionsForFlight(artcc, flight, ctx) {
  const all = allRestrictions(artcc), path = ctx.path || [], ahead = ctx.here ? ctx.ahead || [] : path;
  const names = path.map((p) => p.name), aheadNames = ahead.map((p) => p.name);
  const passed = (f) => !!ctx.here && names.includes(f) && !aheadNames.includes(f);
  const pts = (L) => L.filter((p) => p.lat != null && p.lon != null).map((p) => [p.lat, p.lon]);
  const start = ctx.here || (ctx.ll && ctx.ll(up(flight.dep)));
  const left = densify([...(start ? [start] : []), ...pts(ahead)], 0.035);
  const out = [];
  const add = (e, partial, fix) => {
    const crossing = parseCrossing(e.text, flight.type, aheadNames);
    if (!crossing.spd && e.row && /^\d{3}( ?KT)?$/i.test(e.row[7] || "")) crossing.spd = parseInt(e.row[7], 10);
    out.push({ ...e, partial, crossing, order: fix && aheadNames.includes(fix) ? aheadNames.indexOf(fix) : 1e3 });
  };

  if (SOP[artcc]) {
    const online = ctx.online;
    const hits = matchFlight(flight, { rows: SOP[artcc].rows, ll: ctx.ll, ...sopGeo(artcc), extraFixes: names,
      facilityOpen: online ? (f) => online.has(f) : undefined });
    const memo = new Map();
    // About 6 NM of what is left of the route inside the sector: clipping a corner doesn't count.
    const crosses = (sec) => {
      if (!memo.has(sec)) {
        const rings = ctx.rings && ctx.rings.get(sec);
        memo.set(sec, !rings || left.length < 2 ? !ctx.rings : left.filter((p) => pointInRings(p, rings)).length >= 3);
      }
      return memo.get(sec);
    };
    for (const m of hits) {
      if (m.fix && passed(m.fix)) continue;
      if (!(m.fix && aheadNames.includes(m.fix)) && !crosses(m.row[0])) continue;
      const cond = parseRouting(m.row[3]).cond;
      add({ ...all[m.index], cond: cond && !online ? cond.map((c) => c.fac + (c.open ? " open" : " closed")).join(", ") : "" }, m.quality !== "full", m.fix);
    }
  }

  const loa = all.filter((e) => e.item), vnas = all.filter((e) => e.vnas);
  if (!loa.length && !vnas.length) return finish(out);
  const track = densify([...(ctx.ll && ctx.ll(up(flight.dep)) ? [ctx.ll(up(flight.dep))] : []), ...pts(path)], 0.1);
  const firstMemo = new Map();
  const first = (id) => {
    if (!firstMemo.has(id)) firstMemo.set(id, track.findIndex((p) => ctx.inArtcc(id, p[0], p[1]) === true));
    return firstMemo.get(id);
  };
  const isIn = (id) => !!ctx.here && ctx.inArtcc(id, ctx.here[0], ctx.here[1]) === true;
  const conus = (apt) => /^[KC]/.test(up(apt));
  const byItem = new Map(loa.map((e) => [e.item, e]));
  for (const m of matchReference(flight, loa.map((e) => e.item), { extraFixes: names })) {
    const it = m.item, from = artccId(it.from), to = artccId(it.to), ours = first(artcc);
    if (track.length > 1 && ours < 0) continue;                                     // never in our airspace
    if (!from && m.role === "dep" && ctx.here && ctx.ll && far(ctx.ll(up(flight.dep)), ctx.here)) continue;
    if (it.from === "ZWY" ? conus(flight.dep) : it.to === "ZWY" && conus(flight.arr)) continue;   // oceanic: no boundary here
    if (to && to !== "ZWY" && (isIn(to) || (track.length > 1 && first(to) < 0))) continue;        // delivered, or not going there
    if (from && from !== "ZWY" && track.length > 1 && first(from) < 0) continue;
    if (from && to && first(from) >= 0 && first(to) >= 0 && first(from) > first(to)) continue;    // the other way
    if (m.hits.length && m.hits.every((f) => passed(f))) continue;
    const c = offlineCond(it.title + " " + it.restr), fac = c && c[1].toUpperCase();
    if (fac && ctx.online && ctx.online.has(fac)) continue;
    add({ ...byItem.get(it), cond: fac && !ctx.online ? "only with " + fac + " offline" : "" }, false, m.hits.find((f) => aheadNames.includes(f)));
  }

  // vNAS. Its conditions are free text, so what can't be checked makes it partial ("?"), and then nothing is filled in.
  const has = routeHas(new Set([...names, ...up(flight.route).split(/[\s./]+/), up(flight.dep), up(flight.arr)]));
  const alt = +String(flight.altitude || "").replace(/\D/g, "") || null, who = { arr: up(flight.arr), route: flight.route, filed: alt > 1000 ? alt / 100 : alt, alt: null };
  const samples = track.map(([lat, lon]) => ({ lat, lon })), resolve = (n) => { const p = path.find((x) => x.name === n && x.lat != null); return (p && [p.lat, p.lon]) || (ctx.fix && ctx.fix(n)) || null; };
  for (const e of vnas) {
    const r = e.vnas, to = artccId(r.to), own = to === artcc;
    if (r.skip && r.skip !== "other" && r.skip !== "no altitude") continue;                         // listed under All only
    // Between two other facilities, or with an approach control about no airport in particular: not this flight's as far as we can tell.
    if (!e.imposed && !own) continue;
    if (!r.airports.size && !(e.imposed ? own || /^Z[A-Z]{2}$/.test(r.to) : /^Z[A-Z]{2}$/.test(e.from.split(" ")[0]))) continue;
    if (r.dir === "dep" ? !r.airports.has(up(flight.dep)) : r.airports.size && !r.airports.has(up(flight.arr))) continue;
    const cls = vnasClass(r.types, flight.type);
    if (cls === false || (r.cond.any.length && !r.cond.any.some((alt) => alt.every(has)))) continue;
    if (track.length > 1 && first(artcc) < 0) continue;
    if (r.dir === "dep" && !e.imposed && ctx.here && ctx.ll && far(ctx.ll(up(flight.dep)), ctx.here)) continue;
    if (to && !own && (isIn(to) || (track.length > 1 && (first(to) < 0 || first(to) < first(artcc))))) continue;
    const tests = r.cond.tests.map((t) => (t.kind === "alt" && !who.filed ? null : condHolds(t, who, samples, resolve, has)));
    if (tests.includes(false)) continue;
    // Of "TROYZ or 40 NE BAL", the one on the route; a distance from a fix can't be checked here.
    const spots = r.where ? [r.where, ...(r.where.or || [])].filter((w) => w.fix) : [], there = spots.filter((w) => w.nm != null || (names.includes(w.fix) && !passed(w.fix)));
    if (spots.length && !there.length) continue;
    const spot = there.find((w) => w.nm == null) || there[0], at = spot && spot.fix;
    const sides = r.from.map((s) => ctx.rings && ctx.rings.get(s)).filter(Boolean);
    if (e.imposed && sides.length && sides.length === r.from.length && left.length > 1 && !sides.some((x) => left.filter((p) => pointInRings(p, x)).length >= 3)) continue;
    const unsure = cls == null || tests.includes(null) || !!r.cond.rest || (r.dir === "over" && !r.airports.size) || (e.imposed && r.from.length > 0 && sides.length < r.from.length);
    if (unsure && e.text === "SEE NOTES") continue;                                             // nothing to act on, and maybe not its rule
    const one = !unsure && !r.flows.length && at && spot.nm == null && r.alt && !r.alt.any && !r.alt.say && (r.alt.op === "at" || r.alt.op === "aob");
    out.push({ ...e, partial: unsure, crossing: { fix: one ? at : "", fl: one ? r.alt.fl : null, spd: null }, order: at && aheadNames.includes(at) ? aheadNames.indexOf(at) : 1e3 });
  }
  return finish(out);
}
// The ones with an altitude first, in the order the aircraft meets them.
function finish(list) {
  return list.map((e, i) => [e, i]).sort(([a, i], [b, j]) => (a.crossing.fl == null) - (b.crossing.fl == null) || a.order - b.order || i - j).map(([e]) => e);
}
function far(a, b) {
  return !!a && Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos((a[0] * Math.PI) / 180)) > 1;    // 60 NM
}
