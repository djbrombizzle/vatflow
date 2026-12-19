/**
 * TFM reroutes for the EDST (TI 6110.101 3.2.1.2): the VATFLOW Command Center's reroute advisories matched with
 * flights. An advisory is {id, num, kind: "reroute", name, action, at, until, ended, text}; its routes are the
 * ORIG / DEST / ROUTE table in the text (shared/command-center.js, rerouteAdvisory). No network, no DOM.
 */
import { applyApr } from "./edst-apr.js";
import { shortApt } from "./edst-acl-route.js";

const up = (s) => String(s || "").trim().toUpperCase();
const toks = (s) => up(s).split(/[\s.]+/).map((x) => x.split("/")[0]).filter((x) => x && x !== "DCT");

/** The route table of an advisory's text: [{orig: [..], not: [..], dest: [..], route, segment}]. segment: between > and <. */
export function rerouteRows(text) {
  const L = String(text || "").toUpperCase().split(/\r?\n/);
  const h = L.findIndex((x) => /^ORIG\s+DEST\s+ROUTE\b/.test(x));
  if (h < 0) return [];
  const d = L[h].indexOf("DEST"), r = L[h].indexOf("ROUTE"), raw = [];
  for (const line of L.slice(h + 1)) {
    if (!line.trim()) { if (raw.length) break; continue; }
    if (/^[-\s]+$/.test(line)) continue;
    if (/^[A-Z ]+:/.test(line)) break;
    const o = line.slice(0, d).trim(), t = line.slice(d, r).trim(), x = line.slice(r).trim();
    if (!o && !t && raw.length) raw[raw.length - 1][2] += " " + x;       // a long route goes on
    else raw.push([o, t, x]);
  }
  const list = (s) => s.split(/[\s,/]+/).filter(Boolean);
  return raw.map(([o, t, x]) => {
    const route = x.replace(/^[A-Z0-9]{4,8}:\s*/, ""), seg = />([^<]+)</.exec(route);      // "ORDMSY1N: ..." is a CDR
    return {
      orig: list(o).filter((y) => y[0] !== "-"), not: list(o).filter((y) => y[0] === "-").map((y) => y.slice(1)),
      dest: list(t), route: toks(route.replace(/[<>]/g, " ")).join(" "), segment: seg ? toks(seg[1]).join(" ") : "",
    };
  }).filter((x) => x.dest.length && x.route);
}

/** An airport against a list of airports (KBWI or BWI) and centers (ZDC). centerOf(icao) -> "ZDC" | "". */
function inList(apt, list, centerOf) {
  const a = up(apt);
  if (!a) return false;
  return list.some((x) => (/^K?Z[A-Z]{2}$/.test(x) && x.replace(/^K(?=Z)/, "") === centerOf(a)) || x === a || x === shortApt(a));
}

/** Running, or starting within two hours. */
export function rerouteRunning(a, now) {
  return !!a && a.kind === "reroute" && !a.ended && (!a.until || a.until > now) && (a.at || 0) <= now + 7200000;
}

/**
 * The reroute that applies to a flight, or null.
 * f: {dep, arr, airborne, etd (ms, proposed flights), base: the route it would replace (remaining route when airborne)}
 * Returns {id, num, name, action, until, route (the new route), segment (the protected part, dotted)}.
 */
export function rerouteFor(f, advisories, centerOf, now = Date.now()) {
  const dep = up(f.dep), arr = up(f.arr), base = toks(f.base);
  if (!dep || !arr || !base.length) return null;
  for (const a of advisories || []) {
    if (!rerouteRunning(a, now)) continue;
    if (!f.airborne && f.etd && a.until && f.etd > a.until) continue;
    for (const r of a._rows || (a._rows = rerouteRows(a.text))) {
      if (!inList(arr, r.dest, centerOf) || (r.orig.length && !inList(dep, r.orig, centerOf)) || inList(dep, r.not, centerOf)) continue;
      let t = r.route.split(" ").filter((x) => x !== dep && x !== shortApt(dep) && x !== arr && x !== shortApt(arr));
      if (f.airborne) {                                                   // joins it at a fix still ahead
        const i = t.findIndex((x) => base.includes(x) && !/\d/.test(x));
        if (i < 0) continue;
        t = t.slice(i);
      }
      if (!t.length) continue;
      let at = -1;
      if (t.every((x) => (at = base.indexOf(x, at + 1)) >= 0)) return null;       // files it already
      const route = applyApr(f.base, { route: t.join(" ") }, dep, arr);
      const seg = r.segment ? r.segment.split(" ").filter((x) => t.includes(x)) : t;
      return { id: a.id, num: a.num, name: a.name || a.title || "", action: a.action || "", until: a.until || 0, route, segment: seg.join(".") };
    }
  }
  return null;
}
