#!/usr/bin/env node
import {
  buildProbeSamples,
  probeConflicts,
  setSuaFeatures,
  routeAlertSeverity,
  parseCruiseFl,
  resolveProbeFl,
  segmentCoords,
  createTrackLog,
  isOffRoute,
} from "../shared/edst-conflict-probe.js";

let failed = 0;
function assert(cond, msg) {
  if (!cond) { failed++; console.error("FAIL:", msg); }
  else console.log("ok:", msg);
}

function dLonAt(lat, nm) {
  return nm / (60 * Math.cos((lat * Math.PI) / 180));
}

function segLenNm(coords) {
  let n = 0;
  for (let i = 1; i < coords.length; i++) {
    const a = coords[i - 1], b = coords[i];
    const R = 3440.065;
    const toR = d => (d * Math.PI) / 180;
    const dLat = toR(b[0] - a[0]), dLon = toR(b[1] - a[1]);
    const x = Math.sin(dLat / 2) ** 2
      + Math.cos(toR(a[0])) * Math.cos(toR(b[0])) * Math.sin(dLon / 2) ** 2;
    n += 2 * R * Math.asin(Math.min(1, Math.sqrt(x)));
  }
  return n;
}

assert(parseCruiseFl("FL350") === 350, "parse FL350");
assert(parseCruiseFl("35000") === 350, "parse 35000 ft");
assert(parseCruiseFl(370) === 370, "parse numeric FL");
assert(resolveProbeFl({ alt: 200, cruise: "FL350" }, {}) === 350, "filed cruise over present");
assert(resolveProbeFl({ alt: 200, cruise: "FL350" }, { assignedFl: 310 }) === 310, "assigned over filed");

// Two aircraft ~3 NM apart at same alt → red
const a = { cs: "AAL1", lat: 30.0, lon: -81.0, alt: 350, gs: 450, hdg: 90, routeFixes: [] };
const b = {
  cs: "UAL2",
  lat: 30.0,
  lon: -81.0 + dLonAt(30, 3),
  alt: 350,
  gs: 450,
  hdg: 270,
  routeFixes: [],
};

const map = probeConflicts([a, b], {});
const ea = map.get("AAL1"), eb = map.get("UAL2");
assert(ea && ea.r >= 1, "AAL1 has red alert");
assert(eb && eb.r >= 1, "UAL2 has red alert");
assert(ea.y === 0, "no yellow when red");
assert(routeAlertSeverity(ea) === "r", "route severity red");
assert(ea.segments && ea.segments.some(s => s.sev === "r" && s.coords.length >= 2), "red conflict has segment");
assert(ea.problems && ea.problems.length === 1 && ea.problems[0].cs === "UAL2" && ea.problems[0].sev === "r",
  "problem line names the red partner");
assert(eb.problems[0].cs === "AAL1" && eb.problems[0].tMin === ea.problems[0].tMin, "partner gets the same problem time");

// 8 NM parallel same heading → yellow
const c = { cs: "DAL3", lat: 30.0, lon: -81.0, alt: 350, gs: 450, hdg: 90, routeFixes: [] };
const d = {
  cs: "JBU4",
  lat: 30.0,
  lon: -81.0 + dLonAt(30, 8),
  alt: 350,
  gs: 450,
  hdg: 90,
  routeFixes: [],
};
const map2 = probeConflicts([c, d], {});
assert(map2.get("DAL3").y === 0 && map2.get("DAL3").r === 0 && !map2.get("DAL3").problems.length,
  "8 NM apart is not a conflict (5 NM only)");

