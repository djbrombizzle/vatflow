#!/usr/bin/env node
/** FSM Flight Detail extra data (shared/fsm-flight-extra.js): node scripts/test-fsm-flight-extra.mjs */
import assert from "node:assert/strict";
import * as X from "../shared/fsm-flight-extra.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const MIN = 60e3;
const DEP = Date.UTC(2026, 11, 18, 4, 50);

// CPA801 VHHH-KORD (the Flight Detail in the request).
const CPA = "PBN/A1B1C1D1L1O1S2 DOF/261218 REG/GKXWB EET/VHHK0004 RCAA0036 RJJJ0124 43N160E0443 KZAK0502 46N170E0530 49N180E0619 PAZA0653 54N160W0753 KZAK0804 55N150W0834 PAZA0850 CZVR0952 CZEG1024 CZWG1114 KZMP1155 KZAU1301 OPR/CPA PER/D RALT/RJCK UHMM RMK/TCAS SIMBRIEF /V/";

t("item 18 remarks: fields, PBN, DOF, voice", () => {
  const r = X.parseRemarks(CPA);
  const f = Object.fromEntries(r.fields.map((x) => [x.key, x]));
  assert.equal(f.REG.value, "GKXWB");
  assert.equal(f.OPR.value, "CPA");
  assert.equal(f.PER.decoded, "D (141-165 kt)");
  assert.equal(f.DOF.decoded, "2026-12-18");
  assert.match(f.PBN.decoded, /^A1 RNAV 10 \(RNP 10\), B1 RNAV 5 all/);
  assert.match(f.PBN.decoded, /S2 RNP APCH with BARO-VNAV$/);
  assert.equal(f.RALT.value, "RJCK UHMM");
  assert.equal(f.RMK.value, "TCAS SIMBRIEF");
  assert.equal(r.voice, "Full voice");
  assert.ok(r.simbrief && r.tcas);
  assert.equal(r.fields[0].key, "REG"); // listed in ITEM18 order
});

t("EET points and clock times", () => {
  const r = X.parseRemarks(CPA);
  assert.equal(r.eet.length, 17);
  assert.deepEqual(r.eet[0], { pt: "VHHK", min: 4 });
  assert.deepEqual(r.eet[3], { pt: "43N160E", min: 283 });
  assert.deepEqual(r.eet.at(-1), { pt: "KZAU", min: 781 });
  const pts = X.eetTimes(r.eet, DEP);
  const zau = pts.at(-1);
  assert.equal(zau.center, "ZAU");
  assert.ok(zau.us && zau.fir);
  assert.equal(zau.t, DEP + 781 * MIN);
  assert.equal(pts[3].fir, false);
  assert.equal(pts.find((p) => p.pt === "PAZA").center, "ZAN");
});

t("US entry, first domestic centre, arrival centre, exit", () => {
  const pts = X.eetTimes(X.parseRemarks(CPA).eet, DEP);
  const e = X.entryExit(pts, { depUs: false, arrUs: true, arrCenter: "ZAU" });
  assert.equal(e.entry.pt, "KZAK"); // Oakland Oceanic
  assert.equal(e.entry.min, 302);
  assert.equal(e.usEntry.pt, "PAZA"); // Anchorage
  assert.equal(e.arrEntry.pt, "KZAU");
  assert.equal(e.exit, null);
  const out = X.entryExit(X.eetTimes([{ pt: "KZNY", min: 20 }, { pt: "KZWY", min: 50 }, { pt: "LPPO", min: 260 }, { pt: "EGGX", min: 300 }], DEP), { depUs: true, arrUs: false });
  assert.equal(out.exit.pt, "LPPO");
  assert.equal(out.entry, null);
});

