#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  alertLevel, alertList, airportStatus, aptMatches, arrivalDelay, arrivalFixOf, binEvents, demandBins,
  climbAdjusted, departureTime, distNm, etaAlong, feaCrossings, flightColor, flightCountRows, freeAdvisory, gdpAdvisory,
  groundStopAdvisory, hhmmToMs, isMilitary, modelGdp, nextAdvisoryNumber, nextTelcon, normApt, normFlight,
  opsPlanAdvisory, parseFilterSpec, pathLengthNm, pointAlong, pointInRing, predictTrack, rerouteAdvisory,
  searchCdrs, searchPlays, sectorLoads, segmentsCross, trimPathFrom, OEP35, fmtZ, ddhhmm,
  departureFixOf, carrierOf, hasArrived, releaseCompliance, proposedWheelsUp, gdpDepartureTime,
} from "../shared/command-center.js";
import { parsePlay } from "./build-playbook-data.mjs";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const NOW = Date.UTC(2026, 11, 17, 18, 0);
const MIN = 60e3;

const fl = (o) => ({ cs: "AAL1", air: true, dep: "KDFW", arr: "KPHL", gs: 450, alt: 35000, fpAlt: 35000, tas: 450, deptime: "", route: "", type: "B738", ...o });
const artccOf = (icao) => ({ KJFK: "ZNY", KLGA: "ZNY", KPHL: "ZNY", KBOS: "ZBW", KDFW: "ZFW" })[icao] || null;

t("OEP 35 has 35 airports", () => assert.equal(new Set(OEP35).size, 35));

t("normFlight reads a VATSIM pilot and a prefile", () => {
  const p = normFlight({ callsign: "dal12", cid: 1, latitude: 40, longitude: -75, altitude: 33000, groundspeed: 460, heading: 90,
    flight_plan: { departure: "KATL", arrival: "KJFK", aircraft_short: "A321", altitude: "FL350", cruise_tas: "450", deptime: "1830", route: "X" } });
  assert.equal(p.cs, "DAL12"); assert.equal(p.fpAlt, 35000); assert.equal(p.air, true); assert.equal(p.type, "A321");
  const q = normFlight({ callsign: "N1", flight_plan: { departure: "KBOS", arrival: "KBDL", aircraft_faa: "H/C172/G", altitude: "6000" } }, { prefile: true });
  assert.equal(q.prefile, true); assert.equal(q.air, false); assert.equal(q.fpAlt, 6000); assert.equal(q.type, "C172");
});

t("airport specs: ALL, 3-letter, ICAO, center, lists", () => {
  assert.ok(aptMatches("KPHL", "ALL"));
  assert.ok(aptMatches("KPHL", "PHL"));
  assert.ok(aptMatches("KPHL", "KPHL"));
  assert.ok(!aptMatches("KPHX", "PHL"));
  assert.ok(aptMatches("KLGA", "ZNY", artccOf));
  assert.ok(!aptMatches("KBOS", "ZNY", artccOf));
  assert.ok(aptMatches("KBOS", "JFK BOS"));
  assert.equal(normApt("phl"), "KPHL");
  assert.equal(normApt("ZNY"), "ZNY");
  assert.equal(normApt("EGLL"), "EGLL");
});

t("filter spec parse", () => {
  assert.deepEqual(parseFilterSpec("PHL"), [{ arr: "ALL", dep: "PHL" }, { arr: "PHL", dep: "ALL" }]);
  assert.deepEqual(parseFilterSpec("arr ewr"), [{ arr: "EWR", dep: "ALL" }]);
  assert.deepEqual(parseFilterSpec("from dfw to phl"), [{ arr: "PHL", dep: "DFW" }]);
  assert.equal(parseFilterSpec("MIL")[0].mil, true);
  assert.deepEqual(parseFilterSpec(""), []);
});

t("flight count rows: ALL first, Actv is airborne, Visib uses the viewport", () => {
  const flights = [fl({ cs: "A" }), fl({ cs: "B", dep: "KPHL", arr: "KBOS" }), fl({ cs: "C", air: false }), fl({ cs: "D", arr: "KJFK", lat: 0 })];
  const filters = parseFilterSpec("PHL");
  const rows = flightCountRows(flights, filters, { artccOf, visible: (f) => f.lat !== 0 });
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((r) => [r.arr, r.dep, r.actv, r.visib]), [["ALL", "ALL", 3, 2], ["ALL", "PHL", 1, 1], ["PHL", "ALL", 1, 1]]);
  assert.equal(flightColor(flights[0], filters, artccOf), rows[2].color);
  assert.equal(flightColor(flights[3], filters, artccOf), null);
});

