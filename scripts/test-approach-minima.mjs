#!/usr/bin/env node
/**
 * Tests for the CIFP approach parser (scripts/lib/cifp.mjs) and shared/approach-minima.js.
 * Usage: node scripts/test-approach-minima.mjs
 */
import assert from "node:assert/strict";
import { parseApproachId, parseApproaches, APPROACH_TYPES } from "./lib/cifp.mjs";
import { TYPICAL_MINIMA, approachesFor, wxVsApproaches, approachSummary, visualCeilingFt, normRunway } from "../shared/approach-minima.js";

let passed = 0;
const t = (name, fn) => { fn(); passed++; };

t("every route type letter", () => {
  const want = { I: "ILS", L: "LOC", B: "LOC/BC", X: "LDA", U: "SDF", J: "GLS", R: "RNAV", H: "RNP", P: "GPS",
    D: "VOR/DME", S: "VOR", V: "VOR", T: "TACAN", N: "NDB", Q: "NDB/DME", G: "IGS" };
  for (const [l, type] of Object.entries(want)) {
    const p = parseApproachId(`${l}27L`);
    assert.equal(p.type, type, l);
    assert.equal(p.runway, "27L");
    assert.equal(p.circling, false);
  }
  assert.deepEqual(Object.keys(APPROACH_TYPES).sort(), Object.keys(want).sort());
  assert.equal(parseApproachId("I27L").name, "ILS 27L");
  assert.equal(parseApproachId("B26").name, "LOC BC 26");
  assert.equal(parseApproachId("H08LZ").name, "RNAV (RNP) Z 08L");
});

t("variants Y / Z, with and without a dash, center runways", () => {
  assert.deepEqual(parseApproachId("R09RY"), { id: "R09RY", type: "RNAV", label: "RNAV (GPS)", runway: "09R", variant: "Y", circling: false, name: "RNAV (GPS) Y 09R" });
  const z = parseApproachId("Q07-Z");
  assert.equal(z.runway, "07"); assert.equal(z.variant, "Z"); assert.equal(z.type, "NDB/DME");
  const c = parseApproachId("I27C");
  assert.equal(c.runway, "27C"); assert.equal(c.variant, null);
  const cy = parseApproachId("H17CY");
  assert.equal(cy.runway, "17C"); assert.equal(cy.variant, "Y");
  assert.equal(parseApproachId("L22-Y").name, "LOC Y 22");
});

t("circling-only identifiers", () => {
  for (const [id, type, name] of [["VORA", "VOR", "VOR-A"], ["VOR-B", "VOR", "VOR-B"], ["VDMA", "VOR/DME", "VOR/DME-A"],
    ["RNVA", "RNAV", "RNAV (GPS)-A"], ["RNV-C", "RNAV", "RNAV (GPS)-C"], ["NDB-B", "NDB", "NDB-B"], ["LDA-C", "LDA", "LDA-C"],
    ["LBC-B", "LOC/BC", "LOC BC-B"], ["GPS-A", "GPS", "GPS-A"], ["LOC-D", "LOC", "LOC-D"]]) {
    const p = parseApproachId(id);
    assert.ok(p, id);
    assert.equal(p.circling, true, id); assert.equal(p.runway, null); assert.equal(p.type, type, id); assert.equal(p.name, name, id);
  }
});

t("route type column wins; junk rejected", () => {
  assert.equal(parseApproachId("VOR-A", "S").type, "VOR");
  assert.equal(parseApproachId("VDM-A", "D").type, "VOR/DME");
  assert.equal(parseApproachId("I27L", "A").type, "ILS");   // A = transition, ignored
  assert.equal(parseApproachId("R027"), null);              // copter course
  assert.equal(parseApproachId("I37"), null);
  assert.equal(parseApproachId("I00"), null);
  assert.equal(parseApproachId("XYZ-A"), null);
  assert.equal(parseApproachId(""), null);
});

/* A CIFP PF line: area, airport, proc id, route type, transition */
const pf = (area, apt, id, rt, trans = "") =>
  `S${area}P ${apt.padEnd(4)}K7F${id.padEnd(6)}${rt}${trans.padEnd(5)} 010FIXXXK7PC0E  A    IF`.padEnd(132);

t("parseApproaches: one entry per identifier, circling bucket, filter", () => {
  const lines = [
    "HDR01FAACIFP18      001P013203974092612  05-NOV-202612:30:21  U.S.A. DOT FAA",
    pf("USA", "KXYZ", "I27L", "A", "ABC"), pf("USA", "KXYZ", "I27L", "A", "DEF"), pf("USA", "KXYZ", "I27L", "I"),
    pf("USA", "KXYZ", "R27LY", "R"), pf("USA", "KXYZ", "H27LZ", "H"), pf("USA", "KXYZ", "L27L", "L"),
    pf("USA", "KXYZ", "LDA-C", "A", "ABC"), pf("USA", "KXYZ", "LDA-C", "X"),
    pf("USA", "KXYZ", "R027", "R"),                  // copter, dropped
    pf("USA", "1G3", "N02", "N"),                    // FAA local id, dropped
    pf("PAC", "PHNL", "VOR-A", "S"),
    pf("LAM", "TJSJ", "S10", "S"),
    pf("USA", "KXYZ", "BOLND", "1").replace("K7F", "K7D"),   // a SID, not an approach
  ];
  const a = parseApproaches(lines);
  assert.deepEqual(Object.keys(a).sort(), ["KXYZ", "PHNL", "TJSJ"]);
  assert.deepEqual(a.KXYZ["27L"].map(x => x.id), ["I27L", "H27LZ", "R27LY", "L27L"]);
  assert.deepEqual(a.KXYZ.CIRCLING, [{ id: "LDA-C", type: "LDA", name: "LDA-C" }]);
  assert.deepEqual(a.PHNL.CIRCLING, [{ id: "VOR-A", type: "VOR", name: "VOR-A" }]);
  assert.equal(a.TJSJ["10"][0].name, "VOR 10");
});