t("FIR of a departure airport", () => {
  assert.equal(X.firOf("VHHH").id, "VHHK");
  assert.equal(X.firOf("RJAA").id, "RJJJ");
  assert.equal(X.firOf("EGLL").id, "EGTT");
  assert.equal(X.firOf("EGPH").id, "EGPX");
  assert.equal(X.firOf("ZSPD").id, "ZSHA");
  assert.equal(X.firOf("EDDM").id, "EDMM");
  assert.equal(X.firOf("KORD", { artcc: "ZAU" }).id, "ZAU");
  assert.equal(X.firOf("PANC").id, "ZAN");
  assert.equal(X.firOf("CYYZ", { ll: [43.68, -79.63] }).id, "CZY");
  assert.equal(X.firOf("CYVR", { ll: [49.19, -123.18] }).id, "CZV");
  assert.equal(X.firOf("CYUL", { ll: [45.47, -73.74] }).id, "CZU");
  assert.equal(X.firOf("CYHZ", { ll: [44.88, -63.51] }).id, "CZM");
  assert.equal(X.firOf("CYYT", { ll: [47.62, -52.75] }).id, "CZQ");
  assert.equal(X.firOf("CYWG", { ll: [49.91, -97.24] }).id, "CZW");
  assert.equal(X.firOf("CYYC", { ll: [51.13, -114.01] }).id, "CZE");
  assert.equal(X.firOf("XXXX").id, null);
});

t("estimated departure, fix estimates, proposed arrival", () => {
  const firstAt = Date.UTC(2026, 11, 18, 6, 34);
  const est = X.estimateDeparture({ depLL: [22.31, 113.91], firstLL: [30.05, 128.73], firstAt, tas: 490, gs: 621 });
  // ~880 nm at 0.9 × 621 kt ≈ 95 min, less 5: about 04:54
  assert.ok(est > Date.UTC(2026, 11, 18, 4, 40) && est < Date.UTC(2026, 11, 18, 5, 10), new Date(est).toISOString());
  assert.equal(X.estimateDeparture({ depLL: [41.98, -87.9], firstLL: [42.0, -87.95], firstAt, tas: 450 }), firstAt - 3 * MIN);
  const dfix = X.departureFixEstimate({ depTime: DEP, depLL: [41.98, -87.9], fixLL: [41.98, -86.9], tas: 450 });
  assert.equal(dfix, DEP + 10 * MIN); // ~45 nm at 270 kt
  const eaft = X.arrivalFixEstimate({ eta: DEP, fixLL: [42.5, -88.4], arrLL: [41.98, -87.9] });
  assert.equal(eaft, DEP - 10 * MIN); // ~38 nm at 230 kt
  assert.equal(X.arrivalFixEstimate({ eta: DEP, fixLL: [30, -80], arrLL: [41.98, -87.9] }), null);
  assert.equal(X.proposedArrival(DEP, 773), DEP + 783 * MIN);
});

t("durations, progress, squawk", () => {
  assert.equal(X.hhmmToMin("1253"), 773);
  assert.equal(X.hhmmToMin("0"), null);
  assert.equal(X.minToHhmm(773), "12:53");
  assert.deepEqual(X.progress({ totalNm: 6800, toGoNm: 6000 }), { total: 6800, toGo: 6000, flown: 800, pct: 12 });
  assert.equal(X.progress({}), null);
  assert.deepEqual(X.squawkCheck("2200", "2200"), { set: "2200", assigned: "2200", mismatch: false });
  assert.deepEqual(X.squawkCheck("1200", "4521"), { set: "1200", assigned: "4521", mismatch: true });
  assert.equal(X.squawkCheck("2200", "0000").assigned, "-");
});

t("centre controllers by callsign", () => {
  assert.equal(X.artccOfCallsign("CHI_33_CTR"), "ZAU");
  assert.equal(X.artccOfCallsign("ZNY_1_CTR"), "ZNY");
  assert.equal(X.artccOfCallsign("NY_CTR"), "ZNY");
  assert.equal(X.artccOfCallsign("MSP_CTR"), "ZMP");
  assert.equal(X.artccOfCallsign("ORD_APP"), null);
  assert.equal(X.artccOfCallsign("EGTT_CTR"), null);
  const list = X.centerControllers("ZAU", [{ callsign: "CHI_33_CTR", frequency: "133.300", facility: 6 }, { callsign: "CHI_CTR", frequency: "120.350", facility: 6 }, { callsign: "ORD_APP", facility: 5 }, { callsign: "CHI_OBS", facility: 0 }]);
  assert.deepEqual(list.map((c) => c.callsign), ["CHI_33_CTR", "CHI_CTR"]);
});

console.log(`\n${passed} passed`);
