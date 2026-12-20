// Tests for scripts/build-event-ground.mjs and scripts/lib/event-ground-core.mjs.
import assert from "node:assert/strict";
import { parseAirportPage, parsePositions } from "./build-event-ground.mjs";
import { milestones, stateAt, visibility, parkedRemaining, originRates, departsNowError, pct } from "./lib/event-ground-core.mjs";

const MIN = 60e3;

// Airport page: departed and arrived tables.
const page = `<h4>Departed (1)</h4><tbody><tr><td><a href="/flights/detail/11">DAL1</a></td>
  <td>2026-10-09 22:10</td>
  <td><a href="/flights/airport/KATL/custom/x">KATL</a></td>
  <td>A321</td></tr></tbody>
  <h4>Arrived (2)</h4><tbody><tr><td><a href="/flights/detail/12">SWA2</a></td>
  <td>2026-10-09 23:05</td>
  <td><a href="/flights/airport/KBWI/custom/x">KBWI</a></td>
  <td>B737</td></tr><tr><td><a href="/flights/detail/13">N123</a></td>
  <td>2026-10-09 23:40</td>
  <td><a href="/flights/airport/KJAX/custom/x">KJAX</a></td>
  <td>C172</td></tr></tbody>`;
const ap = parseAirportPage(page);
assert.equal(ap.dep.length, 1);
assert.equal(ap.arr.length, 2);
assert.deepEqual(ap.arr[0], { id: 12, cs: "SWA2", t: Date.UTC(2026, 9, 9, 23, 5), apt: "KBWI", ac: "B737" });

// Position log embedded in the flight page.
const pos = parsePositions(`<script>var positions = [{"lat":1,"lng":2,"alt":100,"spd":0,"hdg":0,"time":"2026-10-09T21:00:00.0000000\\u002B00:00"},{"lat":1,"lng":2,"alt":100,"spd":4,"hdg":0,"time":"2026-10-09T21:40:00.0000000+00:00"}];</script>`);
assert.equal(pos.length, 2);
assert.equal(pos[1].spd, 4);
assert.equal(pos[0].t, Date.UTC(2026, 9, 9, 21, 0));

// Milestones: connected at the gate, pushed at +40, airborne at +55.
const t = (m) => Date.UTC(2026, 9, 9, 21, 0) + m * MIN;
const log = [
  { t: t(0), lat: 33.64, lon: -84.43, spd: 0 },
  { t: t(40), lat: 33.64, lon: -84.43, spd: 4 },
  { t: t(50), lat: 33.64, lon: -84.42, spd: 18 },
  { t: t(55), lat: 33.65, lon: -84.40, spd: 150 },
];
const m = milestones(log, t(140), [33.6367, -84.4281]);
assert.deepEqual(m, { conn: t(0), seen: "gnd", move: t(40), off: t(55), land: t(140) });
assert.equal(milestones([{ t: t(0), lat: 30, lon: -80, spd: 400 }], t(60), [33.6, -84.4]).seen, "air");
assert.equal(milestones([{ t: t(0), lat: 30, lon: -80, spd: 0 }], t(60), [33.6, -84.4]).seen, "other");

// States and visibility (minutes from t0).
const F = [
  { conn: -60, seen: "gnd", move: -20, off: -10, land: 60 },
  { conn: 0, seen: "gnd", move: 30, off: 40, land: 70 },
  { conn: 50, seen: "gnd", move: 55, off: 60, land: 80 },
];
assert.equal(stateAt(F[0], -30), "parked");
assert.equal(stateAt(F[0], -15), "taxi");
assert.equal(stateAt(F[0], 0), "air");
assert.equal(stateAt(F[0], 60), "landed");
assert.equal(stateAt(F[2], 40), "none");
assert.deepEqual(visibility(F, 60, 0, 120), { n: 3, none: 1, parked: 1, taxi: 0, air: 1 });

// Parked remaining: at t=0 F[1] has been parked 0 min and leaves in 40.
const pr = parkedRemaining(F, 0, 10, 10, [0, 15]);
assert.equal(pr[0].n, 1);
assert.equal(pr[0].med, 40);

// "Departs in 15": F[1] parked at t=0 and t=10 (off 40): errors 25 and 15.
assert.equal(departsNowError(F, 0, 20).med, 20);

// Origin peak rate in a 30-min window.
const r = originRates({ KATL: { toEvent: 5, deps: [0, 5, 10, 20, 50, 100] } }, 0, 200);
assert.deepEqual(r[0], { o: "KATL", toEvent: 5, deps: 6, peakHr: 8 });

assert.equal(pct([1, 2, 3, 4], 0.5), 2.5);
console.log("event-ground tests passed");

// Replay (scripts/lib/demand-replay.mjs).
const { calibrate, forecast, actual, toHours, unseenAt } = await import("./lib/demand-replay.mjs");
// One airborne flight landing at 20, one parked (conn 0, off 30, land 50) and one not connected yet (lands 55).
const R = [
  { conn: -100, seen: "gnd", move: -80, off: -70, land: 20 },
  { conn: 0, seen: "gnd", move: 25, off: 30, land: 50 },
  { conn: 40, seen: "gnd", move: 45, off: 48, land: 55 },
];
const cal = { parked: [30, 40, 50], taxi: [5], unseen: Object.fromEntries(Array.from({ length: 21 }, (_, i) => [i * 15, i * 15 >= 45 ? 0.5 : 0])) };
// At T=5 (flight time 20): airborne lands at 20 -> bin 1. NOW15: off 20, lands 40 -> bin 2. STATE: median 40, off 45, lands 65 -> bin 4.
const o5 = { nBins: 5 };
assert.deepEqual(forecast(R, 5, "NOW15", cal, o5), [0, 1, 1, 0, 0]);
assert.deepEqual(forecast(R, 5, "STATE", cal, o5), [0, 1, 0, 0, 1]);
const sp = forecast(R, 5, "SPREAD", cal, o5);
assert.equal(Math.round(sp.reduce((a, b) => a + b, 0) * 1e6) / 1e6, 2);
// POPUP scales each bin by 1 / (1 - unseen share at the bin's middle lead).
forecast(R, 5, "POPUP", cal, o5).forEach((x, i) => assert.ok(Math.abs(x - sp[i] / (1 - unseenAt(cal, (i + 0.5) * 15))) < 1e-9));
assert.deepEqual(actual(R, 5, o5), [0, 1, 0, 2, 0]);
assert.deepEqual(toHours([1, 1, 1, 1, 2, 2, 2, 2, 0, 0, 0, 3]), [4, 8, 3]);
assert.equal(unseenAt(cal, 30), 0);
assert.equal(unseenAt(cal, 999), 0.5);
assert.ok(calibrate(F).parked.length > 0);
console.log("demand replay tests passed");
