#!/usr/bin/env node
/** FSM (fsm.html) Reports and Query Manager computations: node scripts/test-fsm-reports.mjs */
import assert from "node:assert/strict";
import * as R from "../shared/fsm-reports.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const MIN = 60e3, HOUR = 3600e3;
const NOW = Date.UTC(2006, 7, 24, 18, 12);
const H17 = Date.UTC(2006, 7, 24, 17, 0);

t("time formats", () => {
  assert.equal(R.dt(Date.UTC(2006, 7, 24, 18, 5)), "24/1805");
  assert.equal(R.dt(null), "-");
  assert.equal(R.preTime("L", Date.UTC(2014, 7, 25, 20, 40)), "L25/2040");
  assert.equal(R.d6(Date.UTC(2010, 0, 11, 17, 50)), "111750");
  assert.equal(R.diffMin(10 * MIN, 4 * MIN), 6);
});

t("bin labels and count range", () => {
  assert.deepEqual(R.binLabels(15), ["00 - 14", "15 - 29", "30 - 44", "45 - 59"]);
  assert.deepEqual(R.binLabels(30), ["00 - 29", "30 - 59"]);
  assert.deepEqual(R.binLabels(60), []);
  const rng = R.countRange([NOW + 6.5 * HOUR], NOW);
  assert.equal(rng.start, H17);
  assert.equal(rng.hours, 8);
  assert.equal(R.countRange([], NOW).hours, 4);
  assert.equal(R.countRange([NOW + 80 * HOUR], NOW).hours, 24);
});

t("count by demand: 15-minute bins, hour totals and NRP (Figure 21-3)", () => {
  // 24/1700 block: 2, 7, 7, 11 = 27 with one NRP flight.
  const items = [];
  const add = (h, m, n, nrp = 0) => { for (let i = 0; i < n; i++) items.push({ eta: H17 + h * HOUR + m * MIN, remarks: i < nrp ? "NRP" : "" }); };
  add(0, 3, 2); add(0, 20, 7, 1); add(0, 30, 7); add(0, 59, 11);
  add(1, 0, 6); add(1, 15, 5); add(1, 44, 2); add(1, 45, 6);
  const tb = R.countTable(items, { start: H17, hours: 4, columns: ["ARRIVAL"], keyOf: () => "ARRIVAL", timeOf: (r) => r.eta, nrpOf: (r) => r.remarks === "NRP" });
  assert.equal(tb.withTotal, false);
  assert.deepEqual(tb.blocks[0].bins.map((b) => b[0]), [2, 7, 7, 11]);
  assert.equal(tb.blocks[0].total[0], 27);
  assert.equal(tb.blocks[0].nrp[0], 1);
  assert.deepEqual(tb.blocks[1].bins.map((b) => b[0]), [6, 5, 2, 6]);
  assert.equal(tb.blocks[1].totalAll, 19);
  assert.equal(tb.grandAll, 46);
  const txt = R.countText(tb, { title: "Arrival Count List (By Demand): BWI 24/1812 LIVE", header: "BWI" });
  assert.match(txt, /24\/1700\s+00 - 14\s+2/);
  assert.match(txt, /Total\s+27/);
  assert.match(txt, /NRP\s+1/);
});

t("count columns: other column, totals across columns, 30/60-minute bins", () => {
  const items = [{ k: "A", t: H17 + 5 * MIN }, { k: "B", t: H17 + 40 * MIN }, { k: "Z", t: H17 + 50 * MIN }, { k: "A", t: H17 + HOUR + 1 }];
  const tb = R.countTable(items, { start: H17, hours: 2, columns: ["A", "B", "Other"], keyOf: (x) => x.k, timeOf: (x) => x.t, other: "Other" });
  assert.equal(tb.withTotal, true);
  assert.deepEqual(tb.blocks[0].total, [1, 1, 1]);
  assert.deepEqual(tb.blocks[0].binTotals, [1, 0, 1, 1]);
  const t30 = R.countTable(items, { start: H17, hours: 2, columns: ["A", "B", "Other"], keyOf: (x) => x.k, timeOf: (x) => x.t, other: "Other", binMin: 30 });
  assert.deepEqual(t30.blocks[0].binTotals, [1, 2]);
  const t60 = R.countTable(items, { start: H17, hours: 2, columns: ["A"], keyOf: (x) => x.k, timeOf: (x) => x.t, binMin: 60 });
  assert.deepEqual(t60.blocks.map((b) => b.total[0]), [1, 1]);
  // Out-of-range and null times are ignored.
  const tn = R.countTable([{ t: null }, { t: H17 - 1 }, { t: H17 + 5 * HOUR }], { start: H17, hours: 2, columns: ["X"], keyOf: () => "X", timeOf: (x) => x.t });
  assert.equal(tn.grandAll, 0);
});

