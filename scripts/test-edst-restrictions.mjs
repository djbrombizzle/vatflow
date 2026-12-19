#!/usr/bin/env node
// Restrictions View (shared/edst-restrictions.js) with the real SOP / LOA tables, sector shapes and navigation data.
import { readFileSync } from "node:fs";
import { bindAirports, seedNavData } from "../shared/route-engine.js";
import { getAirport, hasAirport, seedAirports } from "../shared/fca-metering.js";
import { departurePath } from "../shared/edst-trial-path.js";
import { allRestrictions, filterRestrictions, parseCrossing, restrictionsForFlight, sectorRings, setVnas, shapesPath } from "../shared/edst-restrictions.js";

let failed = 0;
const assert = (c, m) => { if (c) console.log("ok:", m); else { failed++; console.error("FAIL:", m); } };
const json = (p) => JSON.parse(readFileSync(new URL("../" + p, import.meta.url)));
const nav = (n) => json(`data/nav/${n}.json`);
seedNavData({ meta: nav("meta"), fixes: nav("fixes"), navaids: nav("navaids"), airways: nav("airways"), procedures: nav("procedures"), preferred: nav("preferred") });
bindAirports(getAirport, hasAirport);
seedAirports({ KATL: [33.6367, -84.4281], KIAD: [38.9445, -77.4558], KBWI: [39.1754, -76.6683], KMCO: [28.4294, -81.309],
  KTPA: [27.9755, -82.5332], KCLT: [35.214, -80.9431], KBOS: [42.3643, -71.0052], KDEN: [39.8617, -104.6731], KLAX: [33.9425, -118.408] });

// Crossings
const pc = (t, type = "B738", names = []) => { const p = parseCrossing(t, type, names); return [p.fix, p.fl, p.spd].join(); };
assert(pc("MAATY @ 11,000", "B738", ["MAATY"]) === "MAATY,110,", "fix and altitude in feet");
assert(pc("MAATY @ 11,000") === ",110,", "a fix that isn't ahead is left to the controller");
assert(pc("BDRY AOB FL230 descending to 11,000") === ",230,", "boundary: altitude only");
assert(pc("DOCCS @ 110/250K", "B738", ["DOCCS"]) === "DOCCS,110,250", "speed");
assert(pc("JAMIE/EWOOD @ 100", "B738", ["EWOOD"]) === "EWOOD,100,", "the fix on the route");
assert(pc("45 NM NW of GNV @ FL240", "B738", ["GNV"]) === ",240,", "an offset from a fix isn't the fix");
assert(pc("DANGR AOB 290, ABV LGA", "B738", ["DANGR"]) === "DANGR,290,", "text after the altitude");
assert(pc("Jets MAATY @ 11,000 (280 kt TPA S); TP AOB 9,000") === ",110,", "by aircraft class: jet");
assert(pc("Jets MAATY @ 11,000 (280 kt TPA S); TP AOB 9,000", "DH8D") === ",90,", "by aircraft class: turboprop");
assert(pc("Jets MAATY @ 11,000; TP AOB 9,000", "ZZZZ") === ",,", "unknown class: nothing filled in");
for (const t of ["ZTL20: AOB FL260; ZTL22: AOB FL240", "AOB FL350 (F11 deps) / FL330 (DAB deps)", "INPIN AOB FL290 (TP AOB FL270)",
  "@220 or req lower; 280KT", "10 MIT min", "AOA FL310", "\u2191 FL230 or lower requested", "7 MIT", "D/V", "Y280"]) assert(pc(t) === ",,", "not filled in: " + t);

// Lists
assert(allRestrictions("ZJX").length > 300 && allRestrictions("ZDC").length > 400, "ZJX and ZDC have SOP and LOA rows");
assert(allRestrictions("ZTL").length > 50 && allRestrictions("ZTL").every((r) => r.src === "LOA"), "a neighbor has its LOA rows: " + allRestrictions("ZTL").length);
assert(!allRestrictions("ZLA").length, "no data: an empty list");
assert(new Set(allRestrictions("ZJX").map((r) => r.id)).size === allRestrictions("ZJX").length, "ids are unique");
const s78 = filterRestrictions(allRestrictions("ZJX"), { sector: "78" });
assert(s78.length && s78.every((r) => r.from === "78" || r.to === "78"), "by sector");
assert(filterRestrictions(allRestrictions("ZJX"), { q: "KMCO bdry" }).length > 0, "by airport and word");

