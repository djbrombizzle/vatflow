#!/usr/bin/env node
// Departure List rows (shared/edst-dep-list.js) and SIGMET feed failures (shared/edst-sigmets.js).
import { readFileSync } from "node:fs";
import { seedAirports } from "../shared/fca-metering.js";

let failed = 0;
const assert = (c, m) => { if (c) console.log("ok:", m); else { failed++; console.error("FAIL:", m); } };

// SIGMETs: "no feed answered" must not look like "no SIGMETs".
const root = new URL("../", import.meta.url);
let mode = "down";
const boundary = readFileSync(new URL("data/artcc-boundaries-high.geojson", root), "utf8");
globalThis.window = globalThis;
globalThis.fetch = async (url) => {
  const u = String(url), json = (o) => ({ ok: true, status: 200, json: async () => o, text: async () => JSON.stringify(o) });
  if (/artcc-boundaries/.test(u)) return { ok: true, status: 200, json: async () => JSON.parse(boundary), text: async () => boundary };
  const nws = /weather\.gov/.test(u);
  if (mode === "down" || (mode === "nwsdown" && (nws || /isigmet/.test(u)))) throw new Error("down");
  if (nws) return json({ features: [] });
  return json(/hub\//.test(u) ? { ok: true, entries: [] } : []);
};
(0, eval)(readFileSync(new URL("shared/edst-sigmets.js", root), "utf8"));
const S = globalThis.EdstSigmets;
let r = await S.fetchSigmetsForArtcc("ZTL");
assert(/FEEDS DOWN/.test(r.error || ""), "every feed down is an error: " + r.error);
mode = "up"; r = await S.fetchSigmetsForArtcc("ZTL");
assert(!r.error && !r.warning && !r.entries.length, "feeds up and empty: no error");
mode = "nwsdown"; r = await S.fetchSigmetsForArtcc("ZTL");
assert(!r.error && r.warning, "some feeds down: a warning");

// Departure List: the assigned code, not the dialed one, and no made-up CID.
const { buildDepList, prepareDepListData } = await import("../shared/edst-dep-list.js");
await prepareDepListData("").catch(() => {});
seedAirports({ KATL: [33.6367, -84.4281] });
const { airportArtcc } = await import("../shared/fca-metering.js");
if (airportArtcc("KATL") !== "ZTL") console.log("skip: departure rows (no ARTCC boundaries here)");
else {
  const now = Date.now(), d = new Date(now + 600000);
  const deptime = String(d.getUTCHours()).padStart(2, "0") + String(d.getUTCMinutes()).padStart(2, "0");
  const fp = (x) => ({ departure: "KATL", arrival: "KIAD", route: "SOT", altitude: "35000", deptime, aircraft_short: "B738", ...x });
  const { items } = buildDepList("ZTL", { pilots: [
    { callsign: "AAA1", cid: 1234567, transponder: "1200", groundspeed: 0, altitude: 1000, flight_plan: fp({ assigned_transponder: "4231" }) },
    { callsign: "AAA2", cid: 1234568, transponder: "2000", groundspeed: 0, altitude: 1000, flight_plan: fp({ assigned_transponder: "0000" }) },
  ], prefiles: [] }, now);
  const by = Object.fromEntries(items.map((x) => [x.cs, x]));
  assert(by.AAA1 && by.AAA1.squawk === "4231", "assigned code shown");
  assert(by.AAA2 && by.AAA2.squawk === "", "no code assigned: blank, not the dialed code");
  // Window: prefiles only. A connected aircraft stays until it leaves, however old its filed time.
  const hhmm = (ms) => { const x = new Date(ms); return String(x.getUTCHours()).padStart(2, "0") + String(x.getUTCMinutes()).padStart(2, "0"); };
  const old = fp({ deptime: hhmm(now - 3 * 3600000) }), far = fp({ deptime: hhmm(now + 4 * 3600000) });
  const atl = { latitude: 33.64, longitude: -84.43, groundspeed: 0, altitude: 1000 };
  const w = buildDepList("ZTL", { pilots: [
    { callsign: "LATE1", cid: 1, ...atl, flight_plan: old },
    { callsign: "EARLY1", cid: 2, ...atl, flight_plan: far },
    { callsign: "GONE1", cid: 3, ...atl, groundspeed: 300, altitude: 12000, flight_plan: old },
    { callsign: "LANDED1", cid: 4, ...atl, latitude: 38.94, longitude: -77.46, flight_plan: old },
  ], prefiles: [{ callsign: "PRE1", cid: 5, flight_plan: old }, { callsign: "PRE2", cid: 6, flight_plan: fp({}) }] }, now).items;
  assert(w.map((x) => x.cs).sort().join() === "EARLY1,LATE1,PRE2", "connected at the gate kept, landed / airborne / old prefile not: " + w.map((x) => x.cs));
  assert(w.find((x) => x.cs === "LATE1").late && !w.find((x) => x.cs === "PRE2").late, "late marks a filed time outside the window");
  assert(by.AAA1 && by.AAA1.cid === undefined && by.AAA1.rawCid === 1234567, "no CID made from the VATSIM CID");
}
console.log(failed ? `\n${failed} failed` : "\nall passed");
process.exit(failed ? 1 : 0);
