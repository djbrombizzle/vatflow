// Tropo virtual airline logic (tropo/tropo-core.js) and the built data in tropo/data/.
import fs from "node:fs";
import {
  distNm, bearing, arcPoints, fmtMoney, fmtDuration, timeAgo, blockMinutes, flightPay, airfare,
  pilotStats, filterFlights, paginate, groupPairs, sortRows, equipType, liveImports, airlinePrice, hubPrice, starterAirline, starterRatings, airlineCategory, expandLegs,
  payRate, typeMinutes, PAY_STEP, PAY_STEP_HOURS, sectorBonus, dayTotals, dueDays, incomeTax, utcDay, airlineValue, baseSharePrice, sharePrice, AIRLINE_BANDS, bondAfter, hoursFor,
 FLIGHT_BONUS, flightBonuses, payFile as payFileOf, priceSeries, niceTicks, parseMetar,
} from "../tropo/tropo-core.js";
import { PAY_GROUPS, RATINGS, OLD_RATINGS, EQUIP, GRANTS, PROFILE_ITEMS, FLOW_UPS, FLOW_HOURS, FLOW_DISCOUNT } from "../tropo/tropo-data.js";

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

// Pay: a starting rate per aircraft group, +$5 an hour for every 10 hours flown on the group.
assert(payRate(100) === 100 && payRate(100, 599) === 100 && payRate(100, 600) === 105 && payRate(175, 25 * 60) === 185 && payRate(250, 100 * 60) === 300, "$5 more for every 10 hours on type");
const gOf = t => ({ CRJ9: "reg", A320: "a320", B738: "a320" })[t];
const mins = typeMinutes([{ type: "A320", minutes: 300, status: "Accepted" }, { type: "B738", minutes: 400, status: "Accepted" }, { type: "CRJ9", minutes: 90, status: "Accepted" },
  { type: "A320", minutes: 999, status: "Rejected" }, { type: "XXXX", minutes: 50, status: "Accepted" }], gOf);
assert(mins.a320 === 700 && mins.reg === 90 && Object.keys(mins).length === 2 && payRate(175, mins.a320) === 180, "hours count per group, accepted flights only");
// Flight bonuses (not taxed): $5 a flight hour international, $3 domestic; a cargo flight adds half an hour of pay.
assert(FLIGHT_BONUS.intl === 5 && FLIGHT_BONUS.dom === 3 && FLIGHT_BONUS.cargoHours === 0.5, "bonus rates");
assert(JSON.stringify(flightBonuses({ minutes: 120, rate: 100, intl: true, cargo: false })) === JSON.stringify({ route: 10, redEye: 0, total: 10 }), "2 h international: $10");
assert(JSON.stringify(flightBonuses({ minutes: 90, rate: 100, intl: false, cargo: false })) === JSON.stringify({ route: 4.5, redEye: 0, total: 4.5 }), "1.5 h domestic: $4.50");
assert(JSON.stringify(flightBonuses({ minutes: 60, rate: 210, intl: true, cargo: true })) === JSON.stringify({ route: 5, redEye: 105, total: 110 }), "cargo: half an hour of pay on top");
assert(sectorBonus(6, 50 + 25 + 75 + 100 + 200 + 50) === 75, "six flights paying $500 in a day: +15% = $75");
// Sector bonus: 5% of the day's pay for every flight over 3, paid when the UTC day ends.
assert(sectorBonus(6, 500) === 75 && sectorBonus(3, 500) === 0 && sectorBonus(4, 200) === 10 && sectorBonus(0, 0) === 0, "6 flights paying $500: 15%, $75");
const at = (day, hh, pay, status = "Accepted") => ({ ts: Date.parse(`${day}T${hh}:00:00Z`), pay, status });
const logB = [...[50, 25, 75, 100, 200, 50].map((pay, i) => at("2026-12-15", `0${i}`, pay)), at("2026-12-15", "23", 999, "Rejected"),
  at("2026-12-16", "01", 100), at("2026-12-16", "02", 100), at("2026-12-16", "03", 100),
  at("2026-12-17", "00", 10), at("2026-12-17", "01", 10), at("2026-12-17", "02", 10), at("2026-12-17", "03", 10)];
