import assert from "node:assert/strict";
import { prefToIssue, programsFrom, edctText } from "../shared/edst-pref.js";
const rows = [["ATL", "ATL PADGT2 SMTTH Q67 HNN SUBWY HTROD2 DTW", "H", "", "", "", "", "", 1],
  ["TPA", "TPA BAYPO2 CAMJO TWINS PONZE BANKR8 DTW", "H", "", "TURBOJETS ONLY", "", "", "", 1]];
const f = { dep: "KATL", arr: "KDTW", type: "B738/L", tas: 450, altitude: "35000" };
assert.equal(prefToIssue({ ...f, route: "PADGT1 SMTTH Q67 HNN SUBWY HTROD1" }, rows), null);             // other version numbers
assert.match(prefToIssue({ ...f, route: "EDDDY3 VXV ROD" }, rows).route, /PADGT2/);
assert.equal(prefToIssue({ ...f, route: "EDDDY147003 SUBWY HTROD2" }, rows), null);                      // amended in flight
assert.equal(prefToIssue({ ...f, route: "KATL EDDDY147003 SUBWY HTROD2" }, rows), null);
assert.equal(prefToIssue({ ...f, dep: "KTPA", type: "C172/G", route: "DIRECT" }, rows), null);           // not eligible
assert.equal(prefToIssue({ ...f, dep: "KBNA", route: "X Y" }, rows), null);                              // no city pair
assert.equal(prefToIssue({ ...f, route: "X" }, []), null);
const t = Date.UTC(2026, 11, 18, 18, 45), st = { edcts: { a: { cs: "DAL1", t }, AAL2: { t: 0 } },
  groundStops: { 1: { airport: "JFK", scope: "ZTL ZJX" }, 2: { airport: "KBOS", scope: "ZNY" }, 3: { airport: "KORD", until: t - 1 }, 4: { airport: "KLGA" } } };
const p = programsFrom(st, "KZTL", t);
assert.equal(edctText("DAL1", "KJFK", p), "1845");
assert.equal(edctText("UAL9", "KJFK", p), "GS");
assert.equal(edctText("UAL9", "KBOS", p), "");        // not our scope
assert.equal(edctText("UAL9", "KORD", p), "");        // over
assert.equal(edctText("UAL9", "KLGA", p), "GS");
assert.equal(edctText("AAL2", "KMIA", p, new Set(["AAL2"])), "CNCL");
assert.equal(edctText("AAL2", "KMIA", p), "");
console.log("edst-pref ok");
