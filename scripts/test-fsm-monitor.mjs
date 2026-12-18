#!/usr/bin/env node
/** FSM monitor helpers (shared/fsm-monitor.js): node scripts/test-fsm-monitor.mjs */
import assert from "node:assert/strict";
import * as M from "../shared/fsm-monitor.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const MIN = 60e3, HOUR = 3600e3;
const H0 = Date.UTC(2026, 11, 18, 15, 0);

const rec = (o) => ({ cs: "AAL1", kind: "arr", status: "NOCTD", type: "B738", cat: "J", cls: "L", user: "C", cdm: "Y", major: "AAL", apt: "KATL", depCenter: "ZJX", eta: H0 + 10 * MIN, ...o });

t("eight default tabs in the manual's order, sixteen in all", () => {
  assert.deepEqual(M.DEFAULT_TABS.map((x) => M.TAB_LABEL[x]), ["Status", "Arr/Dep Status", "Aircraft Category", "Carrier", "Afix", "Dfix", "Centers", "Control Type"]);
  assert.equal(M.ALL_TABS.length, 16);
});

t("Status colour key (Table 3-4 / Figure 3-30)", () => {
  const items = Object.fromEntries(M.schemeItems("status").map((i) => [i.label, i.color]));
  assert.equal(items["Dep (No CTD)"], "#00FF00");
  assert.equal(items["Flight Active"], "#FF0000");
  assert.equal(items["Arrived"], "#000000");
  assert.equal(items["Dep (CTD Issued)"], "#996600");
  assert.equal(items["Dep (Past ETD)"], "#008000");
  assert.equal(items["Ground Stopped"], "#FFFF00");
  assert.equal(items["Cancelled"], "#00FFFF");
  assert.equal(items["Dep (CTD Other Element)"], "#FFC800");
  assert.equal(items["Unassigned Slots"], "#FFFFFF");
  // Menu order of the Open Flight List For submenu (Figure 3-30).
  const menu = M.schemeItems("status").filter((i) => !i.opt && i.id !== "unas").map((i) => i.label);
  assert.deepEqual(menu, ["Cancelled", "Ground Stopped", "Dep (Past ETD)", "Dep (No CTD)", "Dep (CTD Issued)", "Dep (CTD Other Element)", "Flight Active", "Arrived"]);
});

t("stack order: arrived at the bottom, cancelled and unassigned slots on top", () => {
  const s = M.stackOrder("status");
  assert.equal(s[0], "arr");
  assert.equal(s[1], "act");
  assert.deepEqual(s.slice(-2), ["cnx", "unas"]);
});

t("status classification and the optional Priority override", () => {
  const hidden = new Set(M.defaultHidden("status"));
  assert.equal(M.classify("status", rec({ status: "ACT", active: true }), { hidden }), "act");
  assert.equal(M.classify("status", rec({ status: "CNX" }), { hidden }), "cnx");
  assert.equal(M.classify("status", rec({ priority: true }), { hidden }), "noctd");
  assert.equal(M.classify("status", rec({ priority: true }), { hidden: new Set() }), "priority");
  assert.equal(M.classify("status", { slot: true }, { hidden }), "unas");
});

t("unchecked legend entries grey the flights out", () => {
  const ctx = { hidden: new Set(["act"]) };
  assert.equal(M.catFor("status", rec({ status: "ACT", active: true }), ctx), M.GREY);
  assert.equal(M.catFor("status", rec({}), ctx), "noctd");
  assert.equal(M.colorOf("status", M.GREY, ctx), "#C0C0C0");
});

t("carrier tab: static, dynamic top carriers, single airline, other", () => {
  const rows = [...Array(5)].map((_, i) => rec({ cs: "EJA" + i, major: "EJA" })).concat([...Array(3)].map((_, i) => rec({ cs: "NKS" + i, major: "NKS" })), [rec({ cs: "N123", major: "GA" })]);
  const dyn = M.dynamicCarriers(rows, M.STATIC_CARRIERS.map((c) => c[0]), 3);
  assert.deepEqual(dyn, ["EJA", "NKS"]);
  const ctx = { carriers: { stat: M.STATIC_CARRIERS, dyn, single: ["FFT", "", "", ""] } };
  assert.equal(M.classify("carrier", rec({}), ctx), "AAL");
  assert.equal(M.classify("carrier", rec({ major: "EJA" }), ctx), "EJA");
  assert.equal(M.classify("carrier", rec({ major: "FFT" }), ctx), "s:FFT");
  assert.equal(M.classify("carrier", rec({ major: "GA" }), ctx), "other");
  const items = M.schemeItems("carrier", ctx);
  assert.equal(items.find((i) => i.id === "EJA").label, "EJA - D1");
  assert.equal(items.find((i) => i.id === "EJA").color, "#808080");
  assert.equal(items.at(-1).label, "All Other Carriers");
});

