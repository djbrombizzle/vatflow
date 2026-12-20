// Tests for shared/approach-core.js (the Approach page). Run: node scripts/test-approach.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  traconRings, traconAirports, wakeCat, requiredNm, FINAL_KT, timeToFly, sequence, createClimbLog, climbAlerts, exitAhead,
  atisInfo, metarInfo, atisAlerts, splitForecast, departureAt, fromPilot, fmtZ, fmtMin, LOSE_MIN_SEC
, workloadForecast, workloadLevel, hhmmMs
} from "../shared/approach-core.js";
import { traconRules, mitOfNotes, flowOf, flowFits, makeResolver, crossingAlerts, handoffFtFor, trailLimits, trailAlerts } from "../shared/approach-center.js";

const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, (msg || "") + ` ${a} vs ${b} (±${tol})`);
const runways = JSON.parse(readFileSync(new URL("../data/nav/runways.json", import.meta.url)));
const geo = JSON.parse(readFileSync(new URL("../data/approach-boundaries.geojson", import.meta.url)));

// the TRACON and its airports
{
  const a80 = traconRings(geo.features.find((f) => f.properties.id === "A80"));
  assert.ok(a80.length >= 1 && a80[0].length > 10);
  const apts = traconAirports(a80, runways, ["ATL", "AHN", "CSG", "MCN"]);
  assert.equal(apts[0].icao, "KATL", "primary first");
  const ids = new Set(apts.map((a) => a.icao));
  assert.ok(ids.has("KPDK") && ids.has("KFTY"), "satellites inside");
  assert.ok(!ids.has("KCLT") && !ids.has("KJAX"), "not other TRACONs' airports");
  assert.deepEqual(traconRings({ geometry: { type: "Polygon", coordinates: [[[1, 2], [3, 4], [5, 6]]] } }), [[[2, 1], [4, 3], [6, 5]]]);
  assert.deepEqual(traconRings(null), []);
}

// wake
assert.equal(wakeCat("A388"), "J"); assert.equal(wakeCat("B77W"), "H"); assert.equal(wakeCat("H/B744/L"), "H");
assert.equal(wakeCat("B752"), "B757"); assert.equal(wakeCat("B738"), "L"); assert.equal(wakeCat("C172"), "S"); assert.equal(wakeCat("PC12"), "S");
assert.equal(requiredNm("H", "L"), 5); assert.equal(requiredNm("H", "S"), 6); assert.equal(requiredNm("J", "L"), 7);
assert.equal(requiredNm("L", "L"), 3); assert.equal(requiredNm("L", "L", 4), 4); assert.equal(requiredNm("L", "S"), 4); assert.equal(requiredNm("B757", "S"), 4);

// time to fly: 10 nm at final speed + 10
near(timeToFly(10, 140, 140), 10 / 150 * 3600, 0.01);
near(timeToFly(40, 300, 140), (10 / 300 + 20 / 210 + 10 / 150) * 3600, 0.01);

