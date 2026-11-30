#!/usr/bin/env node
// Tests for shared/prd-check.js (Preferred Route Checker). Run: node scripts/test-prd-check.mjs
import { routeTokens, compareRoute, checkFlight, filedAltHundreds, procBase, checkTime } from "../shared/prd-check.js";

let failed = 0;
function eq(got, want, msg) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failed++; console.error("FAIL:", msg, "\n  got ", JSON.stringify(got), "\n  want", JSON.stringify(want)); }
  else console.log("ok:", msg);
}

eq(procBase("OZZZI2"), "OZZZI#", "STAR version dropped");
eq(procBase("J48"), "J48", "airway kept");
eq(procBase("Q448"), "Q448", "Q route kept");
eq(procBase("FLASK"), "FLASK", "fix kept");
eq(filedAltHundreds("35000"), 350, "feet");
eq(filedAltHundreds("FL350"), 350, "FL");
eq(filedAltHundreds("8000"), 80, "low");
eq(routeTokens("KBWI/33L DCT TERPZ8 FLASK/N0450F350 OZZZI3 KATL", "KBWI", "KATL"), ["TERPZ#", "FLASK", "OZZZI#"], "filed tokens cleaned");
eq(routeTokens("KBWI..TERPZ8.FLASK.OZZZI2.KATL", "KBWI", "KATL"), ["TERPZ#", "FLASK", "OZZZI#"], "ERAM dots");
eq(routeTokens("BWI TERPZ8 FLASK OZZZI2 ATL", "BWI", "ATL"), ["TERPZ#", "FLASK", "OZZZI#"], "PRD tokens");

const P = ["TERPZ#", "FLASK", "OZZZI#"];
eq(compareRoute(["TERPZ#", "FLASK", "OZZZI#"], P).level, "match", "same route");
eq(compareRoute(["TERPZ#", "FLASK", "MOL", "OZZZI#"], P).level, "close", "preferred plus an extra fix");
eq(compareRoute(["TERPZ#", "FLASK", "MOL", "OZZZI#"], P).filedOff, [2], "extra fix reported");
eq(compareRoute(["MOL", "J48", "BURGG", "OZZZI#"], P).level, "mismatch", "different route");
eq(compareRoute(["CHO#", "MOL", "FLASK", "OZZZI#"], ["MOL", "FLASK", "OZZZI#"]).level, "match", "SID allowed when the preferred route has none");
eq(compareRoute(["MOL", "FLASK", "OZZZI#"], ["MOL", "FLASK"]).level, "match", "STAR allowed when the preferred route has none");
eq(compareRoute([], P).level, "mismatch", "no route filed");

const rows = [
  ["BWI", "BWI TERPZ8 FLASK OZZZI2 ATL", "H", "", "", "", "", "", 2],
  ["BWI", "BWI LOW ROUTE ATL", "L", "", "", "", "", "", 1],
  ["DCA", "DCA JCOBY4 FLASK OZZZI2 ATL", "H", "", "", "", "", "", 1],
  ["CLE", "CLE CAVVS6 APE HLRRY ONDRE1 ATL", "H", "", "JETS ONLY: RNAV 1 - DME/DME/IRU OR GPS", "", "", "", 1],
];
const f = { dep: "KBWI", arr: "KATL", type: "B738/L", altitude: "35000", route: "TERPZ8 FLASK OZZZI3" };
eq(checkFlight(f, rows).status, "ok", "filed the preferred route");
eq(checkFlight({ ...f, route: "PALEO J48 MOL BURGG OZZZI3" }).status, "none", "no rows: no flag");
eq(checkFlight({ ...f, route: "PALEO J48 MOL BURGG OZZZI3" }, rows).status, "flag", "off the preferred route");
eq(checkFlight({ ...f, route: "TERPZ8 FLASK OZZZI3" }, rows).best.route, "BWI TERPZ8 FLASK OZZZI2 ATL", "best = the high route");
eq(checkFlight({ ...f, dep: "KIAD" }, rows).status, "none", "no route from this airport");
eq(checkFlight({ ...f, dep: "KCLE", type: "C172/A", altitude: "8000", route: "DCT" }, rows).status, "na", "only a jet RNAV route: not applicable, no flag");
eq(checkFlight({ ...f, dep: "KCLE", route: "CAVVS6 APE HLRRY ONDRE1" }, rows).status, "ok", "CLE jet route");

const now = Date.UTC(2026, 10, 30, 12, 0);
eq(checkTime("1300", now), Date.UTC(2026, 10, 30, 13, 0), "dep time later today");
eq(checkTime("0100", now), Date.UTC(2026, 11, 1, 1, 0), "dep time after midnight");
eq(checkTime("1100", now), now, "dep time just passed: now");

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
