#!/usr/bin/env node
/**
 * Regression tests for shared/finals-monitor.js (VATSMART FINALS tab).
 * Usage: node scripts/test-finals-monitor.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { finalsLayout, classifyFinals, trueCourse, busiestFlow, relToFinal, wakeOf, pushFinalsHistory } from "../shared/finals-monitor.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

const ENDS = JSON.parse(fs.readFileSync(new URL("../data/nav/runways.json", import.meta.url))).KMCO;
const MCO = [28.4294, -81.3089];
/* a point d nm out on the final of runway end e, c nm right of the inbound course */
const onFinal = (id, d, c = 0) => {
  const e = ENDS.find(x => x[0] === id), h = trueCourse(e, ENDS) * Math.PI / 180;
  const dx = -Math.sin(h) * d + Math.cos(h) * c, dy = -Math.cos(h) * d - Math.sin(h) * c;
  return [e[1] + dy / 60, e[2] + dx / 60 / Math.cos(e[1] * Math.PI / 180)];
};
const ac = (cs, ll, o = {}) => ({ callsign: cs, type: o.type || "B738", lat: ll[0], lon: ll[1], alt: o.alt ?? 3000, gs: o.gs ?? 160, hdg: o.hdg ?? 0, status: o.status || "AIRBORNE" });

t("KMCO north flow splits into G (west) and M (east)", () => {
  const lay = finalsLayout(ENDS, ["36L", "36R", "35L", "35R"], null, "KMCO");
  assert.equal(lay.sectors.length, 2);
  const g = lay.sectors.find(s => s.side === "W"), m = lay.sectors.find(s => s.side === "E");
  assert.deepEqual(g.rwys.sort(), ["36L", "36R"]);
  assert.deepEqual(m.rwys.sort(), ["35L", "35R"]);
  assert.equal(g.name, "G (west)");
  assert.equal(m.name, "M (east)");
  const south = finalsLayout(ENDS, ["17L", "17R", "18L", "18R"], null, "KMCO");
  assert.deepEqual(south.sectors.find(s => s.side === "W").rwys.sort(), ["18L", "18R"]);
  const other = finalsLayout(ENDS, ["36L", "35R"], null, "KXYZ");
  assert.deepEqual(other.sectors.map(s => s.name).sort(), ["East final", "West final"]);
  assert.equal(other.finals.length, 4, "the ATIS runways pick the flow; every end landing it is laid out");
  assert.deepEqual(other.finals.filter(f => f.inUse).map(f => f.id).sort(), ["35R", "36L"]);
});

t("finals run along the real runway course, not the rounded heading", () => {
  const c = id => trueCourse(ENDS.find(e => e[0] === id), ENDS);
  for (const id of ["35R", "35L", "36R", "36L"]) assert.ok(Math.abs(c(id) - 359.4) < 0.3, id + " " + c(id));
  assert.ok(Math.abs(c("35R") - c("36L")) < 0.2, "parallel runways stay parallel");
  assert.ok(Math.abs(c("17L") - 179.4) < 0.3);
  assert.equal(trueCourse(["09", 28.4, -81.3, 90], [["09", 28.4, -81.3, 90]]), 90, "no far end: the listed heading");
});

t("relToFinal: out on the approach side is positive", () => {
  const lay = finalsLayout(ENDS, ["36R"], null, "KMCO");
  const r = relToFinal(lay.finals.find(f => f.id === "36R"), ...onFinal("36R", 8, 0.5));
  assert.ok(Math.abs(r.along - 8) < 0.05 && Math.abs(r.cross - 0.5) < 0.05);
});