assert(utcDay(Date.parse("2026-12-15T23:59:59Z")) === "2026-12-15" && utcDay(Date.parse("2026-12-16T00:00:00Z")) === "2026-12-16", "days end at 0000Z");
assert(JSON.stringify(dayTotals(logB, "2026-12-15")) === JSON.stringify({ day: "2026-12-15", flights: 6, pay: 500, bonus: 75, tax: 50 }), "a day's flights, pay, bonus and tax");
{
  const { airlineSale, AIRLINE_SALE_TAX } = await import("../tropo/tropo-core.js");
  const s = airlineSale(12500), odd = airlineSale(1333);
  assert(AIRLINE_SALE_TAX === 0.2 && s.price === 12500 && s.tax === 2500 && s.net === 10000, "selling an airline: its worth, less 20% tax");
  const cheap = airlineSale(18900, 9450);
  assert(cheap.price === 9450 && cheap.tax === 1890 && cheap.net === 7560 && airlineSale(1300, 5000).price === 1300, "bought at a discount: it sells for what was paid, never above its worth");
  const { rankOf, RANKS, trackStats } = await import("../tropo/tropo-core.js");
  assert(rankOf(0).name === "Cadet" && rankOf(9.9).name === "Cadet" && rankOf(10).name === "Second Officer" && rankOf(249.9).name === "Senior First Officer" && rankOf(250).name === "Captain", "ranks by hours");
  assert(rankOf(260).next.name === "Senior Captain" && rankOf(260).left === 240 && rankOf(5000).next === null && rankOf(5000).name === RANKS[RANKS.length - 1][1] && rankOf(undefined).index === 0, "next rank and hours left");
  const t = trackStats([[0, 40, -100, 5000, 200], [600, 40, -99, 34000, 440], [1800, 40, -96, 34200, 450], [2400, 40, -95, 3000, 180]]);
  assert(t.points === 4 && t.seconds === 2400 && t.maxAlt === 34200 && t.maxGs === 450 && t.cruiseAlt === 34000 && Math.abs(t.nm - 230) < 3, "track figures: " + JSON.stringify(t));
  assert(trackStats([]) === null && trackStats([[0, 1, 1, 1, 1]]) === null && trackStats(null) === null, "no track");
  assert(odd.tax === 266.6 && odd.net === 1066.4 && airlineSale(0).net === 0 && airlineSale(undefined).net === 0, "sale tax to the cent; nothing for nothing");
}
assert(incomeTax(10000) === 2950 && incomeTax(0) === 0 && incomeTax(500) === 50 && incomeTax(1000) === 100 && incomeTax(1500) === 175 && incomeTax(6000) === 1350 && incomeTax(216.65) === 21.67, "income tax: each rate on its own part of the day's pay; $10,000 pays $2,950");
const due = (through, today) => dueDays(logB, through, today).map(d => `${d.day}:${d.bonus}:${d.tax}`).join();
assert(due("2026-12-14", "2026-12-17") === "2026-12-15:75:50,2026-12-16:0:30", "finished days are settled: tax on each, a bonus only with more than 3 flights; today is not due yet");
assert(due("2026-12-15", "2026-12-18") === "2026-12-16:0:30,2026-12-17:2:4" && due("2026-12-17", "2026-12-20") === "", "a day is settled once");

