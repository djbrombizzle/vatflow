// Tropo virtual airline logic (tropo/tropo-core.js) and the built data in tropo/data/.
import fs from "node:fs";
import {
  distNm, bearing, arcPoints, fmtMoney, fmtDuration, timeAgo, blockMinutes, flightPay, airfare,
  pilotStats, filterFlights, paginate, groupPairs, sortRows, equipType, liveImports, airlinePrice, hubPrice, starterAirline, starterRatings, airlineCategory, expandLegs,
  payYear, payRate, captainProgress, PAY_YEARS, CAPTAIN_FLIGHTS,
} from "../tropo/tropo-core.js";
import { PAY_GROUPS, LIVE_SAMPLE, EQUIP, GRANTS } from "../tropo/tropo-data.js";

const load = n => JSON.parse(fs.readFileSync(new URL(`../tropo/data/${n}.json`, import.meta.url), "utf8"));
const AIRPORTS = Object.fromEntries(Object.entries(load("airports")).map(([icao, [name, city, country, lat, lon]]) => [icao, { icao, name, city, country, lat, lon }]));
const AIRCRAFT = Object.fromEntries(Object.entries(load("aircraft")).map(([type, [name, cat, kt, range]]) => [type, { type, name, cat, kt, range }]));
const AIRLINES = load("airlines").airlines;

let passed = 0;
function assert(c, m) { if (!c) throw new Error("FAIL: " + m); passed++; }

const atl = AIRPORTS.KATL, mia = AIRPORTS.KMIA;
assert(Math.abs(distNm(atl, mia) - 517) < 5, "KATL-KMIA is about 517 nm");
assert(Math.abs(bearing(atl, mia) - 158) < 4, "KATL to KMIA is south-southeast");
const pac = arcPoints(AIRPORTS.KLAX, { lat: 35.55, lon: 139.78 }, 16);
assert(pac.every((p, i) => !i || Math.abs(p[1] - pac[i - 1][1]) < 180), "a Pacific crossing has no jump across the date line");
assert(pac.at(-1)[1] < -180, "its longitudes run past -180 instead");

assert(fmtMoney(2403.48) === "$2,403.48" && fmtMoney(-600) === "-$600.00", "money");
assert(fmtDuration(89) === "1h 29m" && fmtDuration(39) === "39m" && fmtDuration(60) === "1h 00m", "durations");
const now = 1e12;
assert(timeAgo(now - 5 * 86400000, now) === "5 days ago" && timeAgo(now - 8 * 86400000, now) === "1 week ago" && timeAgo(now - 5000, now) === "just now", "time ago");
assert(blockMinutes(450, 450) === 78, "block time adds 18 minutes to the cruise leg");
assert(flightPay(90, 64) === 96, "pay is hourly on block time");
assert(airfare(1000) === 85, "airfare");

const fl = [
  { airline: "DAL", dep: "KATL", arr: "KMIA", type: "A321", minutes: 90, distNm: 517, landingRate: -100, status: "Accepted" },
  { airline: "AAL", dep: "KMIA", arr: "KJFK", type: "A321", minutes: 150, distNm: 950, landingRate: -300, status: "Accepted" },
  { airline: "DAL", dep: "KJFK", arr: "KATL", type: "B752", minutes: 120, distNm: 660, landingRate: -900, status: "Rejected" },
];
const s = pilotStats(fl);
assert(s.flights === 2 && s.hours === 4 && s.nm === 1467 && s.avgLanding === -200, "stats count accepted flights only");
assert(pilotStats([]).avgLanding === null, "no flights: no landing rate");
assert(filterFlights(fl, { airline: "DAL" }).length === 2, "filter by airline");
assert(filterFlights(fl, { dep: "mia, jfk" }).length === 2, "departure list takes 3-letter codes, any case");
assert(filterFlights(fl, { arr: "KATL", status: ["Accepted"] }).length === 0, "status filter");
assert(filterFlights(fl, {}).length === 3, "no filters keeps everything");