t("count specs: centers with ZZZ, categories, classes, users, top fixes", () => {
  assert.deepEqual(R.COUNT_CENTERS.slice(0, 8), ["CZE", "CZM", "CZQ", "CZU", "CZV", "CZW", "CZY", "ZAB"]);
  assert.equal(R.centerKey("ZTL"), "ZTL");
  assert.equal(R.centerKey("CZYZ"), "CZY");
  assert.equal(R.centerKey("CZQM"), "CZM");
  assert.equal(R.centerKey("EGTT"), "ZZZ");
  assert.equal(R.centerKey(null), "ZZZ");
  const c = R.countSpec("countCenter", []);
  assert.equal(c.columns.at(-1), "ZZZ");
  assert.equal(c.columns.length, 28);
  assert.deepEqual(R.countSpec("countCategory", []).columns, ["P", "T", "J", "U"]);
  assert.equal(R.countSpec("countCategory", []).keyOf({ type: "", cat: "J" }), "U");
  assert.deepEqual(R.countSpec("countClass", []).columns, ["S", "L", "H", "J", "U"]);
  assert.deepEqual(R.countSpec("countUser", []).columns, ["F", "C", "G", "M", "T", "O", "U"]);
  const deps = [];
  for (let i = 0; i < 14; i++) for (let k = 0; k <= i; k++) deps.push({ dfix: "FIX" + String(i).padStart(2, "0") });
  deps.push({ dfix: null });
  const d = R.countSpec("countDfix", deps);
  assert.equal(d.columns.length, 12);
  assert.equal(d.columns[0], "FIX13");
  assert.equal(d.columns.at(-1), "Other");
  assert.equal(d.keyOf({ dfix: "FIX00" }), "Other");
  assert.equal(d.keyOf({ dfix: null }), "Other");
  assert.deepEqual(R.countSpec("countDemand", [], "ARRDEP").columns, ["ARRIVAL", "DEPARTURE"]);
  assert.equal(R.countSpec("countDemand", [], "ARRDEP").keyOf({ kind: "dep" }), "DEPARTURE");
});

t("display bases", () => {
  const r = { kind: "arr", eta: 100 * MIN, beta: 90 * MIN, igta: 80 * MIN, octa: 95 * MIN, cta: 97 * MIN };
  assert.equal(R.basisTime(r, "ETA"), 100 * MIN);
  assert.equal(R.basisTime(r, "BETA"), 90 * MIN);
  assert.equal(R.basisTime(r, "IGTA"), 70 * MIN);
  assert.equal(R.basisTime(r, "OCTA"), 95 * MIN);
  assert.equal(R.basisTime(r, "CTA"), 97 * MIN);
  assert.equal(R.basisTime(r, "DEP"), null);
  const d = { kind: "dep", etd: 50 * MIN, ctd: 60 * MIN };
  assert.equal(R.basisTime(d, "DEP"), 60 * MIN);
  assert.equal(R.basisTime(d, "ARRDEP"), 60 * MIN);
  assert.equal(R.basisTime(d, "ETA"), null);
});