assert(airlinePrice(4, "Regional", 1) === 500 && airlinePrice(1510, "Regional", 1) === 1300 && airlinePrice(7495, "Narrowbody", 1) === 4300 && airlinePrice(1382, "Widebody", 6) === 19800, "airline price: a band by biggest aircraft, then routes and fleet");
assert(airlinePrice(99999, "Regional", 9) <= airlinePrice(0, "Widebody", 1) && airlinePrice(99999, "Narrowbody", 9) <= airlinePrice(0, "Widebody", 1), "no number of routes lifts an airline above one with bigger aircraft");
assert(airlinePrice(100, "Narrowbody", 1) < airlinePrice(900, "Narrowbody", 1) && airlinePrice(900, "Narrowbody", 1) < airlinePrice(900, "Narrowbody", 3), "fewer routes or fewer types is cheaper");
assert(hubPrice(36500) === 1850 && hubPrice(7000) === 350 && hubPrice(500) === 50, "a hub is 5% of its airline");
assert(starterAirline("Regional", ["reg"]) && starterAirline("Minor", ["a320", "reg"]) && starterAirline("Minor", ["a320"]), "a new pilot starts at a regional or a small A320 / 737 airline");
assert(!starterAirline("Major", ["a320"]) && !starterAirline("Minor", ["a320", "wide"]) && !starterAirline("Minor", ["a220"]) && !starterAirline("Cargo", ["a320"]), "not at a major, a cargo airline, or one with bigger aircraft");
assert(starterRatings(["a320", "wide", "b757", "a380", "reg"]).join() === "a320,reg", "the free first rating stops at the 737 / A320");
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
assert(PAY_GROUPS.every(g => g.start > 0 && g.rating > 0 && AIRLINE_BANDS[g.tier]) && PAY_GROUPS.every((g, i) => !i || (g.start > PAY_GROUPS[i - 1].start && g.rating > PAY_GROUPS[i - 1].rating)), "every pay group has a rate, a rating price and a tier, each bigger than the last");
// Type ratings: every aircraft is in exactly one, a rating never spans two pay groups, and the A320 and 737 are separate.
const ratedTypes = RATINGS.flatMap(r => r.types), ratingOf = t => RATINGS.find(r => r.types.includes(t));
assert(ratedTypes.length === new Set(ratedTypes).size && ratedTypes.length === Object.keys(groupOf).length && ratedTypes.every(t => groupOf[t]), "every aircraft type has exactly one type rating");
assert(RATINGS.every(r => new Set(r.types.map(t => groupOf[t].id)).size === 1), "a type rating sits in one pay group");
assert(ratingOf("A320") !== ratingOf("B738") && groupOf.A320 === groupOf.B738, "A320 and 737 are separate ratings on the same pay group");
assert(Object.values(OLD_RATINGS).flat().every(id => RATINGS.some(r => r.id === id)), "old ratings map to ratings that exist");
// pay.json is what vatflow-hub pays TropoCARS flights from: it must say what the site says.
const payFile = JSON.parse(fs.readFileSync(new URL("../tropo/data/pay.json", import.meta.url), "utf8"));
assert(JSON.stringify(payFile) === JSON.stringify(payFileOf(PAY_GROUPS, AIRLINES)), "tropo/data/pay.json matches the pay scale, bonuses and cargo airlines (rebuild it after changing them)");
assert(new Set(PROFILE_ITEMS.map(i => i.id)).size === PROFILE_ITEMS.length && PROFILE_ITEMS.every(i => ["title", "banner", "badge"].includes(i.kind) && i.price > 0 && i.name && (i.kind === "title" || i.look)), "Pilot Shop items: unique ids, a kind, a price and a look");
// A stock chart's series: the multiplier holds between the days it changed, and was 1 before the first change.
{
  const ser = priceSeries([["2026-12-10", 1.02], ["2026-12-12", 1.05]], 1.05, "2026-12-13", 6);
  assert(ser.map(p => p.m).join() === "1,1,1.02,1.02,1.05,1.05" && ser[0].day === "2026-12-08" && ser[5].day === "2026-12-13", "price series: forward filled, one point a day");
  assert(priceSeries([], 1.2, "2026-12-13", 3).map(p => p.m).join() === "1.2,1.2,1.2", "no history: flat at the current price");
  assert(priceSeries([["2026-11-01", 0.9]], 0.9, "2026-12-13", 2).map(p => p.m).join() === "0.9,0.9", "a change before the window carries in");
  assert(niceTicks(171, 179).join() === "172,174,176,178" && niceTicks(0, 100).join() === "0,25,50,75,100" && niceTicks(5, 5).join() === "5", "round axis ticks");
}
// The briefing page's METAR reader.
{
  const k = parseMetar("KORD 172051Z 28011G17KT 8SM BKN015 BKN030 OVC047 01/M02 A2998 RMK AO2 SLP160");
  assert(k.icao === "KORD" && k.time === "172051Z" && k.wind === "280\u00B0 at 11 kt, gusting 17" && k.vis === "8 SM" && k.ceilingFt === 1500, "US METAR: wind, visibility, ceiling");
  assert(k.sky === "Broken 1,500 ft, Broken 3,000 ft, Overcast 4,700 ft" && k.temp === "1\u00B0C, dew point -2\u00B0C" && k.altimeter === "29.98 inHg" && k.category === "MVFR", "US METAR: sky, temperature, altimeter, category");
  const e = parseMetar("METAR EGLL 172050Z COR AUTO 16013KT 130V230 9999 FEW020 SCT027 BKN032 09/07 Q1000 NOSIG");
  assert(e.wind === "160\u00B0 at 13 kt" && e.vis === "10 km or more" && e.ceilingFt === 3200 && e.altimeter === "1000 hPa" && e.category === "VFR", "ICAO METAR: metres and hPa");
  const f = parseMetar("KSFO 171256Z 00000KT 1/2SM FG VV002 11/11 A3012");
  assert(f.wind === "Calm" && f.vis === "1/2 SM" && f.visSm === 0.5 && f.ceilingFt === 200 && f.category === "LIFR", "fog: fraction of a mile, vertical visibility");
  assert(parseMetar("LFPG 171230Z VRB03KT CAVOK 12/04 Q1021").sky === "Clear" && parseMetar("LFPG 171230Z VRB03KT CAVOK 12/04 Q1021").category === "VFR", "CAVOK");
  assert(parseMetar("KDEN 172053Z 35012KT 1 1/2SM -SN OVC008 M03/M05 A2996").visSm === 1.5 && parseMetar("EDDF 171220Z 24008KT 0800 FG OVC001 05/05 Q1018").category === "LIFR", "mixed fraction; metres under a mile");
  assert(parseMetar("") === null && parseMetar("No METAR found") === null, "not a METAR");
}
// stocks.json is what vatflow-hub prices shares from: a hundredth of each airline's purchase price.
const stockFile = JSON.parse(fs.readFileSync(new URL("../tropo/data/stocks.json", import.meta.url), "utf8"));
assert(JSON.stringify(stockFile.base) === JSON.stringify(Object.fromEntries(AIRLINES.map(a => [a.code, baseSharePrice(airlineValue(a, groupOf))]))), "tropo/data/stocks.json matches the airline prices (rebuild it after changing prices)");
assert(baseSharePrice(35000) === 350 && sharePrice(35000, 1.03) === 360.5 && sharePrice(1500) === 15, "a share is a hundredth of the airline, times its market multiplier");
// The pay scale as agreed: starting rate and rating price per group.
assert(PAY_GROUPS.map(g => `${g.id}:${g.start}:${g.rating}`).join(" ") === "reg:100:1000 a220:150:1500 a320:175:4000 b757:200:4500 wide:250:5000 a380:350:6000", "pay groups: starting rates and rating prices");
// Training bond: only pay earned at the bonding airline on the rating's aircraft counts it down.
{
  const bond = { rating: "B737", airline: "SWA", amt: 4000, left: 4000, types: ["B737", "B738"] };
  assert(bondAfter(bond, { airline: "SWA", type: "B738", pay: 350.5 }) === 3649.5, "a flight on the bonded type at the bonding airline counts");
  assert(bondAfter(bond, { airline: "DAL", type: "B738", pay: 350 }) === 4000 && bondAfter(bond, { airline: "SWA", type: "CRJ7", pay: 350 }) === 4000, "another airline or another type does not");
  assert(bondAfter({ ...bond, left: 120 }, { airline: "SWA", type: "B737", pay: 400 }) === 0 && bondAfter(null, { airline: "SWA", type: "B737", pay: 400 }) === 0, "a bond never goes below zero");
  // Each bond clears in 15 to 25 hours of flying on its own type at the starting rate.
  for (const g of PAY_GROUPS.slice(1)) assert(g.rating / g.start >= 10 && g.rating / g.start <= 25, `${g.name} bond: ${(g.rating / g.start).toFixed(1)} hours at the starting rate`);
}
// Flow-up: hours on regional aircraft for one airline.
{
  const f = (airline, type, minutes, status = "Accepted") => ({ airline, type, minutes, status });
  assert(hoursFor([f("ENY", "E75L", 600), f("ENY", "E170", 300), f("ENY", "A320", 600), f("JIA", "CRJ7", 600), f("ENY", "E75L", 600, "Rejected")], "ENY", ["E75L", "E170", "CRJ7"]) === 15, "flow-up hours: that airline, regional types, accepted flights");
  const byCode = Object.fromEntries(AIRLINES.map(a => [a.code, a])), reg = new Set(PAY_GROUPS[0].types);
  assert(FLOW_DISCOUNT === 0.5 && FLOW_UPS.RPA.length === 3 && FLOW_UPS.SKW.length > 1 && FLOW_UPS.ENY.length === 1, "one partner flows up free; several partners give a discount instead");
  assert(FLOW_HOURS === 150 && Object.entries(FLOW_UPS).every(([c, to]) => /^[A-Z0-9]{3}$/.test(c) && Array.isArray(to) && to.length && !to.includes(c)), "flow-up list: regional code -> mainline codes");
  assert(byCode.ENY && byCode.AAL && FLOW_UPS.ENY.includes("AAL") && byCode.ENY.types.some(t => reg.has(t)), "Envoy flows up to American");
  const live = Object.entries(FLOW_UPS).filter(([c, to]) => byCode[c]?.types.some(t => reg.has(t)) && to.some(x => byCode[x]));
  assert(live.length >= 25, `flow-ups that work with the current data: ${live.length}`);
}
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

