// EDST Aircraft List and Departure List: preferred route to be issued (ERAM TI 6110.101 3.1.3.10, 4.1.3.6) and the
// EDCT column (4.1.3.2). Pure functions. Tests: node scripts/test-edst-pref.mjs

import { checkFlight } from "./prd-check.js";

const FRD = /^[A-Z]{2,5}\d{6}$/;             // BDR226015: a route amended in flight starts at one
const NEAR = 0.85;                           // one fix off a long route isn't worth a flag

/**
 * The FAA preferred route to issue, or null.
 * f: {dep, arr, route, type, tas, altitude, deptime}; rows: data/prd/to-<DEST>.json.
 * null: the filed route follows one, there is none for the city pair, none applies (altitude, aircraft class,
 * equipment, hours), or the route was already amended in flight.
 */
export function prefToIssue(f, rows, now = Date.now()) {
  if (!f || !f.route || !rows || !rows.length) return null;
  const first = String(f.route).toUpperCase().split(/[\s.]+/).filter((t) => t && t !== String(f.dep || "").toUpperCase())[0] || "";
  if (FRD.test(first.split("/")[0])) return null;
  const r = checkFlight(f, rows, now);
  if (r.status !== "flag" || r.best.cmp.score >= NEAR) return null;
  return { route: r.best.route, type: r.best.row[2] };
}

const apt4 = (s) => { const a = String(s || "").toUpperCase().trim(); return /^[A-Z]{3}$/.test(a) ? "K" + a : a; };
const hhmm = (ms) => new Date(ms).toISOString().slice(11, 16).replace(":", "");

/** VATFLOW hub state -> {edct: Map callsign -> ms, gs: Set of airports under a ground stop for our center}. */
export function programsFrom(state, artcc, now = Date.now()) {
  const edct = new Map(), gs = new Set();
  const art = String(artcc || "").toUpperCase().replace(/^K(?=Z)/, "");
  for (const [k, e] of Object.entries((state && state.edcts) || {})) {
    const cs = String((e && e.cs) || k).toUpperCase();
    if (e && +e.t) edct.set(cs, +e.t);
  }
  for (const g of Object.values((state && state.groundStops) || {})) {
    if (!g || !g.airport) continue;
    const until = +g.until || Date.parse(g.until);
    if (until && until < now) continue;
    const scope = String(g.scope || "").toUpperCase().split(/[\s,]+/).filter((x) => /^K?Z[A-Z]{2}$/.test(x)).map((x) => x.slice(-3));
    if (scope.length && art && !scope.includes(art)) continue;
    gs.add(apt4(g.airport));
  }
  return { edct, gs };
}

/** EDCT column text: "1845", "GS" (destination under a ground stop), "CNCL" (had one, now gone) or "". */
export function edctText(cs, arr, prog, had) {
  if (!prog) return "";
  const t = prog.edct.get(cs);
  if (t) return hhmm(t);
  if (prog.gs.has(apt4(arr))) return "GS";
  return had && had.has(cs) ? "CNCL" : "";
}
