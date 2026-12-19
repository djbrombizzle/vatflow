// Virtual D-Side: NTML text, altitude rules, sector ownership, LOA / MIT / CFR alerts, acknowledgements.
//   node scripts/test-dside.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseRestriction, destCovers, classCovered } from "../shared/dside-ntml.js";
import { parseAltRule, altStatus, actNm, project, rowIsOurs, sectorSet, loaAlerts, mitAlerts, cfrAlerts, rerouteAlerts, receiver, onRoute, buildDside, isAcked, setAck, distNm } from "../shared/dside-core.js";
import { ROWS as ZJX } from "../shared/zjx-sop-data.js";
import { ROWS as ZDC } from "../shared/zdc-sop-data.js";
import { mitFix, loadForecast, loadNotices, staffing, staffChanges, oddAlerts, disconnects, freqAlerts, coordScript, briefing, rank, wheelsUp, departureAt, sectorPlan, splitPlan } from "../shared/dside-helpers.js";
import { vnasAlt, vnasWhere, vnasCondition, vnasClass, vnasRules, matchVnas } from "../shared/dside-vnas.js";
import { sectorOwners, bandedAreas, SPLITS } from "../shared/dside-live.js";
import { offlineDside, eventData, feedAt } from "./replay-dside.mjs";

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log("ok  " + name); };

await t("NTML: the live feed's forms (18 Dec 2026)", () => {
  const p = (s) => parseRestriction(s);
  let r = p("ORD VIA IIU 30 MIT EXCL:PROPS");
  assert.deepEqual([r.kind, r.dests, r.points, r.nm, r.noProps, r.asOne], ["mit", ["ORD"], ["IIU"], 30, true, false]);
  r = p("ORD via WYNDE STAR 20 MIT AS ONE EXCL:PROP");
  assert.deepEqual([r.kind, r.points, r.nm, r.asOne, r.noProps, r.note], ["mit", ["WYNDE"], 20, true, true, ""]);
  r = p("ORD via TRTLL / BENKY STAR 20 MIT PER ROUTE (10 MIT NO COMP)");
  assert.deepEqual([r.kind, r.points, r.nm, r.asOne, r.note], ["mit", ["TRTLL", "BENKY"], 20, false, "(10 MIT NO COMP)"]);
  r = p("RSW via TYNEE 15 MIT TYPE:JET");
  assert.deepEqual([r.acft, r.nm], ["jet", 15]);
  r = p("All ZAU ORD LTFC CFR");
  assert.deepEqual([r.kind, r.from, r.dests], ["cfr", { artccs: ["ZAU"], airports: [] }, ["ORD"]]);
  r = p("All IND, DSM, LAN, CMI, GRB, BTL ORD LTFC CFR");
  assert.deepEqual([r.kind, r.from.airports, r.dests], ["cfr", ["IND", "DSM", "LAN", "CMI", "GRB", "BTL"], ["ORD"]]);
});
await t("NTML: what isn't understood stays text, and extra qualifiers are kept as a note", () => {
  for (const s of ["", "ATL GROUND STOP", "JFK VIA ALL 20 MIT", "BOS VIA MERIT 5 MINIT", "ORD 20 MIT", "EWR VIA WEST GATE 20 MIT"]) assert.equal(parseRestriction(s).kind, "raw", s);
  assert.equal(parseRestriction("ATL VIA ERLIN 20 MIT ABOVE FL240").note, "ABOVE FL240");
  assert.ok(destCovers(["ORD"], "KORD") && destCovers(["YYZ"], "CYYZ") && !destCovers(["ORD"], "KMDW"));
  assert.deepEqual(["jet", "turboprop", null].map((c) => classCovered({ noProps: true }, c)), [true, false, null]);
});

await t("altitude rules", () => {
  const p = (s, c) => { const r = parseAltRule(s, c); return r && [r.op, r.fl, r.fix]; };
  assert.deepEqual(p("BDRY AOB FL270"), ["aob", 270, null]);
  assert.deepEqual(p("PIE @ FL270"), ["at", 270, "PIE"]);
  assert.deepEqual(p("BDRY @ 11,000"), ["at", 110, null]);
  assert.deepEqual(p("BDRY AOB FL230 descending to 11,000"), ["aob", 230, null]);
  assert.deepEqual(p("DOCCS @ 110/250K"), ["at", 110, "DOCCS"]);
  assert.deepEqual(p("RADDS AOB 370, ABV JFK"), ["aob", 370, "RADDS"]);
  assert.deepEqual(p("DSDG 190"), ["aob", 190, null]);
  assert.deepEqual(p("FL270"), ["aob", 270, null]);
  assert.deepEqual(p("Jets AOB FL340; props AOB FL230", "jet"), ["aob", 340, null]);
  assert.deepEqual(p("Jet AOB FL210 / prop AOB 170", "turboprop"), ["aob", 170, null]);
  assert.equal(p("Jets AOB FL340; props AOB FL230"), null);             // class unknown: don't guess
  assert.deepEqual(p("D/V"), ["via", null, null]);
  for (const s of ["AT ALTITUDE", "7 MIT", "HO 10", "E of ESL", "Turns released", "ZIZZI @ LUFL", "Direct limit JAZZI/RROOO; AOB FL240", "Non-radar AOB FL240"]) assert.equal(p(s), null, s);
});
await t("every SOP row gives a plausible altitude or nothing", () => {
  let n = 0;
  for (const r of [...ZJX, ...ZDC]) { const a = parseAltRule(r[4], "jet"); if (a) { n++; if (a.op !== "via") assert.ok(a.fl >= 40 && a.fl <= 410, r[4]); } }
  assert.ok(n > 450, "only " + n);
});

await t("status: met, due (assigned altitude known) or verify", () => {
  const aob = { op: "aob", fl: 270 }, f = (o) => ({ alt: 350, filed: 350, cleared: null, trend: 0, gs: 450, ...o });
  assert.equal(altStatus(aob, f()), "verify");
  assert.equal(altStatus(aob, f({ cleared: 350 })), "due");
  assert.equal(altStatus(aob, f({ cleared: 240 })), "met");
  assert.equal(altStatus(aob, f({ filed: 240, alt: 180, trend: 1 })), "met");    // filed below the cap
  assert.equal(altStatus(aob, f({ alt: 180, trend: 1 })), "verify");             // climbing to 350 through it
  assert.equal(altStatus(aob, f({ alt: 200, trend: -1 })), "met");               // already down
  assert.equal(altStatus({ op: "at", fl: 270 }, f({ cleared: 270 })), "met");
  assert.equal(altStatus({ op: "aoa", fl: 130 }, f({ cleared: 110 })), "due");
});
await t("time to act: 3 NM per 1,000 ft before the fix", () => {
  assert.equal(actNm({ op: "at", fl: 250 }, { alt: 350, gs: 450, trend: 0 }, 100), 65);
  const climb = { alt: 180, filed: 350, cleared: null, gs: 400, trend: 1 };
  assert.equal(actNm({ op: "at", fl: 270 }, climb, 200), 171);          // room to climb to 350 and come back down
  assert.ok(Math.abs(actNm({ op: "aob", fl: 270 }, climb, 40) - 33.3) < 0.1);   // no room: before it climbs through 270
});