// Head-on closing from ~15 NM → red; highlight only near the conflict, not full 40 NM DR path
const h1 = { cs: "SWA1", lat: 35.0, lon: -100.0, alt: 340, gs: 480, hdg: 90, routeFixes: [] };
const h2 = {
  cs: "SWA2",
  lat: 35.0,
  lon: -100.0 + dLonAt(35, 15),
  alt: 340,
  gs: 480,
  hdg: 270,
  routeFixes: [],
};
const mapH = probeConflicts([h1, h2], {});
assert(mapH.get("SWA1").r >= 1, "head-on closing yields red");
const hSeg = (mapH.get("SWA1").segments || []).find(s => s.sev === "r");
assert(hSeg && hSeg.coords.length >= 2, "head-on has red segment coords");
const hSegNm = segLenNm(hSeg.coords);
assert(hSegNm < 35, "conflict segment shorter than full dead-reckon path (" + hSegNm.toFixed(1) + " NM)");

// Climbing aircraft: thousands of feet apart where the routes meet → no conflict.
// A at FL200 climbing to filed FL350, B level FL350, head-on 3 NM: they pass while A is near FL200.
const f1 = {
  cs: "FFT1", lat: 33.0, lon: -97.0, alt: 200, cruise: "FL350",
  gs: 450, hdg: 90, routeFixes: [],
};
const f2 = {
  cs: "FFT2", lat: 33.0, lon: -97.0 + dLonAt(33, 3), alt: 350, cruise: "350",
  gs: 450, hdg: 270, routeFixes: [],
};
const mapF = probeConflicts([f1, f2], {});
assert(mapF.get("FFT1").r === 0, "climbing FL200 vs level FL350 passing now = no conflict");
// Same, but 60 NM apart: A reaches FL350 (7.5 min at 2,000 fpm) before they meet (~4 min)? no: meets at ~4 min near FL280.
const f3 = { ...f2, cs: "FFT3", lon: -97.0 + dLonAt(33, 60) };
assert(probeConflicts([f1, f3], {}).get("FFT1").r === 0, "still 7,000 ft apart where they meet = no conflict");
// 140 NM apart (meet ~9.3 min): A is level at FL350 by then → conflict.
const f4 = { ...f2, cs: "FFT4", lon: -97.0 + dLonAt(33, 140) };
const f1b = { ...f1, routeFixes: [{ lat: 33.0, lon: -97.0 + dLonAt(33, 150) }] };
const f4b = { ...f4, routeFixes: [{ lat: 33.0, lon: -97.0 - dLonAt(33, 10) }] };
assert(probeConflicts([f1b, f4b], {}).get("FFT1").r >= 1, "level at the same FL where they meet = conflict");

// Assigned altitudes 2000 ft apart → no conflict even if present alts match
const v1 = { cs: "V1", lat: 34.0, lon: -98.0, alt: 350, gs: 400, hdg: 90, routeFixes: [] };
const v2 = {
  cs: "V2", lat: 34.0, lon: -98.0 + dLonAt(34, 30), alt: 350, gs: 400, hdg: 270, routeFixes: [],
};
const mapV = probeConflicts([v1, v2], { assigned: { V1: 350, V2: 370 } });
assert(mapV.get("V1").r === 0 && mapV.get("V1").y === 0, "assigned ΔFL20 = no A–A conflict");

// RVSM 1,000 ft (adjacent FLs) must not alert: a conflict is less than 1,000 ft
const r1 = { cs: "R1", lat: 36.0, lon: -99.0, alt: 350, gs: 450, hdg: 90, routeFixes: [] };
const r2 = {
  cs: "R2", lat: 36.0, lon: -99.0 + dLonAt(36, 3), alt: 360, gs: 450, hdg: 270, routeFixes: [],
};
const mapR = probeConflicts([r1, r2], {});
assert(mapR.get("R1").r === 0 && mapR.get("R1").y === 0, "RVSM ΔFL10 = no A–A conflict");

