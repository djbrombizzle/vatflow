#!/usr/bin/env node
// TFM reroutes matched with flights (shared/edst-tfm.js).
import { rerouteAdvisory } from "../shared/command-center.js";
import { rerouteRows, rerouteFor, rerouteRunning } from "../shared/edst-tfm.js";
let failed = 0;
const assert = (c, m) => { if (c) console.log("ok:", m); else { failed++; console.error("FAIL:", m); } };
const now = Date.UTC(2026, 11, 19, 18);
const text = rerouteAdvisory({ num: 12, now, name: "FLORIDA TO NE", area: "ZJX", action: "RQD", facilities: ["ZJX"], start: now, end: now + 4 * 3600e3, routes: [
  { origin: "KMCO KTPA", dest: "KBOS", route: "BUGGZ >DUNKN Q75 TEUFL< KJAYY ROBUC3" },
  { origin: "ZMA", filters: "-MIA", dest: "ZNY", route: "SAVMA: AZEZU Q110 KPASA ILUBE" },
] });
const rows = rerouteRows(text);
assert(rows.length === 2 && rows[0].orig.join() === "KMCO,KTPA" && rows[0].route === "BUGGZ DUNKN Q75 TEUFL KJAYY ROBUC3" && rows[0].segment === "DUNKN Q75 TEUFL", "table of the advisory: " + JSON.stringify(rows[0]));
assert(rows[1].not.join() === "MIA" && rows[1].route === "AZEZU Q110 KPASA ILUBE", "exclusion, and the CDR code is left out");
const adv = [{ id: "a", num: 12, kind: "reroute", name: "FLORIDA TO NE", at: now - 1e6, until: now + 4 * 3600e3, text }];
const ctr = (x) => ({ KFLL: "ZMA", KMIA: "ZMA", KJFK: "ZNY" })[x] || "";
let r = rerouteFor({ dep: "KMCO", arr: "KBOS", base: "KMCO JEEMY3 JEEMY Q97 SAWED KBOS" }, adv, ctr, now);
assert(r && r.route === "KMCO BUGGZ DUNKN Q75 TEUFL KJAYY ROBUC3 KBOS" && r.segment === "DUNKN.Q75.TEUFL", "departure: " + JSON.stringify(r));
assert(rerouteFor({ dep: "KFLL", arr: "KJFK", base: "KFLL ZFP KJFK" }, adv, ctr, now), "centers match their airports");
assert(!rerouteFor({ dep: "KMIA", arr: "KJFK", base: "KMIA ZFP KJFK" }, adv, ctr, now), "excluded airport");
assert(!rerouteFor({ dep: "KMCO", arr: "KBOS", base: "KMCO JAX1 BUGGZ DUNKN Q75 TEUFL KJAYY ROBUC3 KBOS" }, adv, ctr, now), "already on the route");
r = rerouteFor({ dep: "KMCO", arr: "KBOS", airborne: true, base: "OMN DUNKN J174 ORF KBOS" }, adv, ctr, now);
assert(r && r.route === "OMN DUNKN Q75 TEUFL KJAYY ROBUC3 KBOS", "airborne: joins at the fix ahead: " + (r && r.route));
assert(!rerouteFor({ dep: "KMCO", arr: "KBOS", airborne: true, base: "ORF KBOS" }, adv, ctr, now), "airborne past it: none");
assert(!rerouteRunning({ ...adv[0], ended: 1 }, now) && !rerouteRunning({ ...adv[0], until: now - 1 }, now), "ended and expired advisories");
assert(!rerouteRows("nothing here").length, "text without a table");
if (failed) { console.error(failed + " failed"); process.exit(1); }