const p = paginate([1, 2, 3, 4, 5], 9, 2);
assert(p.page === 3 && p.pages === 3 && p.rows.join() === "5" && p.from === 5 && p.to === 5, "page past the end clamps to the last page");
assert(paginate([], 1, 10).from === 0, "empty list");

// Global pay scale: pay year from hours, seat per tier from flights.
assert(payYear(0) === 1 && payYear(99.9) === 1 && payYear(100) === 2 && payYear(450) === 5 && payYear(99999) === PAY_YEARS, "one pay year per 100 hours, up to year 20");
assert(payRate(484, "Captain", 20) === 485 && payRate(484, "Captain", 1) === 435 && payRate(484, "Captain", 5) === 445, "Captain: 90% in year 1 to 100% in year 20, to the nearest $5");
assert(payRate(484, "First Officer", 1) === 165 && payRate(484, "First Officer", 2) === 230 && payRate(484, "First Officer", 20) === 330, "First Officer: half in year 1, 70% in year 2, 68% of Captain at the top");
for (const seat of ["Captain", "First Officer"]) for (const g of PAY_GROUPS) for (let y = 2; y <= PAY_YEARS; y++) {
  if (payRate(g.top, seat, y) < payRate(g.top, seat, y - 1)) throw new Error(`pay falls in year ${y}: ${g.name} ${seat}`);
}
assert(PAY_GROUPS.every(g => payRate(g.top, "First Officer", 20) < payRate(g.top, "Captain", 1)), "a Captain always earns more than a First Officer on the same aircraft");
const tierOf = t => ({ CRJ9: "Regional", A320: "Narrowbody", B77W: "Widebody" })[t];
const log = [...Array(25).fill({ type: "B77W", status: "Accepted" }), ...Array(99).fill({ type: "A320", status: "Accepted" }), { type: "A320", status: "Rejected" }, { type: "XXXX", status: "Accepted" }];
const seats = captainProgress(log, tierOf);
assert(seats.Widebody.captain && !seats.Narrowbody.captain && seats.Narrowbody.flights === 99 && seats.Regional.flights === 0, "each tier upgrades on its own, on accepted flights only");
assert(CAPTAIN_FLIGHTS.Regional === 125 && CAPTAIN_FLIGHTS.Narrowbody === 100 && CAPTAIN_FLIGHTS.Widebody === 25, "flights to Captain per tier");

assert(airlinePrice(4, "Regional", 1) === 1500 && airlinePrice(1510, "Regional", 1) === 6000 && airlinePrice(7495, "Narrowbody", 1) === 17000 && airlinePrice(1382, "Widebody", 6) === 36500, "airline price: a band by biggest aircraft, then routes and fleet");
assert(airlinePrice(99999, "Regional", 9) <= airlinePrice(0, "Narrowbody", 1) && airlinePrice(99999, "Narrowbody", 9) <= airlinePrice(0, "Widebody", 1), "no number of routes lifts an airline above one with bigger aircraft");
assert(airlinePrice(100, "Narrowbody", 1) < airlinePrice(900, "Narrowbody", 1) && airlinePrice(900, "Narrowbody", 1) < airlinePrice(900, "Narrowbody", 3), "fewer routes or fewer types is cheaper");
assert(hubPrice(36500) === 1850 && hubPrice(7000) === 350 && hubPrice(500) === 50, "a hub is 5% of its airline");
assert(starterAirline("Regional", ["rj"]) && starterAirline("Minor", ["a320", "tp"]) && starterAirline("Minor", ["b737"]), "a new pilot starts at a regional or a small A320 / 737 airline");
assert(!starterAirline("Major", ["b737"]) && !starterAirline("Minor", ["a320", "wide"]) && !starterAirline("Minor", ["a220"]) && !starterAirline("Cargo", ["b737"]), "not at a major, a cargo airline, or one with bigger aircraft");
assert(starterRatings(["a320", "wide", "b757", "rj"]).join() === "a320,rj", "the free first rating stops at the 737 / A320");
const AC = { CRJ9: { cat: "Regional jet" }, A320: { cat: "Narrowbody" } };
assert(airlineCategory({ cargo: true, types: ["A320"], pairs: 9000 }, AC) === "Cargo", "cargo airline");
assert(airlineCategory({ types: ["CRJ9"], pairs: 9000 }, AC) === "Regional", "nothing bigger than a regional jet");
assert(airlineCategory({ types: ["CRJ9", "A320"], pairs: 400 }, AC) === "Major" && airlineCategory({ types: ["A320"], pairs: 40 }, AC) === "Minor", "major from 400 routes");
assert(airlineCategory({ types: ["AT76"], fleetGuess: true, pairs: 40 }, { AT76: { cat: "Turboprop" } }) === "Minor", "a stand-in fleet says nothing about the airline");
const legs = expandLegs("SKW", { KSLC: { KDEN: "4720 5218", ZZZZ: "1" }, QQQQ: { KDEN: "2" } }, { KSLC: AIRPORTS.KSLC, KDEN: AIRPORTS.KDEN });
assert(legs.length === 2 && legs[0].flight === "SKW4720" && legs[0].airline === "SKW" && legs[1].dep === "KSLC" && legs[1].arr === "KDEN", "one row per flight number, under the operating airline; unknown airports dropped");
assert(Math.abs(legs[0].distNm - 340) < 8, "leg distance");