// the sequencer at KATL landing west (26R / 27L): three arrivals in a row on the north side, one heavy
{
  const atl = { icao: "KATL", lat: 33.6367, lon: -84.4281, ends: runways.KATL };
  const now = Date.UTC(2026, 11, 20, 18, 0);
  const at = (nmEast, nmNorth) => [33.6495 + nmNorth / 60, -84.4095 + nmEast / 60 / Math.cos(33.65 * Math.PI / 180)];
  const fl = (cs, type, east, north, alt, gs, hdg = 270) => { const [lat, lon] = at(east, north); return { callsign: cs, type, lat, lon, alt, gs, hdg, arr: "KATL", status: "AIRBORNE" }; };
  const flights = [
    fl("DAL1", "B77W", 8, 0, 3500, 160),          // on final 26R, 8 nm
    fl("DAL2", "B738", 10, 0.2, 4000, 170),       // right behind: 2 nm and light behind heavy -> tight
    fl("DAL3", "B738", 30, 2, 9000, 250, 260),    // feeding from the east
    fl("DAL4", "B738", 31, 2.5, 9000, 250, 260),  // right on top of DAL3: has to lose time
    fl("AAL9", "A321", 40, 0, 5000, 200, 90),     // flying away... still an arrival
    { callsign: "SWA1", type: "B737", lat: 33.7, lon: -84.4, alt: 3000, gs: 200, hdg: 270, arr: "KCLT", status: "AIRBORNE" }
  ];
  const s = sequence(atl, flights, ["26R", "27L"], { now });
  const all = s.runways.flatMap((r) => r.list);
  assert.ok(!all.some((r) => r.callsign === "SWA1"), "other airports' arrivals left out");
  const r26 = s.runways.find((r) => r.id === "26R");
  assert.ok(r26, "26R in use");
  const order = r26.list.map((r) => r.callsign);
  assert.equal(order[0], "DAL1"); assert.equal(order[1], "DAL2");
  const d1 = r26.list[0], d2 = r26.list[1];
  assert.equal(d1.state, "FINAL"); assert.ok(d1.frozen);
  assert.equal(d2.gapNm, 5, "B738 behind B77W: 5 nm");
  assert.ok(d2.frozen && d2.tight > 2, "on final and short of the 5 nm: flagged, no advice");
  const d4 = all.find((r) => r.callsign === "DAL4"), d3 = all.find((r) => r.callsign === "DAL3");
  assert.equal(d3.rwy, d4.rwy);
  assert.ok(d4.delay >= LOSE_MIN_SEC && d4.advice === "LOSE", "DAL4 loses time: " + d4.delay);
  assert.ok(d4.sta > d3.sta);
  assert.equal(d4.state, "FEEDING");
  // every scheduled time keeps the needed gap behind the one ahead (except frozen ones)
  for (const rw of s.runways) for (let i = 1; i < rw.list.length; i++) {
    const a = rw.list[i - 1], b = rw.list[i];
    if (!b.frozen) assert.ok(b.sta - a.sta >= b.gapNm / FINAL_KT[b.wake] * 3600 * 1000 - 1, `${b.callsign} spaced`);
  }
  // no ATIS runways: picks a flow anyway
  assert.ok(sequence(atl, flights, [], { now }).runways.length >= 1);
  // a gap worth closing
  const lone = sequence(atl, [fl("UAL1", "B738", 30, 1, 9000, 250, 260), fl("UAL2", "B738", 80, 1, 15000, 300, 260)], ["26R"], { now });
  const u2 = lone.runways[0].list.find((r) => r.callsign === "UAL2");
  assert.ok(!u2.advice || u2.advice === "GAIN");
}

// climb log and departures
{
  const log = createClimbLog();
  const t0 = 1e12;
  log.add("N1", t0, 5000); assert.equal(log.rate("N1"), null);
  log.add("N1", t0 + 15000, 5000); assert.equal(log.rate("N1"), null, "too short a span");
  log.add("N1", t0 + 45000, 5020);
  near(log.rate("N1").fpm, 26.7, 0.1);
  log.add("N2", t0, 3000); log.add("N2", t0 + 60000, 5000);
  log.add("N3", t0, 6000); log.add("N3", t0 + 60000, 5000);
  const rings = [[[33, -85], [34.5, -85], [34.5, -83.5], [33, -83.5]]];
  const base = { lat: 33.7, lon: -84.3, gs: 220, hdg: 90, filedFt: 35000, elevFt: 1000 };
  const out = climbAlerts([{ ...base, callsign: "N1", alt: 5020 }, { ...base, callsign: "N2", alt: 5000 }, { ...base, callsign: "N3", alt: 5000 }], log, rings);
  assert.deepEqual(out.map((a) => a.callsign + ":" + a.kind), ["N1:LEVEL", "N3:DESCENDING"]);
  // about to leave the TRACON below what center wants
  const edge = { ...base, callsign: "N2", alt: 9000, lon: -83.56 };
  assert.ok(exitAhead(edge, rings) <= 3);
  assert.equal(exitAhead({ ...edge, hdg: 270 }, rings), null);
  const h = climbAlerts([edge], log, rings, () => 13000);
  assert.ok(h.some((a) => a.kind === "HANDOFF" && /CENTER WANTS 130/.test(a.text)));
  assert.equal(climbAlerts([{ ...edge, alt: 13000 }], log, rings, () => 13000).filter((a) => a.kind === "HANDOFF").length, 0);
}

