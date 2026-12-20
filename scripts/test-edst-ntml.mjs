// node scripts/test-edst-ntml.mjs
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { ntmlRows, entryCovers, inMySector, entrySig } from "../shared/edst-ntml.js";
import { parseRestriction } from "../shared/dside-ntml.js";

const T = Date.UTC(2026, 11, 14, 0, 0), H = 3600e3;
const row = (text, pair, o = {}) => {
  const [requesting, providing] = pair.split(":"), r = { id: text + pair, requesting, providing, restriction: text, startAt: T, stopAt: T + 3 * H, ...o };
  return { raw: `13/2359 ${text} 0000-0300 ${pair}`, ...r };
};
const go = (items, seen, now = T + 60e3, codes = ["ZJX"]) => ntmlRows(items, codes, seen, now);

// Providing alerts, requesting is only listed, others are left out.
let seen = {};
const A = row("RSW via TYNEE 25 MIT", "ZMA:ZJX"), B = row("ATL via ERLIN 20 MIT", "ZJX:ZMA"), C = row("JFK via CAMRN 20 MIT", "N90:ZNY");
let r = go([B, A, C], seen);
assert.deepEqual(r.rows.map((x) => [x.role, x.unread, x.active]), [["prov", true, true], ["req", false, true]]);
assert.equal(r.unread, 1); assert.equal(r.fresh, 1);
r = go([A], seen);
assert.equal(r.unread, 1, "flashes until acknowledged"); assert.equal(r.fresh, 0, "chimes once");
seen[r.rows[0].sig].ack = 1;
assert.equal(go([A], seen).unread, 0);
// An identical repost (other id and entry time) is the same entry; another day is a new one.
assert.equal(go([{ ...A, id: "x", raw: A.raw.replace("13/2359", "14/0001") }], seen).unread, 0);
assert.notEqual(entrySig(A), entrySig({ ...A, startAt: T + 24 * H }));
// The hub cutting an entry short where the next one starts isn't news.
assert.equal(go([{ ...A, stopAt: T + H }], seen).unread, 0);
// Changed miles, and changed times.
r = go([row("RSW via TYNEE 15 MIT", "ZMA:ZJX")], seen, T + 120e3);
assert.equal(r.unread, 1); assert.equal(r.rows[0].was, "RSW VIA TYNEE 25 MIT");
r = go([{ ...row("RSW via TYNEE 15 MIT", "ZMA:ZJX", { stopAt: T + 5 * H }), raw: "14/0100 RSW via TYNEE 15 MIT 0000-0500 ZMA:ZJX" }], seen, T + 180e3);
assert.equal(r.unread, 1); assert.equal(r.rows[0].was, "0000-0300");
// Ended entries go, and are forgotten later.
assert.equal(go([A], seen, T + 4 * H).rows.length, 0);
go([], seen, T + 20 * H);
assert.deepEqual(seen, {});
// An approach position goes by its own facility too; not started yet = not active.
r = go([row("ATL 20 MIT", "ZTL:A80", { startAt: T + H })], {}, T, ["A80", "ZTL"]);
assert.equal(r.rows[0].role, "prov"); assert.equal(r.rows[0].active, false);
assert.equal(go([A], {}, T, []).rows.length, 0);

// Aircraft and sectors.
const p = parseRestriction("RSW via TYNEE 25 MIT");
assert.equal(entryCovers(p, { arr: "KRSW", dep: "KATL", route: ["AMG", "TYNEE4"] }), true);
assert.equal(entryCovers(p, { arr: "KMCO", dep: "KATL", route: ["TYNEE"] }), false);
assert.equal(entryCovers(p, { arr: "KRSW", dep: "KATL", route: ["SHFTY"] }), false);
assert.equal(entryCovers(parseRestriction("CLT DEPS TO MCO CFR"), { arr: "KMCO", dep: "KCLT", route: [] }), true);
assert.equal(entryCovers(parseRestriction("CLT DEPS TO MCO CFR"), { arr: "KMCO", dep: "KATL", route: [] }), false);
assert.equal(entryCovers(parseRestriction("ATL GROUND STOP"), { arr: "KATL", route: [] }), false);
const sq = { features: [{ properties: { id: "ZJX05", artcc: "ZJX", sector: "05" }, geometry: { type: "Polygon", coordinates: [[[-82, 29], [-80, 29], [-80, 31], [-82, 31], [-82, 29]]] } }] };
const fx = { TYNEE: [[30, -81]] };
assert.equal(inMySector(p, "ZJX", ["5"], fx, [sq]), true);
assert.equal(inMySector(p, "ZJX", ["6"], fx, [sq]), false);
assert.equal(inMySector(p, "ZTL", ["5"], fx, [sq]), false);
// The real sector file: TYNEE isn't in ZJX; a fix in the middle of a ZJX sector is.
const real = JSON.parse(readFileSync(new URL("../data/artcc-sectors-high.geojson", import.meta.url), "utf8"));
const all = real.features.filter((f) => f.properties.artcc === "ZJX").map((f) => f.properties.sector);
assert.equal(inMySector(p, "ZJX", all, { TYNEE: [[26.797, -82.284]] }, [real]), false);
assert.equal(inMySector(p, "ZJX", all, { TYNEE: [[30.5, -82.5]] }, [real]), true);
console.log("edst-ntml ok");