t("fix order colours fixes red, blue, green … and departures are Other on Afix", () => {
  const rows = [rec({ afix: "CHPPR" }), rec({ afix: "CHPPR" }), rec({ afix: "HOBTT" }), rec({ afix: "OTHER" }), rec({ kind: "dep", afix: "XYZ" })];
  const fx = M.fixOrder(rows, "afix");
  assert.deepEqual(fx, [{ fix: "CHPPR", color: "#FF0000" }, { fix: "HOBTT", color: "#0000FF" }]);
  const ctx = { fixes: { afix: fx } };
  assert.equal(M.classify("afix", rows[2], ctx), "HOBTT");
  assert.equal(M.classify("afix", rows[3], ctx), "other");
  assert.equal(M.classify("afix", rows[4], ctx), "other");
});

t("program delay, distance and control type buckets", () => {
  assert.equal(M.delayBucket(0), "d0");
  assert.equal(M.delayBucket(29), "d0");
  assert.equal(M.delayBucket(30), "d30");
  assert.equal(M.delayBucket(239), "d210");
  assert.equal(M.delayBucket(240), "d240");
  assert.equal(M.distanceBucket(150), "<200");
  assert.equal(M.distanceBucket(2400), ">=2400");
  assert.equal(M.distanceBucket(null), "unk");
  assert.equal(M.classify("ctlType", rec({ status: "ARR", active: false }), {}), "arr");
  assert.equal(M.classify("ctlType", rec({ ctd: H0, ctlElement: "KATL" }), {}), "prog");
  assert.equal(M.classify("ctlType", rec({ ctd: H0, ctlElement: "KCLT" }), {}), "other");
  assert.equal(M.classify("ctlType", rec({ gs: true }), {}), "gs");
  assert.equal(M.classify("ctlType", rec({ _model: { exempt: false, control: "RSLOT", delayMin: 5 } }), {}), "gaap");
  assert.equal(M.classify("delay", rec({ _model: { exempt: false, delayMin: 75 } }), {}), "d60");
  assert.equal(M.classify("exemption", rec({ _model: { exempt: true } }), {}), "exm");
});

t("binning by time and category, legend counts", () => {
  const rows = [rec({ eta: H0 + 5 * MIN }), rec({ eta: H0 + 50 * MIN, status: "ACT", active: true }), rec({ eta: H0 + 70 * MIN }), rec({ eta: null }), rec({ eta: H0 - MIN })];
  const catOf = (r) => M.catFor("status", r, {});
  const bins = M.binRows(rows, { start: H0, binMs: HOUR, nBins: 2, timeOf: (r) => r.eta, catOf });
  assert.equal(bins[0].total, 2);
  assert.equal(bins[1].total, 1);
  assert.equal(bins[0].cats.get("act").length, 1);
  assert.equal(bins[1].t, H0 + HOUR);
  const q = M.binRows(rows, { start: H0, binMs: 15 * MIN, nBins: 8, timeOf: (r) => r.eta, catOf });
  assert.deepEqual(q.map((b) => b.total), [1, 0, 0, 1, 1, 0, 0, 0]);
  const c = M.legendCounts(rows, catOf);
  assert.equal(c.get("noctd"), 4);
  assert.equal(c.get("act"), 1);
});

t("Y axis keeps six major divisions", () => {
  assert.deepEqual(M.niceAxis(0), { max: 6, step: 1 });
  assert.deepEqual(M.niceAxis(2), { max: 6, step: 1 });
  assert.deepEqual(M.niceAxis(22), { max: 24, step: 4 });
  assert.deepEqual(M.niceAxis(93), { max: 120, step: 20 });
  assert.deepEqual(M.niceAxis(126), { max: 150, step: 25 });
});

t("flow rate: rolling hour scaled to the bin", () => {
  const times = [H0, H0 + 10 * MIN, H0 + 20 * MIN, H0 + 100 * MIN];
  const f = M.flowRate(times, H0, H0 + 60 * MIN, 30, 60);
  assert.deepEqual(f.map((p) => p.v), [3, 3, 0]);
  const q = M.flowRate(times, H0, H0, 5, 15);
  assert.equal(q[0].v, 0.75);
});

