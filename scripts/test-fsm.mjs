#!/usr/bin/env node
/** FSM (fsm.html) program logic: node scripts/test-fsm.mjs */
import assert from "node:assert/strict";
import * as F from "../shared/fsm-core.js";
import * as A from "../shared/fsm-advisory.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const MIN = 60e3, HOUR = 3600e3;
const NOW = Date.UTC(2012, 0, 23, 15, 56);
const START = Date.UTC(2012, 0, 23, 16, 30), END = Date.UTC(2012, 0, 24, 3, 59);

t("ddhhmm fields read and write like the GDT Setup", () => {
  assert.equal(F.ddhhmm(START), "231630");
  assert.equal(F.parseDdhhmm("231630", NOW), START);
  assert.equal(F.parseDdhhmm("240359", NOW), END);
  assert.equal(F.parseDdhhmm("1630", NOW), START);
  assert.equal(F.parseDdhhmm("0359", NOW, START), END);
  assert.equal(F.parseDdhhmm("23/1630Z", NOW), START);
  assert.equal(F.parseDdhhmm("2360", NOW), null);
  assert.equal(F.ddSlashHhmm(START), "23/1630");
  assert.equal(F.programHours(START, END).length, 12);
});

t("tier scopes", () => {
  const nb = { ZNY: ["ZBW", "ZDC", "ZOB", "ZWY"], ZBW: ["ZNY", "ZOB", "ZDC"], ZDC: ["ZNY", "ZTL", "ZID", "ZJX", "ZOB", "ZBW"], ZOB: ["ZNY", "ZAU", "ZID"] };
  assert.deepEqual(F.tierScope("Internal", "ZNY", nb).centers, ["ZNY"]);
  assert.deepEqual(F.tierScope("1stTier", "ZNY", nb).centers, ["ZBW", "ZDC", "ZNY", "ZOB"]);
  assert.ok(F.tierScope("2ndTier", "ZNY", nb).centers.includes("ZTL"));
  const all = F.tierScope("ALL+CZY_AP", "ZNY", nb);
  assert.equal(all.centers.length, 20);
  assert.deepEqual(all.airports, ["CYHZ", "CYOW", "CYUL", "CYYZ", "CYTZ", "CYQB"]);
  assert.equal(F.scopeText({ by: "Tier", tier: "1stTier", centers: ["ZBW", "ZNY"], airports: [] }), "(1STTIER) ZBW ZNY");
});

t("slots: hourly program rate, reserve held back from Earliest R-Slot", () => {
  const s = F.buildSlots({ start: Date.UTC(2012, 0, 23, 16), end: Date.UTC(2012, 0, 23, 18), rates: [4, 2], reserve: [1, 0.5], overflowHours: 0 });
  assert.equal(s.length, 6);
  assert.equal(s.filter((x) => x.reserved).length, 1);
  assert.deepEqual(s.map((x) => (x.t - Date.UTC(2012, 0, 23, 16)) / MIN), [0, 15, 30, 45, 60, 90]);
  const late = F.buildSlots({ start: Date.UTC(2012, 0, 23, 16), end: Date.UTC(2012, 0, 23, 17), rates: [4], reserve: [1], earliestRslotMin: 40, overflowHours: 0 });
  assert.equal(late.find((x) => x.reserved).t, Date.UTC(2012, 0, 23, 16, 45));
});

const S0 = Date.UTC(2012, 0, 23, 17);
const fl = (cs, etaMin, o = {}) => ({ cs, eta: S0 + etaMin * MIN, etd: S0 + (etaMin - 90) * MIN, active: false, depCenter: "ZOB", dep: "KCLE", carrier: cs.slice(0, 3), type: "B738", ...o });
const base = { type: "GDP-DAS", start: S0, end: S0 + 2 * HOUR, rates: [4, 4], scope: { by: "Tier", tier: "ALL", centers: F.US_CENTERS, exemptWithinMin: 0 } };