await t("sector ownership", () => {
  const row = (from, to) => [from, "KMCO", "", "", "FL270", to];
  assert.ok(rowIsOurs(row("16", "78"), sectorSet(["16"])));
  assert.ok(!rowIsOurs(row("16", "78"), sectorSet(["16", "78"])), "both ours: combined");
  assert.ok(!rowIsOurs(row("78", "16"), sectorSet(["16"])));
  assert.ok(rowIsOurs(row("16", "17/34"), sectorSet([16, 17])), "34 still somebody else's");
  assert.ok(!rowIsOurs(row("16", "78"), null) && rowIsOurs(row("16", "ZMA"), null), "whole center: only what leaves it");
  assert.ok(rowIsOurs(["05", "", "", "", "", "20"], sectorSet(["5"])));
  assert.equal(sectorSet([]), null);
});

/* A square center, lat 30-33, lon -84 to -80, sectors 10 (west) and 20 (east); north of it is ZTL, south ZMA. */
const inside = (la, lo) => la > 30 && la < 33 && lo > -84 && lo < -80;
const box = (s, n, w, e) => [[[s, w], [n, w], [n, e], [s, e]]];
const env = (o) => ({ artcc: "ZJX", now: 1e12, horizonMin: 20, inside, mine: null, shapes: new Map([["10", box(30, 33, -84, -82)], ["20", box(30, 33, -82, -80)]]),
  artccAt: (la) => (la >= 33 ? "ZTL" : la <= 30 ? "ZMA" : "ZJX"), open: () => true, depArtcc: (d) => (d === "KJAX" ? "ZJX" : "ZTL"), sopId: "SOP", ...o });
const ship = (o) => {
  const f = { callsign: "AAL1", dep: "KCLT", arr: "KRSW", type: "B738/L", lat: 31.5, lon: -83, gs: 480, alt: 350, filed: 350, cleared: null, trend: 0, ...o };
  f.ahead = o.ahead || [{ name: "AAAAA", lat: 30.5, lon: f.lon }, { name: "BBBBB", lat: 28, lon: f.lon }];
  f.all = o.all || f.ahead;
  return f;
};
const alertsFor = (f, e) => loaAlerts(f, project(f, e.inside), e);

await t("LOA out: applies at the boundary, to the right center, from a sector of ours", () => {
  const item = { doc: "ZMA-ZJX-LOA", ref: "1", title: "RSW", restr: "BDRY AOB FL310", from: "ZJX", to: "ZMA", text: "" };
  const loa = () => [{ item }];
  const [a] = alertsFor(ship({}), env({ loa }));
  assert.equal(a.text, "BDRY AOB 310"); assert.equal(a.status, "verify"); assert.ok(!a.unsure);
  assert.ok(Math.abs(a.at - 90 / 8) < 1, "at " + a.at);
  assert.equal(alertsFor(ship({ cleared: 350 }), env({ loa }))[0].status, "due");
  assert.equal(alertsFor(ship({ cleared: 290 }), env({ loa })).length, 0);
  assert.equal(alertsFor(ship({}), env({ loa, mine: sectorSet(["20"]) })).length, 0, "leaves through sector 10");
  assert.equal(alertsFor(ship({}), env({ loa, mine: sectorSet(["10"]) })).length, 1);
  assert.equal(alertsFor(ship({ ahead: [{ name: "N", lat: 35, lon: -83 }] }), env({ loa })).length, 0, "leaves into ZTL");
  assert.ok(alertsFor(ship({}), env({ loa: () => [{ item: { ...item, title: "RSW not over LAL" } }] }))[0].unsure);
});
await t("LOA in: only when the neighbor is offline, gone once inside", () => {
  const loa = () => [{ item: { doc: "ZTL-ZJX-LOA", ref: "2", title: "x", restr: "AOB FL240", from: "ZTL", to: "ZJX" } }];
  const f = ship({ lat: 34 });
  assert.equal(alertsFor(f, env({ loa })).length, 0);
  const [a] = alertsFor(f, env({ loa, open: () => false }));
  assert.equal(a.off, "ZTL"); assert.equal(a.text, "BDRY AOB 240");
  assert.equal(alertsFor(ship({}), env({ loa, open: () => false })).length, 0);
});
await t("SOP: crossing fix behind the aircraft is dropped; the same rule from two sources is one alert", () => {
  const row = ["10", "KRSW", "", "", "AAAAA AOB FL270", "ZMA", "", ""];
  const sop = () => [{ row, fix: "AAAAA", quality: "full" }];
  const loa = () => [{ item: { doc: "L", ref: "9", title: "x", restr: "AAAAA AOB FL270", from: "ZJX", to: "ZMA" } }];
  const r = alertsFor(ship({}), env({ sop, loa }));
  assert.equal(r.length, 1); assert.deepEqual(r[0].src, ["SOP 10>ZMA", "L 9"]);
  assert.equal(alertsFor(ship({ lat: 30.3, ahead: [{ name: "BBBBB", lat: 28, lon: -83 }] }), env({ sop })).length, 0);
});