// ATIS and METAR
{
  const a = atisInfo(["ATL ATIS INFO K 1752Z. 28010KT 10SM FEW050 A2992.", "LDG RWY 26R 27L"]);
  assert.deepEqual(a, { letter: "K", altimeter: 29.92, obs: "1752" });
  assert.equal(atisInfo("ATLANTA INFORMATION KILO 1752Z ALTIMETER 2992").letter, "K");
  assert.equal(atisInfo("EGLL INFORMATION B 1750Z Q1013").altimeter, 29.91);
  assert.deepEqual(metarInfo("KATL 201852Z 28010KT 10SM A2988"), { obs: "1852", altimeter: 29.88 });
  const al = atisAlerts("ATL ATIS INFO K 1752Z A2992", "KATL 201852Z 28010KT 10SM A2988");
  assert.deepEqual(al.map((x) => x.kind), ["ALTIMETER", "NEW_METAR"]);
  assert.deepEqual(atisAlerts("ATL ATIS INFO K 1852Z A2989", "KATL 201852Z 28010KT 10SM A2988"), [], "same report, 0.01 change");
  assert.equal(atisAlerts("INFO A 2352Z A2992", "KATL 210052Z A2992")[0].kind, "NEW_METAR", "past midnight");
  assert.deepEqual(atisAlerts(null, "KATL 201852Z A2988").map((x) => x.kind), ["NO_ATIS"]);
}

// splits
{
  const now = Date.UTC(2026, 11, 20, 18, 0);
  const rows = (n, startMin, sector) => Array.from({ length: n }, (_, i) => ({ sta: now + (startMin + i * (14 / n)) * 60000, sector }));
  const seq = [{ icao: "KATL", runways: [{ id: "26R", side: "N", sector: "N27", list: rows(10, 16, "N27") }, { id: "27L", side: "S", sector: "S27", list: rows(3, 1, "S27") }] }];
  const f = splitForecast(seq, [{ at: now + 5 * 60000 }, { at: now + 40 * 60000 }], [{ callsign: "A80_APP" }], undefined, now);
  assert.equal(f.bins.length, 4);
  assert.equal(f.bins[1].arrivals, 10); assert.equal(f.bins[0].arrivals, 3); assert.equal(f.bins[0].deps, 1);
  assert.ok(f.advice.some((a) => a.kind === "OPEN" && /KATL N FINAL: 10 ARRIVALS/.test(a.text)));
  assert.ok(f.need >= 2); assert.equal(f.have, 1);
  const quiet = splitForecast([{ icao: "KATL", runways: [{ id: "26R", sector: "N27", list: rows(2, 5) }] }], [], [{}, {}, {}], undefined, now);
  assert.ok(quiet.advice.some((a) => a.kind === "COMBINE"));
  assert.equal(splitForecast([], [], [], undefined, now).advice[0].kind, "OK");
}

// departure times
{
  const now = Date.UTC(2026, 11, 20, 18, 0);
  assert.equal(departureAt({ gs: 12 }, now), now + 600000);
  assert.equal(departureAt({ gs: 0, deptime: "1830" }, now), Date.UTC(2026, 11, 20, 18, 30));
  assert.equal(departureAt({ gs: 0, deptime: "1805" }, now), now + 20 * 60000, "parked: not before 20 min from now");
  assert.equal(departureAt({ gs: 0, deptime: "1700" }, now), null, "an hour late and parked");
  assert.equal(departureAt({ gs: 0, deptime: "" }, now), null);
  assert.equal(departureAt({ gs: 0, deptime: "0010" }, Date.UTC(2026, 11, 20, 23, 50)), Date.UTC(2026, 11, 21, 0, 10), "after midnight");
}

