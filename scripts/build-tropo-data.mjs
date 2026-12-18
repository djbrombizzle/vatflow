// Tropo virtual airline: build the worldwide schedule data in tropo/data/ from the
// Virtual Radar Server standing data (github.com/vradarserver/standing-data, CC0).
//
//   node scripts/build-tropo-data.mjs [path to a standing-data checkout]
//
// With no path it clones the repository into a temp folder. Writes:
//   tropo/data/airlines.json       every airline with flights: name, hubs, fleet, flights (legs) and routes (pairs)
//   tropo/data/airports.json       every airport those flights use
//   tropo/data/pay.json            the pay scale (from tropo-data.js), for vatflow-hub
//   tropo/data/stocks.json         base share price of every airline, for vatflow-hub
//   tropo/data/codes.json          ticket (IATA) codes of those airlines and airports, for vatflow-hub
//   tropo/data/aircraft.json       every aircraft type in a fleet: name, pay category, cruise speed, range
//   tropo/data/routes/<CODE>.json  that airline's flights: { dep: { arr: "flight numbers" } }
//
// Flights are listed under the airline that operates them (the callsign's airline:
// a SkyWest flight is SKW, whoever sold the ticket). The source has no departure
// times and no aircraft per flight; fleets come from tropo/data-src/fleets-wiki.json
// (each airline's current fleet on Wikipedia, see scripts/wiki-fleets) and, for airlines not in it, from the
// source's aircraft list (a partial sample) plus tropo/data-src/fleets.json, a hand-kept list that fills the gaps. The source keeps
// routes of airlines that have closed, and some military operators: tropo/data-src/exclude.json lists the ones to leave out.
// The radio callsign of each airline ("SPEEDBIRD") comes from tropo/data-src/callsigns.json.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { distNm, payFile, airlineValue, baseSharePrice } from "../tropo/tropo-core.js";
import { PAY_GROUPS } from "../tropo/tropo-data.js";

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const OUT = path.join(ROOT, "tropo", "data");
const MIN_LEGS = 20;          // airlines with fewer flights are left out
const MIN_LEG_NM = 15, MAX_LEG_NM = 9800;

let src = process.argv[2];
if (!src) {
  src = fs.mkdtempSync(path.join(os.tmpdir(), "vrs-standing-data-"));
  console.log("cloning standing-data ...");
  execFileSync("git", ["clone", "--quiet", "--depth", "1", "https://github.com/vradarserver/standing-data.git", src], { stdio: "inherit" });
}

/* ---------- CSV ---------- */

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  const s = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) {
      if (c === '"') { if (s[i + 1] === '"') { cell += '"'; i++; } else quoted = false; }
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (c !== "\r") cell += c;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  const head = rows.shift() || [];
  return rows.filter(r => r.length > 1).map(r => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""])));
}
function* csvFiles(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* csvFiles(p);
    else if (e.name.endsWith(".csv")) yield p;
  }
}
const readCsv = p => parseCsv(fs.readFileSync(p, "utf8"));

/* ---------- aircraft types ---------- */