const ntml = (text, o = {}) => ({ id: "m1", requesting: "ZMA", providing: "ZJX", startAt: 0, stopAt: 2e12, p: parseRestriction(text), ...o });
const trail = (cs, lat, o = {}) => { const f = ship({ callsign: cs, lat, ...o }); return { f, pr: project(f, inside), passes: true }; };
await t("MIT: projected spacing at the fix", () => {
  const it = [ntml("RSW VIA AAAAA 20 MIT")];
  const lead = trail("LEAD1", 31.2);
  const gap = (nm, o) => mitAlerts([lead, trail("FOL1", 31.2 + nm / 60, o)], it, env()).alerts;
  assert.equal(gap(25).length, 0);
  const [a] = gap(10);
  assert.equal(a.cs, "FOL1"); assert.equal(a.lead, "LEAD1"); assert.ok(Math.abs(a.sep - 10) <= 1);
  assert.equal(gap(25, { gs: 700 }).length, 0 + 1, "25 in trail now, but overtaking");
  assert.equal(gap(10, { gs: 380 }).length, 0, "10 in trail now, but opening");
  assert.equal(gap(10, { arr: "KTPA" }).length, 0);
  assert.equal(mitAlerts([lead, trail("FOL1", 31.4)], [ntml("RSW VIA AAAAA 20 MIT", { providing: "ZTL" })], env()).alerts.length, 0, "not ours to provide");
  assert.equal(mitAlerts([lead, trail("FOL1", 31.4)], [ntml("RSW VIA AAAAA 20 MIT", { startAt: 1e12 + 3600e3 })], env()).alerts.length, 0, "starts after they pass");
  assert.equal(gap(10)[0].key, "mit|m1");
  assert.equal(gap(16).length, 0, "short of 20, not under 15");
  assert.equal(gap(14).length, 1);
  const s = (nm) => mitAlerts([lead, trail("FOL1", 31.2 + nm / 60)], it, env()).streams[0];
  assert.deepEqual([s(16).flights, s(16).pairs, s(16).under, Math.round(s(16).min.sep), s(16).min.lead], [2, 1, 0, 16, "LEAD1"]);
  assert.equal(s(14).under, 1);
  assert.equal(mitAlerts([lead], it, env()).streams[0].min, null);
});
await t("MIT: a fix past the center's edge is measured at the edge; no slack for being far out", () => {
  const it = [ntml("RSW VIA BBBBB 20 MIT")];                       // BBBBB is 120 NM past the line at lat 30
  const r = mitAlerts([trail("LEAD1", 31.2), trail("FOL1", 31.2 + 25 / 60, { gs: 560 })], it, env());
  // 25 now, overtaking by 80 kt. At the line (9 min) 13 are left; at BBBBB it would have passed.
  assert.ok(Math.abs(r.alerts[0].sep - 13) <= 1.5, "sep " + r.alerts[0].sep);
  assert.match(r.alerts[0].text, /^ZJX LINE: 1\d NM BEHIND LEAD1, NEED 20$/);
  const far = [trail("LEAD1", 32.3, { gs: 300 }), trail("FOL1", 32.3 + 14 / 60, { gs: 300 })];
  const [a] = mitAlerts(far, it, env({ horizonMin: 30 })).alerts;
  assert.equal(a.sep, 14); assert.equal(a.status, "verify", "over 10 minutes out");
  const gone = trail("LEAD1", 29.95, { ahead: [{ name: "BBBBB", lat: 28, lon: -83 }] });                             // the leader has just left our center
  assert.equal(mitAlerts([gone, trail("FOL1", 30.1, { ahead: [{ name: "BBBBB", lat: 28, lon: -83 }] })], it, env()).alerts[0].sep, 9);
  assert.equal(mitAlerts([gone, trail("FOL1", 30.1, { ahead: [{ name: "BBBBB", lat: 28, lon: -83 }] })], it, env()).streams[0].flights, 1);
});
await t("MIT: props excluded; AS ONE joins two fixes, otherwise each is its own stream", () => {
  const b = trail("FOL1", 31.4, { type: "DH8D/L" });
  assert.equal(mitAlerts([trail("LEAD1", 31.2), b], [ntml("RSW VIA AAAAA 20 MIT EXCL:PROPS")], env()).alerts.length, 0);
  const one = trail("A1", 31.2, { ahead: [{ name: "CCCCC", lat: 29, lon: -83 }] }), two = trail("B1", 31.3, { ahead: [{ name: "DDDDD", lat: 29, lon: -83 }] });
  assert.equal(mitAlerts([one, two], [ntml("RSW VIA CCCCC/DDDDD 20 MIT PER ROUTE")], env()).alerts.length, 0);
  assert.equal(mitAlerts([one, two], [ntml("RSW VIA CCCCC/DDDDD 20 MIT AS ONE")], env()).alerts.length, 1);
});
await t("NTML: sector, reroute and departure forms (KMCO, 18 Dec 2026)", () => {
  const p = parseRestriction;
  let r = p("MCO via ZJX78COMBINED/ZJX17COMBINED 25 MIT AS ONE VOLUME:VOLUME EXCL:PROPS");
  assert.deepEqual([r.kind, r.sectors, r.points, r.nm, r.asOne], ["mit", [{ artcc: "ZJX", sector: "78" }, { artcc: "ZJX", sector: "17" }], [], 25, true]);
  r = p("MCO via ALYNA STOP RRTE SNFLD/GTOUT VOLUME:VOLUME EXCL:PROPS");
  assert.deepEqual([r.kind, r.dests, r.off, r.onto, r.noProps], ["reroute", ["MCO"], [["ALYNA"]], [["SNFLD"], ["GTOUT"]], true]);
  r = p("MCO via MJKAL JAFAR3 STOP RRTE ZJAYX GRNCH5 EXCL:PROPS");
  assert.deepEqual([r.off, r.onto], [[["MJKAL", "JAFAR3"]], [["ZJAYX", "GRNCH5"]]]);
  assert.deepEqual(p("MCO via DEFUN STOP RRTE BLVNS Y280 CHRGE PRICY5").onto, [["BLVNS", "Y280", "CHRGE", "PRICY5"]]);
  r = p("CLT DEPS TO MCO via ZJX66COMBINED 20 MIT AS ONE VOLUME:VOLUME EXCL:NONE");
  assert.deepEqual([r.kind, r.from.airports, r.dests, r.sectors[0].sector, r.noProps], ["mit", ["CLT"], ["MCO"], "66", false]);
  r = p("JAX DEPS TO MCO CFR VOLUME:VOLUME");
  assert.deepEqual([r.kind, r.from.airports, r.dests], ["cfr", ["JAX"], ["MCO"]]);
  assert.equal(p("MCO via ZJX78COMBINED/GRNCH 25 MIT").kind, "raw", "a sector and a fix together: not guessed");
  assert.equal(p("MCO via ALYNA STOP").kind, "raw");
});
await t("MIT to a sector: whoever works it, with the sectors combined on that position", () => {
  // South of our line at lat 30: ZMA 33 first, then 78 (west) and 66 (east) further on.
  const areas = [{ num: "33", rings: box(29, 30, -84, -80), floor: 240, ceiling: 600 }, { num: "78", rings: box(27, 29, -84, -82), floor: 240, ceiling: 600 }, { num: "66", rings: box(27, 29, -82, -80), floor: 240, ceiling: 600 }];
  const after = [{ lat: 29.8, lon: -83 }, { lat: 28.5, lon: -83 }];
  const own = (o) => new Map(Object.entries(o));
  assert.equal(receiver(after, areas, own({ 78: "A", 66: "B" }), 350), "A", "nobody known on 33: passed over");
  assert.equal(receiver(after, areas, own({ 33: "A", 78: "A", 66: "B" }), 350), "A", "33 combined on 78");
  assert.equal(receiver(after, areas, own({ 33: "C", 78: "A" }), 350), "C", "33 has its own controller");
  const it = [ntml("RSW VIA ZMA78COMBINED 20 MIT")];
  const run = (owners) => mitAlerts([trail("LEAD1", 31.2), trail("FOL1", 31.2 + 10 / 60)], it, env({ nextCenter: (id) => (id === "ZMA" ? { areas, owners } : null) }));
  assert.match(run(own({ 78: "A" })).alerts[0].text, /^TO ZMA78: (9|10) NM BEHIND LEAD1, NEED 20$/);
  assert.equal(run(own({ 33: "C", 78: "A" })).alerts.length, 0);
  assert.equal(mitAlerts([], it, env({ nextCenter: () => null })).streams[0].kind, "raw", "no sector shapes: says not checked");
  const c = (callsign, ...ids) => ({ artccId: "ZJX", vatsimData: { callsign }, positions: ids.map((s) => ({ isActive: true, eramData: { sectorId: s } })) });
  assert.deepEqual([...sectorOwners([c("JAX_78_CTR", "78", "33"), { ...c("X", "5"), artccId: "ZTL" }], "ZJX")], [["78", "JAX_78_CTR"], ["33", "JAX_78_CTR"]]);
});
await t("reroute: stopped route filed, not yet flown past, new route not filed", () => {
  const it = [ntml("RSW VIA AAAAA PUMPP2 STOP RRTE CCCCC PUMPP2/DDDDD EXCL:PROPS")], e = env();
  const run = (o, ground) => { const f = ship({ route: "XXX AAAAA PUMPP1", ...o }); return ground ? rerouteAlerts([], [f], it, e) : rerouteAlerts([{ f, pr: project(f, inside), passes: true }], [], it, e); };
  const r = run({});
  assert.equal(r.alerts[0].text, "AAAAA PUMPP2 STOPPED: REROUTE CCCCC PUMPP2 OR DDDDD"); assert.equal(r.found.get("m1"), 1);
  assert.ok(onRoute({ route: "A J1 AAAAA/N0450F350 PUMPP3" }, ["AAAAA", "PUMPP2"]), "any STAR number, speed/level suffix");
  assert.equal(run({ route: "XXX AAAAA OTHER1" }).alerts.length, 0, "both words needed");
  assert.equal(run({ route: "XXX AAAAA DDDDD PUMPP1" }).alerts.length, 0, "already has the new one");
  assert.equal(run({ lat: 30.3, all: [{ name: "AAAAA", lat: 30.5, lon: -83 }], ahead: [{ name: "BBBBB", lat: 28, lon: -83 }] }).alerts.length, 0, "past it");
  assert.equal(run({ type: "DH8D" }).alerts.length, 0); assert.equal(run({ arr: "KTPA" }).alerts.length, 0);
  assert.equal(run({ dep: "KJAX" }, true).alerts[0].ground, true); assert.equal(run({ dep: "KATL" }, true).alerts.length, 0);
});
await t("CFR: departures the restriction names, from 30 minutes before it starts", () => {
  const g = [{ callsign: "SWA1", dep: "KJAX", arr: "KORD", type: "B738", lat: 30.5, lon: -81.7 }, { callsign: "SWA2", dep: "KATL", arr: "KORD", type: "B738", lat: 33.6, lon: -84.4 }];
  const c = (o) => cfrAlerts(g, [ntml("All ZJX ORD LTFC CFR", o)], env()).map((a) => a.cs);
  assert.deepEqual(c(), ["SWA1"]);
  assert.deepEqual(c({ startAt: 1e12 + 20 * 60000 }), ["SWA1"]);
  assert.deepEqual(c({ startAt: 1e12 + 50 * 60000 }), []);
});
await t("acknowledge and snooze; the next restriction shows when the first is acknowledged; categories", () => {
  const store = {}, now = 1e12;
  const sop = () => [{ row: ["10", "", "", "", "AAAAA AOB FL270", "ZMA"], fix: "AAAAA", quality: "full" }, { row: ["10", "", "", "", "BDRY AOB FL240", "ZMA"], quality: "full" }];
  const run = (o) => buildDside({ flights: [ship({})] }, env({ sop, acked: (cs, k) => isAcked(store, cs, k, now), ...o })).alerts;
  const [a] = run();
  assert.equal(a.more, 1);
  setAck(store, a.cs, a.key);
  const [b] = run();
  assert.notEqual(b.key, a.key); assert.equal(b.more, 0);
  setAck(store, b.cs, b.key, now + 1000);
  assert.equal(run().length, 0);
  assert.ok(!isAcked(store, b.cs, b.key, now + 2000) && isAcked(store, a.cs, a.key, now + 1e9));
  assert.equal(run({ acked: null, cats: { LOA: false } }).length, 0);
});