// Dispatcher: itinerary generator
{
  const { generateItinerary, parseAirports } = await import("../tropo/tropo-core.js");
  const F = (id, dep, arr) => ({ id, dep, arr });
  const net = [F("T1", "AAA", "BBB"), F("T2", "BBB", "AAA"), F("T3", "BBB", "CCC"), F("T4", "CCC", "DDD"), F("T5", "AAA", "CCC"), F("T6", "CCC", "AAA"), F("T7", "AAA", "BBB")];
  const chained = (r, start) => r.legs.every((l, i) => l.dep === (i ? r.legs[i - 1].arr : start));
  let good = true;
  for (let i = 0; i < 200; i++) {
    const r = generateItinerary(net, { start: "AAA", legs: 4 });
    good &&= !!r.legs && r.legs.length === 4 && chained(r, "AAA") && new Set(r.legs.map(l => l.id + l.dep)).size === 4;
  }
  assert(good, "itinerary: the asked number of legs, each from where the last arrived, no flight twice");
  good = true;
  for (let i = 0; i < 200; i++) {
    const r = generateItinerary(net, { start: "AAA", legs: 3, conclude: ["DDD"] });
    good &&= !!r.legs && r.legs.length === 3 && chained(r, "AAA") && r.legs[2].arr === "DDD";
  }
  assert(good, "itinerary: ends at a 'conclude at' airport");
  assert(generateItinerary(net, { start: "AAA", legs: 1, conclude: ["DDD"] }).error === "conclude", "itinerary: says when no chain ends there");
  assert(generateItinerary(net, { start: "ZZZ", legs: 1 }).error === "start", "itinerary: says when nothing leaves the start");
  assert(generateItinerary([F("T1", "AAA", "BBB")], { start: "AAA", legs: 2 }).error === "route", "itinerary: says when the chain cannot be that long");
  // AAA-BBB then BBB-AAA uses up both; a third leg needs the second AAA-BBB number (T7) or AAA-CCC.
  assert(generateItinerary([F("T1", "AAA", "BBB"), F("T2", "BBB", "AAA")], { start: "AAA", legs: 3 }).error === "route", "itinerary: never reuses a flight number");
  const count = opts => { let n = 0; for (let i = 0; i < 400; i++) n += generateItinerary(net, { start: "AAA", legs: 1, ...opts }).legs[0].arr === "CCC"; return n; };
  assert(count({ preferNew: true, flown: new Set(["AAA-BBB"]) }) > 280 && count({ preferNew: true, flown: new Set(["AAA-CCC"]) }) < 120, "itinerary: prefers routes not yet flown");
  assert(count({ preferBases: true, bases: new Set(["CCC"]) }) > 260 && count({ preferBases: true, bases: new Set(["BBB"]) }) < 140, "itinerary: prefers flights to a crew base");
  let stuck = 0;
  for (let i = 0; i < 300; i++) stuck += generateItinerary([F("T1", "AAA", "BBB"), F("T2", "BBB", "AAA"), F("T3", "AAA", "EEE")], { start: "AAA", legs: 1 }).legs[0].arr === "EEE";
  assert(stuck < 40 && generateItinerary([F("T3", "AAA", "EEE")], { start: "AAA", legs: 1 }).legs?.[0].arr === "EEE", "itinerary: an airport nothing leaves from is a last resort");
  const ap = parseAirports("dfw, KJFK  xxx/EGLL kjfk", { KDFW: {}, KJFK: {}, EGLL: {} }, { DFW: "KDFW" });
  assert(ap.airports.join() === "KDFW,KJFK,EGLL" && ap.unknown.join() === "XXX", "airport codes: ticket and ICAO codes, unknown ones reported");
}