const J = { airports: {
  KXYZ: {
    "27L": [{ id: "I27L", type: "ILS", name: "ILS 27L" }, { id: "R27L", type: "RNAV", name: "RNAV (GPS) 27L" }, { id: "V27L", type: "VOR", name: "VOR 27L" }],
    "09R": [{ id: "R09R", type: "RNAV", name: "RNAV (GPS) 09R" }],
    CIRCLING: [{ id: "VOR-A", type: "VOR", name: "VOR-A" }],
  },
} };

t("approachesFor", () => {
  const a = approachesFor(J, "kxyz", "27L");
  assert.deepEqual(a.map(x => x.id), ["I27L", "R27L", "V27L", "VOR-A"]);
  assert.equal(a[3].circling, true); assert.equal(a[0].runway, "27L");
  assert.deepEqual(approachesFor(J, "KXYZ", "9R").map(x => x.id), ["R09R", "VOR-A"]);
  assert.equal(approachesFor(J, "KXYZ").length, 5);
  assert.deepEqual(approachesFor(J, "KZZZ", "27L"), []);
  assert.equal(normRunway("RWY 9l"), "09L");
});

t("ceiling 300: ILS only, LPV maybe, VOR below", () => {
  const r = wxVsApproaches({ ceilingFt: 300, visSm: 2 }, approachesFor(J, "KXYZ", "27L"));
  const by = Object.fromEntries(r.map(x => [x.id, x]));
  assert.equal(by.I27L.status, "OK");
  assert.equal(by.R27L.status, "BELOW");
  assert.equal(by.R27L.lpv.status, "OK");
  assert.match(by.R27L.why, /^LNAV: ceiling 300 ft below 400 ft/);
  assert.equal(by.V27L.status, "BELOW");
  assert.equal(by["VOR-A"].status, "BELOW");
  assert.equal(r.summary, "ILS 27L ONLY (RNAV (GPS) 27L: LPV IF PUBLISHED)");
  assert.equal(r[0].id, "I27L");
});

t("all below", () => {
  const r = wxVsApproaches({ ceilingFt: 100, visSm: 0.25 }, approachesFor(J, "KXYZ", "27L"));
  assert.ok(r.every(x => x.status === "BELOW"));
  assert.equal(r.summary, "ALL APPROACHES BELOW TYPICAL MINIMUMS");
  assert.equal(approachSummary(wxVsApproaches({ ceilingFt: 250, visSm: 1 }, approachesFor(J, "KXYZ", "09R"))), "LPV ONLY IF PUBLISHED: RNAV (GPS) 09R");
});

t("visuals possible, MVA rule", () => {
  const r = wxVsApproaches({ ceilingFt: 1200, visSm: 5 }, approachesFor(J, "KXYZ", "27L"));
  assert.equal(r.summary, "VISUALS POSSIBLE");
  assert.equal(visualCeilingFt(2000), 2500);
  assert.equal(visualCeilingFt(null), 1000);
  const hi = wxVsApproaches({ ceilingFt: 1200, visSm: 5, mvaFt: 2000 }, approachesFor(J, "KXYZ", "27L"));
  assert.notEqual(hi.summary, "VISUALS POSSIBLE");
  assert.equal(hi.summary, "ALL APPROACHES ABOVE TYPICAL MINIMUMS");
  assert.equal(wxVsApproaches({ ceilingFt: null, visSm: 10 }, []).summary, "VISUALS POSSIBLE");
});

t("RVR takes precedence over visibility", () => {
  const ils = approachesFor(J, "KXYZ", "27L").filter(a => a.id === "I27L");
  assert.equal(wxVsApproaches({ ceilingFt: 400, visSm: 0.25, rvrFt: 2400 }, ils)[0].status, "OK");
  const r = wxVsApproaches({ ceilingFt: 400, visSm: 3, rvrFt: 1600 }, ils)[0];
  assert.equal(r.status, "BELOW"); assert.match(r.why, /RVR 1600 below 1800/);
  // circling has no RVR minimum: visibility is used
  const circ = approachesFor(J, "KXYZ", "27L").filter(a => a.circling);
  assert.equal(wxVsApproaches({ ceilingFt: 2000, visSm: 1, rvrFt: 6000 }, circ)[0].status, "BELOW");
});

t("marginal within 20%", () => {
  const ils = approachesFor(J, "KXYZ", "27L").filter(a => a.id === "I27L");
  const r = wxVsApproaches({ ceilingFt: 230, visSm: 3 }, ils);
  assert.equal(r[0].status, "MARGINAL"); assert.match(r[0].why, /ceiling 230 ft near 200 ft/);
  assert.equal(wxVsApproaches({ ceilingFt: 240, visSm: 3 }, ils)[0].status, "OK");
  assert.equal(r.summary, "ALL APPROACHES AVAILABLE, SOME MARGINAL");
});

t("TYPICAL_MINIMA covers every parsed type", () => {
  for (const { type } of Object.values(APPROACH_TYPES)) assert.ok(TYPICAL_MINIMA[type], type);
  for (const k of ["LPV", "CIRCLING", "VISUAL"]) assert.ok(TYPICAL_MINIMA[k]);
});

console.log(`approach-minima: all passed (${passed})`);
