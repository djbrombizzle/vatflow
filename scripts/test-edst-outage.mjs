import assert from "node:assert/strict";
import { createOutages } from "../shared/edst-outage.js";
const o = createOutages();
assert.equal(o.level(), "");
assert.equal(o.report("SIGMETS", false), ""); assert.equal(o.level(), "");                 // one failure isn't an outage
assert.equal(o.report("SIGMETS", true, { now: 5 }), ""); assert.equal(o.report("SIGMETS", false), "");
assert.equal(o.report("SIGMETS", false, { now: 10, why: "x" }), "down"); assert.equal(o.level(), "yellow");
o.report("TRAFFIC", false, { red: true }); assert.equal(o.report("TRAFFIC", false, { red: true, now: 20 }), "down");
assert.equal(o.level(), "red"); assert.deepEqual(o.list().map((s) => s.name), ["TRAFFIC", "SIGMETS"]);
o.ack("TRAFFIC"); o.ack("SIGMETS"); assert.equal(o.level(), "on"); assert.equal(o.list().length, 2);   // DOWN stays
assert.equal(o.report("TRAFFIC", true, { now: 30 }), "up"); assert.equal(o.level(), "yellow");
o.ack("TRAFFIC"); assert.equal(o.list().length, 1); assert.equal(o.lastOk("SIGMETS"), 5);
o.forget("SIGMETS"); assert.equal(o.level(), "");
console.log("edst-outage ok");
