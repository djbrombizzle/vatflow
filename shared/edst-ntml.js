// EDST Update Area (UA): NTML entries from the VATFLOW hub (GET /hub/ntml, vATCSCC's Discord log) that name our facility.
// Providing = we have to do it: alerts until acknowledged. Requesting = our own: listed only.
// Pure. Tests: node scripts/test-edst-ntml.mjs
import { parseRestriction, destCovers } from "./dside-ntml.js";

const KEEP_MS = 12 * 3600e3;                    // how long an ended entry is remembered, to tell "changed" from "new"
const up = (s) => String(s || "").toUpperCase().replace(/\s+/g, " ").trim();

/** One entry as posted: an identical repost is the same entry, the same restriction another day isn't. */
export function entrySig(x) {
  const body = up(x.raw).replace(/^\d{1,2}\/\d{4} /, "") || `${up(x.restriction)} ${x.stopAt} ${x.requesting}:${x.providing}`;
  return body + "|" + x.startAt;
}
/** Which restriction it is, whatever its miles or minutes: "ORD VIA BONNT 10 MIT" updates "ORD VIA BONNT 20 MIT". As on the hub. */
export function entryKey(x) {
  return `${x.requesting}:${x.providing} ` + up(x.restriction).replace(/\b\d+ ?(MIT|MINIT)\b/g, "# $1");
}

/**
 * The entries for our facilities (codes: ["ZJX"], or ["A80", "ZTL"] for an approach position), and what is new.
 * seen: {sig: {k, t, w, until, ack}}, changed here. Returns {rows, unread, fresh}: rows are
 * {id, sig, role: "prov" | "req", text, requesting, providing, startAt, stopAt, active, unread, was, p};
 * fresh = providing entries never seen before (chime once).
 */
export function ntmlRows(items, codes, seen, now) {
  const mine = new Set((codes || []).map(up).filter(Boolean)), rows = [];
  let fresh = 0;
  for (const s of Object.keys(seen)) if (!(now - seen[s].until < KEEP_MS)) delete seen[s];
  for (const x of items || []) {
    const prov = mine.has(up(x.providing)), req = mine.has(up(x.requesting));
    if ((!prov && !req) || !(x.stopAt > now)) continue;
    const sig = entrySig(x), text = up(x.restriction), w = `${hhmm(x.startAt)}-${hhmm(x.stopAt)}`;
    let e = seen[sig];
    if (prov && !e) {
      const k = entryKey(x);
      let old = null;
      for (const o of Object.values(seen)) if (o.k === k && o.until >= x.startAt && (!old || o.at > old.at)) old = o;
      e = seen[sig] = { k, t: text, w, at: now, until: x.stopAt, ack: 0, was: old ? (old.t !== text ? old.t : old.w) : "" };
      fresh++;
    }
    rows.push({ id: x.id, sig, role: prov ? "prov" : "req", text, requesting: up(x.requesting), providing: up(x.providing), startAt: x.startAt, stopAt: x.stopAt,
      active: x.startAt <= now, unread: prov && !e.ack, was: prov ? e.was : "", p: parseRestriction(x.restriction) });
  }
  const rank = (r) => (r.role === "req" ? 2 : r.unread ? 0 : 1);
  rows.sort((a, b) => rank(a) - rank(b) || a.startAt - b.startAt || (a.text < b.text ? -1 : 1));
  return { rows, unread: rows.filter((r) => r.unread).length, fresh };
}

export function hhmm(t) { return new Date(t).toISOString().slice(11, 16).replace(":", ""); }

/** Does this entry cover the aircraft ({dep, arr, route: names along its route})? Only plain entries; false when not sure. */
export function entryCovers(p, ac) {
  if (!p || p.kind === "raw" || !destCovers(p.dests, ac.arr)) return false;
  if (p.from && p.from.airports.length && !destCovers(p.from.airports, ac.dep)) return false;
  const names = new Set((ac.route || []).map((n) => up(n).replace(/\d[A-Z]?$/, "")));
  if (p.kind === "mit") return p.points.some((n) => names.has(n));
  if (p.kind === "reroute") return p.off.some((a) => a.every((n) => names.has(n.replace(/\d$/, ""))));
  return p.kind === "cfr" && !!(p.from && p.from.airports.length);       // "ALL ZAU ORD CFR": the center is checked by its own rules
}

/** Is a fix of this entry inside one of our sectors? fixes: name -> [[lat, lon], ...]; shapes: sector GeoJSONs. */
export function inMySector(p, artcc, sectors, fixes, shapes) {
  if (!p || p.kind !== "mit" || !sectors.length) return false;
  const num = (s) => String(s).toUpperCase().replace(/^0+(?=\d)/, ""), mine = new Set(sectors.map(num));
  const areas = (shapes || []).flatMap((g) => (g.features || []).filter((f) => up(f.properties.artcc) === artcc && mine.has(num(f.properties.sector))));
  return p.points.some((n) => (fixes[n] || []).some(([la, lo]) => areas.some((f) =>
    (f.geometry.type === "Polygon" ? [f.geometry.coordinates] : f.geometry.coordinates).some((g) => inRing(lo, la, g[0])))));
}
function inRing(x, y, r) {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  }
  return c;
}
