#!/usr/bin/env node
// Tests for shared/ntml-engine.js and shared/ntml-core.js (NTML simulation). Run: node scripts/test-ntml.mjs
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const E = require("../shared/ntml-engine.js");
const C = require("../shared/ntml-core.js");

let failed = 0;
function eq(got, want, msg) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  if (!ok) { failed++; console.error("FAIL:", msg, "\n  got ", JSON.stringify(got), "\n  want", JSON.stringify(want)); }
  else console.log("ok:", msg);
}

const T0 = Date.UTC(2026, 11, 18, 16, 0);           // 1600Z
const at = (hhmm) => Date.UTC(2026, 11, 18, +hhmm.slice(0, 2), +hhmm.slice(2));
const ctx = (fac, now = T0, extra = {}) => ({ fac, pos: "TMU01", oi: fac === "DCC" ? "PH" : "MM", now, ...extra });

function rstn(f, extra = {}) {
  return { kind: "RSTN", req: "ZDC", prov: "ZAU", startAt: at("1700"), endAt: at("1900"), f: { type: "MIT", ...f }, ...extra };
}

// ---------------- approval rules (6.3.2.4)
const R = (req, prov, f) => ({ req, prov, f: { type: "MIT", ...f } });
eq(E.needsApproval(R("ZDC", ["ZAU"], { value: "30" }), "ZDC"), true, "center-center MIT 30 needs approval");
eq(E.needsApproval(R("ZDC", ["ZAU"], { value: "10" }), "ZDC"), false, "MIT 10 no approval");
eq(E.needsApproval(R("ZDC", ["ZAU"], { value: "10", spd: "250" }), "ZDC"), true, "MIT 10 + speed needs approval");
eq(E.needsApproval(R("ZDC", ["ZAU"], { value: "", qual: "PER STRAT" }), "ZDC"), false, "blank + qualifier no approval");
eq(E.needsApproval(R("ZDC", ["N90"], { value: "20" }), "ZDC"), true, "N90 counts as center");
eq(E.needsApproval(R("PCT", ["ZDC"], { value: "40" }), "PCT"), false, "TRACON requester no approval");
eq(E.needsApproval(R("ZDC", ["ZAU"], { type: "TXT" }), "ZDC"), true, "TXT center-center needs approval");
eq(E.needsApproval(R("PCT", ["ZDC"], { type: "STOP" }), "PCT"), true, "STOP needs approval any pair");
eq(E.needsApproval(R("ZDC", ["ZDC"], { type: "STOP" }), "ZDC"), false, "STOP on self no approval");
eq(E.needsApproval(R("ZDC", ["ZAU"], { type: "STOP" }), "ZAU"), false, "provider submits STOP on itself");
eq(E.needsApproval(R("ZDC", ["ZAU"], { value: "40" }), "DCC"), false, "DCC never needs approval");