t("military by callsign or type", () => {
  assert.ok(isMilitary({ cs: "RCH123", type: "B738" }));
  assert.ok(isMilitary({ cs: "N123", type: "C17" }));
  assert.ok(!isMilitary({ cs: "DAL12", type: "A321" }));
});

t("time helpers", () => {
  assert.equal(fmtZ(NOW), "1800Z");
  assert.equal(ddhhmm(NOW), "171800");
  assert.equal(hhmmToMs("1830", NOW), NOW + 30 * MIN);
  assert.equal(hhmmToMs("0130", NOW), NOW + 7.5 * 60 * MIN); // tomorrow
  assert.equal(hhmmToMs("1300", NOW), NOW - 5 * 60 * MIN); // earlier today
  assert.equal(hhmmToMs("abc", NOW), null);
  assert.equal(new Date(nextTelcon(NOW)).toISOString().slice(11, 16), "19:15");
  assert.equal(new Date(nextTelcon(NOW + 80 * MIN)).toISOString().slice(11, 16), "21:15");
});

t("geometry: path length, point along, polygon, crossing", () => {
  const path = [[40, -80], [40, -75]];
  const L = pathLengthNm(path);
  assert.ok(Math.abs(L - distNm(40, -80, 40, -75)) < 1e-9);
  const mid = pointAlong(path, L / 2);
  assert.ok(Math.abs(mid[1] + 77.5) < 0.05 && mid[0] > 40);
  assert.deepEqual(pointAlong(path, 1e6).slice(0, 2).map((x) => Math.round(x)), [40, -75]);
  const sq = [[0, 0], [0, 10], [10, 10], [10, 0]];
  assert.ok(pointInRing(5, 5, sq)); assert.ok(!pointInRing(15, 5, sq));
  assert.ok(segmentsCross([0, 0], [10, 10], [0, 10], [10, 0]));
  assert.ok(!segmentsCross([0, 0], [1, 1], [5, 5], [6, 7]));
});

t("trimPathFrom keeps the route ahead of the aircraft", () => {
  const path = [[40, -80], [40, -78], [40, -76], [41, -74]];
  assert.deepEqual(trimPathFrom(path, 40.1, -77), [[40.1, -77], [40, -76], [41, -74]]);
  assert.deepEqual(trimPathFrom(path, 40, -81), [[40, -81], [40, -78], [40, -76], [41, -74]]);
  assert.deepEqual(trimPathFrom([[1, 1]], 0, 0), [[0, 0], [1, 1]]);
});

t("departure time: connected pilots ignore the P-time, prefiles use it", () => {
  assert.equal(departureTime(fl({}), NOW), null);
  // Connected and parked: 24 min (the measured median), whatever the P-time; at least the taxi setting.
  assert.equal(departureTime(fl({ air: false, gs: 0, deptime: "1900" }), NOW), NOW + 24 * MIN);
  assert.equal(departureTime(fl({ air: false, gs: 0, deptime: "1700" }), NOW), NOW + 24 * MIN);
  assert.equal(departureTime(fl({ air: false, gs: 0 }), NOW, 30), NOW + 30 * MIN);
  // Taxiing: 8 min.
  assert.equal(departureTime(fl({ air: false, gs: 12, deptime: "1900" }), NOW), NOW + 8 * MIN);
  assert.equal(departureTime(fl({ air: false, prefile: true, deptime: "1900" }), NOW), NOW + 70 * MIN);
  assert.equal(departureTime(fl({ air: false, prefile: true, deptime: "1700" }), NOW), NOW);
});