// Muted: uncleared assigned altitude creates the conflict level
const m1 = {
  cs: "ASA1", lat: 40.0, lon: -110.0, alt: 330, gs: 420, hdg: 90, routeFixes: [],
};
const m2 = {
  cs: "ASA2",
  lat: 40.0,
  lon: -110.0 + dLonAt(40, 30),
  alt: 350,
  gs: 420,
  hdg: 270,
  routeFixes: [],
};
const ec = probeConflicts([m1, m2], { assigned: { ASA1: 350 } }).get("ASA1");
assert(ec.r >= 1 && !ec.rMuted, "conflict on an assigned (cleared) climb is bright");
// Interim 330: level there, clear of the traffic at 350. Past the interim it would conflict: muted.
const em = probeConflicts([m1, m2], { assigned: { ASA1: 350 }, interim: { ASA1: 330 } }).get("ASA1");
assert(em.r >= 1 && em.rMuted && em.problems[0].muted, "conflict past an interim altitude is muted");
// Traffic at the interim: bright, however far the assigned altitude is.
const ei = probeConflicts([m1, { ...m2, alt: 330 }], { assigned: { ASA1: 350 }, interim: { ASA1: 330 } }).get("ASA1");
assert(ei.r >= 1 && !ei.rMuted, "conflict at the interim altitude is bright");
// Interim with nothing assigned: the filed altitude is what lies past it.
const ef = probeConflicts([{ ...m1, cruise: "FL350" }, m2], { interim: { ASA1: 330 } }).get("ASA1");
assert(ef.r >= 1 && ef.rMuted, "past the interim to the filed altitude: muted");

// The hub sends the whole filed route: passed fixes are dropped, or the aircraft would be flown back to them.
const full = { cs: "P1", lat: 35, lon: -90, alt: 350, gs: 480, hdg: 90,
  routeFixes: [-97, -92, -88, -80].map((lon, i) => ({ name: "F" + i, lat: 35, lon })) };
assert(buildProbeSamples(full, {}).every(s => s.lon >= -90.001), "passed fixes are not probed");
const turn = { ...full, routeFixes: [{ name: "BACK", lat: 35, lon: -95 }, { name: "B2", lat: 35, lon: -99 }], routeFromHere: true };
assert(buildProbeSamples(turn, {}).some(s => s.lon < -91), "a trial route from here is kept as given");

// Aircraft on the ground (under 40 kt) aren't probed: two parked at the same field must not conflict.
const gA = { cs: "GND1", lat: 33.64, lon: -84.43, alt: 10, gs: 0, hdg: 90, routeFixes: [] };
const gB = { cs: "GND2", lat: 33.641, lon: -84.431, alt: 10, gs: 12, hdg: 270, routeFixes: [] };
const mapG = probeConflicts([gA, gB], {});
assert(mapG.get("GND1").r === 0 && mapG.get("GND2").r === 0 && !mapG.get("GND1").status, "ground aircraft not probed, no status letter");

// No position → X
const e = { cs: "N1", lat: null, lon: null, alt: 100 };
assert(probeConflicts([e], {}).get("N1").status === "X", "no position → X");
assert(probeConflicts([a], { stopProbe: new Set(["AAL1"]) }).get("AAL1").status === "S", "stop probe → S");
assert(probeConflicts([a], { holdActive: new Set(["AAL1"]) }).get("AAL1").status === "H", "hold → H");
assert(probeConflicts([a], { frozen: new Set(["AAL1"]) }).get("AAL1").status === "F", "frozen → F");

const samples = buildProbeSamples({
  cs: "X", lat: 30, lon: -81, alt: 200, gs: 400, hdg: 90,
  routeFixes: [{ lat: 31.5, lon: -79.5, name: "FIXA" }],
}, { assignedFl: 350 });
assert(samples.length >= 2, "samples along route");
assert(samples[0].altFl === 200 && samples[samples.length - 1].altFl === 350, "samples climb from present to assigned");
assert(samples.every((s, i) => !i || s.altFl >= samples[i - 1].altFl), "altitude never drops in a climb");
assert(samples.some(s => Math.abs(s.tMin - 7.5) < 1e-6 && s.altFl === 350), "level-off sample at 7.5 min (15,000 ft at 2,000 fpm)");
assert(!samples.some(s => s.projected), "assigned altitude is cleared, not projected");