// Flights
const rings = { ZJX: sectorRings("ZJX", json(shapesPath("ZJX"))), ZDC: sectorRings("ZDC", json(shapesPath("ZDC"))) };
const bounds = {};
for (const f of json("data/artcc-boundaries-high.geojson").features) {
  const id = String(f.properties.id || "").toUpperCase().replace(/^K(?=Z)/, "");
  const g = f.geometry;
  (bounds[id] = bounds[id] || []).push(...(g.type === "MultiPolygon" ? g.coordinates : [g.coordinates]).map((p) => p[0]));
}
const inRing = (lat, lon, r) => { let c = false; for (let i = 0, j = r.length - 1; i < r.length; j = i++) { const [xi, yi] = r[i], [xj, yj] = r[j]; if ((yi > lat) !== (yj > lat) && lon < ((xj - xi) * (lat - yi)) / (yj - yi) + xi) c = !c; } return c; };
const inArtcc = (id, lat, lon) => (bounds[id] ? bounds[id].some((r) => inRing(lat, lon, r)) : null);
assert(inArtcc("ZJX", 30.5, -82) === true && inArtcc("ZTL", 33.6, -84.4) === true, "(boundaries loaded)");
const run = (artcc, f, extra = {}) => {
  const p = departurePath(f.dep, f.arr, f.route);
  const path = p ? p.fixes : [];
  return restrictionsForFlight(artcc, f, { path, ahead: path, here: null, ll: getAirport, inArtcc, rings: rings[artcc] || null, online: new Set(), ...extra });
};
const show = (L) => L.map((r) => `${r.from}>${r.to || "-"} ${r.text}`).join(" | ");
const mco = { dep: "KATL", arr: "KMCO", route: "SMLTZ3 WALET ZJAYX GRNCH5", type: "B739/L", altitude: "FL330", rules: "I" };
let L = run("ZJX", mco);
console.log("   ATL-MCO, ZJX:", show(L));
assert(L.length > 0 && L.every((r) => r.src === "LOA" || !r.row[1].includes("ATL")), "ATL to MCO has restrictions in ZJX");
assert(L.some((r) => r.src === "LOA" && !r.imposed), "what ZTL owes us");
L = run("ZTL", mco);
console.log("   ATL-MCO, ZTL:", show(L));
assert(L.length && L.every((r) => r.imposed), "seen from ZTL, they are ours to meet");
const tpa = { dep: "KATL", arr: "KTPA", route: "BANNG3 LUCKK HONID MAATY6", type: "A321/L", altitude: "360", rules: "I" };
L = run("ZJX", tpa);
console.log("   ATL-TPA, ZJX:", show(L));
const m = L.find((r) => /MAATY @/.test(r.text));
assert(m && m.crossing.fix === "MAATY" && m.crossing.fl === 110, "MAATY at 11,000 is ready for the crossing menu");
const p = departurePath(tpa.dep, tpa.arr, tpa.route).fixes, at = p.findIndex((x) => x.name === "MAATY");
const past = run("ZJX", tpa, { here: [p[at].lat - 0.05, p[at].lon], ahead: p.slice(at + 1) });
assert(!past.some((r) => r.crossing.fix === "MAATY"), "gone once MAATY is behind the aircraft: " + show(past));
assert(!run("ZJX", { dep: "KLAX", arr: "KDEN", route: "", type: "B738", altitude: "350" }).length, "a flight that never comes near: none");
L = run("ZDC", { dep: "KATL", arr: "KIAD", route: "KATL PENCL3 PENCL SOT LVL AML KIAD", type: "B752/L", altitude: "350", rules: "I" });
console.log("   ATL-IAD, ZDC:", show(L));
assert(L.length > 0 && !L.some((r) => r.from === "ZDC" && r.to === "ZTL"), "ATL to IAD in ZDC, northbound only");
assert(L.findIndex((r) => r.crossing.fl == null) < 0 || L.slice(L.findIndex((r) => r.crossing.fl == null)).every((r) => r.crossing.fl == null), "altitudes first");

// vNAS rows (the hub's answer), as ZTL has them.
const loc = (location) => ({ type: "Fix", location }), alt = (type, ...altitudes) => ({ type, altitudes });
const vr = (id, x) => ({ id, route: "", groupName: "", flightType: "Arrivals", applicableAirports: ["KATL"], applicableFlows: [], applicableAircraftTypes: [], owningFacilityId: "ZTL",
  owningSectorIds: ["49"], requestingFacilityId: "A80", requestingSectorIds: ["1L"], altitudeRestriction: null, locationRestriction: null, speedRestriction: null, routeRestriction: null, notes: [], ...x });