// ---------------- coordination: approval path
{
  const eng = E.createNtmlEngine();
  const r1 = eng.apply({ type: "submit", entry: rstn({ value: "30", apt: "ORD", via: "WOODS", dir: "A", ac: "JETS", cause: "WX:Thunderstorms" }) }, ctx("ZDC"));
  eq([r1.ok, r1.appr, r1.st], [true, true, "coord"], "submit needs approval");
  const e = eng.get(r1.id);
  eq(C.entryLines(e), ["ORD Arivl via WOODS 30 Mit JETS", "1700-1900, WX:Thunderstorms,", "ZDC:ZAU, RSTN: REQ"], "RSTN text (Exhibit 6-15)");
  eq(C.iconFor(e, "ZAU"), "!", "provider must act");
  eq(C.iconFor(e, "ZDC"), "?", "requester coordinating");
  eq(C.statusFor(e, "ZAU"), "ZAU: !", "status ! for local provider");
  eq(C.statusFor(e, "ZDC"), "ZAU: ?", "status ? for requester");
  eq(C.pendingCounts(eng.entries(), "ZAU", { now: T0 }), [1, 1], "ZAU pending 1/1");
  eq(C.pendingTallies(eng.entries(), "ZAU"), { awaiting: 0, onMe: 1 }, "proposed RSTNs on me");
  eq(eng.apply({ type: "log", ids: [r1.id] }, ctx("ZDC")).refused, [r1.id], "can't log during coordination");
  eq(eng.apply({ type: "approve", id: r1.id }, ctx("ZAU")).error, "dcc_only", "approve DCC only");
  eng.apply({ type: "accept", id: r1.id }, ctx("ZAU"));
  eq(e.st, "coord", "still coordinating until DCC approves");
  eq(C.iconFor(e, "DCC"), "!", "DCC must act once all accepted");
  eq(eng.apply({ type: "approve", id: r1.id }, ctx("DCC", at("1612"), { pos: "99" })).ok, true, "DCC approves");
  eq(C.rstnLine3(e), "ZDC:ZAU, RSTN: APVD 1612/DCC:99/PH", "APVD line");
  eq(C.iconFor(e, "ZDC"), "ok", "approved icon");
  eng.apply({ type: "log", ids: [r1.id] }, ctx("ZDC", at("1613")));
  eq(C.logRows(eng.entries(), "ZDC", { now: at("1613") }).length, 1, "logged into ZDC log");
  eq(C.pendingCounts(eng.entries(), "ZDC", { now: T0 })[0], 0, "out of ZDC pending");
  // GI feed
  const items = C.activeItems(eng.entries(), at("1613"));
  eq(items.map((i) => [i.state, i.artccs, i.text]), [["future", ["ZDC", "ZAU"], "ORD Arivl via WOODS 30 Mit JETS 1700-1900, WX:Thunderstorms ZDC:ZAU"]], "active item future");
  eq(C.activeItems(eng.entries(), at("1730"))[0].state, "active", "active in window");
  // cancel goes through coordination
  const c = eng.apply({ type: "submit", entry: { ...rstn({ value: "30", apt: "ORD", via: "WOODS", dir: "A", ac: "JETS", cause: "WX:Thunderstorms" }), act: "cancel", orig: r1.id } }, ctx("ZDC", at("1720")));
  eq(c.st, "coord", "cancel coordinates");
  eq(C.entryLines(eng.get(c.id))[0], "CANCEL ORD Arivl via WOODS 30 Mit JETS", "CANCEL prefix");
  eng.apply({ type: "accept", id: c.id }, ctx("ZAU", at("1721")));
  eng.apply({ type: "approve", id: c.id }, ctx("DCC", at("1722")));
  eq(!!e.cxl, true, "approved cancel ends original");
  eq(C.activeItems(eng.entries(), at("1723")).map((i) => i.state), ["cancelled"], "cancelled item");
}

// ---------------- no approval, provider accept / force / override
{
  const eng = E.createNtmlEngine();
  const r = eng.apply({ type: "submit", entry: rstn({ value: "25", via: "WHITE", ac: "PROPS", qual: ["NO STACK", "NO PARALLEL"], cause: "WX:Thunderstorms" }, { req: "ZTL", prov: "BHM", startAt: at("1654"), endAt: at("1800") }) }, ctx("ZTL"));
  const e = eng.get(r.id);
  eq(C.entryLines(e), ["EnRte via WHITE 25 Mit PROPS NO STACK NO PARALLEL", "1654-1800, WX:Thunderstorms,", "ZTL:BHM, RSTN:"], "Log 6-1 MIT text");
  eng.apply({ type: "force", id: r.id }, ctx("ZTL"));
  eq([e.st, C.rstnLine3(e)], ["apvd", "ZTL:BHM, RSTN: (OV: BHM)"], "force accept OV");
}
{
  const eng = E.createNtmlEngine();
  const r = eng.apply({ type: "submit", entry: rstn({ type: "STOP", via: "WHITE", apt: "ATL" }, { req: "ZME", prov: "ZTL", startAt: at("1608"), endAt: at("2030") }) }, ctx("ZME"));
  const e = eng.get(r.id);
  eq(C.rstnLine1(e), "STOP: ZTL to ATL via WHITE", "STOP line 1");
  eq(e.appr, true, "STOP needs approval");
  eng.apply({ type: "approve", id: r.id }, ctx("DCC", at("1609"), { pos: "14" }));
  eq(C.rstnLine3(e), "ZME:ZTL, STOP: APVD 1609/DCC:14/PH (OV: ZTL)", "STOP override by DCC");
  const s2 = eng.apply({ type: "submit", entry: rstn({ type: "STOP", apt: "ATL" }, { req: "ZTL", prov: "", startAt: at("1608"), endAt: at("1630") }) }, ctx("ZTL"));
  eq([s2.st, !!eng.get(s2.id).logged.ZTL], ["direct", true], "self STOP bypasses into log");
}