const coords = segmentCoords(samples, 1, 2, 1);
assert(coords.length >= 2, "segmentCoords returns a polyline");

// Aircraft-to-SAA ≤ 3 NM → orange A with segment
setSuaFeatures({
  type: "FeatureCollection",
  features: [{
    type: "Feature",
    properties: { floorFt: 0, ceilFt: 60000, name: "TESTMOA", type: "MOA" },
    geometry: {
      type: "Polygon",
      coordinates: [[
        [-81.02, 29.98], [-80.98, 29.98], [-80.98, 30.02], [-81.02, 30.02], [-81.02, 29.98],
      ]],
    },
  }],
});
const suaAc = { cs: "N172SP", lat: 30.0, lon: -81.0, alt: 200, gs: 140, hdg: 90, routeFixes: [] };
assert(probeConflicts([suaAc], {}).get("N172SP").a === 0, "SAA closed unless activated: no A alert");
const mapS = probeConflicts([suaAc], { activeSaa: new Set(["TESTMOA"]) });
assert(mapS.get("N172SP").a >= 1, "inside/near an active SAA → A alert");
assert(
  (mapS.get("N172SP").segments || []).some(s => s.sev === "a"),
  "airspace conflict has segment",
);

// ---- flown the way traffic really flies, when nothing is assigned
const E = (lon, name = "") => ({ name, lat: 35, lon });
const L35 = (nm) => dLonAt(35, nm);
const altAt = (s, t) => s.reduce((b, x) => (Math.abs(x.tMin - t) < Math.abs(b.tMin - t) ? x : b)).altFl;
const arr = { cs: "ARR1", lat: 35, lon: -90, alt: 200, cruise: "FL350", gs: 360, hdg: 90, arr: "KXXX",
  routeFixes: [E(-91), E(-90 + L35(30)), E(-90 + L35(70), "KXXX")] };
assert(buildProbeSamples(arr, { vs: -1500 }).every((s, i, l) => !i || s.altFl <= l[i - 1].altFl + 1e-6), "a descending arrival isn't climbed back to its filed altitude");
const lvl = buildProbeSamples({ ...arr, alt: 350, routeFixes: [E(-91), E(-90 + L35(200), "KXXX")], gs: 480 }, { vs: 0 });
assert(altAt(lvl, 5) === 350 && altAt(lvl, 18) < 220, "it starts down about 3 NM for each 1,000 ft from its destination");
assert(altAt(buildProbeSamples({ ...arr, alt: 350, gs: 480 }, { assignedFl: 350, vs: 0 }), 5) === 350, "an assigned altitude is kept to");
assert(altAt(buildProbeSamples({ ...arr, alt: 310, arr: "" }, { vs: 0 }), 10) === 310, "level below its filed altitude: it stays there");
assert(Math.abs(altAt(buildProbeSamples({ ...arr, alt: 200, arr: "", gs: 480 }, { vs: 1000 }), 5) - 250) < 12, "climbs at its own rate");
assert(buildProbeSamples({ ...arr, alt: 348, arr: "" }, {})[0].altFl === 350, "348 is level at 350");
const far = buildProbeSamples({ ...arr, arr: "", gs: 480, routeFixes: [E(-91), E(-80)] }, {});
assert(Math.abs(far[far.length - 1].tMin - 20) < 0.01, "looks 20 minutes ahead at any speed");

// A fast crossing that only just enters 5 NM must not fall between two time steps.
const x1 = { cs: "X1", lat: 35, lon: -90, alt: 350, gs: 540, hdg: 90, routeFixes: [E(-91), E(-85)] };
let missed = 0;                                  // on the equator, where the two tracks stay parallel
for (let k = 0; k < 40; k++) {
  const q1 = { cs: "Q1", lat: 0, lon: -90, alt: 350, gs: 540, hdg: 90, routeFixes: [{ lat: 0, lon: -91 }, { lat: 0, lon: -85 }] };
  const q2 = { cs: "Q2", lat: 4.9 / 60, lon: -90 + (60 + k) / 60, alt: 350, gs: 540, hdg: 270,
    routeFixes: [{ lat: 4.9 / 60, lon: -88 }, { lat: 4.9 / 60, lon: -95 }] };
  if (!probeConflicts([q1, q2], {}).get("Q1").r) missed++;
}
assert(missed === 0, "4.9 NM abeam, head-on: always found (" + missed + " missed)");