t("GDP: ration by schedule, exempt flights first, EDCT = ETD + delay", () => {
  const flights = [fl("AAL1", 0), fl("AAL2", 1), fl("DAL3", 2, { active: true }), fl("UAL4", 3), fl("JBU5", 70)];
  const m = F.modelProgram(flights, base, S0 - 2 * HOUR);
  const by = Object.fromEntries(m.flights.map((r) => [r.cs, r]));
  assert.equal(by.DAL3.exempt, true);
  assert.equal(by.DAL3.reason, "ACTIVE");
  assert.equal(by.AAL1.delayMin, 15); // DAL3 took the 1700 slot
  assert.equal(by.AAL2.delayMin, 29);
  assert.equal(by.UAL4.delayMin, 42);
  assert.equal(by.AAL2.edct, by.AAL2.etd + 29 * MIN);
  assert.equal(by.JBU5.delayMin, 0); // 1810 ETA: its own 1800 slot is free
  assert.equal(m.controlled, 4);
  assert.equal(m.maxDelayMin, 42);
  assert.equal(m.hours[0].demand, 4);
});

t("GDP: scope, exempt airports and flights, departing within, include only", () => {
  const p = { ...base, scope: { by: "Tier", centers: ["ZNY", "ZOB"], airports: ["CYYZ"], exemptAirports: ["KPIT"], exemptFlights: ["AAL9"], exemptWithinMin: 30 }, include: { carrier: "ALL", type: "JET" } };
  const now = S0 - 2 * HOUR;
  const r = (f) => F.exemptReason(f, p, now);
  assert.equal(r(fl("AAL1", 0, { depCenter: "ZTL" })), "OUT OF SCOPE");
  assert.equal(r(fl("AAL1", 0, { depCenter: "CZY", dep: "CYYZ" })), "");
  assert.equal(r(fl("AAL1", 0, { dep: "KPIT" })), "EXEMPT AIRPORT");
  assert.equal(r(fl("AAL9", 0)), "EXEMPT FLIGHT");
  assert.equal(r(fl("AAL1", 0, { etd: now + 20 * MIN })), "DEP WITHIN 30");
  assert.equal(r(fl("N12", 0, { type: "C172" })), "NOT INCLUDED");
  assert.equal(F.exemptReason(fl("AAL1", 0, { etd: now + 20 * MIN }), { ...p, scope: { ...p.scope, exemptActiveOnly: true } }, now), "");
});

t("UDP: reserved slots go to pop-ups; DAS pop-ups get average x multiplier, capped", () => {
  const flights = [fl("AAL1", 0), fl("AAL2", 0), fl("AAL3", 0), fl("POP1", 5, { popup: true }), fl("POP2", 6, { popup: true })];
  const m = F.modelProgram(flights, { ...base, type: "GDP-UDP", rates: [4, 4], reserve: [1, 0] }, S0 - 2 * HOUR);
  const by = Object.fromEntries(m.flights.map((r) => [r.cs, r]));
  assert.equal(by.POP1.control, "RSLOT");
  assert.equal(by.POP2.control, "DAS");
  const avg = Math.round((by.AAL1.delayMin + by.AAL2.delayMin + by.AAL3.delayMin) / 3);
  assert.equal(by.POP2.delayMin, avg);
  const d = F.modelProgram(flights, { ...base, dasMult: 2, delayLimit: 20 }, S0 - 2 * HOUR);
  assert.equal(d.flights.find((r) => r.cs === "POP1").delayMin, 20);
});

t("No EDCT Under: a flight that only moves a slot or two is exempt, the rest keep their EDCT", () => {
  // PR 40: slots 1.5 min apart. Two flights at the same minute: the second moves 1-2 min.
  const flights = [fl("AAL1", 10), fl("AAL2", 10), fl("UAL3", 10), fl("UAL4", 10), fl("DAL5", 10)];
  const p = { ...base, rates: [40, 40] };
  const off = F.modelProgram(flights, p, S0 - 2 * HOUR);
  const small = off.flights.filter((r) => !r.exempt && r.delayMin > 0 && r.delayMin < 5);
  assert.ok(small.length >= 2, "without the option the bunched flights get 1-4 min EDCTs");
  const on = F.modelProgram(flights, { ...p, minEdctMin: 5 }, S0 - 2 * HOUR);
  for (const r of on.flights) {
    if (small.some((x) => x.cs === r.cs)) { assert.equal(r.exempt, true); assert.equal(r.edct, null); assert.match(r.reason, /DELAY < 5/); }
  }
  const big = on.flights.filter((r) => !r.exempt);
  assert.ok(big.every((r) => r.delayMin >= 5));
  assert.ok(big.length > 0 && big.every((r) => r.edct != null));
});