// Built data (tropo/data/) hangs together.
assert(Object.values(AIRCRAFT).every(a => a.cat && a.kt > 100 && a.range > 300), "every aircraft has a category, a speed and a range");
const groupOf = Object.fromEntries(PAY_GROUPS.flatMap(g => g.types.map(t => [t, g])));
assert(PAY_GROUPS.flatMap(g => g.types).length === Object.keys(groupOf).length, "no aircraft type is in two pay groups");
assert(PAY_GROUPS.every(g => g.top > 0 && g.rating > 0 && CAPTAIN_FLIGHTS[g.tier]), "every pay group has a rate, a rating price and a tier");
const noGroup = [...new Set(AIRLINES.flatMap(a => a.types))].filter(t => !groupOf[t]);
assert(noGroup.length === 0, "every aircraft type an airline flies is on the pay scale: " + noGroup.join(" "));
assert(AIRLINES.length > 500, "worldwide airlines");
assert(new Set(AIRLINES.map(a => a.region)).size >= 7, "airlines on every continent");
assert(AIRLINES.every(a => a.hubs.length && a.hubs.length <= 8 && a.hubs.every(h => AIRPORTS[h]) && a.types.length && a.types.every(t => AIRCRAFT[t]) && a.legs >= 20 && a.pairs > 0 && a.pairs <= a.legs), "airline hubs and types exist");
const al = c => AIRLINES.find(a => a.code === c);
assert(al("SKW").name === "SkyWest Airlines" && al("DAL").hubs[0] === "KATL" && al("BAW").hubs[0] === "EGLL" && al("QFA") && al("UAE"), "operators are listed as themselves");
const routes = c => JSON.parse(fs.readFileSync(new URL(`../tropo/data/routes/${c}.json`, import.meta.url), "utf8"));
for (const a of [al("SKW"), al("DAL"), al("BAW"), al("UPS")]) {
  const l = expandLegs(a.code, routes(a.code), AIRPORTS);
  assert(l.length === a.legs, `${a.code}: the index's flight count matches its routes file`);
  const reach = Math.max(...a.types.map(t => AIRCRAFT[t].range));
  assert(l.every(x => x.dep !== x.arr && x.distNm <= reach), `${a.code}: every flight is within reach of its fleet`);
}
assert(routes("DAL").KATL.KMIA.split(" ").includes("1588"), "DAL1588 KATL-KMIA");
assert(!routes("DAL").KATL.KMIA.split(" ").some(n => /^9\d\d\d$/.test(n)), "positioning flight numbers are left out");
assert(LIVE_SAMPLE.every(([, , dep, arr, type]) => AIRPORTS[dep] && AIRPORTS[arr] && AIRCRAFT[type]), "live map sample uses known airports and types");
const starters = AIRLINES.filter(a => starterAirline(airlineCategory(a, AIRCRAFT), [...new Set(a.types.map(t => groupOf[t].id))]));
assert(starters.length > 100 && starters.every(a => a.hubs.length && starterRatings(a.types.map(t => groupOf[t].id)).length), "plenty of starting airlines, each with a hub and a rating to start on");

