#!/usr/bin/env node
/**
 * Regression tests for shared/watch-desk.js (VATSMART WATCH DESK tab).
 * Usage: node scripts/test-watch-desk.mjs
 */
import assert from "node:assert/strict";
import {
  normCenter, tierOf, tiersAround, remainingPath, centerSpan, buildWatchDesk, deskMitText, parseGivenMit, checkGivenMit,
} from "../shared/watch-desk.js";
import { rollingGateDemand } from "../shared/mit-monitor.js";
import { fmtZ } from "../shared/vatsmart.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };
const MIN = 60000;

const NEIGHBORS = { ZJX: ["ZDC", "ZHU", "ZMA", "ZTL"], ZTL: ["ZDC", "ZID", "ZJX", "ZME"], ZDC: ["ZJX", "ZNY", "ZTL"], ZMA: ["ZJX"], ZHU: ["ZJX", "ZFW"] };

t("normCenter takes ZTL, KZTL and junk", () => {
  assert.equal(normCenter(" ztl "), "ZTL");
  assert.equal(normCenter("KZTL"), "ZTL");
  assert.equal(normCenter("ZT"), "");
  assert.equal(normCenter("atlanta"), "");
});

t("tiers around the home center", () => {
  assert.equal(tierOf("ZJX", "ZJX", NEIGHBORS), 0);
  assert.equal(tierOf("ZTL", "ZJX", NEIGHBORS), 1);
  assert.equal(tierOf("ZNY", "ZJX", NEIGHBORS), 2);
  assert.equal(tierOf("ZLA", "ZJX", NEIGHBORS), null);
  const { t1, t2 } = tiersAround("ZJX", NEIGHBORS);
  assert.deepEqual(t1, ["ZDC", "ZHU", "ZMA", "ZTL"]);
  assert.ok(t2.includes("ZNY") && t2.includes("ZID") && !t2.includes("ZJX") && !t2.includes("ZTL"));
});

/* a toy map: "ZTL" is everything north of 31N, the field (28.4N) is south of it */
const inZtl = lat => lat > 31;
const artccFor = lat => (lat > 31 ? "ZTL" : "ZJX");
const anchors = (dep, depLL, star) => [
  { name: dep, ll: depLL, kind: "apt" },
  { name: "FIXA", ll: [32.2, -83.6], via: "Q85" },
  { name: "BORDR", ll: [31.05, -82.9], via: "Q85" },
  { name: "LPERD", ll: [30.2, -82.4], via: "Q85" },
  { name: star, ll: [29.3, -81.9], via: star + "1", kind: "star" },
  { name: "KMCO", ll: [28.43, -81.31], kind: "apt" },
];

t("remainingPath cuts the route at the aircraft", () => {
  const a = anchors("KATL", [33.64, -84.43], "GRNCH");
  const full = remainingPath(a);
  assert.equal(full[0].name, "KATL");
  assert.ok(full[full.length - 1].d > 300);
  const cut = remainingPath(a, [31.6, -83.2]);
  assert.equal(cut[0].ai, null);
  assert.equal(cut[1].name, "BORDR");
});

t("centerSpan finds the last exit before the field", () => {
  const path = remainingPath(anchors("KATL", [33.64, -84.43], "GRNCH"));
  const s = centerSpan(path, la => inZtl(la));
  assert.equal(s.startsIn, true);
  assert.ok(s.exit && Math.abs(s.exit.ll[0] - 31) < 0.05, "exit at the 31N line");
  assert.equal(s.entry, null);
  assert.equal(centerSpan(path, () => false), null);
  const home = centerSpan(path, la => la < 31);           // field inside: no exit
  assert.equal(home.exit, null);
  assert.ok(home.entry);
});

