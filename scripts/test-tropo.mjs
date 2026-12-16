// Tropo virtual airline logic (tropo/tropo-core.js) and the built data in tropo/data/.
import fs from "node:fs";
import {
  distNm, bearing, arcPoints, fmtMoney, fmtDuration, timeAgo, blockMinutes, flightPay, airfare,
  pilotStats, filterFlights, paginate, rankFor, airlineValue, airlineCategory, expandLegs,
} from "../tropo/tropo-core.js";
import { PAY_SCALES, RANKS, SEED_FLIGHTS, SEED_OWNED, LIVE_SAMPLE } from "../tropo/tropo-data.js";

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

assert(rankFor(0, RANKS).rank.name === "Cadet" && rankFor(100, RANKS).rank.name === "First Officer", "ranks by hours");
assert(rankFor(62.5, RANKS).progress === 0.5 && rankFor(9999, RANKS).next === null, "progress to the next rank");

assert(airlineValue(0) === 400 && airlineValue(900) === 3700, "airline price grows with the square root of its routes");
const AC = { CRJ9: { cat: "Regional jet" }, A320: { cat: "Narrowbody" } };
assert(airlineCategory({ cargo: true, types: ["A320"], pairs: 9000 }, AC) === "Cargo", "cargo airline");
assert(airlineCategory({ types: ["CRJ9"], pairs: 9000 }, AC) === "Regional", "nothing bigger than a regional jet");
assert(airlineCategory({ types: ["CRJ9", "A320"], pairs: 400 }, AC) === "Major" && airlineCategory({ types: ["A320"], pairs: 40 }, AC) === "Minor", "major from 400 routes");
assert(airlineCategory({ types: ["AT76"], fleetGuess: true, pairs: 40 }, { AT76: { cat: "Turboprop" } }) === "Minor", "a stand-in fleet says nothing about the airline");
const legs = expandLegs("SKW", { KSLC: { KDEN: "4720 5218", ZZZZ: "1" }, QQQQ: { KDEN: "2" } }, { KSLC: AIRPORTS.KSLC, KDEN: AIRPORTS.KDEN });
assert(legs.length === 2 && legs[0].flight === "SKW4720" && legs[0].airline === "SKW" && legs[1].dep === "KSLC" && legs[1].arr === "KDEN", "one row per flight number, under the operating airline; unknown airports dropped");
assert(Math.abs(legs[0].distNm - 340) < 8, "leg distance");

// Built data (tropo/data/) hangs together.
const cats = new Set(PAY_SCALES.map(x => x.cat));
assert(Object.values(AIRCRAFT).every(a => cats.has(a.cat) && a.kt > 100 && a.range > 300), "every aircraft has a pay scale, a speed and a range");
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
assert(SEED_FLIGHTS.every(([, dep, arr, type]) => AIRPORTS[dep] && AIRPORTS[arr] && AIRCRAFT[type]), "seed logbook uses known airports and types");
assert(LIVE_SAMPLE.every(([, , dep, arr, type]) => AIRPORTS[dep] && AIRPORTS[arr] && AIRCRAFT[type]), "live map sample uses known airports and types");
assert(Object.entries(SEED_OWNED).every(([c, o]) => al(c) && o.hubs.every(h => al(c).hubs.includes(h)) && o.types.every(t => al(c).types.includes(t))), "seed assets belong to their airlines");

console.log(`tropo: ${passed} assertions passed`);
