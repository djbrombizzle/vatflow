// Tropo virtual airline logic (tropo/tropo-core.js) and its demo data.
import {
  distNm, bearing, arcPoints, fmtMoney, fmtDuration, timeAgo, blockMinutes, flightPay, airfare,
  pilotStats, filterFlights, paginate, buildSchedules, rankFor,
} from "../tropo/tropo-core.js";
import { AIRPORTS, AIRCRAFT, AIRLINES, PAY_SCALES, RANKS, SEED_FLIGHTS, SEED_OWNED } from "../tropo/tropo-data.js";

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

// Demo data hangs together.
const cats = new Set(PAY_SCALES.map(x => x.cat));
assert(Object.values(AIRCRAFT).every(a => cats.has(a.cat)), "every aircraft has a pay scale");
assert(AIRLINES.every(a => a.hubs.length && a.hubs.every(h => AIRPORTS[h]) && a.types.every(t => AIRCRAFT[t])), "airline hubs and types exist");
assert(SEED_FLIGHTS.every(([, dep, arr, type]) => AIRPORTS[dep] && AIRPORTS[arr] && AIRCRAFT[type]), "seed logbook uses known airports and types");
assert(Object.entries(SEED_OWNED).every(([c, o]) => { const a = AIRLINES.find(x => x.code === c); return a && o.hubs.every(h => a.hubs.includes(h)) && o.types.every(t => a.types.includes(t)); }), "seed assets belong to their airlines");

const sched = buildSchedules(AIRLINES, AIRPORTS, AIRCRAFT);
assert(sched.length > 200, "schedules are generated");
assert(JSON.stringify(sched) === JSON.stringify(buildSchedules(AIRLINES, AIRPORTS, AIRCRAFT)), "schedules are the same on every load");
assert(sched.every(x => x.dep !== x.arr && x.distNm <= AIRCRAFT[x.type].range && /^\d{4}Z$/.test(x.depZ)), "each leg fits its aircraft's range");
assert(AIRLINES.every(a => sched.some(x => x.airline === a.code)), "every airline has flights");
assert(new Set(sched.map(x => x.id + x.dep)).size === sched.length, "flight number + departure is unique");

console.log(`tropo: ${passed} assertions passed`);
