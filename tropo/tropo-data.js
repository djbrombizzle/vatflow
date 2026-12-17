/**
 * Tropo virtual airline: career rules (pay, prices, ranks) and sample data for
 * the parts the hub does not serve yet (other pilots, the starting logbook).
 * Airlines, airports, aircraft and flights are real: tropo/data/, built by
 * scripts/build-tropo-data.mjs.
 */

// The global pay scale: one row per aircraft group, the same at every airline.
//   start  hourly rate (USD per block hour) when the pilot first flies the group; it rises $5 for every
//          10 hours flown on the group (payRate in tropo-core.js)
//   tier   size class, used to price airlines (AIRLINE_BANDS in tropo-core.js)
//   rating price of the group's type rating: one rating covers the whole group, and it belongs to the
//          pilot, so it is good at every airline they own
const G = (id, name, aircraft, start, tier, rating, types) => ({ id, name, aircraft, start, tier, rating, types: types.split(" ") });
export const PAY_GROUPS = [
  G("reg", "Regional jets and turboprops", "CRJ, ERJ, E-Jets, BAe 146, Fokker 70, ATR, Dash 8, Saab, commuter and business aircraft", 100, "Regional", 2000,
    "CRJ1 CRJ2 CRJ7 CRJ9 CRJX E135 E145 E170 E75L E75S E190 E195 E290 E295 B461 B462 B463 RJ85 RJ1H F70 J328 SU95 AJ27 " +
    "AT43 AT45 AT46 AT72 AT73 AT75 AT76 DH8A DH8B DH8C DH8D SF34 SB20 F50 E120 B190 JS41 C208 DHC6 PC12 BE20 P212 " +
    "GLEX GL5T GL7T GLF4 GLF5 GLF6 GA5C GA7C F900 FA7X E35L CL60 C56X C680 C68A C700 C750 C25B E55P E545 E550 LJ45 LJ60 CL30 CL35 GALX G280 F2TH PC24 H25B"),
  G("a220", "A220 / 717", "A220, 717, MD-80, Fokker 100, C919", 150, "Narrowbody", 2500, "BCS1 BCS3 B712 MD82 MD83 MD88 MD90 F100 C919"),
  G("a320", "A320 / 737", "A318 to A321 and neo, 737-300 to -900 and MAX", 175, "Narrowbody", 4000,
    "A318 A319 A19N A320 A20N A321 A21N B733 B734 B735 B736 B737 B738 B739 B37M B38M B39M B3XM"),
  G("b757", "757 / 767 / A300 / A310", "757, 767, A300, A310", 200, "Narrowbody", 4500, "B752 B753 B762 B763 B764 A306 A310"),
  G("wide", "Widebody", "A330, A340, A350, 747, 777, 787, MD-11", 225, "Widebody", 5000,
    "B772 B77L B773 B77W B788 B789 B78X A359 A35K A332 A333 A338 A339 A337 A342 A343 A345 A346 B744 B748 MD11 DC10 IL96 IL76 A124"),
  G("a380", "A380", "A380", 250, "Widebody", 6000, "A388"),
];
// Rating ids from the earlier, finer pay scale -> the groups that replace them (saved careers are moved over).
export const OLD_RATINGS = { rj: ["reg"], tp: ["reg"], comm: ["reg"], biz: ["reg"], ejet: ["reg"], b717: ["a220"], b737: ["a320"], vlw: ["a380", "wide"] };



// Other pilots (leaderboard, community, live map). Invented names.
export const PILOTS = [
  ["Marlow Finch", "KDEN", 2140.5, 1012, -142], ["Ines Carrow", "EGLL", 1688.2, 731, -118], ["Teodor Vale", "KJFK", 1203.9, 640, -201],
  ["Priya Halden", "CYYZ", 944.4, 488, -96], ["Okon Brandt", "KATL", 761.0, 402, -177], ["Saoirse Lund", "EIDW", 512.7, 233, -131],
  ["Dario Pell", "KMIA", 388.3, 214, -256], ["Juno Abara", "KSEA", 240.1, 139, -164], ["Wes Tamura", "PHNL", 96.6, 51, -188],
  ["Callum Reyes", "KORD", 41.2, 22, -233],
].map(([name, base, hours, flights, avgLanding], i) => ({ id: `p${i}`, name, base, hours, flights, avgLanding }));

export const CHALLENGES = [
  { id: "c1", title: "Florida Hopper", desc: "Land at five different Florida airports.", goal: 5, reward: 400, apts: ["KMIA", "KFLL", "KMCO", "KTPA", "KSRQ", "KJAX", "KPBI", "KSFB"] },
  { id: "c2", title: "Butter", desc: "Three landings in a row softer than -150 fpm.", goal: 3, reward: 250, kind: "soft" },
  { id: "c3", title: "Across the Pond", desc: "Fly one transatlantic leg.", goal: 1, reward: 750, kind: "atlantic" },
  { id: "c4", title: "Line Pilot", desc: "Log 25 flights.", goal: 25, reward: 500, kind: "flights" },
];

