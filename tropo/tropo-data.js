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
//   rating price of each type rating in the group (RATINGS below); a rating belongs to the pilot, so it is
//          good at every airline they own
const G = (id, name, aircraft, start, tier, rating, types) => ({ id, name, aircraft, start, tier, rating, types: types.split(" ") });
export const PAY_GROUPS = [
  G("reg", "Regional jets and turboprops", "CRJ, ERJ, E-Jets, BAe 146, Fokker 70, ATR, Dash 8, Saab, commuter and business aircraft", 100, "Regional", 1000,
    "CRJ1 CRJ2 CRJ7 CRJ9 CRJX E135 E145 E170 E75L E75S E190 E195 E290 E295 B461 B462 B463 RJ85 RJ1H F70 J328 SU95 AJ27 " +
    "AT43 AT45 AT46 AT72 AT73 AT75 AT76 DH8A DH8B DH8C DH8D SF34 SB20 F50 E120 B190 JS41 C208 DHC6 PC12 BE20 P212 " +
    "GLEX GL5T GL7T GLF4 GLF5 GLF6 GA5C GA7C F900 FA7X E35L CL60 C56X C680 C68A C700 C750 C25B E55P E545 E550 LJ45 LJ60 CL30 CL35 GALX G280 F2TH PC24 H25B"),
  G("a220", "A220 / 717", "A220, 717, MD-80, Fokker 100, C919", 150, "Narrowbody", 1500, "BCS1 BCS3 B712 MD82 MD83 MD88 MD90 F100 C919"),
  G("a320", "A320 / 737", "A318 to A321 and neo, 737-300 to -900 and MAX", 175, "Narrowbody", 4000,
    "A318 A319 A19N A320 A20N A321 A21N B733 B734 B735 B736 B737 B738 B739 B37M B38M B39M B3XM"),
  G("b757", "757 / 767 / A300 / A310", "757, 767, A300, A310", 200, "Narrowbody", 4500, "B752 B753 B762 B763 B764 A306 A310"),
  G("wide", "Widebody", "A330, A340, A350, 747, 777, 787, MD-11", 250, "Widebody", 5000,
    "B772 B77L B773 B77W B788 B789 B78X A359 A35K A332 A333 A338 A339 A337 A342 A343 A345 A346 B744 B748 MD11 DC10 IL96 IL76 A124"),
  G("a380", "A380", "A380", 350, "Widebody", 6000, "A388"),
];
// Type ratings: bought one at a time, per aircraft family. A rating's pay group (and its price) is the
// PAY_GROUPS entry that holds its aircraft, so the A320 and the 737 are two purchases on one pay scale.
const R = (id, name, types) => ({ id, name, types: types.split(" ") });
export const RATINGS = [
  R("CRJ", "CRJ", "CRJ1 CRJ2 CRJ7 CRJ9 CRJX"), R("ERJ", "ERJ-135 / 145", "E135 E145"), R("EJET", "E-Jet", "E170 E75L E75S E190 E195 E290 E295"),
  R("BAE146", "BAe 146 / Avro RJ", "B461 B462 B463 RJ85 RJ1H"), R("F70", "Fokker 70", "F70"), R("D328", "Dornier 328JET", "J328"),
  R("SSJ", "Superjet 100", "SU95"), R("ARJ21", "ARJ21", "AJ27"),
  R("ATR", "ATR 42 / 72", "AT43 AT45 AT46 AT72 AT73 AT75 AT76"), R("DASH8", "Dash 8", "DH8A DH8B DH8C DH8D"), R("SAAB", "Saab 340 / 2000", "SF34 SB20"),
  R("F50", "Fokker 50", "F50"), R("E120", "Brasilia", "E120"),
  R("COMMUTER", "Commuter turboprops", "B190 JS41 C208 DHC6 PC12 BE20 P212"),
  R("BIZJET", "Business jets", "GLEX GL5T GL7T GLF4 GLF5 GLF6 GA5C GA7C F900 FA7X E35L CL60 C56X C680 C68A C700 C750 C25B E55P E545 E550 LJ45 LJ60 CL30 CL35 GALX G280 F2TH PC24 H25B"),
  R("A220", "A220", "BCS1 BCS3"), R("B717", "717", "B712"), R("MD80", "MD-80 / MD-90", "MD82 MD83 MD88 MD90"), R("F100", "Fokker 100", "F100"), R("C919", "C919", "C919"),
  R("A320", "A320 family", "A318 A319 A19N A320 A20N A321 A21N"), R("B737", "737", "B733 B734 B735 B736 B737 B738 B739 B37M B38M B39M B3XM"),
  R("B757", "757", "B752 B753"), R("B767", "767", "B762 B763 B764"), R("A300", "A300 / A310", "A306 A310"),
  R("B777", "777", "B772 B77L B773 B77W"), R("B787", "787", "B788 B789 B78X"), R("A350", "A350", "A359 A35K"),
  R("A330", "A330", "A332 A333 A338 A339 A337"), R("A340", "A340", "A342 A343 A345 A346"), R("B747", "747", "B744 B748"),
  R("MD11", "MD-11 / DC-10", "MD11 DC10"), R("IL96", "Il-96", "IL96"), R("IL76", "Il-76", "IL76"), R("AN124", "An-124", "A124"),
  R("A380", "A380", "A388"),
];
// Rating ids from the first pay scale (one rating per group) -> the ratings that replace them (saved careers are moved over).
export const OLD_RATINGS = {
  rj: ["CRJ", "ERJ", "EJET", "BAE146", "F70", "D328", "SSJ", "ARJ21"], ejet: ["EJET"], tp: ["ATR", "DASH8", "SAAB", "F50", "E120", "COMMUTER"], comm: ["COMMUTER"], biz: ["BIZJET"],
  a220: ["A220"], b717: ["B717", "MD80", "F100", "C919"], a320: ["A320"], b737: ["B737"], b757: ["B757", "B767", "A300"],
  wide: ["B777", "B787", "A350", "A330", "A340", "B767", "MD11", "IL96", "IL76"], vlw: ["A380", "B747", "AN124"],
};



