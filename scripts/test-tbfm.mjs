#!/usr/bin/env node
/** VATFLOW TBFM scheduler (shared/tbfm-core.js): node scripts/test-tbfm.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import * as T from "../shared/tbfm-core.js";
import { buildAdaptation, AAR } from "./build-tbfm-adaptations.mjs";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const SEC = 1000, MIN = 60e3;
const at = (hh, mm, ss = 0) => Date.UTC(2026, 11, 20, hh, mm, ss);
const NOW = at(11, 0);
const ATL = JSON.parse(readFileSync(new URL("../data/tbfm/KATL.json", import.meta.url)));
// A bare config: one fix, one runway, nothing limiting unless a test adds it.
const bare = (o = {}) => ({ runwayConfig: "A", runwayConfigs: { A: { name: "A", arrivals: ["26R"], fixRunway: { FIX1: "26R" } } }, mitNm: 0, finalKt: 1e9, maxTraconDelayMin: 2, amdtMin: 1, freeze: { by: "min", min: 0 }, seqFreezeMin: 0, ...o });
const fl = (id, mf, rwy, o = {}) => ({ id, acid: id, mf: "FIX1", eta: { mf, rwy }, wake: "M", ...o });
const by = (r) => Object.fromEntries(r.flights.map((f) => [f.id, f]));

t("delay feedback: the TRACON takes 2 minutes, the rest goes back to the meter fix", () => {
  const f = fl("DAL123", at(12, 0), at(12, 15), { eta: { oma: at(11, 55), mf: at(12, 0), rwy: at(12, 15) } });
  const r = T.schedule([f], bare({ blocked: [{ csp: "26R", from: at(12, 15), to: at(12, 19) }] }), NOW);
  const x = by(r).DAL123;
  assert.equal(x.sta.mf, at(12, 2));
  assert.equal(x.sta.rwy, at(12, 19));
  assert.equal(x.totalDelay, 4 * 60);
  // Outer arc: ETA 11:55, AMDT 1 min -> STA 11:56.
  assert.equal(x.sta.oma, at(11, 56));
});

t("no constraints: every STA equals its ETA", () => {
  const r = T.schedule([fl("A", at(12, 0), at(12, 15)), fl("B", at(12, 0, 30), at(12, 15, 30)), fl("C", at(12, 7), at(12, 22))], bare(), NOW);
  for (const f of r.flights) { assert.equal(f.sta.mf, f.eta.mf); assert.equal(f.sta.rwy, f.eta.rwy); assert.equal(f.delay, 0); }
});

t("rate 60 an hour over 15 minutes: never more than 15 in any 30 consecutive bins", () => {
  const flights = Array.from({ length: 40 }, (_, i) => fl("F" + i, at(12, 0, i * 10), at(12, 15, i * 10)));
  const r = T.schedule(flights, bare({ mfRate: { FIX1: 60 } }), NOW);
  const bins = r.flights.map((f) => Math.floor(f.sta.mf / 30e3));
  const lo = Math.min(...bins), hi = Math.max(...bins);
  for (let w = lo - 30; w <= hi; w++) assert.ok(bins.filter((b) => b >= w && b < w + 30).length <= 15, "window at bin " + w);
  assert.equal(T.rateOk([], 60, at(12, 0)), at(12, 0));
});

t("blocked interval 18:13-18:15: no automatic STA inside it", () => {
  const flights = Array.from({ length: 6 }, (_, i) => fl("B" + i, at(18, 12, i * 20), at(18, 27, i * 20)));
  const r = T.schedule(flights, bare({ blocked: [{ csp: "FIX1", from: at(18, 13), to: at(18, 15) }] }), NOW);
  for (const f of r.flights) assert.ok(!(f.sta.mf >= at(18, 13) && f.sta.mf < at(18, 15)), f.id);
});

t("frozen flight, then its ETA changes: STA unchanged, delay changes", () => {
  const cfg = bare({ freeze: { by: "min", min: 60 } });
  const r1 = T.schedule([fl("A", at(11, 30), at(11, 45))], cfg, NOW);
  assert.equal(by(r1).A.frozen, true);
  const r2 = T.schedule([fl("A", at(11, 32), at(11, 47))], { ...cfg, prev: T.prevOf(r1) }, NOW + MIN);
  assert.equal(by(r2).A.sta.mf, at(11, 30));
  assert.equal(by(r2).A.delay, -120);
});

t("frozen flight, then reschedule all: STA may change", () => {
  const cfg = bare({ freeze: { by: "min", min: 60 } });
  const r1 = T.schedule([fl("A", at(11, 30), at(11, 45))], cfg, NOW);
  const r2 = T.schedule([fl("A", at(11, 32), at(11, 47))], { ...cfg, prev: T.prevOf(r1), rescheduleAll: true }, NOW + MIN);
  assert.equal(by(r2).A.sta.mf, at(11, 32));
  const r3 = T.schedule([fl("A", at(11, 33), at(11, 48))], { ...cfg, prev: T.prevOf(r1), reschedule: ["A"] }, NOW + MIN);
  assert.equal(by(r3).A.sta.mf, at(11, 33)); // reschedule one flight
});

t("pop-up inside the freeze horizon: no frozen STA moves", () => {
  const cfg = bare({ mitNm: 5, mfGs: 300, freeze: { by: "min", min: 60 } }); // 5 nm at 300 kt = 60 s
  const r1 = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("B", at(11, 31), at(11, 46))], cfg, NOW);
  const r2 = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("B", at(11, 31), at(11, 46)), fl("POP", at(11, 30, 20), at(11, 45, 20))], { ...cfg, prev: T.prevOf(r1) }, NOW + MIN);
  const x = by(r2);
  assert.equal(x.A.sta.mf, at(11, 30));
  assert.equal(x.B.sta.mf, at(11, 31));
  assert.equal(x.POP.popup, true);
  assert.equal(x.POP.sta.mf, at(11, 32)); // the next open slot
});

t("first run: flights already inside the freeze horizon are not pop-ups and keep FCFS order", () => {
  const cfg = bare({ mitNm: 5, mfGs: 300, freeze: { by: "min", min: 60 } });
  const r = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("B", at(11, 30, 10), at(11, 45, 10)), fl("C", at(11, 50), at(12, 5))], cfg, NOW);
  const x = by(r);
  assert.ok(!x.A.popup && !x.B.popup && !x.C.popup);
  assert.equal(x.A.sta.mf, at(11, 30));
  assert.equal(x.B.sta.mf, at(11, 31));
  assert.equal(x.C.delay, 0);
});

t("pop-up goes ahead of a later flight that isn't frozen yet", () => {
  const cfg = bare({ mitNm: 5, mfGs: 300, freeze: { by: "min", min: 20 } });
  const r1 = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("LATE", at(11, 33), at(11, 48))], cfg, NOW + 12 * MIN);
  const r2 = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("LATE", at(11, 33), at(11, 48)), fl("POP", at(11, 32, 30), at(11, 47, 30))], { ...cfg, prev: T.prevOf(r1) }, NOW + 13 * MIN);
  const x = by(r2);
  assert.equal(x.POP.popup, true);
  assert.equal(x.POP.sta.mf, at(11, 32, 30)); // next open slot: its ETA, no frozen flight in the way
  assert.equal(x.A.sta.mf, at(11, 30));
  assert.ok(x.LATE.sta.mf >= x.POP.sta.mf + MIN); // the unfrozen flight is spaced behind it
});

t("same inputs run twice: same output", () => {
  const flights = Array.from({ length: 25 }, (_, i) => fl("S" + i, at(12, 0, i * 17), at(12, 14, i * 23)));
  const cfg = bare({ mitNm: 6, mfGs: 320, finalKt: 140 });
  assert.deepEqual(T.schedule(flights, cfg, NOW), T.schedule([...flights].reverse(), cfg, NOW));
});

t("miles in trail and wake spacing", () => {
  assert.equal(T.sepSeconds(5, 300), 60);
  const r = T.schedule([fl("A", at(12, 0), at(12, 15)), fl("B", at(12, 0, 10), at(12, 15, 10))], bare({ mitNm: 5, mfGs: 300 }), NOW);
  assert.equal(by(r).B.sta.mf, at(12, 1));
  // Heavy then light on final: 6 nm at 140 kt.
  const w = T.schedule([fl("H", at(12, 0), at(12, 15), { wake: "H" }), fl("L", at(12, 3), at(12, 15, 30), { wake: "L" })], bare({ finalKt: 140, maxTraconDelayMin: 10 }), NOW);
  assert.equal(by(w).L.sta.rwy - by(w).H.sta.rwy, Math.ceil(T.sepSeconds(6, 140)) * SEC);
});

t("manual STA is frozen; a conflict it makes is reported, not fixed", () => {
  const cfg = bare({ mitNm: 5, mfGs: 300, freeze: { by: "min", min: 60 } });
  const r1 = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("B", at(11, 35), at(11, 50))], cfg, NOW);
  const r2 = T.schedule([fl("A", at(11, 30), at(11, 45)), fl("B", at(11, 35), at(11, 50))], { ...cfg, prev: T.prevOf(r1), manual: { B: at(11, 30, 20) } }, NOW);
  assert.equal(by(r2).B.manual, true);
  assert.equal(by(r2).B.sta.mf, at(11, 30, 20));
  assert.ok(by(r2).B.conflicts.length && r2.conflicts.length);
});

t("sequence constraint, blocked slot, find slot, inactive runway, ETA jump", () => {
  const cfg = bare({ mitNm: 5, mfGs: 300, seqConstraints: [{ csp: "FIX1", lead: "B", follow: "A" }] });
  const r = T.schedule([fl("A", at(12, 0), at(12, 15)), fl("B", at(12, 0, 30), at(12, 15, 30))], cfg, NOW);
  assert.ok(by(r).A.sta.mf >= by(r).B.sta.mf + 60e3);
  const s = T.schedule([fl("A", at(12, 0), at(12, 15))], bare({ mitNm: 5, mfGs: 300, blockedSlots: [{ id: "BLK1", csp: "FIX1", t: at(12, 0) }] }), NOW);
  assert.equal(by(s).A.sta.mf, at(12, 1));
  assert.equal(T.findSlot(s, bare({ mitNm: 5, mfGs: 300, blockedSlots: [{ id: "BLK1", csp: "FIX1", t: at(12, 0) }] }), "A", at(12, 0)), at(12, 1));
  const ir = T.schedule([fl("A", at(12, 0), at(12, 15), { rwy: "9R" })], bare(), NOW);
  assert.ok(by(ir).A.warnings.includes("RUNWAY 9R NOT ACTIVE"));
  const j1 = T.schedule([fl("A", at(12, 0), at(12, 15))], bare(), NOW);
  const j2 = T.schedule([fl("A", at(12, 4), at(12, 19))], bare({ prev: T.prevOf(j1) }), NOW);
  assert.ok(by(j2).A.warnings.includes("ETA JUMP"));
});

t("metering off for a fix: STA = ETA; distance freeze horizon and sequence freeze", () => {
  const r = T.schedule([fl("A", at(12, 0), at(12, 15)), fl("B", at(12, 0), at(12, 15))], bare({ mitNm: 5, meteringOff: ["FIX1"] }), NOW);
  assert.ok(r.flights.every((f) => f.delay === 0 && f.unmetered));
  const cfg = { freeze: { by: "nm", nm: 220 }, seqFreezeMin: 5 };
  assert.deepEqual(T.freezeState({ distApt: 200, gs: 450, eta: { mf: 0 } }, cfg, 0), { frozen: true, seqFrozen: true });
  assert.deepEqual(T.freezeState({ distApt: 250, gs: 450, eta: { mf: 0 } }, cfg, 0), { frozen: false, seqFrozen: true }); // 4 min out
  assert.deepEqual(T.freezeState({ distApt: 300, gs: 450, eta: { mf: 0 } }, cfg, 0), { frozen: false, seqFrozen: false });
});

t("ATL adaptation: six meter fixes, both runway configurations, rates add up", () => {
  assert.equal(Object.keys(ATL.meterFixes).length, 6);
  for (const c of Object.values(ATL.runwayConfigs)) {
    for (const fix of Object.keys(ATL.meterFixes)) assert.ok(c.arrivals.includes(c.fixRunway[fix]), c.name + " " + fix);
    assert.equal(c.arrivals.reduce((s, r) => s + ATL.rwyRate[r], 0), ATL.aar);
  }
  const flights = [["A", "CHPPR"], ["B", "OZZZI"], ["C", "HOBTT"]].map(([id, mf], i) => ({ id, mf, eta: { mf: at(12, i), rwy: at(12, 15 + i) }, wake: "M" }));
  const r = T.schedule(flights, ATL, NOW);
  assert.deepEqual(r.flights.map((f) => f.rwy), ["26R", "27L", "28"]);
  assert.equal(T.activeConfig({ ...ATL, runwayConfig: "EAST" }).fixRunway.HOBTT, "10");
});

t("load bins and delay text", () => {
  const r = T.schedule([fl("A", at(12, 0), at(12, 15)), fl("B", at(12, 0), at(12, 15))], bare({ mitNm: 5, mfGs: 300 }), NOW);
  const b = T.loadBins(r, at(12, 0), { binMin: 5, hours: 1 });
  assert.equal(b[3].eta, 2);
  assert.equal(b[3].sta, 2);
  assert.deepEqual(T.fmtDelay(-75), { min: -1, mmss: "-1:15" });
  assert.deepEqual(T.fmtDelay(150), { min: 3, mmss: "2:30" });
});

t("VATSIM flights: meter fix from the filed STAR, nearest flow when there is none, wake, ETAs", () => {
  assert.equal(T.routeStar("DCT LEMKE CHPPR1", "KATL"), "CHPPR");
  assert.equal(T.meterFixFor("HOTHH SITTH3", ATL).mf, "JJEDI"); // SITTH shares the JJEDI meter point
  const nw = T.meterFixFor("DCT KATL", ATL, [35.5, -86.5]);
  assert.equal(nw.lowConf, true);
  assert.ok(["CHPPR", "GLAVN"].includes(nw.mf));
  assert.equal(T.wakeOf("B77W"), "H");
  assert.equal(T.wakeOf("A388"), "J");
  assert.equal(T.wakeOf("C172", "", "P"), "L");
  assert.equal(T.wakeOf("B738"), "M");
  const p = { callsign: "DAL1", arr: "KATL", dep: "KORD", route: "DCT MTHEW CHPPR1", type: "B739", lat: 36.5, lon: -86.9, gs: 450, phase: "air", alt: 35000 };
  const f = T.toFlight(p, ATL, NOW, { gateEta: at(11, 30), eta: at(11, 45) });
  assert.equal(f.mf, "CHPPR");
  assert.equal(f.eta.mf, at(11, 30));
  assert.ok(f.distApt > 150 && f.eta.oma < f.eta.mf, "outer arc ETA before the meter fix");
  // No route expansion: straight line to the meter fix, low confidence.
  const g = T.toFlight(p, ATL, NOW, null);
  assert.ok(g.lowConf && g.eta.mf > NOW && g.eta.rwy > g.eta.mf);
  assert.equal(T.toFlight({ ...p, arr: "KCLT" }, ATL, NOW, null), null);
  assert.equal(T.toFlight(p, ATL, NOW, { gateEta: null, eta: at(11, 10) }).passed, true);
});

t("shared state: frozen STAs adopted, rates from a time, reschedule requests applied once, practice ops", () => {
  let S = T.emptyShared("KATL");
  S = T.applyLocal(S, { apt: "KATL", op: "rate", csp: "26R", kind: "rwy", rate: 30, from: at(12, 30) }, NOW);
  S = T.applyLocal(S, { apt: "KATL", op: "freeze", sta: { DAL1: { mf: at(11, 40), rwy: at(11, 55) } } }, NOW);
  S = T.applyLocal(S, { apt: "KATL", op: "metering", fix: "GLAVN", on: false }, NOW);
  let { config, seen } = T.configFrom(ATL, S, {});
  assert.equal(T.rateAt(config.rwyRate["26R"], at(12, 0)), 42);
  assert.equal(T.rateAt(config.rwyRate["26R"], at(12, 45)), 30);
  assert.equal(config.prev.DAL1.sta.mf, at(11, 40));
  assert.deepEqual(config.meteringOff, ["GLAVN"]);
  // Another client's frozen STA is adopted even though this one computed something else.
  const flights = [{ id: "DAL1", mf: "CHPPR", eta: { mf: at(11, 35), rwy: at(11, 50) }, distApt: 100, gs: 400 }];
  const r = T.schedule(flights, config, NOW);
  assert.equal(r.flights[0].sta.mf, at(11, 40));
  assert.deepEqual(T.newlyFrozen(r, S), {});
  S = T.applyLocal(S, { apt: "KATL", op: "resched", cs: "DAL1" }, NOW + 1000);
  ({ config, seen } = T.configFrom(ATL, S, T.prevOf(r), seen));
  assert.deepEqual(config.reschedule, ["DAL1"]);
  assert.equal(config.prev.DAL1, undefined);
  const r2 = T.schedule(flights, config, NOW + 1000);
  assert.equal(r2.flights[0].sta.mf, at(11, 35));
  assert.deepEqual(Object.keys(T.newlyFrozen(r2, S)), ["DAL1"]); // inside 220 nm: frozen again, to publish
  assert.deepEqual(T.configFrom(ATL, S, T.prevOf(r2), seen).config.reschedule, []); // applied once
  S = T.applyLocal(S, { apt: "KATL", op: "resched-all" }, NOW + 2000);
  assert.equal(T.configFrom(ATL, S, T.prevOf(r2), seen).config.rescheduleAll, true);
  assert.equal(T.applyLocal(S, { op: "nope" }, NOW), S);
  assert.equal(S.log[0].op, "resched-all");
});

t("every adapted airport: meter fixes, runway configurations and rates that the scheduler can use", () => {
  const list = JSON.parse(readFileSync(new URL("../data/tbfm/index.json", import.meta.url)));
  for (const a of Object.keys(AAR)) assert.ok(list.includes(a), `${a} (Airport Status) has a TBFM adaptation`);
  for (const a of list) {
    const A = JSON.parse(readFileSync(new URL(`../data/tbfm/${a}.json`, import.meta.url)));
    assert.equal(A.apt, a);
    const fixes = Object.keys(A.meterFixes);
    assert.ok(fixes.length >= 2, `${a}: meter fixes`);
    for (const [k, v] of Object.entries(A.meterFixes)) {
      const d = T.distNm(v.ll, A.ll);
      assert.ok(d >= 10 && d <= 120, `${a} ${k}: ${d.toFixed(0)} nm out`);
      assert.ok(A.mfRate[k] > 0, `${a} ${k}: rate`);
    }
    assert.ok(A.runwayConfigs[A.runwayConfig], `${a}: default configuration`);
    for (const c of Object.values(A.runwayConfigs)) {
      assert.ok(c.arrivals.length >= 1, `${a} ${c.name}: arrival runways`);
      for (const k of fixes) assert.ok(c.arrivals.includes(c.fixRunway[k]), `${a} ${c.name}: ${k} goes to an active runway`);
      for (const r of c.arrivals) assert.ok(A.rwyRate[r] > 0, `${a} ${r}: runway rate`);
    }
    // A STAR named in two meter fixes would be metered twice.
    const stars = fixes.flatMap((k) => A.meterFixes[k].stars);
    assert.equal(new Set(stars).size, stars.length, `${a}: each STAR in one meter fix`);
    if (A.generated) assert.deepEqual(A, buildAdaptation(a), `${a}: up to date with scripts/build-tbfm-adaptations.mjs`);
    // A flight filed on each STAR gets its meter fix; with no STAR, the nearest flow at low confidence.
    for (const k of fixes) for (const s of A.meterFixes[k].stars) assert.equal(T.meterFixFor(`XXX ${s}1`, A).mf, k, `${a} ${s}1 -> ${k}`);
    // A whole bank schedules on every configuration without conflicts or inactive-runway warnings.
    for (const cfgName of Object.keys(A.runwayConfigs)) {
      const flights = fixes.flatMap((k, i) => [0, 1, 2].map((j) => ({ id: `${k}${j}`, mf: k, eta: { mf: at(12, i, j * 40), rwy: at(12, 15 + i, j * 40) }, wake: "M" })));
      const r = T.schedule(flights, { ...A, runwayConfig: cfgName }, NOW);
      assert.equal(r.conflicts.length, 0, `${a} ${cfgName}: conflicts`);
      assert.ok(!r.warnings.some((w) => /NOT ACTIVE/.test(w)), `${a} ${cfgName}: inactive runway`);
      assert.ok(r.flights.every((f) => f.sta && f.delay >= 0), `${a} ${cfgName}: every flight has an STA`);
    }
  }
});

console.log(`\n${passed} passed`);