t("revision keeps EDCTs before the revision start unless purged", () => {
  const f = fl("AAL1", 0);
  const prev = { AAL1: f.etd + 10 * MIN };
  const p = { ...base, revision: { prev, start: S0 + 30 * MIN } };
  assert.equal(F.modelProgram([f], p, S0 - 2 * HOUR).flights[0].control, "KEPT");
  assert.equal(F.modelProgram([f], { ...p, revision: { ...p.revision, purgeBefore: true } }, S0 - 2 * HOUR).flights[0].control, "DAS");
});

t("ground stop: included by ETD, held to one minute after the end", () => {
  const p = { type: "GS", start: S0, end: S0 + HOUR, scope: { by: "Tier", centers: ["ZOB"], exemptActiveOnly: true } };
  // fl(): ETD = ETA - 90 min
  const flights = [fl("AAL1", 120), fl("AAL2", 200), fl("AAL3", 100, { depCenter: "ZTL" }), fl("AAL4", 100, { active: true }), fl("AAL5", 60)];
  const m = F.modelProgram(flights, p, S0 - HOUR);
  const by = Object.fromEntries(m.flights.map((r) => [r.cs, r]));
  assert.equal(by.AAL1.control, "GS");
  assert.equal(by.AAL1.edct, S0 + HOUR + MIN);
  assert.equal(by.AAL1.delayMin, 31);
  assert.equal(by.AAL2, undefined); // departs after the GS
  assert.equal(by.AAL5, undefined); // departs before it
  assert.equal(by.AAL3.reason, "OUT OF SCOPE");
  assert.equal(by.AAL4.reason, "ACTIVE");
  assert.equal(F.defaultGsEnd(Date.UTC(2012, 0, 23, 19, 2)), Date.UTC(2012, 0, 23, 20, 15));
  assert.equal(F.ddhhmm(F.defaultGdpEnd(Date.UTC(2012, 0, 23, 18, 20))), "232229");
});

t("compression moves flights up into open slots, never before their ETA", () => {
  const a = { A: { cta: S0 + 15 * MIN, eta: S0, etd: S0 - HOUR }, B: { cta: S0 + 30 * MIN, eta: S0 + 20 * MIN, etd: S0 - 40 * MIN } };
  const moves = F.compress(a, [S0, S0 + 15 * MIN, S0 + 30 * MIN], S0 - 2 * HOUR);
  assert.deepEqual(moves.map((m) => [m.cs, (m.to - S0) / MIN]), [["A", 0]]); // B (ETA 1720) cannot take 1715
  assert.equal(moves[0].edct, S0 - HOUR);
});

t("demand and carrier statistics", () => {
  const m = F.modelProgram([fl("AAL1", 0), fl("AAL2", 1), fl("DAL3", 2)], base, S0 - 2 * HOUR);
  assert.deepEqual(F.demandByCenter(m.flights).map((x) => [x.center, x.total]), [["ZOB", 3]]);
  const cs = F.carrierStats(m.flights);
  assert.equal(cs[0].carrier, "AAL");
  assert.equal(cs[0].flights, 2);
  assert.equal(F.engineClass("C172"), "P");
  assert.equal(F.engineClass("DH8D"), "T");
});

t("GS advisory follows Figure 19-8", () => {
  const now = Date.UTC(2010, 7, 20, 4, 55);
  const txt = A.gsAdvisoryText({ num: 12, apt: "KLAX", artcc: "ZLA", now, start: Date.UTC(2010, 7, 20, 4, 45), end: Date.UTC(2010, 7, 20, 5, 45),
    tier: "2ndTier", centers: ["ZAB", "ZSE", "ZFW", "ZKC", "ZOA", "ZLC", "ZLA", "ZMP", "ZDV", "ZHU"], total: 340, max: 54, avg: 31,
    condition: A.impactingCondition("Weather", "Fog"), validUntil: Date.UTC(2010, 7, 20, 6, 45) });
  assert.equal(txt, [
    "ATCSCC ADVZY 012 LAX/ZLA 08/20/2010 CDM GROUND STOP",
    "CTL ELEMENT: LAX", "ELEMENT TYPE: APT", "ADL TIME: 0455Z",
    "GROUND STOP PERIOD: 20/0445Z - 20/0545Z",
    "DEP FACILITIES INCLUDED: (2ndTier) ZAB ZSE ZFW ZKC ZOA ZLC ZLA ZMP",
    " ZDV ZHU",
    "PREVIOUS TOTAL, MAXIMUM, AVERAGE DELAYS: 0 / 0 / 0",
    "NEW TOTAL, MAXIMUM, AVERAGE DELAYS: 340 / 54 / 31",
    "PROBABILITY OF EXTENSION: MEDIUM",
    "IMPACTING CONDITION: WEATHER / FOG",
    "COMMENTS:",
    "200455-200645",
  ].join("\n"));
});