t("unassigned slots", () => {
  const slots = [0, 4, 8, 12, 16, 20].map((m) => H17 + m * MIN);
  // Two flights use slots in the first bin (00-14), one CTA at 17 uses a slot in the second.
  const un = R.unassignedSlots(slots, [H17 + 1 * MIN, H17 + 9 * MIN, H17 + 17 * MIN]);
  assert.equal(un.length, 3);
  assert.deepEqual(un.map((x) => (x - H17) / MIN), [8, 12, 20]);
  assert.equal(R.unassignedSlots(slots, []).length, 6);
});

t("CTD, CTA and ETE compliance (Appendix A alarms)", () => {
  const ctd = H17;
  assert.deepEqual(R.ctdCompliance(ctd, ctd + 5 * MIN), { diff: 5, alarm: false });
  assert.deepEqual(R.ctdCompliance(ctd, ctd + 6 * MIN), { diff: 6, alarm: true });
  assert.deepEqual(R.ctdCompliance(ctd, ctd - 7 * MIN), { diff: -7, alarm: true });
  assert.equal(R.ctdCompliance(ctd, null), null);
  assert.equal(R.ctdCompliance(ctd, ctd + 8 * MIN, 10).alarm, false);
  assert.equal(R.ctaCompliance(ctd, ctd + 4 * MIN).alarm, false);
  assert.equal(R.ctaCompliance(ctd, ctd - 6 * MIN).alarm, true);
  // ETE: actual 95 min vs controlled 75 min → 20 > 15.
  const e = R.eteCompliance({ artd: H17, arta: H17 + 95 * MIN, octd: H17, octa: H17 + 75 * MIN });
  assert.deepEqual(e, { actual: 95, planned: 75, diff: 20, alarm: true });
  // Uncontrolled: original ETE.
  assert.equal(R.eteCompliance({ artd: H17, arta: H17 + 80 * MIN, oetd: H17, oeta: H17 + 70 * MIN }).alarm, false);
  assert.equal(R.eteCompliance({ artd: H17 }), null);
});

t("complianceOf a record", () => {
  const r = { status: "ARR", ctd: H17, octd: H17, ctaDep: H17 + 60 * MIN, cta: H17 + 61 * MIN, octa: H17 + 60 * MIN, artd: H17 + 9 * MIN, arta: H17 + 62 * MIN };
  const c = R.complianceOf(r);
  assert.equal(c.dCtd, 9);
  assert.equal(c.alarms.EC, true);
  assert.equal(c.dCta, 2);
  assert.equal(c.alarms.CC, false);
  assert.equal(c.alarms.EA, false);
  const cnx = { status: "CNX", cnx: "TO", prefileOnly: true, ctd: H17 };
  assert.equal(R.complianceOf(cnx).alarms.SF, true);
  assert.equal(R.complianceOf(cnx, undefined, { air: true }).alarms.CF, true);
  assert.equal(R.complianceOf({ ...cnx, prefileOnly: false }, undefined, null).alarms.SF, false);
  assert.equal(R.complianceOf({ ...cnx, prefileOnly: false }, undefined, null).alarms.CF, false);
});

t("program and absolute delay, schedule variation (Appendix B)", () => {
  assert.equal(R.programDelayMin({ cta: H17 + 40 * MIN, beta: H17 }), 40);
  assert.equal(R.programDelayMin({ cta: H17, beta: H17 + 5 * MIN }), 0);
  assert.equal(R.programDelayMin({ cta: H17 }), null);
  // ETA 18:30, IGTA 18:10 → IGTA - taxi 18:00 → 30 min.
  const r = { eta: H17 + 90 * MIN, igta: H17 + 70 * MIN };
  assert.equal(R.absoluteDelayMin(r), 30);
  assert.equal(R.scheduleVariation({ eta: H17, igta: H17 + 30 * MIN }), -20);
  assert.equal(R.absoluteDelayMin({ eta: H17, igta: H17 + 30 * MIN }), 0);
});