t("climbAdjusted: climbing out uses 88% of the filed TAS", () => {
  const dep = [25.79, -80.29], arr = [40.64, -73.78];
  const f = fl({ gs: 165, alt: 460, fpAlt: 35000, tas: 435, lat: 25.8, lon: -80.3 });
  assert.equal(climbAdjusted(f, dep, arr).gs, 383);
  // Far from the origin but still climbing, nearer the origin than the destination.
  assert.equal(climbAdjusted({ ...f, lat: 28, lon: -79, alt: 14000 }, dep, arr).gs, 383);
  // Descending near the destination: unchanged.
  assert.equal(climbAdjusted({ ...f, lat: 39.5, lon: -74.5, alt: 14000 }, dep, arr).gs, 165);
  // Already fast, or on the ground: unchanged.
  assert.equal(climbAdjusted({ ...f, gs: 420 }, dep, arr).gs, 420);
  assert.equal(climbAdjusted({ ...f, air: false }, dep, arr).gs, 165);
});

t("predictTrack: airborne moves at groundspeed and descends near the end", () => {
  const path = [[40, -80], [40, -70]]; // ~460 nm
  const tr = predictTrack(fl({ gs: 480 }), path, { now: NOW, horizonMin: 120, stepMin: 10 });
  assert.equal(tr[0].t, NOW);
  assert.ok(Math.abs(distNm(40, -80, tr[3].lat, tr[3].lon) - 240) < 2);
  assert.ok(tr.length < 13, "stops when it lands");
  assert.ok(tr[tr.length - 1].alt < 35000);
  const prop = predictTrack(fl({ air: false, prefile: true, deptime: "1820" }), path, { now: NOW, horizonMin: 60, stepMin: 10 });
  assert.equal(prop[0].t, NOW + 30 * MIN);
  assert.equal(prop[0].alt, 0);
});

t("etaAlong: airborne and proposed", () => {
  const path = [[40, -80], [40, -75]];
  const L = pathLengthNm(path);
  const eta = etaAlong(fl({ gs: 400 }), path, NOW);
  assert.ok(eta > NOW + (L / 400) * 3600e3 && eta < NOW + (L / 250) * 3600e3);
  const p = etaAlong(fl({ air: false, deptime: "1900" }), path, NOW);
  assert.ok(p > NOW + 60 * MIN);
});

t("sector loads and Monitor/Alert", () => {
  const locate = (lat) => (lat > 0 ? "ZNY10" : null);
  const mk = (cs, active, mins) => ({ cs, active, pts: mins.map((m) => ({ t: NOW + m * MIN, lat: 1, lon: 0, alt: 30000 })) });
  const tracks = [mk("A", true, [0, 3, 6]), mk("B", true, [1]), mk("C", false, [2, 20]), mk("D", false, [200])];
  const loads = sectorLoads(tracks, locate, { now: NOW, horizonMin: 120, binMin: 15 });
  const L = loads.get("ZNY10");
  assert.deepEqual(L.active.slice(0, 2), [2, 0]);
  assert.deepEqual(L.proposed.slice(0, 2), [1, 1]);
  assert.equal(alertLevel(3, 0, 2), "red");
  assert.equal(alertLevel(2, 1, 2), "yellow");
  assert.equal(alertLevel(2, 0, 2), "green");
  const al = alertList(loads, () => 2);
  assert.equal(al[0].level, "yellow");
  assert.equal(al[0].firstAlert, 0);
  assert.equal(alertList(loads, () => 5).length, 0);
});

t("arrival fix from route", () => {
  assert.equal(arrivalFixOf("POSTS PADDE SVM J70 TEMPR ENE OOSHN5", "KBOS"), "OOSHN");
  assert.equal(arrivalFixOf("DCT BOS J1 ROBUC KBOS", "KBOS"), "ROBUC");
  assert.equal(arrivalFixOf("DCT", "KBOS"), "OTHER");
  assert.equal(arrivalFixOf("KAYYS.CHPPR1", "KATL"), "CHPPR");
});

t("demand bins and arrival delay", () => {
  const arr = [0, 5, 70, 75, 80].map((m, i) => ({ eta: NOW + m * MIN, key: i % 2 ? "A" : "B" }));
  const bins = demandBins(arr, { start: NOW, binMin: 60, count: 3 });
  assert.deepEqual(bins.map((b) => b.total), [2, 3, 0]);
  assert.deepEqual(bins[1].byKey, { B: 2, A: 1 });
  const d = arrivalDelay([0, 0, 0, 0].map((m) => NOW + m * MIN), 60, NOW);
  assert.equal(d.maxMin, 3);
  assert.equal(arrivalDelay([NOW], 0, NOW).maxMin, 0);
});