await t("traffic: everyone in the center or entering in time, alert or not", () => {
  const { alerts, traffic } = buildDside({ flights: [ship({}), ship({ callsign: "IN2", lat: 34 }), ship({ callsign: "FAR", lat: 37 }), ship({ callsign: "NORTE", all: [], ahead: [] })] }, env({}));
  assert.equal(alerts.length, 0);
  assert.deepEqual(traffic.map((x) => [x.cs, x.entry === 0, x.noRoute]), [["AAL1", true, false], ["NORTE", true, true], ["IN2", false, false]]);
  assert.equal(traffic[0].type, "B738");
});

await t("steady: a MIT alert stays until the whole restriction is back; a horizon alert gets 3 minutes", () => {
  const it = [ntml("RSW VIA AAAAA 20 MIT")], lead = trail("LEAD1", 31.2), go = (nm, shown) => mitAlerts([lead, trail("FOL1", 31.2 + nm / 60)], it, env({ shown: () => shown }));
  assert.equal(go(17, false).alerts.length, 0); assert.match(go(17, true).alerts[0].text, /^AAAAA: 17 NM BEHIND/);
  assert.equal(go(17, true).streams[0].under, 0); assert.equal(go(21, true).alerts.length, 0);
  const sop = () => [{ row: ["10", "", "", "", "AAAAA AOB FL270", "ZMA"], fix: "AAAAA", quality: "full" }], f = ship({ lat: 32.9 });   // 144 NM: 14.4 min to act
  const at = (horizonMin, shown) => alertsFor(f, env({ sop, horizonMin, shown: () => shown })).length;
  assert.deepEqual([at(15, false), at(13, false), at(13, true), at(10, true)], [1, 0, 1, 0]);
});
await t("watching a whole center: rules between its own sectors (FDX1514, ZDC 12>19, 19 Dec 2026)", async () => {
  const d = await offlineDside("ZDC"), t0 = Date.parse("2026-12-19T13:40:00Z");
  const p = { callsign: "FDX1514", latitude: 37.75, longitude: -80.7, groundspeed: 517, heading: 85, altitude: 37100,
    flight_plan: { departure: "KMEM", arrival: "KEWR", route: "GOETZ7 DIYAB HITMN Q34 GVE PHLBO4", aircraft_faa: "B77L", altitude: "37000", flight_rules: "I" } };
  const run = (o) => d.run({ pilots: [p], controllers: [] }, { now: t0, horizonMin: 30, cats: {}, ...o });
  assert.equal(run({ inner: true }).alerts[0].text, "FUBRR AOB 270");
  d.forget();
  const r = run({ inner: false });                                // working it alone: both sectors are ours
  assert.equal(r.alerts.length, 0);
  assert.equal(r.traffic[0].next.text, "DESCEND VIA"); assert.equal(r.traffic[0].next.state, "later");
});
await t("steady: the same feed served twice doesn't make a climb look level", async () => {
  const d = await offlineDside("ZDC"), t0 = Date.parse("2026-12-19T13:40:00Z");
  // Climbing through FL200 to FL370 with FUBRR AOB 270 ahead.
  const at = (s) => ({ pilots: [{ callsign: "FDX9", latitude: 38.3, longitude: -78 + s * 0.002, groundspeed: 420, heading: 60, altitude: 20000 + s * 25, last_updated: new Date(t0 + s * 1000).toISOString(),
    flight_plan: { departure: "KCHO", arrival: "KEWR", route: "GVE PHLBO4", aircraft_faa: "B77L", altitude: "37000", flight_rules: "I" } }], controllers: [] });
  const seen = [0, 15, 15, 30, 30, 45, 60, 60].map((s, i) => d.run(at(s), { now: t0 + i * 15000, horizonMin: 30, inner: true, cats: {} }).alerts.map((a) => a.text).join());
  assert.ok(seen.every((x) => x === "FUBRR AOB 270"), JSON.stringify(seen));
});
await t("helper: how to fix a short gap", () => {
  assert.equal(mitFix({ need: 20, sep: 16, left: 12 }), "SLOW 20 KT NOW TO MAKE IT");
  assert.equal(mitFix({ need: 20, sep: 7, left: 8 }), "NEEDS A VECTOR: 13 NM SHORT", "100 kt off isn't a speed assignment");
  assert.equal(mitFix({ need: 20, sep: 14, left: 0 }), "NEEDS A VECTOR: 6 NM SHORT", "leader already there");
});
await t("helper: assigned the restriction but not descending", () => {
  const sop = () => [{ row: ["10", "", "", "", "AAAAA AT FL260", "ZMA"], fix: "AAAAA", quality: "full" }];
  const go = (o) => alertsFor(ship({ lat: 30.9, cleared: 260, ...o }), env({ sop }));          // 24 NM to lose 9,000 ft
  assert.equal(go({})[0].text, "NOT DESCENDING: ASSIGNED 260, STILL 350"); assert.equal(go({})[0].cat, "CONF");
  assert.equal(go({ trend: -1 }).length, 0, "on its way"); assert.equal(go({ trend: null }).length, 0, "not known yet");
  assert.equal(go({ lat: 32 }).length, 0, "still has room"); assert.equal(go({ cleared: 350 })[0].cat, "LOA");
  const off = buildDside({ flights: [ship({ lat: 30.9, cleared: 260 })] }, env({ sop, cats: { CONF: false } }));
  assert.equal(off.alerts.length, 0);
});
await t("helper: load per sector, now and ahead", () => {
  const areas = [{ num: "10", rings: box(31, 33, -84, -80), floor: 240, ceiling: 600 }, { num: "20", rings: box(30, 31, -84, -80), floor: 240, ceiling: 600 }];
  const s = [0, 1, 2].map((i) => trail("F" + i, 31.6 + i * 0.1));
  const rows = loadForecast(s, { areas, mine: null, inside });
  assert.deepEqual([rows[0].name, rows[0].now, rows[0].in30], ["CENTER", 3, 0]);
  const b = rows.find((x) => x.name === "20");
  assert.deepEqual([b.now, b.peak, b.peakAt], [0, 3, 10]);
  assert.equal(loadForecast(s, { areas, mine: new Set(["20"]), inside })[0].name, "YOURS");
  assert.deepEqual(loadNotices(rows, 3, Date.UTC(2026, 11, 19, 1, 5)).map((x) => x.text).sort(), ["SECTOR 10: 3 NOW, 3", "SECTOR 20: 0 NOW, 3 AT 0115"]);
  const down = trail("D", 30.5, { alt: 90, trend: -1 });
  assert.equal(loadForecast([down], { areas, mine: null, inside })[0].peak, 0, "below 11,000 and descending: approach's");
});
await t("load: departures get a takeoff time, climb, and count in the sectors they reach", async () => {
  const now = Date.parse("2026-12-19T14:00:00Z"), M = 60000;
  assert.deepEqual(wheelsUp({ gs: 12 }, now - 90 * M, now), { at: now + 8 * M, state: "TAXI", counted: true });
  assert.equal(wheelsUp({ gs: 0 }, now + 40 * M, now).at, now + 40 * M);
  assert.equal(wheelsUp({ gs: 0 }, now - 5 * M, now).at, now + 15 * M);
  assert.equal(wheelsUp({ gs: 0 }, now - 60 * M, now).counted, false, "parked an hour past its P-time");
  assert.equal(wheelsUp({ gs: 0 }, null, now).counted, false);
  const d = await offlineDside("ZDC");
  const g = (cs, dep, arr, route, lat, lon, gs, deptime) => ({ callsign: cs, latitude: lat, longitude: lon, groundspeed: gs, heading: 0, altitude: 400,
    flight_plan: { departure: dep, arrival: arr, route, aircraft_faa: "B738", altitude: "36000", deptime, flight_rules: "I" } });
  const pilots = [g("TAX", "KBWI", "KRDU", "TERPZ GVE TAQLE2", 39.175, -76.668, 9, "1350"), g("OLD", "KBWI", "KRDU", "TERPZ GVE TAQLE2", 39.175, -76.668, 0, "1100"),
    g("CLT", "KCLT", "KJFK", "KILNS HPW SIE CAMRN4", 35.214, -80.943, 9, "1400"), g("LANDED", "KBOS", "KDCA", "DCT", 38.85, -77.04, 0, "1400")];
  const run = (tools) => d.run({ pilots, controllers: [] }, { now, horizonMin: 30, cats: {}, tools });
  const r = run({}), by = Object.fromEntries(r.departures.map((x) => [x.cs, x]));
  assert.deepEqual(Object.keys(by).sort(), ["CLT", "OLD", "TAX"], "an arrival at the gate isn't a departure");
  assert.equal(by.OLD.counted, false);
  assert.ok(by.TAX.plan.length >= 2 && by.TAX.plan[0].from > by.TAX.offMin, "with approach first, then through the sectors");
  assert.equal(r.load[0].now, 0); assert.equal(r.load[0].in30, 2); assert.equal(r.load[0].dep.in30, 2);
  assert.deepEqual(r.load[0].who.map((w) => w.cs).sort(), ["CLT", "TAX"]);
  const off = run({ deps: false });
  assert.deepEqual([off.departures.length, off.load[0].peak], [0, 0], "switched off");
  const pf = (callsign, deptime) => ({ callsign, flight_plan: { ...pilots[0].flight_plan, deptime } });
  const feed = { pilots, controllers: [], prefiles: [pf("PRE", "1410"), pf("STALE", "1200"), pf("TAX", "1410")] };
  const look = (tools) => d.run(feed, { now, horizonMin: 30, cats: {}, tools }).departures.filter((x) => x.state === "PREFILE");
  assert.equal(look({}).length, 0, "prefiles are off unless asked for");
  const p = look({ prefiles: true, deps: false });
  assert.deepEqual(p.map((x) => [x.cs, x.offMin]), [["PRE", 20]], "not an old one, nor one already connected");
});
await t("ZDC split: altitude bands, the positions of the depictions, and when a split is worth it", () => {
  const geo = JSON.parse(readFileSync(new URL("../data/vzdc-sectors.geojson", import.meta.url))), areas = bandedAreas(geo);
  const real = [...new Set(areas.map((a) => a.num))].filter((n) => /^\d/.test(n)).sort();
  for (const s of SPLITS.ZDC) assert.deepEqual(s.positions.flatMap((p) => p.sectors).sort(), real, s.name + " covers every sector once");
  // The big area over southern Virginia: 12 at FL300 and up, 20 below; FL295 belongs to 20, not to nobody.
  const parked = (cs, lat, lon, fl) => ({ f: { callsign: cs, lat, lon, alt: fl, trend: 0, gs: 1, type: "B738", cleared: fl }, pr: { total: 500, pts: [{ d: 0, lat, lon }] } });
  const who = (fl) => loadForecast([parked("A", 37.0, -77.8, fl)], { areas, mine: null, inside: () => true }).slice(1).map((x) => x.name);
  assert.deepEqual([who(330), who(295), who(200)], [["12"], ["20"], ["20"]]);
  const plan = (a, b, c) => {                                                  // aircraft in 05 (ZDC32), 54 (ZDC12) and 59 (ZDC19 in the 3-way)
    const ships = [...Array(a)].map((_, i) => parked("A" + i, 38.9, -79.0, 350)).concat([...Array(b)].map((_, i) => parked("B" + i, 37.8, -74.8, 350)), [...Array(c)].map((_, i) => parked("C" + i, 39.1, -73.9, 350)));
    return splitPlan(ships, { areas, inside: () => true, splits: SPLITS.ZDC, limit: 10 });
  };
  const short = (p) => [p.options[p.pick].name, p.options.map((o) => o.rows.map((r) => r.peak)), p.still];
  assert.deepEqual(short(plan(3, 3, 3)), ["1 CTR", [[9], [3, 6], [3, 3, 3]], []]);
  assert.deepEqual(short(plan(5, 4, 4)), ["2-WAY", [[13], [5, 8], [5, 4, 4]], []]);
  assert.deepEqual(short(plan(2, 6, 6)), ["3-WAY", [[14], [2, 12], [2, 6, 6]], []]);
  assert.deepEqual(short(plan(12, 2, 2)), ["2-WAY", [[16], [12, 4], [12, 2, 2]], ["ZDC32"]], "a 3-way doesn't relieve ZDC32");
});
await t("vNAS restrictions: altitude, place, condition and class", () => {
  const al = (type, ...altitudes) => vnasAlt({ type, altitudes });
  assert.deepEqual(al("At", "12000"), { op: "at", fl: 120 }); assert.deepEqual(al("AtOrBelow", "FL320"), { op: "aob", fl: 320 });
  assert.equal(al("AtOrBelowDescendingTo", "FL280", "FL240").say, "AOB 280, DESCENDING 240");
  assert.deepEqual(al("AnyOf", "FL240", "FL260"), { op: "at", fl: 260, any: [240, 260], say: "AT 240 OR 260" });
  assert.equal(al("DescendingVia").op, "via"); assert.equal(al("Eastbound"), null); assert.equal(al("At", "APPROPRIATE"), null);
  const fx = (location) => vnasWhere({ type: "Fix", location });
  assert.deepEqual(fx("OZZZI"), { fix: "OZZZI" }); assert.deepEqual(fx("35NM FROM CAE"), { fix: "CAE", nm: 35, dir: "" });
  assert.deepEqual(fx("80NM S OF BNA"), { fix: "BNA", nm: 80, dir: "S" }); assert.deepEqual(fx("30NM WEST OF DEQUE"), { fix: "DEQUE", nm: 30, dir: "W" });
  assert.deepEqual(fx("75 NE EEN"), { fix: "EEN", nm: 75, dir: "NE" }); assert.equal(fx("somewhere nice"), null);
  assert.deepEqual(fx("GQO 30 DME"), { fix: "GQO", nm: 30, dir: "" }); assert.deepEqual(fx("20 NM FROM KSPI"), { fix: "KSPI", nm: 20, dir: "" });
  assert.deepEqual(fx("TROYZ or 40 NE BAL"), { fix: "TROYZ", or: [{ fix: "BAL", nm: 40, dir: "NE" }] }); assert.deepEqual(fx("GOOBY (5 prior to SHIGY)"), { fix: "GOOBY" });
  assert.deepEqual(fx("PWM APP BOUNDARY"), { bdry: true });
  for (const x of ["BETWEEN BENKY/TRTLL", "OVER AREA J", "N OF ENE-ALB LINE", "65 NM FROM KARR/KDKB", "20 NM N/NW/W JVL"]) assert.equal(fx(x), null, x);
  assert.deepEqual(al("AtOrBelow", "LUFL"), { op: "aob", fl: 180 });
  const c = vnasCondition;
  // How the other centers write a route.
  assert.deepEqual(c("ALB GDM V431 LOBBY").any, [["ALB", "GDM", "V431", "LOBBY"]]); assert.deepEqual(c("TONES RYYMN3").any, [["TONES", "RYYMN#"]]);
  assert.deepEqual(c("JANYS ROLLN2 or JANYS GEDDY ROLLN").any, [["JANYS", "ROLLN#"], ["JANYS", "GEDDY", "ROLLN"]]); assert.deepEqual(c("KKILR STAR").any, [["KKILR#"]]);
  assert.deepEqual(c("PNNTO.GRAYT/LAYKS STAR").any, [["PNNTO", "GRAYT#/LAYKS#"]]); assert.deepEqual(c("MSN..GARTT..JVL.JVL STAR").any, [["MSN", "GARTT", "JVL", "JVL#"]]);
  assert.deepEqual(c("TORRR HANBL3/LECTR3").any, [["TORRR", "HANBL#/LECTR#"]]); assert.deepEqual(c("HAR, PSB").any, [["HAR"], ["PSB"]]);
  assert.deepEqual(c("KSEA, KBFI").tests, [{ kind: "land", at: ["KSEA", "KBFI"] }]); assert.deepEqual(c("Below 10,000 ft").tests, [{ kind: "alt", up: false, fl: 100 }]);
  assert.deepEqual([c("UNABLE STAR").tests, c("UNABLE MUSCL STAR").tests], [[{ kind: "lacks", proc: "" }], [{ kind: "lacks", proc: "MUSCL#" }]]);
  for (const x of ["THROUGH TORGY GATE", "STARS ON", "HTO FROM E", "BTN. BGR R-038 & BGR R-146", "On/West of J190", "DFWT VIA LIT, BSKAT", "LAAYK, LVZ, E OF T291"]) assert.ok(c(x).rest && !c(x).any.length, x + " isn't a route");
  assert.deepEqual(c("GNDLF#, HOBBT#").any, [["GNDLF#"], ["HOBBT#"]]); assert.deepEqual(c("..IRQ.OSPRI#").any, [["IRQ", "OSPRI#"]]);
  for (const x of ["", "ALL", "DCT", "From ZTL 24", "From ZTL 32/34"]) assert.deepEqual([c(x).any, c(x).tests, c(x).rest], [[], [], ""], x);
  assert.deepEqual([c("Landing KFLO, KSAV, KHXD").tests, c("Landing KLUK, KHAO, I69, K62").tests[0].at, c("Landing KRDU").rest], [[{ kind: "land", at: ["KFLO", "KSAV", "KHXD"] }], ["KLUK", "KHAO", "I69", "K62"], ""]);
  assert.deepEqual(c("South of GRD").tests, [{ kind: "side", dir: "S", fix: "GRD" }]); assert.deepEqual(c("Overflying CLT").tests, [{ kind: "over", fix: "CLT" }]);
  assert.deepEqual(c("11,000 and above").tests, [{ kind: "alt", up: true, fl: 110 }]); assert.deepEqual(c("V115").any, [["V115"]]);
  assert.deepEqual([c("Q77 AOB FL230").any, c("Q77 AOB FL230").tests], [[["Q77"]], [{ kind: "alt", up: false, fl: 230 }]]);
  assert.deepEqual([c("Over and west of CLT from ZTL 31").tests, c("Over and west of CLT from ZTL 31").rest], [[{ kind: "side", dir: "W", fix: "CLT", over: true }], ""]);
  for (const x of ["Between J43 and J83", "East of CAE-CLT line", "From UNARM", "East of J83"]) assert.ok(c(x).rest, x + " is not fully understood");
  assert.deepEqual([vnasClass(["Jets"], "B738/L"), vnasClass(["Jets"], "AT72/L"), vnasClass(["Jets"], "ZZZZ"), vnasClass([], "ZZZZ"), vnasClass(["NonRnav"], "C172/U"), vnasClass(["NonRnav", "Jets"], "B738/L")],
    [true, false, null, true, true, false]);
});
await t("vNAS restrictions: which ones a flight has to meet", async () => {
  const R = (o) => ({ id: "x", route: "", applicableAirports: ["KSAV"], applicableFlows: [], applicableAircraftTypes: [], flightType: "Arrivals", owningFacilityId: "ZTL", owningSectorIds: ["22"],
    requestingFacilityId: "ZJX", requestingSectorIds: ["72"], altitudeRestriction: { type: "AtOrBelow", altitudes: ["FL230"] }, locationRestriction: { type: "Boundary" }, notes: [], ...o });
  // Southbound along 83W from 35N; the center ends at 32N; sector 22 is its southern part.
  const inC = (la) => la > 32, box = (s, n) => [[[s, -84], [s, -82], [n, -82], [n, -84]]];
  const f = (o = {}) => ({ callsign: "T", dep: "KTYS", arr: "KSAV", type: "B738/L", route: "ABCDE SAVVY", alt: 350, filed: 350, cleared: null, trend: 0, gs: 450, lat: 35, lon: -83,
    ahead: [{ name: "ABCDE", lat: 33, lon: -83 }, { name: "SAVVY", lat: 31, lon: -83 }], ...o });
  const run = (list, fl = f(), o = {}) => {
    fl.all = fl.ahead;
    const v = vnasRules({ artcc: "ZTL", restrictions: list, airportGroups: [{ name: "KSAV Sats", airportIds: ["KSVN"] }] }), pr = project(fl, (la) => inC(la));
    return { v, pr, hits: matchVnas(fl, pr, v.rules, { artcc: "ZTL", mine: null, inner: false, shapes: new Map([["22", box(31.9, 33)], ["06", box(34, 36)]]), artccAt: (la) => (inC(la) ? "ZTL" : "ZJX"),
      resolve: (n) => ({ GRD: [33, -82], WWW: [33, -84] })[n] || null, dest: [31, -83], ends: () => false, path: pr.pts, ...o }) };
  };
  const txt = (x) => x.hits.map((h) => [h.where, h.rule.op, h.rule.fl, !!h.extra.unsure]);
  assert.deepEqual(txt(run([R()])), [["BDRY", "aob", 230, false]]);
  assert.deepEqual(txt(run([R({ requestingFacilityId: "ZME" }), R({ owningSectorIds: ["06"] }), R({ applicableAirports: ["KATL"] }), R({ applicableAircraftTypes: ["Props"] }),
    R({ route: "OTHER#" }), R({ route: "East of GRD" }), R({ owningFacilityId: "ZJX" })])), [], "another center, sector, airport, class, route, side or owner");
  assert.deepEqual(txt(run([R({ route: "West of GRD" })])), [["BDRY", "aob", 230, false]]);
  assert.deepEqual(txt(run([R({ applicableAirports: ["KSAV Sats"] })], f({ arr: "KSVN" }))), [["BDRY", "aob", 230, false]]);
  // "A80 departures landing KSAV" isn't for a departure to anywhere else.
  const dep = (land) => R({ applicableAirports: ["KTYS"], flightType: "Departures", route: "Landing " + land });
  assert.deepEqual(txt(run([dep("KRDU")])), []); assert.deepEqual(txt(run([dep("KRDU, KSAV")])), [["BDRY", "aob", 230, false]]);
  // A condition we can't read: shown as unsure, and gives way to a rule without one.
  assert.deepEqual(txt(run([R({ route: "Between J43 and J83" })])), [["BDRY", "aob", 230, true]]);
  assert.deepEqual(txt(run([R({ route: "Between J43 and J83", altitudeRestriction: { type: "AtOrBelow", altitudes: ["FL270"] } }), R()])), [["BDRY", "aob", 230, false]]);
  // Runway flows become one line.
  const fl = run([["ATL WEST", "12000"], ["ATL EAST", "14000"]].map(([w, a]) => R({ applicableFlows: [w], locationRestriction: { type: "Fix", location: "ABCDE" }, altitudeRestriction: { type: "At", altitudes: [a] } })));
  assert.deepEqual([fl.hits.length, fl.hits[0].rule.say, fl.hits[0].rule.any], [1, "AT 140 (ATL EAST) OR AT 120 (ATL WEST)", [140, 120]]);
  // What can't be checked is counted, with the reason.
  const bad = run([R({ altitudeRestriction: { type: "Eastbound", altitudes: [] } }), R({ locationRestriction: { type: "Fix", location: "abeam the lake" } }), R({ altitudeRestriction: null }), R({ applicableAirports: ["MYSTERY SATS"] })]).v;
  assert.deepEqual([bad.rules.length, bad.skipped.map((x) => x.why), bad.noAlt], [0, ["direction of flight", "location not understood: abeam the lake", "airports not known: MYSTERY SATS"], 1]);
  // Airport groups named another way, and a group that only says "S46 Arrivals".
  const gr = (o, groups) => vnasRules({ artcc: "ZSE", airportGroups: groups.map(([name, airportIds]) => ({ name, airportIds })), restrictions: [R({ owningFacilityId: "ZSE", ...o })] }).rules.map((x) => [[...x.airports].sort(), x.cond.any]);
  assert.deepEqual(gr({ applicableAirports: ["DTW Satellites"] }, [["KDTW Sats", ["KYIP"]]]), [[["KYIP"], []]]);
  assert.deepEqual(gr({ applicableAirports: ["S46 Arrivals"], groupName: "Paine/Seattle Area Arrivals" }, [["Paine/Seattle Area Arrivals", ["KSEA", "KPAE"]]]), [[["KPAE", "KSEA"], []]]);
  assert.deepEqual(gr({ applicableAirports: ["P80 Arrivals"], groupName: "HHOOD#" }, [["HHOOD# STAR", ["KPDX"]]]), [[["KPDX"], [["HHOOD#"]]]]);
  assert.deepEqual(gr({ applicableAirports: ["S46 Arrivals"], route: "KSEA, KTCM" }, []), [[["KSEA", "KTCM"], []]]);
  assert.deepEqual(gr({ applicableAirports: ["DLH", "DLH SATS"] }, []), [[["DLH", "KDLH"], []]], "the part that is known");
  // Between our own sectors: one that is only low isn't for a flight high above it. No sector named: any of ours.
  const inn = R({ requestingFacilityId: "ZTL", requestingSectorIds: ["22"], owningSectorIds: ["06"], locationRestriction: null });
  const st = (k) => txt(run([inn], f(), { inner: true, strata: new Map([["06", k]]) })).length;
  assert.deepEqual([st("high"), st("low"), st("both")], [1, 0, 1]);
  assert.deepEqual(txt(run([R({ owningSectorIds: [] })])), [["BDRY", "aob", 230, false]]);
  // Either of two places; not on a STAR it can't take.
  const ei = R({ locationRestriction: { type: "Fix", location: "NOPEE or ABCDE" } });
  assert.deepEqual(txt(run([ei])), [["ABCDE", "aob", 230, false]]);
  const un = R({ route: "UNABLE STAR" });
  assert.deepEqual([txt(run([un])).length, txt(run([un]))[0][3], txt(run([un], f({ route: "ABCDE SAVVY SOOOP2" }))).length], [1, true, 0]);
  // Through the alert engine.
  const x = run([R()]), env = { artcc: "ZTL", mine: null, horizonMin: 30, inside: inC, vnas: () => x.hits };
  const al = loaAlerts(f(), x.pr, env);
  assert.deepEqual(al.map((a) => [a.cat, a.text, a.src[0]]), [["LOA", "BDRY AOB 230", "vNAS 22>ZJX 72"]]);
  assert.equal(loaAlerts(f({ cleared: 230 }), x.pr, env).length, 0);
});
await t("helper: neighbors opening and closing, without false alarms on one missed update", () => {
  const c = (cs, id, ...sec) => ({ artccId: id, vatsimData: { callsign: cs }, positions: sec.map((x) => ({ isActive: true, eramData: { sectorId: x } })) });
  const w = new Set(["ZJX", "ZMA"]), st = (...l) => staffing(l, w, "ME_CTR"), o = (now) => ({ artcc: "ZJX", now, heading: () => 6 });
  let r = staffChanges(null, st(c("MIA_66_CTR", "ZMA", "66"), c("ME_CTR", "ZJX", "78"), c("ATL_CTR", "ZTL", "5")), o(0));
  assert.equal(r.notices.length, 0); assert.deepEqual([...r.state.known.keys()], ["MIA_66_CTR"]);
  r = staffChanges(r.state, st(), o(15000)); assert.equal(r.notices.length, 0);
  const back = staffChanges(r.state, st(c("MIA_66_CTR", "ZMA", "66", "2")), o(30000));
  assert.equal(back.notices[0].text, "MIA_66_CTR NOW WORKS (SECTORS 02 66)");
  r = staffChanges(r.state, st(c("JAX_66_CTR", "ZJX", "66")), o(80000));
  assert.deepEqual(r.notices.map((x) => x.text), ["JAX_66_CTR OPENED (SECTOR 66)", "MIA_66_CTR CLOSED (SECTOR 66): NOBODY LEFT AT ZMA, 6 AIRCRAFT HEADED THERE"]);
});
await t("helper: emergency codes, off route, disconnects", () => {
  const ours = () => true, all = [[25, -83], [28, -83], [31, -83], [34, -83], [37, -83]].map(([lat, lon], i) => ({ name: "P" + i, lat, lon }));
  const f = (o) => ({ ...ship({ all, hdg: 0 }), route: "R", ...o }), on = new Map(), go = (o, now = 0) => oddAlerts([f(o)], { ours, on, now }).map((a) => a.text);
  assert.deepEqual(go({ code: "7700" }), ["SQUAWKING 7700 EMERGENCY"]);
  assert.deepEqual(go({ lon: -83.05 }), []);
  assert.deepEqual(go({ lon: -82, hdg: 90 }), ["51 NM OFF FILED ROUTE"]);
  assert.deepEqual(go({ lon: -82, hdg: 341 }), [], "direct to a later fix");
  assert.deepEqual(go({ lon: -82, hdg: 90 }, 6 * 60000), [], "said for five minutes");
  assert.deepEqual(oddAlerts([f({ lon: -82, hdg: 90 })], { ours }), [], "never seen on it: rerouted without an amendment");
  let d = disconnects(null, [{ callsign: "A", alt: 350, near: 300, ours: true }, { callsign: "B", alt: 20, near: 4, ours: true }], new Set(["A", "B"]), 0);
  d = disconnects(d.state, [], new Set(), 15000); assert.equal(d.notices.length, 0);
  d = disconnects(d.state, [], new Set(), 45000); assert.deepEqual(d.notices.map((x) => x.text), ["A DISCONNECTED AT 350"]);
});
await t("helper: frequency check says nothing it doesn't know", () => {
  const go = (l, o = {}) => freqAlerts([ship({})], { mine: 133.5, of: () => l }, { ours: () => true, since: () => 5, gone: () => 0, ...o }).map((a) => a.text);
  assert.deepEqual(go(null), []); assert.deepEqual(go([133.5]), []);
  assert.deepEqual(go([122.8]), ["IN YOUR AIRSPACE, ON UNICOM"]); assert.deepEqual(go([128.1]), ["IN YOUR AIRSPACE, ON 128.100"]);
  assert.deepEqual(go([128.1], { since: () => 1 }), [], "just came in");
  assert.deepEqual(go([133.5], { ours: () => false, gone: () => 30 }), ["LEFT YOUR AIRSPACE, STILL ON YOUR FREQUENCY"]);
});
await t("helper: what to say, the briefing and the order", () => {
  const us = { artcc: "ZJX", sector: "78" };
  assert.equal(coordScript({ cat: "LOA", cs: "DAL1167", to: "ZMA", alt: 350, cleared: 310 }, us), "MIAMI CENTER, JACKSONVILLE SECTOR 78, APREQ DAL1167 AT FL310");
  assert.equal(coordScript({ cat: "RTE", cs: "DAL1", to: "ZJX", via: "DEEDA" }, { artcc: "ZTL", sector: "" }), "JACKSONVILLE CENTER, ATLANTA CENTER, APREQ DAL1 AS FILED VIA DEEDA");
  assert.equal(coordScript({ cat: "LOA", cs: "X", to: "" }, us), "");
  const b = briefing({ now: Date.UTC(2026, 11, 19, 1, 5), artcc: "ZJX", scope: "SECTORS 78", freq: "133.500", staff: new Map([["MIA_66_CTR", { artcc: "ZMA", sectors: ["66"] }]]),
    streams: [{ text: "MCO VIA GRNCH 20 MIT", startAt: 0, stopAt: 3600e3, to: "F11", active: true }], alerts: [{ cs: "A", text: "B" }], holds: [{ cs: "C", fix: "OMN", efc: "0130" }], load: [], notices: [] });
  for (const x of ["ZJX SECTORS 78 133.500 - RELIEF BRIEFING 0105Z", "ZMA: MIA_66_CTR 66", "MCO VIA GRNCH 20 MIT 0000-0100 F11", "C OMN EFC 0130", "OPEN ITEMS (1)"]) assert.ok(b.includes(x), x);
  assert.deepEqual(rank([{ cs: "late", act: 12, status: "due" }, { cs: "check", act: 0, status: "verify" }, { cs: "due", act: 4, status: "due" }, { cs: "7700", act: 0, status: "due", top: true }]).map((a) => a.cs), ["7700", "due", "check", "late"]);
});