// Schedules: one row per city pair, sortable.
const L = (flight, dep, arr, distNm) => ({ flight, airline: "SKW", dep, arr, distNm });
const pairs = groupPairs([L("SKW649V", "KORD", "CYEG", 1231), L("SKW6961", "KORD", "CYQR", 859), L("SKW619R", "KORD", "CYEG", 1231), L("SKW7", "CYEG", "KORD", 1231)]);
assert(pairs.length === 3 && pairs[0].key === "KORD-CYEG" && pairs[0].flights.map(x => x.flight).join() === "SKW619R,SKW649V" && pairs[0].distNm === 1231, "flights grouped by city pair, numbers in order");
assert(pairs[2].dep === "CYEG" && pairs[2].flights.length === 1, "the return direction is its own pair");
assert(sortRows(pairs, r => r.distNm).map(r => r.distNm).join() === "859,1231,1231" && sortRows(pairs, r => r.distNm, -1)[0].distNm === 1231, "sort by a number, either way");
assert(sortRows(pairs, r => r.arr).map(r => r.arr).join() === "CYEG,CYQR,KORD" && sortRows([{ f: "A10" }, { f: "A9" }], r => r.f)[0].f === "A9" && pairs[0].key === "KORD-CYEG", "sort by text, numbers inside it in order; the list itself is untouched");

// Imported flights (FlightAware link, checked by vatflow-hub against FlightStats).
const knownType = t => !!AIRCRAFT[t] && !!groupOf[t];
assert(equipType("32B", EQUIP, ["A321", "B739"], knownType) === "A321" && equipType("E75", EQUIP, ["E75S"], knownType) === "E75S", "equipment code to the airline's own type");
assert(equipType("777", EQUIP, ["A320"], knownType) === "B77W" && equipType("ZZZ", EQUIP, ["A320"], knownType) === null && equipType("32B", EQUIP, [], () => false) === null, "else the likeliest known type; unknown codes give nothing");
const allGroupTypes = new Set(PAY_GROUPS.flatMap(g => g.types));
assert(Object.values(EQUIP).every(v => v.split(" ").every(t => allGroupTypes.has(t))), "every equipment code names aircraft on the pay scale");
assert(liveImports([{ ts: Date.parse("2026-12-16T00:00:00Z") }, { ts: Date.parse("2026-12-18T00:00:00Z") }], "2026-12-17T00:00:00Z").length === 1 && liveImports([{ ts: 5 }], "").length === 1, "an import lasts until the schedule is rebuilt after it");
const built = load("airlines").builtAt, codes = load("codes");
assert(!Number.isNaN(Date.parse(built)), "the schedule data says when it was built");
assert(AIRLINES.every(a => Array.isArray(codes.airlines[a.code])) && codes.airlines.DAL[0] === "DL" && codes.airlines.SKW[0] === "OO", "ticket codes for the hub: airlines");
assert(codes.airports.ATL === "KATL" && codes.airports.LHR === "EGLL" && Object.values(codes.airports).every(c => AIRPORTS[c]), "ticket codes for the hub: airports");

assert(new Set(GRANTS.map(g => g.id)).size === GRANTS.length && GRANTS.every(g => g.id && g.pilot && g.amt > 0 && g.desc), "one-time credits have an id, a pilot, an amount and a reason");

console.log(`tropo: ${passed} assertions passed`);