// Pay category letters: P light piston, T turboprop, R regional jet, B business jet, N narrowbody, W widebody.
const CAT = { P: "Light", T: "Turboprop", R: "Regional jet", B: "Business jet", N: "Narrowbody", W: "Widebody" };
const CAT_DEFAULT = { P: [140, 600], T: [280, 900], R: [440, 1700], B: [450, 2800], N: [450, 3000], W: [485, 7000] };   // cruise kt, range nm
// type: "name|category|cruise kt|range nm" for the types airlines mostly fly. Others get their
// name and category from the source's model list and the category's default speed and range.
const KNOWN = {
  B732: "Boeing 737-200|N|420|1900", B722: "Boeing 727-200|N|470|2400", T204: "Tupolev Tu-204|N|450|2700", YK42: "Yakovlev Yak-42|N|400|1200", YK40: "Yakovlev Yak-40|R|300|900",
  AN12: "Antonov An-12|T|320|2000", AN24: "Antonov An-24|T|240|800", AN26: "Antonov An-26|T|240|800", MA60: "Xian MA60|T|250|800", DC3: "Douglas DC-3|P|150|1000",
  B350: "King Air 350|T|300|1500", BE99: "Beechcraft 99|T|200|800", SW4: "Fairchild Metro|T|270|900", BN2P: "Britten-Norman Islander|P|130|500", C408: "Cessna SkyCourier|T|190|800",
  JS32: "Jetstream 32|T|260|700", D228: "Dornier 228|T|200|600", SH36: "Short 360|T|210|600", L410: "Let L-410|T|200|700",
  AT43: "ATR 42-300|T|265|800", AT45: "ATR 42-500|T|300|700", AT46: "ATR 42-600|T|300|700", AT72: "ATR 72|T|275|800", AT75: "ATR 72-500|T|275|800", AT76: "ATR 72-600|T|275|800",
  DH8A: "Dash 8-100|T|270|1000", DH8B: "Dash 8-200|T|290|1100", DH8C: "Dash 8-300|T|285|900", DH8D: "Dash 8-400|T|360|1100", SF34: "Saab 340|T|270|900", SB20: "Saab 2000|T|360|1200",
  B190: "Beechcraft 1900|T|270|700", C208: "Cessna Caravan|T|170|900", DHC6: "Twin Otter|T|170|700", PC12: "Pilatus PC-12|T|270|1500", E120: "Embraer Brasilia|T|290|900", JS41: "Jetstream 41|T|290|700",
  E135: "Embraer ERJ-135|R|440|1700", E145: "Embraer ERJ-145|R|440|1500", E170: "Embraer E170|R|440|2100", E75L: "Embraer E175|R|440|2000", E75S: "Embraer E175|R|440|2000",
  E190: "Embraer E190|N|445|2400", E195: "Embraer E195|N|445|2200", E290: "Embraer E190-E2|N|450|2800", E295: "Embraer E195-E2|N|450|2600",
  CRJ2: "Bombardier CRJ-200|R|430|1600", CRJ7: "Bombardier CRJ-700|R|440|1400", CRJ9: "Bombardier CRJ-900|R|440|1500", CRJX: "Bombardier CRJ-1000|R|440|1600",
  F70: "Fokker 70|R|430|1800", F100: "Fokker 100|N|430|1700", RJ85: "Avro RJ85|R|400|1500", RJ1H: "Avro RJ100|R|400|1500", B461: "BAe 146-100|R|400|1500", B462: "BAe 146-200|R|400|1500", B463: "BAe 146-300|R|400|1500",
  SU95: "Sukhoi Superjet 100|R|440|1600", AJ27: "COMAC ARJ21|R|430|1200", C919: "COMAC C919|N|450|2200",
  BCS1: "Airbus A220-100|N|450|3400", BCS3: "Airbus A220-300|N|450|3300", A318: "Airbus A318|N|450|3100", A319: "Airbus A319|N|450|3700", A19N: "Airbus A319neo|N|450|3700",
  A320: "Airbus A320|N|450|3300", A20N: "Airbus A320neo|N|450|3400", A321: "Airbus A321|N|450|3200", A21N: "Airbus A321neo|N|450|4000",
  B712: "Boeing 717-200|N|440|2000", B733: "Boeing 737-300|N|430|2200", B734: "Boeing 737-400|N|430|2100", B735: "Boeing 737-500|N|430|2400", B736: "Boeing 737-600|N|450|3200",
  B737: "Boeing 737-700|N|450|3300", B738: "Boeing 737-800|N|450|2900", B739: "Boeing 737-900|N|450|2900", B37M: "Boeing 737 MAX 7|N|450|3800", B38M: "Boeing 737 MAX 8|N|450|3500",
  B39M: "Boeing 737 MAX 9|N|450|3300", B3XM: "Boeing 737 MAX 10|N|450|3100", B752: "Boeing 757-200|N|460|3900", B753: "Boeing 757-300|N|460|3400",
  MD82: "McDonnell Douglas MD-82|N|440|2000", MD83: "McDonnell Douglas MD-83|N|440|2500", MD88: "McDonnell Douglas MD-88|N|440|2000", MD90: "McDonnell Douglas MD-90|N|440|2000",
  B762: "Boeing 767-200|W|460|6500", B763: "Boeing 767-300|W|470|5900", B764: "Boeing 767-400|W|470|5600", B772: "Boeing 777-200|W|490|7500", B77L: "Boeing 777-200LR / 777F|W|490|8500",
  B773: "Boeing 777-300|W|490|6000", B77W: "Boeing 777-300ER|W|490|7400", B788: "Boeing 787-8|W|490|7300", B789: "Boeing 787-9|W|490|7600", B78X: "Boeing 787-10|W|490|6400",
  B744: "Boeing 747-400|W|490|7200", B748: "Boeing 747-8|W|490|7700", A306: "Airbus A300-600|W|460|4000", A310: "Airbus A310|W|460|5000",
  A332: "Airbus A330-200|W|470|7200", A333: "Airbus A330-300|W|470|6300", A338: "Airbus A330-800|W|470|8100", A339: "Airbus A330-900|W|470|7200",
  A342: "Airbus A340-200|W|470|6700", A343: "Airbus A340-300|W|470|7300", A345: "Airbus A340-500|W|480|9000", A346: "Airbus A340-600|W|480|7800",
  A359: "Airbus A350-900|W|490|8100", A35K: "Airbus A350-1000|W|490|8700", A388: "Airbus A380-800|W|490|8000", MD11: "McDonnell Douglas MD-11|W|480|6800", DC10: "McDonnell Douglas DC-10|W|480|5400",
  IL96: "Ilyushin Il-96|W|470|6000", IL76: "Ilyushin Il-76|W|420|3000", A124: "Antonov An-124|W|430|2600",
  GLEX: "Bombardier Global Express|B|480|6000", GL5T: "Bombardier Global 5000|B|480|5200", GL7T: "Bombardier Global 7500|B|490|7700", CL30: "Bombardier Challenger 300|B|460|3100",
  CL35: "Bombardier Challenger 350|B|460|3200", CL60: "Bombardier Challenger 600|B|450|3400", C56X: "Cessna Citation Excel|B|420|1700", C680: "Cessna Citation Sovereign|B|450|3000",
  C68A: "Cessna Citation Latitude|B|440|2700", C700: "Cessna Citation Longitude|B|470|3500", C750: "Cessna Citation X|B|500|3200", C25B: "Cessna Citation CJ3|B|410|1900",
  E55P: "Embraer Phenom 300|B|450|2000", E545: "Embraer Praetor 500|B|460|3300", E550: "Embraer Praetor 600|B|460|4000", GLF4: "Gulfstream IV|B|470|4200", GLF5: "Gulfstream V|B|480|6500",
  GLF6: "Gulfstream G650|B|490|7000", G280: "Gulfstream G280|B|470|3600", F2TH: "Dassault Falcon 2000|B|460|3300", F900: "Dassault Falcon 900|B|460|4500", FA7X: "Dassault Falcon 7X|B|480|5900",
  LJ45: "Learjet 45|B|440|1900", LJ60: "Learjet 60|B|450|2400", PC24: "Pilatus PC-24|B|420|2000", H25B: "Hawker 800|B|430|2500",
};
const REGIONAL = /^(E1[3-7]\d|E75[LS]|CRJ.|F70|RJ..|B46\d|SU95|AJ27|E45X|E35L)$/;
const BIZJET = /^(C5\d\w|C6\d\w|C7\d\d|C25\w|C5[1-9]\w|GL..|GLF\d|G\d\d\d|CL[36]\d|LJ\d\d|E5\d\w|E50P|F2TH|F900|FA\wX|PC24|H25\w|BE40|HDJT|PRM1|ASTR|GALX|EA50|SF50)$/;