t("GDP by ration-by-schedule", () => {
  // 6 arrivals in the same minute, AAR 30 (one slot every 2 minutes); one is airborne (exempt).
  const arrivals = ["A", "B", "C", "D", "E", "F"].map((cs, i) => ({ cs, eta: NOW + 60 * MIN, etd: NOW + 10 * MIN + i, active: cs === "C", depCenter: cs === "F" ? "ZLA" : "ZOB" }));
  const m = modelGdp(arrivals, { aar: 30, start: NOW + 60 * MIN, end: NOW + 120 * MIN, now: NOW });
  const by = Object.fromEntries(m.flights.map((f) => [f.cs, f]));
  assert.equal(by.C.exempt, true);
  assert.equal(by.C.delayMin, 0);
  assert.deepEqual(["A", "B", "D", "E", "F"].map((c) => by[c].delayMin), [2, 4, 6, 8, 10]);
  assert.equal(m.maxDelayMin, 10); assert.equal(m.avgDelayMin, 6); assert.equal(m.controlled, 5);
  assert.equal(by.A.edct, by.A.etd + 2 * MIN);
  // Scope: only ZOB departures controlled.
  const s = modelGdp(arrivals, { aar: 30, start: NOW + 60 * MIN, end: NOW + 120 * MIN, now: NOW, scope: { mode: "centers", centers: ["ZOB"] } });
  assert.equal(s.flights.find((f) => f.cs === "F").exempt, true);
  // Outside the program window: not touched.
  const o = modelGdp(arrivals, { aar: 30, start: NOW + 120 * MIN, end: NOW + 180 * MIN, now: NOW });
  assert.equal(o.flights.length, 0);
});

t("GDP under its rate delays nobody (no slot rounding)", () => {
  // AAR 30: slots every 2 minutes. Spread-out arrivals in odd minutes keep their ETAs.
  const arrivals = [3, 11, 25, 41].map((m, i) => ({ cs: "X" + i, eta: NOW + 60 * MIN + m * MIN + 17e3, etd: NOW + 20 * MIN }));
  const m = modelGdp(arrivals, { aar: 30, start: NOW + 60 * MIN, end: NOW + 120 * MIN, now: NOW });
  assert.deepEqual(m.flights.map((f) => f.delayMin), [0, 0, 0, 0]);
  assert.ok(m.flights.every((f) => f.cta === f.eta && f.edct === f.etd));
  // Two in the same slot: the second waits for the next slot.
  const two = modelGdp([{ cs: "A", eta: NOW + 61 * MIN, etd: NOW }, { cs: "B", eta: NOW + 61.5 * MIN, etd: NOW }], { aar: 30, start: NOW + 60 * MIN, end: NOW + 120 * MIN, now: NOW });
  assert.deepEqual(two.flights.map((f) => [f.cs, f.cta]), [["A", NOW + 61 * MIN], ["B", NOW + 62 * MIN]]);
});

t("GDP: delays under minDelayMin are not assigned", () => {
  // Two arrivals in the same 2-minute slot: the second would wait 1.5 minutes.
  const arr = [{ cs: "A", eta: NOW + 61 * MIN, etd: NOW }, { cs: "B", eta: NOW + 61.5 * MIN, etd: NOW }];
  const m = modelGdp(arr, { aar: 30, start: NOW + 60 * MIN, end: NOW + 120 * MIN, now: NOW, minDelayMin: 5 });
  assert.deepEqual(m.flights.map((f) => f.delayMin), [0, 0]);
  assert.equal(m.maxDelayMin, 0);
  // Real overload still delays: 10 in the same minute at AAR 30.
  const big = modelGdp(Array.from({ length: 10 }, (_, i) => ({ cs: "X" + i, eta: NOW + 61 * MIN, etd: NOW })), { aar: 30, start: NOW + 60 * MIN, end: NOW + 120 * MIN, now: NOW, minDelayMin: 5 });
  assert.equal(big.maxDelayMin, 17);
  assert.ok(big.flights.every((f) => f.delayMin === 0 || f.delayMin >= 5));
});

t("GDP departure time: P-time or now, never taxi", () => {
  assert.equal(gdpDepartureTime({ deptime: "1830" }, NOW), hhmmToMs("1830", NOW));
  assert.equal(gdpDepartureTime({ deptime: "1830", prefile: true }, NOW), hhmmToMs("1830", NOW));
  assert.equal(gdpDepartureTime({ deptime: "1745" }, NOW), NOW, "P-time passed: now");
  assert.equal(gdpDepartureTime({ deptime: "" }, NOW), NOW);
  assert.equal(gdpDepartureTime({ air: true, deptime: "1830" }, NOW), null);
});

