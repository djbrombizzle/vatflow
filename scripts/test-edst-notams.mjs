#!/usr/bin/env node
// Tests for shared/edst-notams.js (EDST NOTAMS window). Run: node scripts/test-edst-notams.mjs
import "../shared/edst-notams.js";

const N = globalThis.EdstNotams;
let failed = 0;
function eq(got, want, msg) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failed++; console.error("FAIL:", msg, "\n  got ", JSON.stringify(got), "\n  want", JSON.stringify(want)); }
  else console.log("ok:", msg);
}
const now = new Date("2026-12-19T20:00:00Z");

eq(N.whenText({ end: "2026-12-22T22:00:00Z" }, now), "UNTIL DEC 22 2200Z", "end this year: month and day");
eq(N.whenText({ end: "2027-07-14T06:59:00Z" }, now), "UNTIL JUL 14 2027 0659Z", "end next year: with the year");
eq(N.whenText({ start: "2026-12-20T20:45:00Z", end: "2026-12-20T22:55:00Z" }, now),
  "FROM DEC 20 2045Z UNTIL DEC 20 2255Z", "not started yet: start and end");
eq(N.whenText({ start: "2025-09-03T15:10:00Z", permanent: true }, now), "NO END DATE", "permanent");
eq(N.whenText({}, now), "", "no dates");

const tfr = { id: "TFR 6/1", category: "tfr", end: "2026-12-19T21:00:00Z" };
const del = { id: "MIA DEPARTURE DELAYS", category: "delay" };
const nav = { id: "ATL 12/1", category: "navaid" };
eq(N.filterEntries([tfr, del], "delay", now).map((e) => e.id), ["MIA DEPARTURE DELAYS"], "DELAYS filter");
eq(N.filterEntries([tfr], "all", new Date("2026-12-19T21:01:00Z")).length, 0, "over at its end time");
eq(N.filtersFor([tfr, del], "all").map((f) => f.id), ["all", "tfr", "airport", "delay"], "NAVAID isn't offered when empty");
eq(N.filtersFor([nav], "all").some((f) => f.id === "navaid"), true, "NAVAID is offered when it has something");

async function withHub(reply, fn) {
  const was = globalThis.fetch;
  globalThis.fetch = async () => ({ ok: true, status: 200, text: async () => JSON.stringify(reply) });
  try { return await fn(); } finally { globalThis.fetch = was; }
}
let r = await withHub({ ok: true, artcc: "ZMP", entries: [tfr], national: [nav], local: [del] }, () => N.fetchNotamsForArtcc("KZMP"));
eq([r.entries.length, r.national.length, r.local.length, r.error], [1, 1, 1, null], "center: own, national and local");
r = await withHub({ ok: true, artcc: "ZMP", entries: [tfr] }, () => N.fetchNotamsForArtcc("KZMP"));
eq([r.national, r.local], [[], []], "an older hub");
r = await withHub({ ok: true, icao: "KLAX", entries: [], coverage: "limited", problem: null, warning: "long text" }, () => N.fetchNotamsForIcao("LAX"));
eq([r.limited, r.warning], [true, null], "limited coverage isn't a warning");
r = await withHub({ ok: true, icao: "KLAX", entries: [], coverage: "full", problem: null }, () => N.fetchNotamsForIcao("LAX"));
eq(r.limited, false, "full coverage");

console.log(failed ? failed + " FAILED" : "all passed");
process.exit(failed ? 1 : 0);