t("display times", () => {
  const r = rec({ eta: H0, beta: H0 - 5 * MIN, igta: H0 + 20 * MIN, cta: H0 + 30 * MIN, afix: "CHPPR" });
  assert.equal(M.timeOfFor("ETA")(r), H0);
  assert.equal(M.timeOfFor("BETA")(r), H0 - 5 * MIN);
  assert.equal(M.timeOfFor("IGTA - Taxi")(r), H0 + 10 * MIN);
  assert.equal(M.timeOfFor("CTA")(r), H0 + 30 * MIN);
  assert.equal(M.timeOfFor("CTA")(rec({ eta: H0 })), H0);
  assert.equal(M.timeOfFor("EAFT")(r), H0 - 12 * MIN);
});

t("Search By Callsign wildcards", () => {
  assert.ok(M.matchWild("SWA1??", "SWA123"));
  assert.ok(!M.matchWild("SWA1??", "SWA12"));
  assert.ok(M.matchWild("UAL*", "UAL2"));
  assert.ok(M.matchWild("", "ANY"));
  assert.ok(!M.matchWild("DAL1", "DAL12"));
  const fl = [{ cs: "AAL1192", dep: "KMIA" }, { cs: "AAL11", dep: "KDFW" }, { cs: "DAL5", dep: "KMIA" }];
  assert.deepEqual(M.searchFlights(fl, "AAL*", "").map((f) => f.cs), ["AAL1192", "AAL11"]);
  assert.deepEqual(M.searchFlights(fl, "AAL*", "MIA").map((f) => f.cs), ["AAL1192"]);
  assert.deepEqual(M.searchFlights(fl, "*", "K*").length, 3);
});

t("Flight List fields, multi-level sort with blanks first, calculated columns", () => {
  const eta = M.fieldOf("ETA");
  assert.equal(eta.fmt(rec({ eta: Date.UTC(2026, 11, 19, 7, 27), etaPre: "E" })), "E19/0727");
  assert.equal(M.fieldOf("DCENTR").fmt(rec({ depCenter: "ZZZ" })), "-");
  const rows = [rec({ cs: "B", depCenter: "ZTL", eta: 3 }), rec({ cs: "A", depCenter: "ZZZ", eta: 2 }), rec({ cs: "C", depCenter: "ZTL", eta: 1 })];
  const s = M.multiSort(rows, [{ id: "DCENTR", dir: 1 }, { id: "ETA", dir: 1 }], M.fieldOf);
  assert.deepEqual(s.map((r) => r.cs), ["A", "C", "B"]);
  const d = M.multiSort(rows, [{ id: "ACID", dir: -1 }], M.fieldOf);
  assert.deepEqual(d.map((r) => r.cs), ["C", "B", "A"]);
  const calc = M.fieldOf("calc:ETA-IGTA");
  assert.equal(calc.fmt(rec({ eta: H0 + 17 * MIN, igta: H0 })), "17");
  assert.equal(M.fieldOf("CTD").fmt(rec({ _model: { edct: H0, exempt: false } })), "18/1500");
  assert.deepEqual(M.DEFAULT_COLS, ["ACID", "ETD", "ETA", "DCENTR", "ORIG", "AFIX", "DFIX", "DEST"]);
});

t("CSV export splits prefixed times (Figure 6-33)", () => {
  const cols = ["ACID", "ETD", "ETA", "DEST"].map(M.fieldOf);
  const csv = M.csvFor(cols, [rec({ cs: "DAL444", acid: "DAL444", etd: null, eta: Date.UTC(2026, 11, 19, 20, 19), etaPre: "E", dest: "KATL" })], ["ATL", "12/19/2026", "4:00"]);
  const lines = csv.split("\n");
  assert.equal(lines[0], "ATL,12/19/2026,4:00");
  assert.equal(lines[1], "");
  assert.equal(lines[2], "ACID,ETDprefix,ETD,ETAprefix,ETA,DEST");
  assert.equal(lines[3], "DAL444,,-,E,19/2019,ATL");
});

t("procedures and flags for Flight Detail", () => {
  assert.deepEqual(M.procedures("DOOLY3 DOOLY J91 CAMRN CAMRN4"), { dp: "DOOLY3", dtrsn: "DOOLY", star: "CAMRN4", strsn: "CAMRN" });
  assert.deepEqual(M.procedures("DCT ABC DCT"), { dp: null, dtrsn: null, star: null, strsn: null });
  const f = M.flightFlags(rec({ ctd: H0, ctlType: "GDP", gs: false }));
  assert.equal(f.delay.GDP, true);
  assert.equal(f.delay.GSD, false);
  const c = M.flightFlags(rec({ status: "CNX", cnx: "DV", drop: true }));
  assert.equal(c.cancel.DV, true);
  assert.equal(c.do, true);
});

console.log(`\n${passed} tests passed`);