const models = {};   // type -> { name, engine, wake, species }
for (const f of csvFiles(path.join(src, "model-type", "schema-01"))) {
  for (const r of readCsv(f)) {
    if (!models[r.ICAO] || (r.IsActive === "1" && !models[r.ICAO].active)) {
      models[r.ICAO] = { name: `${r.Manufacturer} ${r.Model}`.trim(), engine: r.EngineTypeCode, wake: r.WakeTurbulenceCode, species: r.SpeciesCode, active: r.IsActive === "1" };
    }
  }
}
/** [name, category, cruise kt, range nm] for a type, or null when it is not an aeroplane we know. */
function typeInfo(type) {
  if (KNOWN[type]) {
    const [name, c, kt, range] = KNOWN[type].split("|");
    return [name, CAT[c], Number(kt), Number(range)];
  }
  const m = models[type];
  if (!m || m.species !== "L") return null;   // landplanes only: no helicopters, gliders, seaplanes
  const c = m.engine === "P" ? "P" : m.engine === "T" ? "T" : m.engine !== "J" ? null
    : BIZJET.test(type) || m.wake === "L" ? "B" : REGIONAL.test(type) ? "R" : m.wake === "M" ? "N" : "W";
  return c ? [m.name, CAT[c], ...CAT_DEFAULT[c]] : null;
}