// Challenges: made from the pilot's own logbook, paid in hours of pay
{
  const { buildChallenges, weekStart } = await import("../tropo/tropo-core.js");
  const now = Date.UTC(2026, 11, 18, 12), mon = Date.UTC(2026, 11, 14), day = 86400000;   // a Friday; that week's Monday
  assert(weekStart(now) === mon && weekStart(mon) === mon && weekStart(mon - 1) === mon - 7 * day, "the week starts Monday 0000Z");
  let k = 0;
  const F = (ts, airline, arr, landingRate, distNm = 400) => ({ id: `f${k++}`, ts, airline, dep: "KSLC", arr, landingRate, distNm, minutes: 80, status: "Accepted" });
  const apts = { KDEN: { country: "US" }, KBOI: { country: "US" }, CYVR: { country: "CA" }, MMMX: { country: "MX" }, KPHX: { country: "US" }, KLAX: { country: "US" } };
  const o = { now, rate: 175, owned: [{ code: "SKW", name: "SkyWest", rate: 100 }, { code: "DAL", name: "Delta", rate: 250 }], airports: apts, claims: {} };
  // Before this week: 8 flights over the last four weeks, average landing -125 fpm, usual leg 400 NM.
  const old = [-100, -150, -125, -125, -90, -160, -130, -120].map((r, i) => F(mon - (i + 1) * 3 * day, "SKW", i % 2 ? "KDEN" : "KBOI", r));
  const by = list => Object.fromEntries(list.map(c => [c.id.replace(/^w-\d{4}-\d\d-\d\d-/, "w-"), c]));
  let c = by(buildChallenges(old, o));
  assert(c["w-busy"].goal === 3 && c["w-busy"].n === 0 && c["w-busy"].reward === 130, "busy week: one more than the usual two a week, 0.75 h of pay: " + c["w-busy"].goal + " " + c["w-busy"].reward);
  assert(/average landing is -125 fpm/.test(c["w-smooth"].desc) && c["w-smooth"].goal === 3 && c["w-smooth"].reward === 90, "landing challenge names the pilot's own average: " + c["w-smooth"].desc);
  assert(c["w-long"].goal === 500 && c["w-long"].unit === "NM", "a leg a quarter longer than the usual one: " + c["w-long"].goal);
  assert(["SkyWest week", "Delta week"].includes(c["w-airline"].title), "an owned airline is the airline of the week");
  assert(c["a-SKW-5"].done && c["a-SKW-5"].reward === 100 && c["a-DAL-5"].n === 0 && c["a-DAL-5"].reward === 250, "airline challenges pay at the airline's own rate");
  assert(c["n-SKW-10"].n === 2 && c["f-10"].n === 8 && c["c-3"].n === 1 && c["long-haul"].n === 400 && !c["long-haul"].done, "career progress");
  assert(c["b-3"].n === 3 && c["b-3"].done, "butter: the best run of landings softer than -150 fpm (130, 120 after 160; then 90... counted in time order): " + c["b-3"].n);

  // This week: three flights, two of them softer than -125, one new airport, one 650 NM leg.
  const wk = [F(mon + day, "SKW", "KDEN", -110), F(mon + 2 * day, "SKW", "CYVR", -124, 650), F(mon + 3 * day, "DAL", "KDEN", -200)];
  c = by(buildChallenges([...old, ...wk], o));
  assert(c["w-busy"].done && c["w-smooth"].n === 2 && !c["w-smooth"].done && c["w-fresh"].n === 1 && c["w-long"].done && c["w-long"].n === 500, "this week's progress");
  assert(c["w-busy"].goal === 3 && c["w-long"].goal === 500, "this week's flights do not move this week's targets");
  assert(c["c-3"].n === 2 && c["f-10"].done && c["f-10"].n === 10, "career challenges count every flight");
  // Claimed tiers move on to the next one; a claimed weekly one stays claimed for that week only.
  const wid = new Date(mon).toISOString().slice(0, 10);
  c = by(buildChallenges([...old, ...wk], { ...o, claims: { "a-SKW-5": 1, "f-10": 1, [`w-${wid}-busy`]: 1 } }));
  assert(!c["a-SKW-5"] && c["a-SKW-25"].n === 10 && c["a-SKW-25"].reward === 300 && c["f-50"].n === 11 && c["w-busy"].claimed, "a claimed tier gives way to the next");
  c = by(buildChallenges([...old, ...wk], { ...o, now: now + 7 * day, claims: { [`w-${wid}-busy`]: 1 } }));
  assert(!c["w-busy"].claimed && c["w-busy"].n === 0 && c["w-fresh"].n === 0, "next week starts again");
  // A new pilot gets fixed targets, and nothing breaks without flights or airlines.
  c = by(buildChallenges([], { now, rate: 100, owned: [], airports: apts }));
  assert(c["w-busy"].goal === 3 && /softer than -200 fpm/.test(c["w-smooth"].desc) && c["w-long"].goal === 300 && !c["w-airline"] && Object.values(c).every(x => !x.done && x.reward >= 5), "a new pilot's challenges");
  // Landing targets stay sensible for very soft and very hard averages; rejected flights do not count.
  const hard = [-500, -600, -550].map((r, i) => F(mon - (i + 1) * day, "SKW", "KDEN", r)), soft = [-30, -40, -50].map((r, i) => F(mon - (i + 1) * day, "SKW", "KDEN", r));
  assert(/softer than -300 fpm/.test(by(buildChallenges(hard, o))["w-smooth"].desc) && /softer than -80 fpm/.test(by(buildChallenges(soft, o))["w-smooth"].desc), "landing target between -300 and -80 fpm");
  assert(by(buildChallenges(old.map(f => ({ ...f, status: "Rejected" })), o))["f-10"].n === 0, "only accepted flights count");
  // Everything a pilot could earn in one week from the weekly set stays under three hours of pay.
  assert(Object.values(by(buildChallenges(old, o))).filter(x => x.group === "week").reduce((s, x) => s + x.hours, 0) <= 3, "weekly rewards add up to at most 3 hours of pay");
}

