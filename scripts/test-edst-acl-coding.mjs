#!/usr/bin/env node
import * as M from "../shared/edst-acl-coding.js";
import { probeConflicts } from "../shared/edst-conflict-probe.js";
import { crcAmendLines, amLine } from "../shared/edst-plans.js";

let failed = 0;
function eq(got, want, msg) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failed++; console.error("FAIL:", msg, "got", JSON.stringify(got), "want", JSON.stringify(want)); }
  else console.log("ok:", msg);
}

// Direction of flight
eq([90, 270].map((c) => M.wrongAltitude(c, 350)), [false, true], "FL350 is an eastbound altitude");
eq([0, 179, 180, 359].map((c) => M.wrongAltitude(c, 360)), [true, true, false, false], "FL360: 000-179 wrong, 180-359 right");
eq([410, 430, 450, 470, 490, 420].map((f) => M.wrongAltitude(90, f)), [false, true, false, true, false, true], "east above FL410");
eq([400, 430, 450, 470, 510].map((f) => M.wrongAltitude(270, f)), [false, false, true, false, false], "west above FL400");
eq([M.wrongAltitude(90, 110), M.wrongAltitude(90, 120), M.wrongAltitude(90, 125), M.wrongAltitude(null, 120), M.wrongAltitude(90, null)],
  [false, true, false, false, false], "low altitudes, 500s and unknowns");

// RVSM
eq(M.isNonRvsm("B738/M-SDE2E3FGHIRWXY/LB1", "B738/G"), false, "ICAO W wins over the suffix");
eq(M.isNonRvsm("C550/M-SDFGRY/S", "C550/L"), true, "ICAO without W");
eq(M.isNonRvsm("C172/L-S/C", ""), true, "ICAO equipment S only");
eq([M.isNonRvsm("", "B738/L"), M.isNonRvsm("", "B738/G"), M.isNonRvsm("", "B738"), M.isNonRvsm("", "H/B744"), M.isNonRvsm("", "H/B744/L")],
  [false, true, false, false, false], "FAA suffix only");
eq([M.inRvsm([280, null]), M.inRvsm([100, 290]), M.inRvsm([430])], [false, true, false], "RVSM airspace");

// Boundary: a box 30-35N, 90-80W
const inside = (la, lo) => la > 30 && la < 35 && lo > -90 && lo < -80;
let x = M.boundaryCrossing({ lat: 32, lon: -85 }, [{ lat: 32, lon: -70 }], inside);
eq([x.leaving, Math.round(x.course / 10) * 10 === 80 || Math.round(x.course / 10) * 10 === 90, Math.abs(x.nm - 254) < 8], [true, true, true], "leaves east, about 254 NM");
eq(M.boundaryCrossing({ lat: 32, lon: -85 }, [{ lat: 33, lon: -84 }], inside), null, "lands inside: no crossing");
x = M.boundaryCrossing({ lat: 32, lon: -95 }, [{ lat: 32, lon: -70 }], inside);
eq(x.leaving, false, "from outside: the first crossing is the entry");
x = M.boundaryCrossing({ lat: 32, lon: -95 }, [{ lat: 32, lon: -70 }], inside, { leavingOnly: true });
eq([x.leaving, x.lon > -80.2], [true, true], "leavingOnly: the exit");
eq(M.boundaryCrossing({ lat: 32, lon: -85 }, [{ lat: 32, lon: -70 }], () => null), null, "no boundary data");

// Sorting
const L = [{ cs: "C", arr: "KATL" }, { cs: "A", arr: "KMIA" }, { cs: "B" }, { cs: "D", arr: "KATL" }];
const conf = { A: { a: 1, problems: [{ tMin: 1 }] }, B: { r: 1, problems: [{ tMin: 9 }] }, D: { r: 1, problems: [{ tMin: 4 }] } };
const ctx = { conflict: (cs) => conf[cs], boundaryMin: (a) => ({ C: 30, A: 5 })[a.cs], sector: (cs) => ({ A: "32", C: "18" })[cs] || "",
  mine: (a) => a.cs !== "A" };
