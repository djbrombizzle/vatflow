/**
 * EDST: the fixes an aircraft flies on a trial or amended route, with coordinates, so the conflict probe tests
 * the new route. The hub's routeFixes only cover the filed route. Uses the same route engine as the GPD
 * (airways, SIDs/STARs, fix-radial-distances). Tests: node scripts/test-edst-trial-path.mjs
 */
import {
  bindAirports, buildRouteAnchors, buildRouteAnchorsForAircraft, inNavCoverage, loadNavData,
} from "./route-engine.js";
import { getAirport, hasAirport, isAirportsReady, loadAirports } from "./fca-metering.js";
import { distNm, routeDest, routeTokens } from "./edst-plans.js";

const PROBE_NM = 120;            // the conflict probe's look-ahead

/** Navigation data and airports. Rejects when the navigation data can't be loaded. */
export async function prepareTrialPath(root = "../../") {
  bindAirports(getAirport, hasAirport);
  await Promise.all([
    loadNavData(root + "data/nav"),
    isAirportsReady() ? null : loadAirports().catch(() => null),
  ]);
}

/** Fixes of a flight that hasn't departed, from its airport: {lat, lon, fixes}, or null without data. */
export function departurePath(dep, arr, route) {
  const from = getAirport(String(dep || "").toUpperCase());
  if (!from) return null;
  const p = trialPath({ lat: from[0], lon: from[1], dep, arr }, route, { direct: true });
  return p.fixes.length ? { lat: from[0], lon: from[1], fixes: p.fixes } : null;
}

/**
 * Route elements the navigation data can't place: an unknown fix or airway (an old AIRAC cycle), shown [XXX]. Empty
 * unless both airports are known and in our coverage (an overseas route has elements we have no data for).
 */
export function unknownElements(dep, arr, route) {
  const from = getAirport(String(dep || "").toUpperCase());
  const dest = getAirport(String(arr || "").toUpperCase());
  if (!from || !dest || !inNavCoverage(from[0], from[1]) || !inNavCoverage(dest[0], dest[1])) return [];
  const t = routeTokens(route), to = String(arr || "").toUpperCase();
  const body = t.filter((x) => x !== String(dep).toUpperCase() && x !== to);
  if (!body.length) return [];
  const b = buildRouteAnchors({ dep, arr: to, route: body.join(" ") }, { origin: from });
  return [...new Set(b.unresolved)].filter((x) => /^[A-Z][A-Z0-9]{1,6}$/.test(x) && x !== "DCT");
}

/**
 * ac: {lat, lon, hdg, dep, arr}. route: route string ("XXX J60 YYY KIAD", dotted ERAM form works too).
 * direct: true when the aircraft goes from here straight to the first fix of the route; else the route is
 * joined at the fixes ahead of the aircraft.
 * Returns {fixes: [{name, lat, lon}], missing: [token]}; missing = route elements we have no data for, which
 * are left out of the path.
 */
export function trialPath(ac, route, { direct } = {}) {
  const dep = String(ac.dep || "").toUpperCase();
  const arr = routeDest(route) || String(ac.arr || "").toUpperCase();
  const body = routeTokens(route).filter((t) => t !== dep && t !== arr);
  const here = [+ac.lat, +ac.lon];
  const dest = getAirport(arr);
  if (!body.length) {
    return dest ? { fixes: [{ name: arr, lat: dest[0], lon: dest[1] }], missing: [] } : { fixes: [], missing: arr ? [arr] : [] };
  }
  const p = { dep: direct ? "" : dep, arr, route: body.join(" "), lat: here[0], lon: here[1], hdg: ac.hdg, phase: "air" };
  const base = direct ? buildRouteAnchors(p, { origin: here }) : buildRouteAnchorsForAircraft(p);
  const anchors = direct ? base.anchors.slice(1) : base.anchors.filter((a) => a.kind !== "now");
  const missing = [...new Set(base.unresolved)];
  // Overseas parts are left out by the route engine. That matters only within the probe's look-ahead.
  if (base.oceanicSkipped.length) {
    let nm = 0, pa = here;
    for (const a of anchors) {
      if (dest && a.ll[0] === dest[0] && a.ll[1] === dest[1]) break;
      nm += distNm(pa[0], pa[1], a.ll[0], a.ll[1]);
      pa = a.ll;
    }
    if (nm < PROBE_NM || !inNavCoverage(here[0], here[1])) missing.push(...base.oceanicSkipped);
  }
  return { fixes: anchors.map((a) => ({ name: a.name, lat: a.ll[0], lon: a.ll[1] })), missing: [...new Set(missing)] };
}