// Career Upgrades filters
{
  const { filterAirlines } = await import("../tropo/tropo-core.js");
  const list = [
    { code: "SKW", name: "SkyWest Airlines", callsign: "SKYWEST", region: "North America", category: "Regional", types: ["CRJ7", "E75L"], hubs: ["KSLC", "KDEN"], pairs: 1500, value: 2000 },
    { code: "BAW", name: "British Airways", callsign: "SPEEDBIRD", region: "Europe", category: "Widebody", types: ["A320", "B77W"], hubs: ["EGLL"], pairs: 400, value: 20000 },
    { code: "FDX", name: "FedEx Express", region: "North America", category: "Cargo", types: ["B763"], hubs: ["KMEM"], pairs: 900, value: 9000 },
  ];
  const group = { CRJ7: "reg", E75L: "reg", A320: "a320", B77W: "wide", B763: "b757" };
  const ctx = { owns: c => c === "FDX", cost: a => (a.code === "BAW" ? a.value / 2 : a.value), balance: 2500, rated: t => t === "A320", groupOf: t => group[t], ratingOf: t => ({ CRJ7: "CRJ", E75L: "EJET", A320: "A320", B77W: "B777", B763: "B767" })[t] };
  const got = f => filterAirlines(list, { cats: [], ...f }, ctx).map(a => a.code).join();
  assert(got({}) === "SKW,BAW,FDX" && got({ maxPrice: "", minRoutes: "" }) === "SKW,BAW,FDX", "no filters: every airline");
  assert(got({ maxPrice: "9000" }) === "SKW,FDX" && got({ maxPrice: "10000" }) === "SKW,BAW,FDX" && got({ maxPrice: "0" }) === "", "max price uses the pilot's price (a discount counts)");
  assert(got({ minRoutes: "900" }) === "SKW,FDX" && got({ afford: true }) === "SKW,FDX" && got({ afford: true, hide: true }) === "SKW", "min routes; affordable (owned ones stay unless hidden)");
  assert(got({ rated: true }) === "BAW" && got({ group: "reg" }) === "SKW" && got({ group: "wide" }) === "BAW" && got({ type: "B767" }) === "FDX" && got({ type: "EJET" }) === "SKW" && got({ type: "B737" }) === "", "rated aircraft, aircraft group, aircraft family");
  assert(got({ name: "speedb" }) === "BAW" && got({ name: "  WEST " }) === "SKW" && got({ name: "express" }) === "FDX", "name search also finds the radio callsign");
  assert(got({ hub: "den" }) === "SKW" && got({ hub: "EGLL" }) === "BAW" && got({ code: "a" }) === "BAW" && got({ region: "Europe" }) === "BAW" && got({ cats: ["Cargo", "Regional"] }) === "SKW,FDX", "hub, code, region, categories");
}