// Off route (vectors): flown on its track, not straight back to the route.
const off = { ...x1, lat: 35.4, hdg: 60 };
assert(isOffRoute(off) && !isOffRoute({ ...off, hdg: 95 }) && !isOffRoute(x1), "off route: 24 NM off and not heading for a fix ahead");
assert(buildProbeSamples(off, {}).every((s) => s.lat >= 35.4 - 1e-6), "flown on its present track");

// Approach control: both low at the same airport.
const t1 = { cs: "T1", lat: 35, lon: -90, alt: 40, gs: 180, hdg: 90, arr: "KXXX", cruise: "40", routeFixes: [E(-90.4), E(-90 + L35(12), "KXXX")] };
const t2 = { ...t1, cs: "T2", lon: -90 - L35(3) };
assert(probeConflicts([t1, t2], {}).get("T1").r === 0, "two arrivals low at the same airport aren't probed");
assert(probeConflicts([t1, { ...t2, arr: "KYYY", routeFixes: [E(-90.4), E(-88, "KYYY")] }], {}).get("T1").r === 1, "low, but not to the same airport: probed");

const log = createTrackLog();
log.note([{ cs: "A1", lat: 35, lon: -90, alt: 300 }], 0);
assert(log.of("A1") === null, "one position says nothing");
log.note([{ cs: "A1", lat: 35, lon: -90, alt: 300 }], 15000);
log.note([{ cs: "A1", lat: 35, lon: -89.9, alt: 290 }], 60000);
const tr = log.of("A1");
assert(tr && Math.abs(tr.vs + 1000) < 1 && Math.abs(tr.trk - 90) < 1, "measured: 1,000 ft/min down, track 090");
const pw = probeConflicts([h1, h2, { ...h2, cs: "SWA3", lon: h2.lon + dLonAt(35, 1) }], {}).get("SWA1");
assert(pw.segments.every((s) => Array.isArray(s.with)) && pw.segments.some((s) => s.with.includes("SWA3")), "segments know their partners");

// The hub's routes leave the airports out: ctx.airport gives them.
const apt = (id) => ({ KAAA: [35, -85], KBBB: [35, -100] })[id] || null;
const hubArr = { cs: "H1", lat: 35, lon: -88, alt: 350, gs: 450, hdg: 90, dep: "KBBB", arr: "KAAA", cruise: "350", routeFixes: [{ name: "LAST", lat: 35, lon: -86 }] };
const hs = buildProbeSamples(hubArr, { airport: apt }), hEnd = hs[hs.length - 1];
assert(Math.abs(hEnd.lon + 85) < 0.01 && hEnd.altFl < 20 && hEnd.term === "KAAA", "goes on to the airport and comes down to it");
assert(buildProbeSamples(hubArr, {}).every((s) => s.altFl === 350), "no airport position: no descent made up");
const low = (cs, lon, hdg, x) => ({ cs, lat: 35, lon, alt: 60, gs: 220, hdg, cruise: "350", ...x });
const near = [low("L1", -85.2, 90, { dep: "KBBB", arr: "KAAA", routeFixes: [{ name: "Q", lat: 35, lon: -85.1 }] }), low("L2", -85.05, 270, { dep: "KAAA", arr: "KBBB", routeFixes: [{ name: "W", lat: 35, lon: -90 }] })];
assert(!probeConflicts(near, { airport: apt }).get("L1").r && probeConflicts(near, {}).get("L1").r, "arrival against departure, low at the same airport: approach control's");

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