/* ---------- airports and airlines ---------- */

const airports = {};
for (const f of csvFiles(path.join(src, "airports", "schema-01"))) {
  for (const r of readCsv(f)) {
    const lat = Number(r.Latitude), lon = Number(r.Longitude);
    if (!r.Code || !Number.isFinite(lat) || !Number.isFinite(lon) || (!lat && !lon)) continue;
    airports[r.Code] = { code: r.ICAO || r.Code, iata: r.IATA, name: r.Name, city: r.Location, country: r.CountryISO2, lat, lon };
  }
}
const airlineRows = Object.fromEntries(readCsv(path.join(src, "airlines", "schema-01", "airlines.csv")).map(r => [r.Code, r]));
const toRe = p => { try { return p ? new RegExp(`^(?:${p})$`) : null; } catch { return null; } };

// Country -> region for the Career Upgrades filter.
const REGION = {
  "North America": "US CA MX BS CU JM DO HT PR BZ GT SV HN NI CR PA BB TT AG LC VC GD KN DM KY BM TC VG VI AW CW SX BQ AI MS GP MQ MF BL PM GL",
  "South America": "BR AR CL CO PE VE EC BO PY UY GY SR GF FK",
  Europe: "GB IE FR DE ES PT IT NL BE LU CH AT DK SE NO FI IS PL CZ SK HU RO BG GR HR SI RS BA ME MK AL XK EE LV LT UA BY MD RU MT CY TR FO GI IM JE GG AD MC SM LI",
  "Middle East": "AE SA QA KW BH OM YE IL JO LB SY IQ IR",
  Africa: "EG MA DZ TN LY SD SS ET KE TZ UG RW BI SO DJ ER NG GH CI SN ML BF NE TD CM GA CG CD AO ZM ZW MW MZ BW NA ZA LS SZ MG MU SC KM CV GM GN GW SL LR TG BJ MR GQ ST CF RE YT",
  Asia: "CN JP KR KP TW HK MO MN IN PK BD LK NP BT MV AF KZ UZ TM KG TJ GE AM AZ TH VN LA KH MM MY SG ID PH BN TL",
  Oceania: "AU NZ PG FJ SB VU NC PF WS TO KI TV NR FM MH PW GU MP AS CK NU",
};
const regionOf = Object.fromEntries(Object.entries(REGION).flatMap(([r, list]) => list.split(" ").map(c => [c, r])));

/* ---------- fleets ---------- */

const seen = {};   // airline -> { type: aircraft count } from the source's (partial) aircraft list
for (const f of csvFiles(path.join(src, "aircraft", "schema-01"))) {
  for (const r of readCsv(f)) {
    if (!r.AirlineCode || !r.ModelICAO || r.IsPrivateOperator === "1") continue;
    (seen[r.AirlineCode] ||= {})[r.ModelICAO] = (seen[r.AirlineCode][r.ModelICAO] || 0) + 1;
  }
}
const extra = JSON.parse(fs.readFileSync(path.join(ROOT, "tropo", "data-src", "fleets.json"), "utf8"));
// Current fleets read from each airline's Wikipedia article (scripts/wiki-fleets): { code: "A319 A320" }.
// Where an airline is in this list it replaces the hand-kept list and the sample.
const wiki = JSON.parse(fs.readFileSync(path.join(ROOT, "tropo", "data-src", "fleets-wiki.json"), "utf8"));
// Airlines that no longer fly but still have routes in the source: { code: why }.
const excluded = JSON.parse(fs.readFileSync(path.join(ROOT, "tropo", "data-src", "exclude.json"), "utf8"));
// Radio (telephony) callsigns, hand-kept: the source has none. { ICAO code: "SPEEDBIRD" }
const callsigns = JSON.parse(fs.readFileSync(path.join(ROOT, "tropo", "data-src", "callsigns.json"), "utf8"));