function situation(now) {
  /* GRNCH: 12 inbound next hour, 9 of them through ZTL; capacity 16 with OMN taking 8 */
  const live = [], pilots = new Map();
  const add = (cs, dep, depLL, gate, etaMin, opts = {}) => {
    const f = { callsign: cs, dep, gate, eta: now + etaMin * MIN, gateEta: now + (etaMin - 12) * MIN, gateFix: gate, status: opts.status || "GROUND",
      lat: opts.pos ? opts.pos[0] : null, lon: opts.pos ? opts.pos[1] : null, type: "B738", prefiled: false, airborne: opts.status === "AIRBORNE" };
    live.push(f);
    const a = depLL[0] > 31 ? anchors(dep, depLL, gate) : [{ name: dep, ll: depLL, kind: "apt" }, { name: gate, ll: [28.9, -81.6], kind: "star" }, { name: "KMCO", ll: [28.43, -81.31], kind: "apt" }];
    pilots.set(cs, { callsign: cs, dep, arr: "KMCO", route: "x", a });
  };
  for (let i = 0; i < 9; i++) add("ZTL" + i, "KATL", [33.64, -84.43], "GRNCH", 20 + i * 4, i < 4 ? { status: "AIRBORNE", pos: [32.5 + i * 0.1, -83.9] } : {});
  for (let i = 0; i < 3; i++) add("SOU" + i, "KTPA", [27.97, -82.53], "GRNCH", 25 + i * 8);
  for (let i = 0; i < 8; i++) add("OMN" + i, "KMIA", [25.79, -80.29], "OMN", 15 + i * 5);
  add("LATE1", "KATL", [33.64, -84.43], "GRNCH", 300);                                            // leaves ZTL after the 3-hour view
  add("PAST1", "KATL", [33.64, -84.43], "GRNCH", 10, { status: "AIRBORNE", pos: [30.0, -82.3] });  // already over the border
  const roll = rollingGateDemand({ flights: live, now, horizonMin: 180, stepMin: 15, windowMin: 60 });
  const sit = {
    now, live, roll, cap: { capacity: 16 }, gates: [{ name: "GRNCH", peakMit: 35, nowNm: 0 }],
    slots: [{ moves: [{ callsign: "ZTL1", shiftMin: 6 }] }], reroutes: [], closures: [],
    merges: [{ gate: "GRNCH", fix: "LPERD", centers: [{ id: "ZTL", n: 9, mit: 30 }, { id: "ZJX", n: 3, mit: 0 }] }, { gate: "OMN", fix: "X", centers: [{ id: "ZMA", n: 8 }] }],
    restrictions: [{ requesting: "ZJX", providing: "ZTL", restriction: "KMCO 25 MIT" }, { requesting: "ZJX", providing: "ZMA", restriction: "KMCO 15 MIT" }],
  };
  return { sit, pilots };
}

t("desk lists the center's arrivals with the border crossing", () => {
  const now = Date.UTC(2026, 11, 11, 22, 0);
  const { sit, pilots } = situation(now);
  const d = buildWatchDesk({
    sit, center: "ZTL", home: "ZJX", neighbors: NEIGHBORS, now,
    routeOf: cs => pilots.get(cs), anchorsFor: p => p.a, gateIndex: (a, g) => a.findIndex(x => x.name === g),
    inCenter: la => inZtl(la), artccFor: la => artccFor(la),
  });
  assert.equal(d.tier, 1);
  assert.equal(d.flights.length, 9, "the nine ZTL flights, not the south ones or one already across");
  assert.ok(!d.flights.some(f => f.callsign === "PAST1"));
  assert.equal(d.later, 1, "LATE1 is counted, not listed");
  assert.equal(d.counts.in, 4);
  assert.equal(d.counts.dep, 5);
  const f = d.flights.find(x => x.callsign === "ZTL0");
  assert.equal(f.where, "in");
  assert.equal(f.next, "ZJX");
  assert.equal(f.crossFix, "BORDR");
  assert.ok(f.crossT < f.gateEta && f.crossT >= now, "crosses before the gate fix");
  for (let i = 1; i < d.flights.length; i++) assert.ok(d.flights[i].crossT >= d.flights[i - 1].crossT, "sorted by crossing time");
  assert.equal(d.flights.find(x => x.callsign === "ZTL1").slot.shiftMin, 6);
  assert.equal(d.bins.length, 12);
  assert.equal(d.bins.reduce((a, b) => a + b.n, 0), 9);
  assert.equal(d.merges.length, 1);
  assert.equal(d.merges[0].mine.mit, 30);
  assert.equal(d.restrictions.length, 1);

  /* GRNCH is over its share, and ZTL brings most of it */
  const m = d.mits.find(x => x.gate === "GRNCH");
  assert.ok(m, "a GRNCH MIT for ZTL");
  assert.ok(m.slice < m.n, "ZTL's part is less than what it sends");
  assert.equal(m.slice, 5.5, "9 of 13 GRNCH arrivals, room for 8: ZTL keeps 5.5 an hour");
  assert.equal(m.mit, 65);
  assert.equal(m.heavy, true, "65 MIT is past what in-trail can absorb");
  assert.deepEqual(m.fixes, ["BORDR"]);
  assert.equal(m.to, "ZJX");
  assert.ok(!d.mits.some(x => x.gate === "OMN"));
  assert.match(deskMitText(m, "ZTL", fmtZ), /^ZTL to ZJX: \d+ MIT over BORDR for GRNCH, \d{4}z–\d{4}z$/);
});