t("histogram bins: Program 0-14 … 150+, Absolute 0-14 … 360+", () => {
  const P = R.HIST.program, A = R.HIST.absolute;
  const lp = R.histLabels(P.binMin, P.bins);
  assert.equal(lp.length, 11);
  assert.equal(lp[0], "0-14");
  assert.equal(lp[10], "150+");
  const la = R.histLabels(A.binMin, A.bins);
  assert.equal(la.length, 25);
  assert.equal(la[24], "360+");
  assert.deepEqual(R.histogram([0, 14, 15, 29, 149, 150, 500, null, -3], 15, 11), [2, 2, 0, 0, 0, 0, 0, 0, 0, 1, 2]);
  assert.equal(R.histBin(359, 15, 25), 23);
  assert.equal(R.histBin(360, 15, 25), 24);
  assert.deepEqual(R.niceAxis(0), { max: 5, step: 1 });
  assert.deepEqual(R.niceAxis(37), { max: 40, step: 10 });
  const svg = R.histSvg({ counts: [3, 0, 1], labels: ["0-14", "15-29", "30+"], title: "Program Delay Histogram: ATL" });
  assert.match(svg, /^<svg/);
  assert.equal((svg.match(/class="hbar"/g) || []).length, 2);
  assert.match(svg, /fill="#00b000"/);
  assert.match(svg, /Program Delay Histogram: ATL/);
});

t("ASLOT letters and the slot list text (Figure 21-20)", () => {
  const T = (d, h, m) => Date.UTC(2010, 0, d, h, m);
  const rows = R.assignAslots([
    { acid: "N17UC", dep: "TRI", arr: "KFLL", ctd: T(11, 16, 10), cta: T(11, 17, 50), type: "GDP", ex: true, igtd: T(11, 16, 0), user: "G", carrier: "GA" },
    { acid: "AAL1260", dep: "KLAX", arr: "KFLL", ctd: T(11, 13, 52), cta: T(11, 18, 37), type: "GDP", ex: true, erta: T(11, 18, 30), igtd: T(11, 13, 40), user: "C", carrier: "AAL" },
    { acid: "AAL2042", dep: "KDFW", arr: "KFLL", ctd: T(11, 15, 52), cta: T(11, 18, 37), type: "GDP", ex: false, igtd: T(11, 15, 35), user: "C", carrier: "AAL" },
  ]);
  assert.equal(rows[0].aslot, "FLL.111750A");
  assert.equal(rows[1].aslot, "FLL.111837A");
  assert.equal(rows[2].aslot, "FLL.111837B");
  assert.equal(R.slotLine(rows[0]), "N17UC   FLL.111750A    TRI  FLL  111610 111750 GDP  Y  -  -  -      111600");
  const groups = R.slotGroups(rows, R.slotCarrier);
  assert.deepEqual(groups.map((g) => g.key), [".GA", "AAL"]);
  assert.deepEqual(groups[1].rows.map((r) => r.acid), ["AAL1260", "AAL2042"]);
  const txt = R.slotListText(groups);
  assert.match(txt, /^ {7}B8 LIST REPORT\n\n {5}AIRLINE {2}\.GA\nACID {4}ASLOT/);
  assert.match(txt, /AAL1260 FLL\.111837A    LAX  FLL  111352 111837 GDP  Y  -  -  111830 111340/);
  const byCtr = R.slotGroups([{ acid: "X", depCenter: "ZAU", ctd: 1 }, { acid: "Y", depCenter: "ZAB", ctd: 2 }], (r) => R.centerKey(r.depCenter), [...R.COUNT_CENTERS, "ZZZ"]);
  assert.deepEqual(byCtr.map((g) => g.key), ["ZAB", "ZAU"]);
  assert.match(R.slotListText(byCtr, { title: "B6 LIST REPORT", label: "DEP CNTR" }), /DEP CNTR {2}ZAB/);
});