t("GDP: locked EDCTs keep their time and slot", () => {
  // AAR 6 (10 minute slots). A holds an EDCT from the first issue; B and C are new demand.
  const arr = [
    { cs: "A", eta: NOW + 62 * MIN, etd: NOW + 10 * MIN },
    { cs: "B", eta: NOW + 61 * MIN, etd: NOW + 5 * MIN },
    { cs: "C", eta: NOW + 63 * MIN, etd: NOW + 5 * MIN },
  ];
  const locked = { A: NOW + 30 * MIN };
  const m = modelGdp(arr, { aar: 6, start: NOW + 60 * MIN, end: NOW + 180 * MIN, now: NOW, minDelayMin: 5, locked });
  const by = Object.fromEntries(m.flights.map((f) => [f.cs, f]));
  assert.equal(by.A.edct, NOW + 30 * MIN); assert.equal(by.A.locked, true); assert.equal(by.A.delayMin, 20);
  assert.equal(by.A.cta, NOW + 82 * MIN);
  // A's slot (80-90) is taken, so B and C fill 60-70 and 70-80 around it.
  assert.equal(by.B.cta, NOW + 61 * MIN); assert.equal(by.C.cta, NOW + 70 * MIN);
  // Without the lock A would be re-rationed.
  const free = modelGdp(arr, { aar: 6, start: NOW + 60 * MIN, end: NOW + 180 * MIN, now: NOW, minDelayMin: 5 });
  assert.notEqual(free.flights.find((f) => f.cs === "A").edct, NOW + 30 * MIN);
});

t("hhmmToMs reads 2400 as midnight", () => {
  assert.equal(hhmmToMs("2400", NOW), hhmmToMs("0000", NOW));
  assert.equal(hhmmToMs("2401", NOW), null);
});

t("proposed wheels-up: P-time, plus 10 minutes for a prefile", () => {
  assert.equal(proposedWheelsUp({ deptime: "2359", prefile: true }, NOW), hhmmToMs("2359", NOW) + 10 * MIN);
  assert.equal(proposedWheelsUp({ deptime: "1830" }, NOW), hhmmToMs("1830", NOW));
  assert.equal(proposedWheelsUp({ deptime: "" }, NOW), null);
});

t("airport status colours follow the legend", () => {
  assert.equal(airportStatus({}).color, "green");
  assert.equal(airportStatus({ delayMin: 20 }).color, "yellow");
  assert.equal(airportStatus({ delayMin: 50 }).color, "red");
  assert.equal(airportStatus({ groundStop: true }).color, "orange");
  assert.equal(airportStatus({ gdp: true, delayMin: 10 }).color, "orange");
  assert.equal(airportStatus({ closed: true, delayMin: 90 }).color, "blue");
});

t("FEA crossings: line and polygon with altitude band", () => {
  const tr = (cs, alt) => ({ cs, active: true, pts: [0, 10, 20].map((m, i) => ({ t: NOW + m * MIN, lat: 40, lon: -80 + i, alt })) });
  const line = { kind: "line", pts: [[39, -78.5], [41, -78.5]] };
  const x = feaCrossings([tr("A", 30000), tr("B", 5000)], { ...line, altLo: 18000, altHi: 60000 });
  assert.deepEqual(x.map((e) => [e.cs, e.t]), [["A", NOW + 20 * MIN]]);
  const poly = { kind: "polygon", pts: [[39, -79.5], [41, -79.5], [41, -78.5], [39, -78.5]] };
  assert.equal(feaCrossings([tr("A", 30000)], poly)[0].t, NOW + 10 * MIN);
  const bins = binEvents([{ t: NOW + 1 * MIN, active: true }, { t: NOW + 16 * MIN, active: false }], NOW, 15, 4);
  assert.deepEqual(bins.slice(0, 2), [{ active: 1, proposed: 0 }, { active: 0, proposed: 1 }]);
});

