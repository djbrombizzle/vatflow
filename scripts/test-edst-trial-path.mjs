#!/usr/bin/env node
// Trial / amended route -> fixes for the conflict probe (shared/edst-trial-path.js), with the real navigation data.
import { readFileSync } from "node:fs";
import { bindAirports, seedNavData } from "../shared/route-engine.js";
import { getAirport, hasAirport, seedAirports } from "../shared/fca-metering.js";
import { trialPath, unknownElements } from "../shared/edst-trial-path.js";
import { probeConflicts } from "../shared/edst-conflict-probe.js";

let failed = 0;
const assert = (c, m) => { if (c) console.log("ok:", m); else { failed++; console.error("FAIL:", m); } };
const read = (n) => JSON.parse(readFileSync(new URL(`../data/nav/${n}.json`, import.meta.url)));
seedNavData({ meta: read("meta"), fixes: read("fixes"), navaids: read("navaids"), airways: read("airways"), procedures: read("procedures"), preferred: read("preferred") });
bindAirports(getAirport, hasAirport);
seedAirports({ KATL: [33.6367, -84.4281], KIAD: [38.9445, -77.4558], KBNA: [36.1245, -86.6782], KCLT: [35.214, -80.9431] });
const names = (r) => r.fixes.map((f) => f.name);

const ac = { cs: "T1", lat: 34.92, lon: -82.71, hdg: 41, alt: 350, gs: 450, dep: "KATL", arr: "KIAD",
  routeFixes: [{ name: "SOT", lat: 35.8, lon: -81.0 }, { name: "KIAD", lat: 38.9445, lon: -77.4558 }] };

let r = trialPath(ac, "VXV KIAD", { direct: true });
assert(names(r).join() === "VXV,KIAD" && !r.missing.length, "direct to a fix that isn't on the filed route: " + names(r));
assert(r.fixes.every((f) => Number.isFinite(f.lat) && Number.isFinite(f.lon)), "fixes have coordinates");
r = trialPath(ac, "KATL VXV J46 BNA KBNA");
assert(r.fixes.length > 2 && names(r).includes("BNA") && r.fixes.at(-1).lat === 36.1245, "airway and new destination: " + names(r));
r = trialPath(ac, "VXV..ZZQQZ..KIAD", { direct: true });
assert(r.missing.join() === "ZZQQZ" && names(r).join() === "VXV,KIAD", "unknown fix is reported, not silently dropped");
r = trialPath(ac, "KATL KIAD");
assert(names(r).join() === "KIAD", "direct to the destination isn't replaced by a preferred route: " + names(r));

assert(unknownElements("KATL", "KIAD", "VXV ZZQQZ J46 BNA").join() === "ZZQQZ", "unknown element of a filed route ([XXX])");
assert(!unknownElements("KATL", "KIAD", "VXV J46 BNA DCT SOT").length && !unknownElements("KATL", "EGLL", "VXV ZZQQZ").length, "known route: none; overseas: not checked");

// The point of it: traffic on the new route is found, and traffic only on the old route isn't.
const path = trialPath(ac, "VXV KIAD", { direct: true });
const vxv = path.fixes[0];
const on = { cs: "ONNEW", lat: vxv.lat, lon: vxv.lon, hdg: 120, alt: 350, gs: 450, routeFixes: [{ name: "X", lat: ac.lat, lon: ac.lon }] };
const trial = { ...ac, routeFixes: path.fixes, routeFromHere: true };
assert(probeConflicts([trial, on], {}).get("T1").r === 1, "conflict on the new route is found");
assert(probeConflicts([ac, on], {}).get("T1").r === 0, "(the filed route has none, so probing it would have missed it)");

console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
