#!/usr/bin/env node
/**
 * Tower SUP desk (sup.html): shared/sup-desk-core.js, and the taxi config store keeping the desk's fields.
 * Usage: node scripts/test-sup-desk.mjs
 */
import assert from "node:assert/strict";
import {
  sanitizeIds, emptyIds, runwayPairs, sidRunwayEnds, deskPatch, samePatch, notamLinesFromText, runwayList, idsText,
} from "../shared/sup-desk-core.js";

const mem = {};
globalThis.localStorage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: k => { delete mem[k]; } };
const store = await import("../shared/taxi-config-store.js");

let passed = 0;
const t = (name, fn) => { fn(); passed++; console.log("ok  " + name); };

t("sanitizeIds: the same clean-up as the hub (vatflow-hub taxi-config.js)", () => {
  const c = sanitizeIds({ approach: "ils\u0007 rwy", notams: ["twy b clsd", "", 5, "x".repeat(200)], splits: { LC: "2 ways", GC: { a: 1 } },
    fta: "on", ftd: "maybe", flow: "WEST", rnav: "off", intervals: { banng3: "15 mit", "": "5", "BAD SID": "x", JJEDI: "" } });
  assert.equal(c.approach, "ILS RWY");
  assert.deepEqual(c.notams, ["TWY B CLSD", "5", "X".repeat(80)]);
  assert.deepEqual(c.splits, { LC: "2 WAYS", GC: "", CD: "" });
  assert.equal(c.fta, "on"); assert.equal(c.ftd, "auto"); assert.equal(c.rnav, "off"); assert.equal(c.flow, "WEST");
  assert.deepEqual(c.intervals, { BANNG: "15 MIT" });
  assert.deepEqual(sanitizeIds(null), emptyIds());
  assert.equal(sanitizeIds({ flow: "UP" }).flow, "");
  const many = { notams: Array.from({ length: 50 }, (_, i) => "L" + i), intervals: {} };
  for (let i = 0; i < 200; i++) many.intervals["X" + String.fromCharCode(65 + (i % 26), 65 + Math.floor(i / 26))] = "5 MIT";
  const m = sanitizeIds(many);
  assert.equal(m.notams.length, 20);
  assert.equal(Object.keys(m.intervals).length, 60);
});

t("text helpers: NOTAM lines, runway lists", () => {
  assert.deepEqual(notamLinesFromText("twy b clsd\n\n  rwy 9r clsd  \r\n"), ["TWY B CLSD", "RWY 9R CLSD"]);
  assert.deepEqual(runwayList(["9l", "RW09L", "27r", "99"]), ["09L", "27R"]);
  assert.equal(idsText({}, 5), "");
});

t("runwayPairs: ends paired with their opposite, lone ends kept", () => {
  const ends = ["08L", "26R", "08R", "26L", "10", "28", "18"].map(id => ({ id }));
  assert.deepEqual(runwayPairs(ends), [["08L", "26R"], ["08R", "26L"], ["10", "28"], ["18"]]);
  assert.deepEqual(runwayPairs([{ id: "01C" }, { id: "19C" }]), [["01C", "19C"]]);
});

t("sidRunwayEnds: published tokens to the airport's real ends (08B = 08L + 08R)", () => {
  assert.deepEqual(sidRunwayEnds(["08B", "26L", "36"], ["08L", "08R", "26L", "26R"]), ["08L", "08R", "26L"]);
});

t("deskPatch / samePatch: what the desk posts, and change detection", () => {
  const a = { rwyMode: "manual", activeRunways: ["26l"], arrRunways: ["27R", "26R"], sidRules: { BANNG3: "26l", X: "" }, ids: { approach: "ils" } };
  const p = deskPatch(a);
  assert.deepEqual(p.activeRunways, ["26L"]);
  assert.deepEqual(p.sidRules, { BANNG: "26L" });
  assert.equal(p.ids.approach, "ILS");
  assert.equal(deskPatch({}).rwyMode, "atis");
  const b = { ...a, sidRules: { X: "", BANNG: "26L" } };
  assert.ok(samePatch(a, b), "key order and junk don't count");
  assert.ok(!samePatch(a, { ...a, arrRunways: ["27R"] }));
});

t("taxi config store: keeps the desk's arrival runways and IDS settings", () => {
  store.seedTaxiConfig("KATL", { activeRunways: ["26L"], arrRunways: ["27r"], ids: { approach: "ils", notams: ["twy b clsd"] } });
  const c = store.loadTaxiConfig("KATL");
  assert.deepEqual(c.arrRunways, ["27R"]);
  assert.equal(c.ids.approach, "ILS");
  assert.deepEqual(c.ids.notams, ["TWY B CLSD"]);
  store.seedTaxiConfig("KDCA", { activeRunways: ["01"] });
  const d = store.loadTaxiConfig("KDCA");
  assert.deepEqual(d.arrRunways, []);
  assert.deepEqual(d.ids, emptyIds(), "an old record gets the desk's defaults");
  const e = store.clearTaxiConfig("KBWI");
  assert.notEqual(e.ids, store.clearTaxiConfig("KIAD").ids, "no shared default object between airports");
});

console.log(`test-sup-desk: ${passed} passed`);