await t("recorded event: the real tables and routes, and a bearable number of alerts", async () => {
  const ev = eventData("debriefs/kmco-halloween-fno-2026-10-09.html"), T0 = Date.parse(ev.t0);
  const d = await offlineDside("ZJX", [{ id: "n1", requesting: "F11", providing: "ZJX", restriction: "MCO VIA ZJAYX 20 MIT", startAt: T0, stopAt: T0 + 6 * 3600e3 }]);
  const texts = new Set(); let sum = 0, n = 0;
  for (let m = 60; m <= 300; m += 5) {
    const r = d.run(feedAt(ev, m), { now: T0 + m * 60000, mine: null, horizonMin: 15, cats: { DV: false } });
    sum += r.alerts.length; n++; r.alerts.forEach((a) => texts.add(a.text));
  }
  assert.ok(texts.has("ELITE AT 260") && texts.has("ISSZZ AT 290"));
  assert.ok([...texts].some((x) => /^ZJAYX: \d+ NM BEHIND \S+, NEED 20$/.test(x)));
  assert.ok(sum / n < 10, "average " + sum / n);
  const one = { callsign: "JBU1", latitude: 30.6, longitude: -82, groundspeed: 450, heading: 200, altitude: 35000,
    flight_plan: { departure: "KJFK", arrival: "KRSW", route: "CAPOH PIE PUMPP2", aircraft_faa: "A320", altitude: "35000", flight_rules: "I" } };
  const pie = d.run({ pilots: [one], controllers: [] }, { now: T0, horizonMin: 30 }).alerts;
  assert.ok(pie.some((a) => a.text === "PIE AOB 270" && a.src.some((x) => /^ZMA-ZJX-LOA/.test(x))), JSON.stringify(pie));
  const mine = d.run(feedAt(ev, 180), { now: T0 + 180 * 60000, mine: ["88"], horizonMin: 15 });
  assert.equal(mine.alerts.filter((a) => a.cat === "LOA").length, 0);
});
console.log(`test-dside: ${passed} passed`);
