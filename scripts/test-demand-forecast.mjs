// Tests for shared/demand-forecast.js.
import assert from "node:assert/strict";
import * as D from "../shared/demand-forecast.js";

const MIN = 60e3, now = Date.UTC(2026, 11, 20, 18, 0);

// Unseen share.
assert.equal(D.unseenShare(-5), 0);
assert.equal(D.unseenShare(0), 0);
assert.equal(D.unseenShare(120), 0.5);
assert.equal(D.unseenShare(400), 0.5);
assert.ok(Math.abs(D.unseenShare(112.5) - 0.43) < 1e-9);

// Connected wheels-up: parked 24 min (or the taxi setting if longer), taxiing 8 min.
assert.equal(D.connectedWheelsUp(0, now), now + 24 * MIN);
assert.equal(D.connectedWheelsUp(0, now, 30), now + 30 * MIN);
assert.equal(D.connectedWheelsUp(4, now, 30), now + 8 * MIN);
assert.equal(D.movingOnGround(60), false);
const sp = D.connectedWheelsUpSpread(0, now);
assert.equal(sp.length, 10);
assert.ok(Math.abs(sp.reduce((s, [, w]) => s + w, 0) - 1) < 1e-9);

// Expected unseen: 10 connected arrivals 105-120 min out (u = 0.43 at 112.5) -> about 7.5 more.
const items = Array.from({ length: 10 }, () => ({ t: now + 110 * MIN, connected: true }));
let e = D.expectedUnseen(items, { now, start: now, binMin: 60, nBins: 3 });
assert.equal(e.expected[0], 0);
assert.ok(Math.abs(e.expected[1] - 7.5) < 0.1);
assert.equal(e.floorFrom, 2);
// Prefiles in the same slice are part of that share: subtracted, never below zero.
e = D.expectedUnseen([...items, ...Array.from({ length: 3 }, () => ({ t: now + 112 * MIN, connected: false }))], { now, start: now, binMin: 60, nBins: 3 });
assert.ok(Math.abs(e.expected[1] - 4.5) < 0.1);
e = D.expectedUnseen(Array.from({ length: 20 }, () => ({ t: now + 112 * MIN, connected: false })), { now, start: now, binMin: 60, nBins: 3 });
assert.equal(e.expected[1], 0);
// Bins in the past get nothing; a slice straddling two bins is split by overlap.
e = D.expectedUnseen([{ t: now + 100 * MIN, connected: true }], { now, start: now - 60 * MIN, binMin: 15, nBins: 20 });
assert.equal(e.expected.slice(0, 4).reduce((a, b) => a + b, 0), 0);
const off = D.expectedUnseen([{ t: now + 100 * MIN, connected: true }], { now, start: now - 7 * MIN, binMin: 15, nBins: 20 });
const tot = off.expected.reduce((a, b) => a + b, 0);
assert.ok(tot > 0.3 && tot < 0.5); // u(97.5) = 0.29 -> 0.41 more
assert.ok(off.expected.filter((x) => x > 0).length === 2);

assert.match(D.expectedTip(3.4, false), /About 3 more/);
assert.match(D.expectedTip(0.4, true), /At least 0.4/);
console.log("demand-forecast tests passed");