export const ACHIEVEMENTS = [
  { id: "a1", title: "First Flight", desc: "Complete your first tracked flight.", test: s => s.flights >= 1 },
  { id: "a2", title: "Ten Up", desc: "Complete 10 flights.", test: s => s.flights >= 10 },
  { id: "a3", title: "Century", desc: "Log 100 hours.", test: s => s.hours >= 100 },
  { id: "a4", title: "Greaser", desc: "Average landing rate softer than -200 fpm.", test: s => s.avgLanding != null && s.avgLanding > -200 },
  { id: "a5", title: "Mogul", desc: "Own three airlines.", test: (s, st) => Object.keys(st.owned).length >= 3 },
  { id: "a6", title: "Long Hauler", desc: "Fly 10,000 nm in total.", test: s => s.nm >= 10000 },
  { id: "a7", title: "Globetrotter", desc: "Land on three continents.", test: () => false },
  { id: "a8", title: "Night Owl", desc: "Land between 0200 and 0500 local.", test: () => false },
];

// Sample traffic for the Live Map until the tracker reports real positions: [pilot index, flight, dep, arr, type]
export const LIVE_SAMPLE = [
  [0, "UAL617", "KDEN", "KORD", "B738"], [1, "BAW117", "EGLL", "KJFK", "B77W"], [3, "ACA854", "CYYZ", "EGLL", "B789"],
  [4, "DAL1588", "KATL", "KMIA", "A321"], [8, "QFA12", "KLAX", "YSSY", "A388"],
];

// FlightStats (IATA) equipment code -> aircraft types it can mean, likeliest first. Used for flights
// pilots import: the hub reports the real flight's equipment code, the site turns it into a type
// (equipType in tropo-core.js). A code that is not here cannot be imported, so add to it as codes turn up.
export const EQUIP = {
  388: "A388", 380: "A388", 744: "B744", 747: "B744 B748", "74H": "B748", 748: "B748", "74Y": "B744", "74N": "B748",
  772: "B772", "77L": "B77L", 773: "B773", "77W": "B77W", 777: "B77W B772 B773 B77L", "77X": "B77L", "77F": "B77L",
  788: "B788", 789: "B789", 781: "B78X", 787: "B789 B788 B78X",
  359: "A359", 351: "A35K", 350: "A359 A35K",
  332: "A332", 333: "A333", 338: "A338", 339: "A339", 330: "A333 A332 A339 A338", "33X": "A332",
  342: "A342", 343: "A343", 345: "A345", 346: "A346", 340: "A343 A346 A342 A345",
  762: "B762", 763: "B763", 764: "B764", 767: "B763 B764 B762", "76W": "B763", "76F": "B763", "76X": "B763", "76Y": "B763",
  752: "B752", 753: "B753", 757: "B752 B753", "75W": "B752", "75F": "B752", "75T": "B753",
  AB6: "A306", ABY: "A306", 310: "A310", 313: "A310", M11: "MD11", M1F: "MD11", D10: "DC10",
  318: "A318", 319: "A319", "31N": "A19N", 320: "A320", "32A": "A320", "32N": "A20N", 321: "A321", "32B": "A321", "32Q": "A21N", "32S": "A320 A321 A319",
  733: "B733", 734: "B734", 735: "B735", 736: "B736", "73G": "B737", "73W": "B737", 738: "B738", "73H": "B738", 739: "B739", "73J": "B739",
  737: "B738 B737 B739", "7M7": "B37M", "7M8": "B38M", "7M9": "B39M", "7MJ": "B3XM",
  M80: "MD82 MD83 MD88", M82: "MD82", M83: "MD83", M88: "MD88", M90: "MD90", 919: "C919",
  221: "BCS1", CS1: "BCS1", 223: "BCS3", CS3: "BCS3", 717: "B712", 100: "F100", F70: "F70",
  E90: "E190", E95: "E195", 290: "E290", 295: "E295", E70: "E170", E75: "E75L E75S", E7W: "E75L", EMJ: "E190 E75L E195 E170",
  CR1: "CRJ1", CR2: "CRJ2", CR7: "CRJ7", CR9: "CRJ9", CRK: "CRJX", CRJ: "CRJ9 CRJ7 CRJ2",
  ER3: "E135", ER4: "E145", ERD: "E145", ERJ: "E145 E135",
  141: "B461", 142: "B462", 143: "B463", 146: "B462 B463 B461", AR8: "RJ85", AR1: "RJ1H", SU9: "SU95",
  AT4: "AT45 AT46 AT43", AT5: "AT45", AT7: "AT76 AT75 AT72", ATR: "AT76 AT75 AT72 AT45",
  DH1: "DH8A", DH2: "DH8B", DH3: "DH8C", DH4: "DH8D", DH8: "DH8D DH8C DH8B DH8A",
  SF3: "SF34", S20: "SB20", F50: "F50", EM2: "E120", BEH: "B190", BE1: "B190", J41: "JS41",
  CNC: "C208", DHT: "DHC6", PL2: "PC12",
};

// One-time credits for named pilots, e.g. test funds. Each is paid once per career, the first time a
// signed-in pilot with that name (any letter case) has a career open; the career remembers the ids it was paid.
// A pilot name is not unique, so anyone who takes the name gets the credit too: remove an entry when it has done its job.
export const GRANTS = [
  { id: "test-funds-2026-12", pilot: "djbrombizzle", amt: 100000, desc: "Test funds" },
];