// ---------------- withdraw / disapprove / passback / DCC
{
  const eng = E.createNtmlEngine();
  const r = eng.apply({ type: "submit", entry: rstn({ value: "30", via: "J64" }) }, ctx("ZDC"));
  const m = eng.apply({ type: "submit", entry: { ...rstn({ value: "20", via: "J64" }), act: "modify", orig: r.id } }, ctx("ZDC"));
  eq([eng.get(r.id).st, eng.get(m.id).act, C.entryLines(eng.get(r.id))[0]], ["wd", "initiate", "WITHDRAWN: EnRte via J64 30 Mit"], "withdraw on modify");
  eng.apply({ type: "disapprove", id: m.id }, ctx("DCC", at("1614"), { pos: "99" }));
  eq([C.entryLines(eng.get(m.id))[0], C.rstnLine3(eng.get(m.id))], ["DISAPPROVED: EnRte via J64 20 Mit", "ZDC:ZAU, RSTN: 1614/DCC:99/PH"], "disapproved text");
  const d = eng.apply({ type: "submit", entry: rstn({ value: "40", via: "J80" }) }, ctx("DCC"));
  eq([eng.get(d.id).st, C.rstnLine3(eng.get(d.id)), C.iconFor(eng.get(d.id), "ZAU")], ["apvd", "ZDC:ZAU, RSTN:", ""], "DCC entry auto approved, blank icon");
  eq(eng.apply({ type: "submit", entry: { ...rstn({ value: "15", via: "J80" }, { req: "", prov: "ZOB" }), passbackOf: d.id } }, ctx("ZAU")).ok, true, "passback by provider");
  eq(eng.apply({ type: "submit", entry: rstn({ value: "40", via: "J80" }) }, ctx("DCC")).error, "duplicate_overlap", "duplicate overlap refused");
}