t("aircraft on final, joining and feeding", () => {
  const lay = finalsLayout(ENDS, ["36L", "36R", "35L", "35R"], null, "KMCO");
  const flights = [
    ac("ON1", onFinal("36R", 4)), ac("ON2", onFinal("36R", 7.5)), ac("ON3", onFinal("36R", 9.5), { gs: 200 }),
    ac("HVY", onFinal("35L", 6), { type: "B77W" }), ac("BHD", onFinal("35L", 9)),
    ac("BASE", onFinal("36L", 12, -4), { hdg: 90, alt: 4000 }),                 // base leg toward the west final
    ac("DNW", onFinal("35R", 6, 4), { hdg: 180, alt: 4000 }),                  // downwind, flying away: feeding
    ac("HIGH", onFinal("36R", 10), { alt: 11000 }),                             // over the final at FL110: not on it
    ac("FAR", [29.0, -81.3], { hdg: 180, alt: 11000 }),
    ac("GND", onFinal("36R", 1), { status: "GROUND" }),
  ];
  const c = classifyFinals(lay, flights, MCO);
  const f36r = c.finals.find(f => f.id === "36R"), f35l = c.finals.find(f => f.id === "35L");
  assert.deepEqual(f36r.on.map(a => a.callsign), ["ON1", "ON2", "ON3"]);
  assert.ok(!c.finals.some(f => f.on.some(a => a.callsign === "HIGH")));
  assert.equal(c.finals.find(f => f.id === "36L").joining.map(a => a.callsign)[0], "BASE");
  assert.ok(c.feeding.some(a => a.callsign === "DNW"), "downwind is feeding");
  assert.ok(c.feeding.some(a => a.callsign === "FAR" && a.sector));
  assert.ok(!c.feeding.some(a => a.callsign === "GND"));
  /* spacing: only under 2.5 nm in trail is highlighted, whatever the wake */
  assert.equal(f36r.on[1].tight, false);                           // 3.5 nm behind ON1
  assert.equal(f36r.on[2].tight, true);                            // 2 nm behind ON2
  assert.equal(f35l.on[1].tight, false, "3 nm behind a B77W is not highlighted");
  /* sectors */
  const g = c.sectors.find(s => s.side === "W"), m = c.sectors.find(s => s.side === "E");
  assert.equal(g.on, 3); assert.equal(g.joining, 1);
  assert.equal(g.load, 1, "the load is the aircraft not yet on final");
  assert.equal(g.level, "ok", "three established on final is no load");
  assert.equal(m.on, 2); assert.equal(m.level, "ok");
  assert.equal(g.tight, 1); assert.equal(m.tight, 0);
});

t("close parallels take the nearer centerline", () => {
  const lay = finalsLayout(ENDS, ["36L", "36R"], null, "KMCO");
  const c = classifyFinals(lay, [ac("A", onFinal("36L", 6, -0.1)), ac("B", onFinal("36R", 6, 0.1))], MCO);
  assert.deepEqual(c.finals.find(f => f.id === "36L").on.map(a => a.callsign), ["A"]);
  assert.deepEqual(c.finals.find(f => f.id === "36R").on.map(a => a.callsign), ["B"]);
});

t("the load turns busy and saturated with aircraft joining", () => {
  const lay = finalsLayout(ENDS, ["36L", "36R", "35L", "35R"], null, "KMCO");
  const base = n => Array.from({ length: n }, (_, i) => ac("J" + i, onFinal("36L", 8 + i * 2, -3 - (i % 2)), { hdg: 90, alt: 4000 }));
  const lvl = n => classifyFinals(lay, base(n), MCO).sectors.find(s => s.side === "W");
  assert.equal(lvl(2).level, "ok"); assert.equal(lvl(3).level, "busy"); assert.equal(lvl(5).level, "sat");
  assert.equal(lvl(5).load, 5);
});

t("busiest flow picks the direction aircraft are lined up on", () => {
  const south = [ac("S1", onFinal("17L", 6), { hdg: 180 }), ac("S2", onFinal("18R", 8), { hdg: 180 })];
  assert.ok(Math.abs(busiestFlow(ENDS, south, MCO) - 180) <= 1);
  const north = [ac("N1", onFinal("36R", 6))];
  assert.ok(busiestFlow(ENDS, north, MCO) >= 359 || busiestFlow(ENDS, north, MCO) <= 1);
});

t("wake classes and history", () => {
  assert.equal(wakeOf("A388"), "J"); assert.equal(wakeOf("B77W"), "H"); assert.equal(wakeOf("A20N"), "M");
  const h = [];
  pushFinalsHistory(h, [{ key: "W36", load: 2 }], 0);
  pushFinalsHistory(h, [{ key: "W36", load: 3 }], 5000);
  pushFinalsHistory(h, [{ key: "W36", load: 4 }], 20000);
  assert.equal(h.length, 2); assert.equal(h[0].by.W36, 3);
  pushFinalsHistory(h, [{ key: "W36", load: 1 }], 61 * 60000 + 30000);
  assert.equal(h.length, 1);
});

console.log(`\n${passed} passed`);