const ids = (k, o) => M.sortAcl(L, k, { ...ctx, ...o }).map((a) => a.cs).join("");
eq(ids("acid"), "ABCD", "ACID");
eq(ids("boundary"), "ACBD", "boundary time, unknown last");
eq(ids("cstatus"), "DBAC", "conflict status: red by time, then airspace, then none");
eq(ids("ctime"), "ADBC", "conflict time");
eq(ids("dest"), "CDAB", "destination, none last");
eq(ids("sector"), "BDCA", "ours first, then by sector");
eq(ids("acid", { mineFirst: true }), "BCDA", "Sector/ACID");
eq(ids(null, { mineFirst: true }), "CBDA", "no order: list order kept, ours first");

// Holds
const now = Date.UTC(2026, 0, 2, 23, 50);
eq(M.efcMs("0010", now) - now, 20 * 60000, "EFC past midnight");
eq(M.efcMs(2340, now) - now, -10 * 60000, "EFC 10 minutes ago");
eq([M.efcMs("", now), M.efcMs("2460", now)], [null, null], "no EFC, bad EFC");
eq([6, 5, 0].map((m) => M.efcState({ efcAt: now + m * 60000 }, now)), ["", "soon", "past"], "EFC warning 5 minutes before");
eq(M.holdText({ fix: "LUNNI", dir: "SW", turn: "RT", leg: "STD", efc: "0005" }), "LUNNI SW RT STD EFC 0005", "hold text");
eq(M.holdText({ fix: "LUNNI", pub: true }), "LUNNI AS PUBLISHED", "published hold text");
const ahead = [{ name: "LUNNI", lat: 33, lon: -84 }];
const H = { fix: "LUNNI", lat: 33, lon: -84 };
eq([M.holdReached(H, { lat: 32, lon: -84 }, ahead, ahead), M.holdReached(H, { lat: 32.97, lon: -84 }, ahead, ahead),
  M.holdReached(H, { lat: 33.2, lon: -84 }, ahead, []), M.holdReached({ fix: "PRESENT POSITION" }, null, [], []),
  M.holdReached(H, { lat: 32, lon: -84 }, [], []), M.holdReached(H, { lat: 33.01, lon: -84 }, [], [])],
[false, true, true, true, false, true], "holding fix reached");
eq(["350", "FL350", "35000", 350, "", "VFR"].map(M.filedFl), [350, 350, 350, 350, null, null], "filed altitude");
const h = { fix: "LUNNI" };
eq([M.rerouteEndsHold(h, ["LUNNI", "ABC"], null, true), M.rerouteEndsHold(h, ["ABC"], null, true), M.rerouteEndsHold(h, ["STAR1"], null, false),
  M.rerouteEndsHold(h, ["STAR1"], [{ name: "LUNNI" }], false), M.rerouteEndsHold(h, ["ABC"], [{ name: "ABC" }], false),
  M.rerouteEndsHold({ fix: "PRESENT POSITION" }, ["ABC"], null, false)],
[false, true, false, false, true, true], "a reroute that drops the fix ends the hold");

// Airport stream filter in the probe: two KATL arrivals, 20 NM apart and closing at the same altitude
const ac = (cs, lon, hdg, arr, dep) => ({ cs, lat: 33, lon, alt: 240, cruise: "FL240", gs: 400, hdg, arr, dep, routeFixes: [] });
const pair = (gap, a1, a2) => [ac("X1", -84, 90, a1, "KDEN"), ac("X2", -84 + gap / 50.3, 270, a2, "KDEN")];
const red = (l, streams) => probeConflicts(l, { streams }).get("X1").r;
eq(red(pair(20, "KATL", "KATL"), {}), 1, "no filter: conflict");
eq(red(pair(20, "KATL", "KATL"), { KATL: { arr: true } }), 0, "arrival filter hides it");
eq(red(pair(20, "KATL", "KCLT"), { KATL: { arr: true } }), 1, "only when both go there");
eq(red(pair(4, "KATL", "KATL"), { KATL: { arr: true } }), 1, "already within 5 NM: still a conflict");
eq(red(pair(20, "KATL", "KCLT"), { KDEN: { dep: true } }), 0, "departure filter");

// Delete interim
eq(crcAmendLines({ delInt: true }), ["QQ {FLID}"], "QQ alone clears the interim in CRC");
eq(amLine("321", { delInt: true }), "AM 321 DEL INT", "AM text");

console.log(failed ? `${failed} FAILED` : "all passed");
process.exit(failed ? 1 : 0);