// ---------------- other kinds' text
{
  const eng = E.createNtmlEngine();
  const add = (entry, c = ctx("ZTL")) => eng.get(eng.apply({ type: "submit", entry }, c).id);
  eq(C.entryText(add({ kind: "MISC", local: true, startAt: at("1605"), endAt: at("1800"), f: { sub: "VIP", remarks: "VIP movement from AFB" } })),
    "LCL VIP: 1605-1800 VIP movement from AFB", "MISC local VIP");
  eq(C.entryText(add({ kind: "DELAY", f: { dtype: "A", fac: "ZTL", apt: "ATL", rows: [{ sign: "+", len: "15", time: "1610", n: "30" }, { sign: "+", len: "30", time: "1610", n: "85" }], cause: "EQ:FAA" } })),
    "ZTL A/D to ATL, +15/1610/30 ACFT, +30/1610/85 ACFT EQ:FAA", "arrival delay");
  eq(C.entryText(add({ kind: "DELAY", f: { dtype: "D", apt: "ATL", rows: [{ sign: "-", len: "15", time: "1440" }], cause: "EQ:FAA" } })),
    "ATL Out of D/D at 1440, -15/1440 EQ:FAA", "out of departure delay");
  eq(C.entryText(add({ kind: "DELAY", f: { dtype: "A", fac: "ZTL", apt: "ORL", rows: [{ sign: "+", len: "Holding", time: "1000" }, { sign: "+", len: "15", time: "1010" }] } })),
    "ZTL Holding to ORL at 1000, A/D +15/1010", "holding delay");
  eq(C.entryText(add({ kind: "RWY", at: at("1613"), f: { apt: "ATL", wx: "VMC", arr: "08L/09R/10", dep: "27L", strat: "126", dyn: "126", adr: "120" } })),
    "ATL VMC ARR:08L/09R/10 DEP:27L AAR(Strat/Dyn):126/126 ADR:120  (updated at 1613 by ZTL)", "RWY text");
  eq(C.entryText(add({ kind: "RWY", at: at("2004"), f: { apt: "BWI", arr: "33L- SINGLE RWY", dep: "10", strat: "36", dyn: "28", adj: "SFC CGSTN", adr: "20" } }, ctx("DCC"))),
    "BWI VMC ARR:33L- SINGLE RWY DEP:10 AAR(Strat/Dyn):36/28 ADJ:Airport Surface Congestion ADR:20  (updated at 2004 by DCC)", "RWY with ADJ (Exhibit 7-1)");
  eq(C.entryText(add({ kind: "ICE", at: at("1614"), f: { apt: "DEN", status: "In" } })), "DEN in deicing at 1614", "ICE");
  eq(C.entryText(add({ kind: "SWAP", at: Date.UTC(2008, 10, 4, 16, 19), f: { facility: "ZTL", fix: "J21", route: "Usable", until: "1900" } })),
    "ZTL Entered SWAP J21 usable at 11 04 2008 1619 until 1900", "SWAP");
  eq(C.entryText(add({ kind: "SUA", startAt: Date.UTC(2008, 10, 4, 16, 19), ufa: true, f: { name: "P56A", facility: "ZTL", low: "000", high: "180" } })),
    "P56A active NOV 04, 2008 1619 - UFA  ALTS 000-180", "SUA");
  eq(C.entryText(add({ kind: "PIREP", f: { ov: "ABC-DEF120020", tm: "1615", fl: "410", tp: "UNKN" } })),
    "PIREP UA OV:ABC-DEF120020 TM:1615 FL:410 TP:UNKN", "PIREP");
  eq(C.entryText(add({ kind: "EQ", startAt: Date.UTC(2009, 3, 14, 20, 5), ufa: true, f: { facility: "DCC", ocl: true, oclType: "ATC Temporary Tower", outage: "Communication", equip: "ARTS", status: "OTS", rlsd: true, techOps: true, notifiedBy: "MIKE" } }, ctx("DCC"))),
    "EQ: DCC ATC Temporary Tower Trigger- Communication/ARTS OTS/ Rlsd to Maint From Apr 14, 2009 2005-UFA, Tech Ops Notified:MIKE", "EQ (Exhibit 7-1)");
  eq(C.entryText(add({ kind: "SISO", f: { name: "Mike McGrath", oi: "MM", pos: "TMU01", action: "on" } })), "Mike McGrath (MM) On duty position TMU01", "SISO");
  const rw = eng.entries().find((e) => e.kind === "RWY");
  eng.apply({ type: "edit", id: rw.id, entry: { f: { ...rw.f, dyn: "120" } } }, ctx("ZTL"));
  eq(C.entryText(rw).endsWith(" (E)"), true, "edited (E)");
  const sent = add({ kind: "MISC", f: { sub: "General", remarks: "hello" }, send: { fac: ["ZDC"] } });
  eq([C.inPending(sent, "ZDC", []), C.inPending(sent, "ZAU", []), C.inPending(sent, "ZAU", C.parseSubs("ZTL NOTIFY: OTHER"))], [true, false, true], "send to + subscription");
}

// ---------------- validation
eq(C.validate("RSTN", { type: "MIT", value: "" }, { req: "ZDC", prov: "ZAU", start: "1700", end: "" }),
  ["End Time is a required field.", "Airport or via NAS ELEMENT is a required field.", "Minutes/Miles in trail must be > 0"], "RSTN validation");
eq(C.validate("DELAY", { dtype: "D", apt: "ATL", rows: [{ len: "Holding" }] }, {}), ["Holding can only be used for Arrival Delay entries"], "holding only arrival");
eq(C.validate("DELAY", { dtype: "A", fac: "ZTL", apt: "ATL", rows: [{ len: "20" }] }, {}), ["Delay Length MUST be 0 - 600 (15 min increments) or the value Holding"], "delay length");
eq(C.myEntryName("RSTN", { type: "MIT", apt: "ATL", via: "WHITE" }, { req: "ZDC", prov: "IAD", start: "1500", end: "1600" }), "MIT_ZDC/IAD 1500-1600 ATL WHITE", "MyEntry name");
eq(C.myEntryName("DELAY", {}, {}, Date.UTC(2009, 2, 10, 23, 42)), "DELAYS_03_10_09_2342", "MyEntry delay name");
eq(E.artccsOf({ req: "ZDC", prov: ["N90"], f: { apt: "ATL/KORD" } }), ["ZDC", "ZNY", "ZTL", "ZAU"], "artccs of restriction");

if (failed) { console.error(`\n${failed} failed`); process.exit(1); }
console.log("\nall passed");