t("proposed GDP advisory and coversheet defaults", () => {
  const now = Date.UTC(2014, 5, 20, 18, 12);
  assert.equal(F.ddhhmm(A.defaultRespondBy(now)), "201845");
  assert.equal(F.ddhhmm(A.defaultValidUntil(now, Date.UTC(2014, 5, 20, 19, 0), true)), "201959");
  const txt = A.gdpAdvisoryText({ num: 3, apt: "KBOS", artcc: "ZBW", now, type: "GDP-UDP", start: now, end: Date.UTC(2014, 5, 20, 22, 59),
    rates: [40, 40, 40, 40, 40], scopeText: "(1STTIER) ZBW ZNY ZOB", maxDelay: 93, avgDelay: 62, proposed: true,
    respondBy: A.defaultRespondBy(now), condition: "WEATHER / LOW CEILINGS" });
  assert.match(txt, /^ATCSCC ADVZY 003 BOS\/ZBW 06\/20\/2014 CDM PROPOSED GROUND DELAY PROGRAM$/m);
  assert.match(txt, /^DELAY ASSIGNMENT MODE: UDP$/m);
  assert.match(txt, /^ANTICIPATED PROGRAM RATE: 40$/m);
  assert.match(txt, /^ANTICIPATED MAXIMUM DELAY: 93$/m);
  assert.match(txt, /^USER UPDATES MUST BE RECEIVED BY: 20\/1845Z$/m);
  assert.match(txt, /\n201812-202259$/);
  assert.match(A.compressionAdvisoryText({ num: 4, apt: "KBOS", now, start: now, end: now + HOUR }), /^COMMENTS: USERS ARE ADVISED TO RESUME SUBSTITUTIONS, COMPRESSION\n PROCESSING COMPLETE AND REVISED EDCT'S SENT\.$/m);
});

t("compression, blanket, airborne holding, purge", () => {
  const b = { start: S0, end: S0 + HOUR, rates: [4] }; // slots 1700 1715 1730 1745
  const flights = [fl("A", 0), fl("B", 5), fl("C", 10)];
  // Issued: A in 1715 (15 min), B 1730 (25), C 1745 (35): 1700 is open (A's original slot cancelled... A arrives 1700).
  const edcts = { A: S0 - 90 * MIN + 15 * MIN, B: S0 - 85 * MIN + 25 * MIN, C: S0 - 80 * MIN + 35 * MIN };
  const m = F.modelCompression(flights, b, edcts, S0 - 3 * HOUR, { toLastCta: true });
  const by = Object.fromEntries(m.flights.map((r) => [r.cs, r]));
  assert.equal(by.A.control, "COMP");
  assert.equal(by.A.cta, S0);
  assert.equal(by.B.cta, S0 + 15 * MIN);
  assert.equal(by.C.cta, S0 + 30 * MIN);
  const bl = F.modelBlanket(flights, b, edcts, 10, S0 - 3 * HOUR, { by: "Tier", centers: ["ZOB"] });
  assert.deepEqual(bl.flights.map((r) => [r.cs, r.delayMin]), [["A", 25], ["B", 35], ["C", 45]]);
  assert.ok(F.modelBlanket(flights, b, edcts, -999, S0 - 3 * HOUR, { by: "Tier", centers: ["ZOB"] }).flights.every((r) => r.delayMin === 0));
  const air = F.modelAirborne([fl("A", 0), fl("B", 1), fl("C", 2)], { start: S0, end: S0 + HOUR, rates: [4] }, S0 - HOUR);
  assert.deepEqual(air.flights.map((r) => r.hold), [0, 14, 28]);
  const pg = F.modelPurge(flights, edcts, S0 - 3 * HOUR, { gdp: 45 });
  assert.ok(pg.flights.every((r) => r.control === "PURGED" && r.newEtd === r.etd));
  const late = F.modelPurge([fl("A", 0)], { A: S0 - 70 * MIN }, S0 - 100 * MIN, { gdp: 45 }); // CTD within 45 min of now: kept
  assert.equal(late.flights[0].newEtd, S0 - 70 * MIN);
});

t("data graph statistics and power run scenarios", () => {
  const p = { ...base, rates: [2, 2, 2, 2] };
  const m = F.modelProgram([fl("AAL1", 0), fl("AAL2", 1), fl("DAL3", 2), fl("UAL4", 3)], p, S0 - 2 * HOUR);
  const st = F.programStats(m, p, [], S0 - 2 * HOUR);
  assert.equal(st.total, 4);
  assert.equal(st.affected, 4);
  assert.equal(st.maxDelay, m.maxDelayMin);
  assert.equal(st.maxHold, 0); // the GDP metered them: nothing left to hold in the air
  assert.ok(st.delayVar >= 0 && st.ema >= 1 && st.emf >= 1);
  const sc = F.powerRunScenarios("GDP Distance", p, { startDist: 200, endDist: 1000, step: 200 });
  assert.deepEqual(sc.map((x) => x.label), ["*200*", "*400*", "*600*", "*800*", "*1000*"]);
  assert.equal(sc[2].params.scope.distanceNm, 600);
  const gs = F.powerRunScenarios("GS Time Period", { ...p, type: "GS" }, { nStart: 2, nEnd: 2 });
  assert.equal(gs.length, 4);
  const tiers = F.powerRunScenarios("GDP Center Group", p, { center: "ZOB", neighbors: { ZOB: ["ZAU", "ZID"] } });
  assert.deepEqual(tiers[1].params.scope.centers, ["ZAU", "ZID", "ZOB"]);
});

t("distance scope with centre overrides", () => {
  const p = { scope: { by: "Distance", distanceNm: 300, centersExempt: ["ZOB"], centersNonExempt: ["ZMA"] } };
  assert.equal(F.exemptReason({ cs: "X", depCenter: "ZOB", depDistNm: 100, etd: S0 + 5 * HOUR }, p, S0), "OUT OF SCOPE");
  assert.equal(F.exemptReason({ cs: "X", depCenter: "ZMA", depDistNm: 900, etd: S0 + 5 * HOUR }, p, S0), "");
  assert.equal(F.exemptReason({ cs: "X", depCenter: "ZNY", depDistNm: 299, etd: S0 + 5 * HOUR }, p, S0), "");
});

const G = await import("../shared/fsm-gdt.js");

t("GDT enable matrix, end snapping and power run options", () => {
  assert.equal(G.enabled("GDP-DAS").popup, true);
  assert.equal(G.enabled("GDP-DAS").reserve, false);
  assert.equal(G.enabled("GDP-UDP").dasMult, true);
  assert.equal(G.enabled("GDP-GAAP").delayLimit, true);
  assert.equal(G.enabled("GS").rates, false);
  assert.equal(G.enabled("PURGE").scope, false);
  assert.equal(G.enabled("BLANKET").adjust, true);
  assert.equal(G.enabled("GDP-DAS", true).purgeFlights, true);
  assert.equal(G.snapEnd("GDP-DAS", Date.UTC(2012, 0, 23, 19, 7)), Date.UTC(2012, 0, 23, 19, 14));
  assert.equal(G.snapEnd("GS", Date.UTC(2012, 0, 23, 19, 7)), Date.UTC(2012, 0, 23, 19, 0));
  assert.deepEqual(G.powerRunOptions("GDP-DAS", "Distance"), ["GDP Distance", "GDP Data Time", "GDP Data Time & Distance"]);
  assert.deepEqual(G.powerRunOptions("COMPRESS-FLIGHTS", "Tier"), ["Start Time"]);
  assert.deepEqual(G.powerRunOptions("PURGE", "Tier"), []);
});

t("GDP EDCTs: delayed flights, kept EDCTs and revisions", () => {
  const rows = [
    { cs: "A", exempt: false, edct: START + 10 * MIN + 20e3, delayMin: 10, control: "DAS" },
    { cs: "B", exempt: false, edct: START, delayMin: 0, control: "DAS" },
    { cs: "C", exempt: true, edct: null, delayMin: 0, control: "EXEMPT" },
    { cs: "D", exempt: false, edct: START + 5 * MIN, delayMin: 5, control: "KEPT" },
  ];
  const prev = { edcts: { A: START, D: START + 5 * MIN, E: START - HOUR }, dla: { D: 5, E: 30 } };
  const r = G.gdpEdcts(rows, prev, { start: START, purgeBefore: false, ctaOf: () => START - HOUR });
  assert.equal(r.edcts.A, START + 10 * MIN);
  assert.equal(r.edcts.B, undefined);
  assert.equal(r.edcts.C, undefined);
  assert.equal(r.edcts.D, START + 5 * MIN);
  assert.equal(r.edcts.E, START - HOUR); // outside the revised period: kept
  assert.equal(r.revised.A, START);
  assert.equal(r.revised.D, undefined);
  const p = G.gdpEdcts(rows, prev, { start: START, purgeBefore: true, ctaOf: () => START - HOUR });
  assert.equal(p.edcts.E, undefined); // Purge Flights Before Revision Start
});

t("Demand by Center counts non-active included flights", () => {
  const rows = [
    { depCenter: "ZOB", dep: "KCLE", exempt: false }, { depCenter: "ZOB", dep: "KCLE", exempt: true },
    { depCenter: "ZOB", dep: "KPIT", exempt: false }, { depCenter: "ZAU", dep: "KORD", exempt: true },
    { depCenter: "ZAU", dep: "KORD", exempt: true, reason: "ACTIVE" }, { depCenter: "ZNY", dep: "KJFK", exempt: false, reason: "NOT INCLUDED" },
  ];
  const d = G.demandByCenterRows(rows);
  assert.deepEqual(d.map((o) => [o.center, o.non, o.ex]), [["ZOB", 2, 1], ["ZAU", 0, 1]]);
  assert.deepEqual(d[0].top.map((a) => a.apt), ["KCLE", "KPIT"]);
});

t("RBS++: priority by scheduled arrival, Schedule-Arrival exemption, inclusion by wheel arrival", () => {
  // LATE was scheduled first (wheel arrival 1650 = IGTA 1700 - taxi) but now arrives 1705: it keeps priority.
  const late = fl("LATE1", 5, { igta: S0 });
  const flights = [late, fl("ONTM2", 0, { igta: S0 + 10 * MIN })];
  const p = { ...base, minEdctMin: 0 };
  const by = (m) => Object.fromEntries(m.flights.map((r) => [r.cs, r]));
  const m = by(F.modelProgram(flights, p, S0 - 2 * HOUR));
  assert.equal(m.LATE1.delayMin, 0);
  assert.equal(m.ONTM2.delayMin, 15);
  assert.equal(F.wheelArrival(late), S0 - 10 * MIN);
  const sa = by(F.modelProgram(flights, { ...p, schedArr: true }, S0 - 2 * HOUR));
  assert.equal(sa.LATE1.reason, "SCHED ARR");
  // Scheduled inside the program but now arriving after its end: still included and controlled.
  const after = by(F.modelProgram([fl("SLIP1", 130, { igta: S0 + 70 * MIN })], p, S0 - 2 * HOUR));
  assert.equal(after.SLIP1.control, "DAS");
});

t("RBS++: Delay Ceiling and Remove Small CTD Change", () => {
  const p = { ...base, rates: [1, 1], delayLimit: 30, minEdctMin: 0 };
  const m = F.modelProgram([fl("A1", 0), fl("A2", 0), fl("A3", 0)], p, S0 - 2 * HOUR);
  assert.deepEqual(m.flights.map((r) => r.delayMin), [0, 30, 30]);
  assert.ok(m.flights[1].ceiling);
  const x = fl("X1", 0);
  const rev = (d) => F.modelProgram([x], { ...base, minEdctMin: 0, revision: { prev: { X1: x.etd + d * MIN }, start: S0 } }, S0 - 2 * HOUR).flights[0];
  assert.equal(rev(2).edct, x.etd + 2 * MIN); // 2 minutes from the new EDCT: not changed
  assert.equal(rev(2).smallCtd, true);
  assert.equal(rev(3).edct, x.etd); // 3 minutes: the new one
});

t("No exemption by departure time unless the user sets one", () => {
  const now = S0 - HOUR;
  const f = { cs: "AAL1", dep: "KCLE", depCenter: "ZOB", etd: now + 10 * MIN, active: false };
  const p = { scope: { by: "Tier", centers: ["ZOB"] } };
  assert.equal(F.exemptReason(f, p, now), "");
  assert.equal(F.exemptReason(f, { scope: { ...p.scope, exemptWithinMin: 30 } }, now), "DEP WITHIN 30");
  assert.equal(F.exemptReason({ ...f, active: true }, p, now), "ACTIVE");
});

t("Blanket: Now Plus protects close EDCTs; release never before the ETA; small changes kept", () => {
  const b = { start: S0, end: S0 + HOUR, rates: [4] };
  const now = S0 - 3 * HOUR;
  const flights = [fl("A", 0), fl("B", 5), fl("C", -70)]; // C: EDCT 1430, within Now+ 45 of 1400
  const edcts = { A: S0 - 90 * MIN + 20 * MIN, B: S0 - 85 * MIN + 30 * MIN, C: S0 - 150 * MIN };
  const sc = { by: "Tier", centers: ["ZOB"], exemptWithinMin: 45 };
  const by = (m) => Object.fromEntries(m.flights.map((r) => [r.cs, r]));
  const neg = by(F.modelBlanket(flights, b, edcts, -25, now, sc));
  assert.equal(neg.A.delayMin, 0);
  assert.equal(neg.B.delayMin, 5);
  assert.equal(neg.C.reason, "DEP WITHIN 45");
  assert.equal(neg.C.edct, edcts.C);
  const small = by(F.modelBlanket(flights, b, edcts, 2, now, sc));
  assert.equal(small.A.control, "KEPT");
  assert.equal(small.A.edct, edcts.A);
});

t("Compression: a carrier's open slot goes to its own flights first, minimum move-up", () => {
  // DAL1 left its 1700 slot (now arrives 1740): DAL3 substitutes into it ahead of AAL2.
  const a = { AAL2: { cta: S0 + 15 * MIN, eta: S0 - 5 * MIN, etd: S0 - 95 * MIN, carrier: "AAL" }, DAL3: { cta: S0 + 30 * MIN, eta: S0 - 10 * MIN, etd: S0 - 100 * MIN, carrier: "DAL" } };
  const moves = F.compress(a, [{ t: S0, carrier: "DAL", floor: S0 + 40 * MIN }], S0 - 3 * HOUR);
  assert.deepEqual(moves.map((m) => [m.cs, (m.to - S0) / MIN]), [["DAL3", 0]]);
  // Without an owner the first flight in CTA order moves, and the slot it leaves is filled in turn.
  const m2 = F.compress(a, [S0], S0 - 3 * HOUR);
  assert.deepEqual(m2.map((m) => [m.cs, (m.to - S0) / MIN]), [["AAL2", 0], ["DAL3", 15]]);
});

t("Airborne Holding: sequential spacing at the effective rate; Purge falls back to the original ETD", () => {
  const air = F.modelAirborne([fl("A", 0), fl("B", 50), fl("C", 55)], { start: S0, end: S0 + HOUR, rates: [2] }, S0 - HOUR);
  assert.deepEqual(air.flights.map((r) => r.hold), [0, 0, 25]);
  const pop = F.modelAirborne([fl("A", 0), fl("B", 0)], { start: S0, end: S0 + HOUR, rates: [4], popups: [2] }, S0 - HOUR);
  assert.deepEqual(pop.flights.map((r) => r.hold), [0, 30]);
  const wh = F.modelAirborne([fl("A", 10, { igta: S0 + 30 * MIN }), fl("B", 5, { igta: S0 + 50 * MIN })], { start: S0, end: S0 + HOUR, rates: [2], holdBy: "WHEEL" }, S0 - HOUR);
  assert.deepEqual(wh.flights.map((r) => r.cs), ["A", "B"]);
  const pg = F.modelPurge([fl("A", 0, { etd: null, oetd: S0 - 60 * MIN })], { A: S0 - 30 * MIN }, S0 - 3 * HOUR, { gdp: 45 });
  assert.equal(pg.flights[0].newEtd, S0 - 60 * MIN);
});

console.log(`\n${passed} passed`);