/**
 * An airline's known fleet: the Wikipedia list when there is one; otherwise the hand-kept list first, then types that are at least two aircraft
 * and 4% of the sample (one-offs are often wrong). Empty when nothing is known.
 */
function knownFleet(code) {
  const counts = seen[code] || {};
  const total = Object.values(counts).reduce((s, n) => s + n, 0);
  const sampled = Object.entries(counts).filter(([, n]) => (n >= 2 && n / total >= 0.04) || total <= 2).sort((a, b) => b[1] - a[1]).map(([t]) => t);
  const ours = [...new Set([...(extra[code] || "").split(" ").filter(Boolean), ...sampled])].filter(typeInfo);
  const listed = (wiki[code] || "").split(" ").filter(Boolean).filter(typeInfo);
  if (!listed.length) return ours;
  // Wikipedia says "Embraer 175" for both the standard and the long-wing aircraft: keep the one we knew of.
  if (listed.includes("E75L") && ours.includes("E75S")) listed.push("E75S");
  return [...new Set(listed)];
}
/** Nothing known: a stand-in that can fly the airline's longest leg. */
const standInFleet = longestNm => [longestNm > 3000 ? "B789" : longestNm > 900 ? "A320" : "AT76"];

/* ---------- routes ---------- */

const byAirline = {};   // code -> Map("DEP ARR" -> Set(number))
let rows = 0;
for (const f of csvFiles(path.join(src, "routes", "schema-01"))) {
  for (const r of readCsv(f)) {
    rows++;
    const al = airlineRows[r.AirlineCode];
    if (!al || !al.ICAO || al.ICAO !== r.AirlineCode || r.Code !== r.AirlineCode) continue;   // ICAO callsigns only
    if (toRe(al.PositioningFlightPattern)?.test(r.Number)) continue;                            // ferry flights
    const stops = r.AirportCodes.split("-");
    for (let i = 0; i + 1 < stops.length; i++) {
      const a = airports[stops[i]], b = airports[stops[i + 1]];
      if (!a || !b || a.code === b.code || !/^[A-Z]{4}$/.test(a.code) || !/^[A-Z]{4}$/.test(b.code)) continue;
      const nm = distNm(a, b);
      if (nm < MIN_LEG_NM || nm > MAX_LEG_NM) continue;
      const legs = (byAirline[al.Code] ||= new Map());
      const key = `${a.code} ${b.code}`;
      if (!legs.has(key)) legs.set(key, new Set());
      legs.get(key).add(r.Number);
    }
  }
}

/* ---------- write ---------- */

fs.rmSync(path.join(OUT, "routes"), { recursive: true, force: true });
fs.mkdirSync(path.join(OUT, "routes"), { recursive: true });
const byIcao = Object.fromEntries(Object.values(airports).map(a => [a.code, a]));
const usedAirports = new Set(), usedTypes = new Set(), airlines = [];
let legTotal = 0;