// SimBrief link on a bid
{
  const { simbriefLink } = await import("../tropo/tropo-core.js");
  assert(simbriefLink({ flight: "JBU2694", airline: "JBU", dep: "MYNN", arr: "KFLL", type: "A320" })
    === "https://www.simbrief.com/system/dispatch.php?orig=MYNN&dest=KFLL&type=A320&airline=JBU&fltnum=2694&units=LBS", "SimBrief link for a bid");
  assert(simbriefLink({ flight: "X 1", airline: "DAL", dep: "KATL", arr: "KMIA", type: "B738" }).includes("airline=DAL&fltnum=X+1&"), "SimBrief link: a flight number without the airline prefix is kept and encoded");
}

// Radio callsigns: the hand-kept list is what the airline data carries.
{
  const callsigns = JSON.parse(fs.readFileSync(new URL("../tropo/data-src/callsigns.json", import.meta.url), "utf8"));
  const list = JSON.parse(fs.readFileSync(new URL("../tropo/data/airlines.json", import.meta.url), "utf8")).airlines;
  assert(list.every(a => (a.callsign || undefined) === callsigns[a.code]), "airlines.json carries the callsigns of data-src/callsigns.json (rebuild the data if this fails)");
  assert(Object.values(callsigns).every(c => /^[A-Z0-9][A-Z0-9 '.-]{1,30}$/.test(c)) && callsigns.BAW === "SPEEDBIRD" && callsigns.DAL === "DELTA", "callsigns are plain upper-case words");
}

console.log(`tropo: ${passed} assertions passed`);