// feed pilot
{
  const f = fromPilot({ callsign: "DAL1", latitude: 1, longitude: 2, altitude: 3000, groundspeed: 200, heading: 90, transponder: "1234",
    last_updated: "2026-12-20T18:00:00Z", flight_plan: { aircraft_short: "B738", departure: "KATL", arrival: "KMCO", altitude: "FL350", deptime: "1800", route: "X" } });
  assert.equal(f.filedFt, 35000); assert.equal(f.type, "B738"); assert.equal(f.arr, "KMCO");
  assert.equal(fromPilot({ callsign: "N1", flight_plan: { altitude: "5500" } }).filedFt, 5500);
  assert.equal(fromPilot({ callsign: "N1", flight_plan: { altitude: "350" } }).filedFt, 35000);
  assert.equal(fromPilot({ callsign: "N1" }).filedFt, null);
}

// what center wants (vNAS rules seen from the TRACON)
{
  const fixes = JSON.parse(readFileSync(new URL("../data/nav/fixes.json", import.meta.url)));
  const hub = { artcc: "ZTL", airportGroups: [{ name: "A80 Atlanta", airportIds: ["KATL", "KPDK", "KFTY"] }], restrictions: [
    { id: "1", route: "OZZZI#", flightType: "Arrivals", applicableAirports: ["KATL"], applicableFlows: ["ATL WEST"], applicableAircraftTypes: ["Rnav", "Jets"],
      owningFacilityId: "ZTL", owningSectorIds: ["49"], requestingFacilityId: "A80", requestingSectorIds: ["1L"],
      altitudeRestriction: { type: "At", altitudes: ["12000"] }, locationRestriction: { type: "Fix", location: "OZZZI" }, speedRestriction: { type: "At", speeds: [250], units: "Knots" }, notes: [] },
    { id: "2", route: "OZZZI#", flightType: "Arrivals", applicableAirports: ["KATL"], applicableFlows: ["ATL EAST"], applicableAircraftTypes: [],
      owningFacilityId: "ZTL", owningSectorIds: ["49"], requestingFacilityId: "A80", requestingSectorIds: ["1L"],
      altitudeRestriction: { type: "At", altitudes: ["14000"] }, locationRestriction: { type: "Fix", location: "OZZZI" }, notes: [] },
    { id: "3", route: "", flightType: "Departures", applicableAirports: ["A80 Atlanta"], owningFacilityId: "A80", owningSectorIds: ["1N"], requestingFacilityId: "ZTL",
      requestingSectorIds: ["04"], altitudeRestriction: null, locationRestriction: { type: "Tcp" }, notes: [{ message: "7MIT, constant or increasing" }] },
    { id: "4", route: "", flightType: "Departures", applicableAirports: ["KATL"], owningFacilityId: "A80", owningSectorIds: ["1N"], requestingFacilityId: "ZTL",
      requestingSectorIds: ["04"], altitudeRestriction: { type: "AtOrAbove", altitudes: ["13000"] }, locationRestriction: { type: "Tcp" }, notes: [] },
    { id: "5", route: "", flightType: "Arrivals", applicableAirports: ["KCLT"], owningFacilityId: "ZTL", requestingFacilityId: "CLT", altitudeRestriction: { type: "At", altitudes: ["11000"] }, notes: [] }
  ] };
  const rules = traconRules(hub, "A80");
  assert.equal(rules.receive.length, 2); assert.equal(rules.give.length, 2);
  assert.equal(rules.give.find((r) => r.mit).mit, 7); assert.equal(rules.receive[0].speed, 250);
  assert.equal(mitOfNotes([{ message: "10 miles in trail" }]), 10); assert.equal(mitOfNotes(["2 MIT"]), null);
  assert.equal(flowOf(265), "WEST"); assert.equal(flowOf(85), "EAST"); assert.equal(flowOf(5), "NORTH");
  assert.equal(flowFits(["ATL WEST"], "WEST"), true); assert.equal(flowFits(["ATL WEST"], "EAST"), false);
  assert.equal(flowFits(["SOUTH FLOW"], null), null); assert.equal(flowFits(["CONFIG A"], "WEST"), null); assert.equal(flowFits([], "WEST"), true);
  const resolve = makeResolver([fixes], [33.64, -84.43]);
  const oz = resolve("OZZZI");
  const env = { resolve, flowOf: () => "WEST", airports: new Set(["KATL", "KPDK", "KFTY"]), rate: () => null };
  const arr = (cs, alt, nmNE, extra = {}) => ({ callsign: cs, type: "B738/L", lat: oz[0] + nmNE / 60 * 0.7, lon: oz[1] + nmNE / 60 * 0.7 / Math.cos(0.6), alt, gs: 280, hdg: 225,
    dep: "KORD", arr: "KATL", route: "XYZ OZZZI1", ...extra });
  const rings = [[[33.0, -85.2], [34.4, -85.2], [34.4, -83.6], [33.0, -83.6]]];
  const out = crossingAlerts([arr("HI1", 14500, 1), arr("OK1", 12100, 1), arr("FAR1", 22000, 20), arr("NOST", 16000, 1, { route: "XYZ" }), arr("SLOW", 13000, 30)], rules, rings, env);
  const by = Object.fromEntries(out.map((a) => [a.callsign, a]));
  assert.equal(by.HI1.kind, "HIGH"); assert.equal(by.HI1.off, 2500); assert.match(by.HI1.text, /AT OZZZI 14,500: LOA AT 12,000, 2,500 FT HIGH\. CALL ZTL 49/);
  assert.ok(!by.OK1, "within 300 ft"); assert.ok(!by.NOST, "not on the STAR"); assert.ok(!by.SLOW, "1,000 ft to lose in 30 nm");
  assert.equal(by.FAR1.kind, "WILL_BE_HIGH");
  // the other flow
  assert.equal(crossingAlerts([arr("HI1", 14000, 1)], rules, rings, { ...env, flowOf: () => "EAST" }).length, 0);
  // unknown flow: listed as unsure
  const u = crossingAlerts([arr("HI1", 15500, 1)], rules, rings, { ...env, flowOf: () => null });
  assert.ok(u.length && !u[0].sure && /\(\?\)$/.test(u[0].text));
  // came in over the boundary (rule 5-style): a TRACON rule at the boundary
  const bd = traconRules({ artcc: "ZTL", restrictions: [{ id: "9", route: "", flightType: "Arrivals", applicableAirports: ["KPDK"], owningFacilityId: "ZTL", requestingFacilityId: "A80",
    altitudeRestriction: { type: "AtOrBelow", altitudes: ["8000"] }, locationRestriction: { type: "Tcp" }, notes: [] }] }, "A80");
  const inNow = { callsign: "N1", type: "C56X/L", lat: 34.38, lon: -84.3, alt: 11000, gs: 250, hdg: 180, arr: "KPDK", dep: "KCHA", route: "" };
  assert.equal(crossingAlerts([inNow], bd, rings, env)[0].kind, "HIGH");
  assert.equal(crossingAlerts([{ ...inNow, lat: 34.2 }], bd, rings, env).length, 0, "well inside: not just in");
  // departures: the altitude center wants at the boundary
  const hf = handoffFtFor(rules, env);
  assert.equal(hf({ callsign: "D1", dep: "KATL", arr: "KORD", type: "B738" }), 13000);
  assert.equal(hf({ callsign: "D2", dep: "KPDK", arr: "KORD", type: "B738" }), null);
  // in trail
  const lims = trailLimits(rules, [{ providing: "A80", requesting: "ZTL", p: { kind: "mit", nm: 20, dests: ["ORD"], points: [], from: null } }], "A80", env);
  assert.equal(lims.length, 2);
  const d1 = { callsign: "D1", type: "B738", lat: 33.9, lon: -84.4, hdg: 0, dep: "KATL", arr: "KORD", alt: 9000 };
  const d2 = { ...d1, callsign: "D2", lat: 33.8 };
  const tr = trailAlerts([d1, d2], lims);
  assert.equal(tr.length, 1, "one per pair"); assert.equal(tr[0].lead, "D1"); assert.equal(tr[0].trail, "D2");
  assert.match(tr[0].text, /D2 6\.0 NM BEHIND D1/);
  assert.equal(trailAlerts([d1, { ...d2, hdg: 90 }], lims).length, 0, "different ways");
  assert.equal(trailAlerts([d1, { ...d2, lat: 33.65 }], lims).length, 1, "15 nm: fine for 7, short of 20");
  assert.equal(trailAlerts([d1, { ...d2, lat: 33.65 }], lims)[0].want, 20);
}