t("playbook parse and search", () => {
  const html = `<td>BOS NO JFUND 1</td> Impacted Area or Flow: JFUND ARRIVAL IMPACT Facilities Included: ZOA/ZSE ZLC
    <table><tr><td VALIGN='TOP'><font>ORIGIN</font></td><td>FILTERS</td><td>ROUTE</td><td>DEST</td><td>REMARKS</td></tr>
    <tr><td VALIGN='TOP'>&nbsp; ZAU</td><td>&nbsp; -MKE</td><td>&nbsp; POSTS PADDE SVM</td><td>KBOS</td><td>&nbsp;</td></tr>
    <tr><td>ZMP</td><td></td><td>DLL HASTE</td><td>KBOS</td><td>NO CANADA</td></tr></table>`;
  const p = parsePlay(html);
  assert.equal(p.area, "JFUND ARRIVAL IMPACT");
  assert.deepEqual(p.facilities, ["ZOA", "ZSE", "ZLC"]);
  assert.deepEqual(p.routes[0], { origin: "ZAU", filters: "-MKE", route: "POSTS PADDE SVM", dest: "KBOS", remarks: "" });
  assert.equal(p.routes[1].remarks, "NO CANADA");
  const plays = [{ name: "BOS NO JFUND 1", ...p }, { name: "ATL NO CHPPR", area: "", facilities: ["ZTL"], routes: [] }];
  assert.equal(searchPlays(plays, "bos").length, 1);
  assert.equal(searchPlays(plays, "ZTL")[0].name, "ATL NO CHPPR");
  assert.equal(searchPlays(plays, "").length, 2);
});

t("playbook data file is well formed", () => {
  const d = JSON.parse(readFileSync(new URL("../data/playbook/plays.json", import.meta.url)));
  assert.ok(d.plays.length > 100);
  for (const p of d.plays) {
    assert.ok(p.name && Array.isArray(p.routes) && p.routes.length, p.name);
    for (const r of p.routes) assert.ok(!/[<>]/.test(r.route + r.origin + r.dest), p.name);
  }
});

t("CDR search", () => {
  const db = { KBOS: { KCLT: [["BOSCLTN1", "SSOXS", "SSOXS7 SSOXS Q167", "3", "N", "NE TO FLORIDA"]], CYUL: [["BOSYULLB", "LBSTA", "LBSTA8 LBSTA", "2", "Y", ""]] } };
  assert.equal(searchCdrs(db, { orig: "BOS" }).length, 2);
  assert.equal(searchCdrs(db, { dest: "CLT" })[0].code, "BOSCLTN1");
  assert.equal(searchCdrs(db, { fix: "LBSTA" })[0].dest, "CYUL");
  assert.equal(searchCdrs(db, { play: "FLORIDA" }).length, 1);
  assert.equal(searchCdrs(db, { orig: "JFK" }).length, 0);
});