const before = allRestrictions("ZTL").length;
setVnas("ZTL", { artcc: "ZTL", airportGroups: [{ name: "ATL SATS", airportIds: ["KPDK", "KFTY"] }], restrictions: [
  vr("a", { route: "OZZZI#", applicableAircraftTypes: ["Rnav", "Jets"], altitudeRestriction: alt("At", "12000"), locationRestriction: loc("OZZZI"), speedRestriction: { type: "At", speeds: [250], units: "Knots" } }),
  vr("b", { route: "OZZZI#", applicableFlows: ["ATL WEST"], altitudeRestriction: alt("At", "14000"), locationRestriction: loc("OZZZI") }),
  vr("c", { route: "South of GRD", altitudeRestriction: alt("AtOrBelow", "FL240"), requestingFacilityId: "ZTL", owningSectorIds: ["24"], requestingSectorIds: ["49"] }),
  vr("d", { applicableAirports: ["ATL SATS"], altitudeRestriction: alt("AtOrBelow", "11000"), locationRestriction: loc("OZZZI") }),
  vr("e", { owningFacilityId: "A80", owningSectorIds: ["1L"], requestingFacilityId: "ZTL", requestingSectorIds: ["49"], flightType: "Departures", altitudeRestriction: alt("ClimbingTo", "14000") }),
  vr("f", { owningFacilityId: "GSO", owningSectorIds: ["1S"], requestingFacilityId: "CLT", requestingSectorIds: ["1Q"], applicableAirports: [], flightType: "", altitudeRestriction: alt("At", "4000") }),
  vr("g", { owningSectorIds: ["48"], requestingFacilityId: "CLT", requestingSectorIds: ["1N"], applicableAirports: [], flightType: "", altitudeRestriction: alt("At", "4000") }),
] });
const V = allRestrictions("ZTL").filter((r) => r.vnas);
assert(V.length === 7 && allRestrictions("ZTL").length === before + 7, "vNAS rows are added to the center's list");
assert(V[0].from === "49" && V[0].to === "A80 1L" && V[0].text === "OZZZI AT 120 AT 250KT" && V[0].acft === "RNAV JET" && V[0].apt === "ATL", "a row reads like the others: " + V[0].text);
assert(V[2].to === "49" && V[0].imposed && !V[4].imposed && V[4].from === "A80 1L", "our own sectors by number; who has to meet it");
assert(filterRestrictions(V, { sector: "24" }).length === 1, "sector filter works on them");
const oz = { dep: "KBOS", arr: "KATL", route: "OZZZI1", type: "B738/L", altitude: "350", rules: "I" };
const V2 = (f) => restrictionsForFlight("ZTL", f, { path: [{ name: "OZZZI", lat: 34.3, lon: -83.4 }], ll: getAirport, inArtcc: () => true, rings: null, online: null }).filter((r) => r.vnas);
L = V2(oz);
assert(L.some((r) => r.id === "V0") && L.some((r) => r.id === "V1") && !L.some((r) => r.id === "V3" || r.id === "V4"), "the ones for this arrival: " + L.map((r) => r.id));
assert(L.find((r) => r.id === "V1").crossing.fl === null, "a runway flow leaves doubt: no altitude filled in");
assert(!L.some((r) => r.id === "V5" || r.id === "V6"), "approach controls it has nothing to do with: not listed");
assert(L.find((r) => r.id === "V2").partial, "a condition in words is marked ?");
assert(!V2({ ...oz, type: "C172/G" }).some((r) => r.id === "V0"), "jets only");
assert(V2({ ...oz, arr: "KPDK" }).some((r) => r.id === "V3"), "a named airport group");
// "A80 departures landing KRDU" is for those only.
setVnas("ZTL", { artcc: "ZTL", airportGroups: [], restrictions: [vr("h", { applicableAirports: ["KATL"], flightType: "Departures", route: "Landing KRDU", requestingFacilityId: "ZJX", altitudeRestriction: alt("AtOrBelow", "FL290") })] });
const V3 = (arr) => restrictionsForFlight("ZTL", { ...oz, dep: "KATL", arr }, { path: [], ll: getAirport, inArtcc: () => true, rings: null, online: null }).filter((r) => r.vnas);
assert(V3("KRDU").length === 1 && !V3("KRDU")[0].crossing.fl && V3("KMIA").length === 0, "landing somewhere else: not listed");

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