for (const code of Object.keys(byAirline).sort()) {
  if (excluded[code]) continue;
  const legs = byAirline[code];
  // Legs none of the airline's aircraft could fly are bad data: drop them.
  const known = knownFleet(code);
  const reach = known.length ? Math.max(...known.map(t => typeInfo(t)[3])) : Infinity;
  for (const key of [...legs.keys()]) {
    const [dep, arr] = key.split(" ");
    if (distNm(byIcao[dep], byIcao[arr]) > reach) legs.delete(key);
  }
  const count = [...legs.values()].reduce((s, set) => s + set.size, 0);
  if (count < MIN_LEGS) continue;
  const out = {}, depCount = {};
  let longest = 0;
  for (const key of [...legs.keys()].sort()) {
    const [dep, arr] = key.split(" ");
    const nums = [...legs.get(key)].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    (out[dep] ||= {})[arr] = nums.join(" ");
    depCount[dep] = (depCount[dep] || 0) + nums.length;
    longest = Math.max(longest, distNm(byIcao[dep], byIcao[arr]));
    usedAirports.add(dep).add(arr);
  }
  // Hubs: the busiest departure airports, each at least an eighth as busy as the busiest and 2% of the flights (at most 8).
  const ranked = Object.entries(depCount).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const hubs = ranked.filter(([, n]) => n >= ranked[0][1] * 0.125 && n / count >= 0.02).slice(0, 8).map(([a]) => a);
  const fleet = known.length ? { types: known, guess: false } : { types: standInFleet(longest), guess: true };
  fleet.types.forEach(t => usedTypes.add(t));
  const name = airlineRows[code].Name;
  airlines.push({
    code, name, callsign: callsigns[code] || undefined, region: regionOf[byIcao[hubs[0]].country] || "Other",
    cargo: /cargo|freight|parcel|logistic|\bups\b|fedex|federal express|\bdhl\b|airbridge|kalitta|atlas air|western global|amerijet|cargolux/i.test(name) || undefined,
    hubs, types: fleet.types, fleetGuess: fleet.guess || undefined, legs: count, pairs: legs.size, longest: Math.round(longest),
  });
  fs.writeFileSync(path.join(OUT, "routes", `${code}.json`), JSON.stringify(out));
  legTotal += count;
}

const stamp = execFileSync("git", ["-C", src, "log", "-1", "--format=%cs"], { encoding: "utf8" }).trim();
// builtAt: when this build ran. Flights pilots import (FlightAware link, checked by the hub) stay on the
// schedule until a build newer than the import is published.
fs.writeFileSync(path.join(OUT, "airlines.json"), JSON.stringify({ source: "github.com/vradarserver/standing-data (CC0)", asOf: stamp, builtAt: new Date().toISOString(), airlines }));
// Ticket (IATA) codes, read by vatflow-hub to check an imported flight against FlightStats:
// airlines: callsign code -> [IATA code, name]; airports: IATA -> ICAO.
const iataOf = code => (/^[A-Z0-9]{2}$/.test(airlineRows[code]?.IATA || "") ? airlineRows[code].IATA : "");
fs.writeFileSync(path.join(OUT, "codes.json"), JSON.stringify({
  airlines: Object.fromEntries(airlines.map(a => [a.code, [iataOf(a.code), a.name]])),
  airports: Object.fromEntries([...usedAirports].sort().filter(c => /^[A-Z0-9]{3}$/.test(byIcao[c].iata || "")).map(c => [byIcao[c].iata, c])),
}));
// The pay scale, read by vatflow-hub to pay a flight filed by TropoCARS (tropo-cars.js).
fs.writeFileSync(path.join(OUT, "pay.json"), JSON.stringify(payFile(PAY_GROUPS, airlines)));
// Base share prices for the stock market, read by vatflow-hub (tropo-stocks.js): a hundredth of each airline's purchase price.
const payGroupOf = Object.fromEntries(PAY_GROUPS.flatMap(g => g.types.map(t => [t, g])));
fs.writeFileSync(path.join(OUT, "stocks.json"), JSON.stringify({ base: Object.fromEntries(airlines.map(a => [a.code, baseSharePrice(airlineValue(a, payGroupOf))])) }));
// icao: [name, city, country, lat, lon]
fs.writeFileSync(path.join(OUT, "airports.json"), JSON.stringify(Object.fromEntries([...usedAirports].sort().map(c => {
  const a = byIcao[c];
  return [c, [a.name, a.city, a.country, Math.round(a.lat * 1e4) / 1e4, Math.round(a.lon * 1e4) / 1e4]];
}))));
// type: [name, pay category, cruise kt, range nm]
fs.writeFileSync(path.join(OUT, "aircraft.json"), JSON.stringify(Object.fromEntries([...usedTypes].sort().map(t => [t, typeInfo(t)]))));

console.log(`${rows} source routes -> ${airlines.length} airlines, ${legTotal} flights, ${usedAirports.size} airports, ${usedTypes.size} aircraft types (source as of ${stamp})`);
console.log(`${airlines.filter(a => a.fleetGuess).length} airlines have a stand-in fleet`);
console.log("done");