t("advisories: numbering and formats", () => {
  assert.equal(nextAdvisoryNumber([{ num: 4, at: NOW - MIN }, { num: 9, at: NOW - 86400e3 }], NOW), 5);
  const m = modelGdp([{ cs: "A", eta: NOW + 60 * MIN, etd: NOW + 10 * MIN }, { cs: "B", eta: NOW + 60 * MIN, etd: NOW + 10 * MIN }], { aar: 30, start: NOW + 60 * MIN, end: NOW + 180 * MIN, now: NOW });
  const g = gdpAdvisory(m, { num: 7, airport: "KLGA", artcc: "ZNY", now: NOW, aar: 30, start: NOW + 60 * MIN, end: NOW + 180 * MIN, proposed: true, reason: "WEATHER / THUNDERSTORMS" });
  assert.match(g, /^ATCSCC ADVZY 007 LGA\/ZNY 12\/17\/2026 CDM PROPOSED GROUND DELAY PROGRAM/);
  assert.match(g, /ARRIVALS ESTIMATED FOR: 17\/1900Z - 17\/2100Z/);
  assert.match(g, /ANTICIPATED MAXIMUM DELAY: 2/);
  assert.match(g, /\n\nEFFECTIVE TIME: 171800 - 172100\nSIGNATURE: 26\/12\/17 18:00$/);
  assert.ok(!/COMMENTS:/.test(g), "empty fields are left out");
  const gs = groundStopAdvisory({ num: 8, airport: "KEWR", artcc: "ZNY", now: NOW, until: NOW + 60 * MIN, facilities: ["ZNY", "ZDC"] });
  assert.match(gs, /CDM GROUND STOP/);
  assert.match(gs, /GROUND STOP PERIOD: 17\/1800Z - 17\/1900Z/);
  assert.match(gs, /DEP FACILITIES INCLUDED: \(MANUAL\) ZNY ZDC/);
  const rr = rerouteAdvisory({ num: 9, now: NOW, start: NOW, end: NOW + 4 * 60 * MIN, name: "BOS NO JFUND 1", facilities: ["ZAU", "ZOB"], routes: [{ origin: "ZAU", filters: "-MKE", dest: "KBOS", route: "POSTS PADDE" }] });
  assert.match(rr, /ROUTE RQD\/PLAYBOOK/);
  assert.match(rr, /TMI ID: RRDCC009/);
  assert.match(rr, /ZAU -MKE {2}KBOS {2}POSTS PADDE/);
  const op = opsPlanAdvisory({ num: 1, now: NOW, validFrom: NOW, validTo: NOW + 5 * 3600e3, terminal: ["LGA/EWR - VOLUME"], sections: [{ title: "ZNY", items: [{ when: "UNTIL 2100", text: "LGA GROUND STOP" }] }], telcon: nextTelcon(NOW) });
  assert.match(op, /VALID FOR 171800 THRU 172300/);
  assert.match(op, /ENROUTE CONSTRAINTS:\nNONE/);
  assert.match(op, /1\. ZNY\nUNTIL 2100 {4}-LGA GROUND STOP/);
  assert.match(op, /NEXT PLANNING TELCON: 171915/);
  assert.equal(m.openSlots.length, 60 - 2, "two of the 60 program slots are taken");
  assert.match(freeAdvisory({ num: 2, now: NOW, title: "fyi", text: "hello" }), /ADVZY 002 DCC 12\/17\/2026 FYI\n\nHELLO/);
});

t("FSM colouring keys and arrived flights", () => {
  assert.equal(normApt("YYZ"), "CYYZ");
  assert.equal(normApt("PHL"), "KPHL");
  assert.equal(normApt("ZNY"), "ZNY");
  assert.equal(normApt("EGLL"), "EGLL");
  assert.equal(departureFixOf("DEEZZ5 CANDR J60 PSB", "KLGA"), "DEEZZ");
  assert.equal(departureFixOf("KLGA DCT WHITE J209 SBY", "KLGA"), "WHITE");
  assert.equal(departureFixOf("J60 PSB", "KLGA"), "PSB");
  assert.equal(departureFixOf("", "KLGA"), "OTHER");
  assert.equal(carrierOf("DAL123"), "DAL");
  assert.equal(carrierOf("N123AB"), "GA");
  const atl = [33.64, -84.43], lga = [40.78, -73.87];
  assert.ok(hasArrived({ air: false, lat: 33.65, lon: -84.42 }, lga, atl));
  assert.ok(!hasArrived({ air: true, lat: 33.65, lon: -84.42 }, lga, atl));
  assert.ok(!hasArrived({ air: false, lat: 40.78, lon: -73.87 }, lga, atl), "still at the departure field");
  assert.ok(!hasArrived({ air: false, lat: 33.65, lon: -84.42 }, atl, atl), "same field both ends: not arrived");
});

t("release compliance: EDCT and CFR windows", () => {
  const T = NOW + 30 * MIN;
  assert.equal(releaseCompliance({ t: T, now: NOW }).code, "WAITING");
  assert.equal(releaseCompliance({ t: T, now: T - 4 * MIN }).code, "DUE");
  assert.equal(releaseCompliance({ t: T, now: T + 6 * MIN }).code, "PAST");
  assert.equal(releaseCompliance({ t: T, now: T, air: true, wheelsUp: T + 4 * MIN }).code, "COMPLIANT");
  assert.equal(releaseCompliance({ t: T, now: T, air: true, wheelsUp: T + 4 * MIN, earlyMin: 2, lateMin: 1 }).code, "LATE", "CFR window is -2/+1");
  assert.equal(releaseCompliance({ t: T, now: T, air: true, wheelsUp: T - 3 * MIN, earlyMin: 2, lateMin: 1 }).code, "EARLY");
  assert.equal(releaseCompliance({ t: T, now: T, air: true }).code, "AIRBORNE");
});

console.log(`\n${passed} passed`);