// Pilot Shop: things a pilot buys for their profile. Friends see what is worn. Ids are saved in careers: don't reuse one.
//   title  a line under the pilot's name      banner  the profile card's background (CSS)      badge  a small emblem (up to 3 worn)
const P = (id, kind, name, price, look) => ({ id, kind, name, price, look });
export const PROFILE_ITEMS = [
  P("t-line", "title", "Line Pilot", 500), P("t-roadwarrior", "title", "Road Warrior", 1500), P("t-butter", "title", "Butter Merchant", 2500),
  P("t-redeye", "title", "Red-Eye Regular", 2500), P("t-senior", "title", "Senior Captain", 5000), P("t-check", "title", "Check Airman", 10000),
  P("t-chief", "title", "Chief Pilot", 20000), P("t-mogul", "title", "Airline Mogul", 50000),
  P("b-dawn", "banner", "Dawn", 1000, "linear-gradient(120deg,#3b1d0f,#b4541e 55%,#f2a65a)"), P("b-ocean", "banner", "Oceanic", 1000, "linear-gradient(120deg,#07223a,#0e639c 60%,#3ecfb2)"),
  P("b-night", "banner", "Night Shift", 2000, "linear-gradient(120deg,#0b0d1f,#2a2466 60%,#6c5ce7)"), P("b-forest", "banner", "Bush Strip", 2000, "linear-gradient(120deg,#0d2414,#1f6b3a 60%,#9bd36b)"),
  P("b-carbon", "banner", "Carbon", 4000, "repeating-linear-gradient(45deg,#15181c 0 8px,#1f2429 8px 16px)"), P("b-gold", "banner", "Gold Card", 15000, "linear-gradient(120deg,#3a2c05,#b8860b 55%,#ffe08a)"),
  P("g-wings", "badge", "Wings", 750, "\u2708"), P("g-star", "badge", "Star", 750, "\u2605"), P("g-globe", "badge", "Globe", 1500, "\u25CE"),
  P("g-bolt", "badge", "Storm Chaser", 1500, "\u26A1"), P("g-moon", "badge", "Night Owl", 1500, "\u263E"), P("g-crown", "badge", "Crown", 7500, "\u265B"),
  P("g-diamond", "badge", "Diamond", 12000, "\u25C6"),
];
export const MAX_BADGES = 3;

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

// Flow-up: a pilot who flies FLOW_HOURS hours on regional aircraft for one of these regional airlines is
// given its mainline partner free, like the flow-through agreements regional pilots have with the airline
// they fly for. A regional that flies for several airlines (SkyWest, Republic) has no single one to flow
// to: one of its partners, the pilot's pick, sells to them at FLOW_DISCOUNT off instead, once. regional code -> mainline codes.
// Only real ties: a subsidiary, a sister airline, or a long-running capacity agreement. An entry does
// nothing unless the regional is in the data with a regional aircraft and a partner is in the data too.
export const FLOW_HOURS = 150;
export const FLOW_DISCOUNT = 0.5;
export const FLOW_UPS = {
  // North America
  ENY: ["AAL"], JIA: ["AAL"], PDT: ["AAL"], EGF: ["AAL"], AWI: ["AAL", "UAL"],
  EDV: ["DAL"], GJS: ["UAL"], ASH: ["UAL"], QXE: ["ASA"],
  SKW: ["UAL", "DAL", "AAL", "ASA"], RPA: ["AAL", "DAL", "UAL"],
  JZA: ["ACA"], WEN: ["WJA"],
  // Europe
  ANE: ["IBE"], BCY: ["SAS"], EAI: ["EIN"], EAG: ["EIN"], FXI: ["ICE"], OAL: ["AEE"], WIF: ["NOZ"],
  DLA: ["DLH"], KLC: ["KLM"], HOP: ["AFR"], CFE: ["BAW"], OAW: ["SWR"],
  // Africa, Asia, Oceania, South America
  JMA: ["KQA"], WON: ["LNI"], MDA: ["CAL"], MWG: ["MAS"], VFC: ["HVN"], IBX: ["ANA"],
  QLK: ["QFA"], NZM: ["ANZ"], RLK: ["ANZ"], FJA: ["FJI"], AVR: ["AVA"],
};

// One-time credits for named pilots, e.g. test funds. Each is paid once per career, the first time a
// signed-in pilot with that name (any letter case) has a career open; the career remembers the ids it was paid.
// A pilot name is not unique, so anyone who takes the name gets the credit too: remove an entry when it has done its job.
export const GRANTS = [
  { id: "test-funds-2026-12", pilot: "djbrombizzle", amt: 100000, desc: "Test funds" },
];