t("no MIT when the gate has room", () => {
  const now = Date.UTC(2026, 11, 11, 22, 0);
  const { sit, pilots } = situation(now);
  sit.cap.capacity = 60;
  const d = buildWatchDesk({
    sit, center: "ZTL", home: "ZJX", neighbors: NEIGHBORS, now,
    routeOf: cs => pilots.get(cs), anchorsFor: p => p.a, gateIndex: (a, g) => a.findIndex(x => x.name === g),
    inCenter: la => inZtl(la), artccFor: la => artccFor(la),
  });
  assert.equal(d.flights.length, 9);
  assert.equal(d.mits.length, 0);
});

t("parse the MIT a center is giving", () => {
  assert.deepEqual(parseGivenMit("ZJAYX 20MIT"), { fix: "ZJAYX", nm: 20 });
  assert.deepEqual(parseGivenMit("zjayx 20 mit"), { fix: "ZJAYX", nm: 20 });
  assert.deepEqual(parseGivenMit("20 MIT BORDR"), { fix: "BORDR", nm: 20 });
  assert.deepEqual(parseGivenMit("GRNCH/35"), { fix: "GRNCH", nm: 35 });
  assert.equal(parseGivenMit("ZJAYX"), null);
  assert.equal(parseGivenMit("ZJAYX 0"), null);
  assert.equal(parseGivenMit("ZJAYX 20 30"), null);
});

t("a given MIT is checked over its fix against the desk's MIT", () => {
  const now = Date.UTC(2026, 11, 11, 22, 0);
  const { sit, pilots } = situation(now);
  const d = buildWatchDesk({
    sit, center: "ZTL", home: "ZJX", neighbors: NEIGHBORS, now,
    routeOf: cs => pilots.get(cs), anchorsFor: p => p.a, gateIndex: (a, g) => a.findIndex(x => x.name === g),
    inCenter: la => inZtl(la), artccFor: la => artccFor(la),
  });
  const c = checkGivenMit(d, { fix: "BORDR", nm: 20 });
  assert.equal(c.flights.length, 9, "every ZTL flight still has BORDR ahead");
  for (let i = 1; i < c.flights.length; i++) assert.ok(c.flights[i].t >= c.flights[i - 1].t);
  assert.equal(c.flights[0].gap, null);
  assert.equal(c.tight, c.flights.filter((x, i) => x.gap != null && x.gap < 19.5 && x.airborne && c.flights[i - 1].airborne).length);
  const c40 = checkGivenMit(d, { fix: "BORDR", nm: 40 });         // the KATL departures are 28 nm apart
  assert.ok(c40.flights.some((x, i) => i && !x.tight && x.gap < 39.5 && !x.airborne), "ground pairs aren't flagged");
  assert.ok(c40.flights.every((x, i) => !x.tight || (x.airborne && c40.flights[i - 1].airborne)));
  assert.equal(c.rate, 18);
  assert.equal(c.rec.gate, "GRNCH");
  assert.equal(c.enough, false, "20 MIT is less than the 65 the desk wants");
  assert.equal(c.ask, 65);
  assert.equal(checkGivenMit(d, { fix: "BORDR", nm: 70 }).enough, true);
  const none = checkGivenMit(d, { fix: "NOPE", nm: 20 });
  assert.equal(none.flights.length, 0);
  assert.equal(none.rec, null);
  /* a gate name counts the flights on that gate */
  assert.equal(checkGivenMit(d, { fix: "GRNCH", nm: 20 }).flights.length, 9);
});

console.log(`\n${passed} passed`);