// workload threshold
{
  const now = Date.UTC(2026, 11, 20, 18, 0);
  const atl = { icao: "KATL", lat: 33.64, lon: -84.43 }, pdk = { icao: "KPDK", lat: 33.875, lon: -84.302 };
  const rings = [[[33.0, -85.2], [34.4, -85.2], [34.4, -83.6], [33.0, -83.6]]];
  const air = (cs, lat, lon, alt, gs, hdg, arr = "", dep = "") => ({ callsign: cs, lat, lon, alt, gs, hdg, arr, dep });
  const flights = [
    air("IN1", 33.7, -84.3, 8000, 250, 90),                     // inside now
    air("ARR1", 33.64, -82.43, 20000, 420, 270, "KATL"),          // 100 nm out: 60 nm to go at 420 kt = 8.6 min
    air("ARR2", 33.64, -78.43, 35000, 450, 270, "KATL"),          // 300 nm out: too far
    air("OVR1", 34.9, -84.4, 35000, 450, 180),                    // high overflight
    air("LOW1", 34.6, -84.4, 9000, 240, 180),                     // low, enters from the north in ~3 min
    air("AWAY", 34.6, -84.4, 9000, 240, 0),                       // going away
  ];
  const ground = [{ callsign: "TAXI1", at: "KATL", gs: 12 }, { callsign: "PARK1", at: "KPDK", gs: 0, deptime: "1815" }, { callsign: "PARK2", at: "KATL", gs: 0, deptime: "1900" },
    { callsign: "ELSE", at: "KCLT", gs: 12 }];
  const pf = (cs, dep, t, rules = "I") => ({ callsign: cs, flight_plan: { departure: dep, deptime: t, flight_rules: rules } });
  const prefiles = [pf("PF1", "KATL", "1805"), pf("PF2", "KATL", "1815"), pf("PF3", "KATL", "1830"), pf("PF4", "KATL", "1700"), pf("PFV", "KPDK", "1800", "V"), pf("PFX", "KJFK", "1800"), pf("TAXI1", "KATL", "1800")];
  const w = workloadForecast({ flights, ground, prefiles, airports: [atl, pdk], rings, now });
  const ids = w.list.map((x) => x.callsign).sort();
  assert.deepEqual(ids, ["ARR1", "IN1", "LOW1", "PARK1", "PF1", "PF2", "TAXI1"].sort());
  assert.equal(w.connected, 5); assert.equal(w.prefiled, 2); assert.equal(w.total, 7);
  assert.ok(w.list.find((x) => x.callsign === "PF1").prefile);
  assert.equal(w.list.find((x) => x.callsign === "PF2").inMin, 25, "10 min after its P-time");
  assert.equal(w.list.find((x) => x.callsign === "PF1").inMin, 20, "not before 20 min from now");
  assert.equal(workloadLevel(w, 4), "red"); assert.equal(workloadLevel(w, 5), "yellow"); assert.equal(workloadLevel(w, 6), "yellow");
  assert.equal(workloadLevel(w, 7), "", "at the threshold is not over it"); assert.equal(workloadLevel(w, 0), "");
  assert.equal(hhmmMs("0010", Date.UTC(2026, 11, 20, 23, 50)), Date.UTC(2026, 11, 21, 0, 10));
}

assert.equal(fmtZ(Date.UTC(2026, 0, 1, 9, 5)), "0905Z"); assert.equal(fmtMin(95), "1:35");
console.log("test-approach: all passed");