t("carrier statistics (Figure 21-26)", () => {
  assert.equal(R.carrierGroup({ user: "G", carrier: "GA" }), "GA\\M");
  assert.equal(R.carrierGroup({ user: "M", carrier: "RCH" }), "GA\\M");
  assert.equal(R.carrierGroup({ user: "O", carrier: "GA" }), "Other");
  assert.equal(R.carrierGroup({ user: "C", carrier: "DAL" }), "DAL");
  const rows = [
    { group: "DAL", cdm: "Y", exempt: false, cnx: false, scheduled: true, delay: 30 },
    { group: "DAL", cdm: "Y", exempt: false, cnx: false, scheduled: true, delay: 10 },
    { group: "DAL", cdm: "Y", exempt: true, cnx: false, scheduled: true, delay: 0 },
    { group: "AAL", cdm: "Y", exempt: false, cnx: false, scheduled: true, delay: 40 },
    { group: "AAL", cdm: "Y", exempt: false, cnx: true, scheduled: true, delay: 99 },
    { group: "GA\\M", cdm: "N", exempt: true, cnx: false, scheduled: false, delay: 0 },
  ];
  const s = R.carrierStatistics(rows);
  assert.deepEqual(s.rows.map((r) => r.name), ["AAL", "DAL", "GA\\M"]);
  const dal = s.rows[1], aal = s.rows[0], ga = s.rows[2];
  assert.equal(dal.total, 3); assert.equal(dal.nonExempt, 2); assert.equal(dal.exempt, 1); assert.equal(dal.cnx, 0);
  assert.equal(dal.delayTotal, 40);
  assert.equal(dal.delayPct, 50);
  assert.equal(dal.affAvg, 20);
  assert.ok(Math.abs(dal.avg - 40 / 3) < 1e-9);
  assert.equal(dal.max, 30); assert.equal(dal.min, 10);
  assert.equal(dal.onTime, 50);
  // Traffic share 3/5, delay share 0.5 → 0.83.
  assert.equal(dal.equity.toFixed(2), "0.83");
  assert.equal(aal.cnx, 1); assert.equal(aal.delayTotal, 40); assert.equal(aal.total, 2);
  assert.equal(ga.cdm, "N"); assert.equal(ga.max, null); assert.equal(ga.equity, 0);
  assert.equal(s.total.total, 6); assert.equal(s.total.delayTotal, 80); assert.equal(s.total.equity, null);
  assert.equal(s.sched.total, 5); assert.equal(s.nonSched.total, 1);
  const txt = R.carrierStatsText(s);
  assert.match(txt, /^Carrier {3}CDM {2}#Flights Affected/);
  assert.match(txt, /GA\\M {6}N {4}/);
  assert.match(txt, /Total {5}NA/);
  assert.match(txt, /NA \/ NA/);
  assert.match(txt, /Non-Sched/);
});

t("query constraints and filter trees", () => {
  const now = Date.UTC(2010, 8, 9, 18, 0);
  const r = { cs: "DAL123", acid: "DAL123", dest: "KATL", orig: "KBOS", type: "B738", cls: "L", user: "C", status: "ACT", active: true, eta: Date.UTC(2010, 8, 9, 19, 0), absDelay: 22, remarks: "PBN/A1 NRP", kind: "arr" };
  const C = (attr, op, value) => ({ type: "CONSTRAINT", name: attr, attr, op, value });
  assert.equal(R.evalConstraint(C("DEST", "EQUALS", "katl"), r), true);
  assert.equal(R.evalConstraint(C("DEST", "NOT_EQUALS", "KATL"), r), false);
  assert.equal(R.evalConstraint(C("ACID", "STARTS_WITH", "DAL"), r), true);
  assert.equal(R.evalConstraint(C("REMARKS", "CONTAINS", "nrp"), r), true);
  assert.equal(R.evalConstraint(C("ORIG", "IN", "KJFK, KBOS KLGA"), r), true);
  assert.equal(R.evalConstraint(C("ORIG", "NOT_IN", "KJFK KBOS"), r), false);
  assert.equal(R.evalConstraint(C("CLASS", "IN", "H J"), r), false);
  assert.equal(R.evalConstraint(C("ABS_DELAY", "GREATER_THAN", "14"), r), true);
  assert.equal(R.evalConstraint(C("ABS_DELAY", "BETWEEN", "30 60"), r), false);
  assert.equal(R.evalConstraint(C("isFsActive", "EQUALS", "TRUE"), r), true);
  assert.equal(R.evalConstraint(C("isFsCNX", "EQUALS", "FALSE"), r), true);
  assert.equal(R.evalConstraint(C("ETA", "AFTER", "091830"), r, now), true);
  assert.equal(R.evalConstraint(C("ETA", "BETWEEN", "091830 091930"), r, now), true);
  assert.equal(R.evalConstraint(C("ETA", "BEFORE", "1830"), r, now), false);
  assert.equal(R.evalConstraint(C("ETA", "WITHIN_NEXT_MIN", "90"), r, now), true);
  assert.equal(R.evalConstraint(C("CTD", "IS_EMPTY", ""), r, now), true);
  assert.equal(R.evalConstraint(C("NOPE", "EQUALS", "X"), r), false);
  const and = { type: "AND", name: "x", children: [C("DEST", "EQUALS", "KATL"), C("USER", "EQUALS", "G")] };
  const or = { type: "OR", name: "y", children: and.children };
  assert.equal(R.evalFilter(and, r), false);
  assert.equal(R.evalFilter(or, r), true);
  assert.equal(R.evalFilter({ type: "AND", name: "empty", children: [] }, r), true);
  assert.equal(R.evalFilter(null, r), true);
  assert.equal(R.constraintText(C("isFsCNX", "EQUALS", "true")), "[isFsCNX EQUALS TRUE]");
  assert.deepEqual(R.opsFor("ETA"), R.Q_OPS.time);
  assert.equal(R.uniqueName("Arrivals", ["Arrivals"]), "Arrivals(1)");
  assert.equal(R.uniqueName("Arrivals", ["Arrivals", "Arrivals(1)"]), "Arrivals(2)");
  assert.equal(R.uniqueName("New", []), "New");
});

t("built-in filters match the Query Manager figure and evaluate", () => {
  const names = R.BUILT_IN.map((n) => n.name);
  for (const n of ["Priority", "Removed", "Cancelled", "DO_not_CNX", "Arrived", "Active", "Ground_Stopped", "Departing-PastETD", "Departing-CTD", "Departing-NoCTD", "Departing-Other", "Airline"]) assert.ok(names.includes(n), n);
  const byName = Object.fromEntries(R.BUILT_IN.map((n) => [n.name, n]));
  assert.equal(R.constraintText(byName.Cancelled), "[isFsCNX EQUALS TRUE]");
  assert.equal(R.evalFilter(byName.Cancelled, { status: "CNX" }), true);
  assert.equal(R.evalFilter(byName.Arrived, { status: "ACT", etaPre: "A" }), true);
  assert.equal(R.evalFilter(byName.Active, { active: true, status: "ACT" }), true);
  assert.equal(R.evalFilter(byName.Priority, { priority: true }), true);
  assert.equal(R.evalFilter(byName["Departing-CTD"], { status: "CTD" }), true);
  for (const n of R.BUILT_IN) for (const k of n.children || [n]) assert.ok(R.qAttr(k.attr), `${n.name}: ${k.attr}`);
});

t("GDT model overlay", () => {
  const r = { cs: "A1", kind: "arr", eta: H17 + 60 * MIN, igta: H17 + 60 * MIN, cta: null, ctd: null, etaPre: "E", ctaDep: 5 };
  const m = { exempt: false, control: "UDP", cta: H17 + 100 * MIN, edct: H17 + 20 * MIN, delayMin: 40 };
  const o = R.withModel(r, m);
  assert.equal(o.cta, m.cta);
  assert.equal(o.eta, m.cta);
  assert.equal(o.ctd, m.edct);
  assert.equal(o.ctlType, "UDP");
  assert.equal(o.progDelay, 40);
  assert.equal(o.absDelay, 50);
  assert.equal(o.ctaDep, null);
  const ex = R.withModel(r, { exempt: true, control: "EXEMPT", cta: r.eta, delayMin: 0, reason: "ACTIVE" });
  assert.equal(ex.ctd, null);
  assert.equal(ex.exempt, true);
  assert.equal(ex.progDelay, 0);
  assert.equal(R.withModel(r, null), r);
});

console.log(`\n${passed} tests passed`);
