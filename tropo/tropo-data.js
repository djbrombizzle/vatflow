/**
 * Tropo virtual airline: career rules (pay, prices, ranks) and sample data for
 * the parts the hub does not serve yet (other pilots, the starting logbook).
 * Airlines, airports, aircraft and flights are real: tropo/data/, built by
 * scripts/build-tropo-data.mjs.
 */

// The global pay scale: one row per aircraft group, the same at every airline.
//   top    Captain year-20 rate (USD per block hour); every other rate comes from it (payRate in tropo-core.js)
//   tier   which Captain upgrade its flights count toward (CAPTAIN_FLIGHTS in tropo-core.js)
//   rating price of the group's type rating. A rating belongs to the pilot: it is good at every airline they own.
//          PLACEHOLDER prices, not agreed yet.
const G = (id, name, aircraft, top, tier, rating, types) => ({ id, name, aircraft, top, tier, rating, types: types.split(" ") });
export const PAY_GROUPS = [
  G("vlw", "Very large widebody", "A380, 747, An-124", 500, "Widebody", 35000, "A388 B744 B748 A124"),
  G("wide", "Widebody", "777, 787, A350, A330, A340, 767-400, MD-11", 485, "Widebody", 30000, "B772 B77L B773 B77W B788 B789 B78X A359 A35K A332 A333 A338 A339 A337 A342 A343 A345 A346 B764 MD11 DC10 IL96 IL76"),
  G("b757", "757 / 767 / A300", "757, 767-200/300, A300, A310", 405, "Narrowbody", 20000, "B752 B753 B762 B763 A306 A310"),
  G("a320", "A320 family", "A318, A319, A320, A321 and neo", 390, "Narrowbody", 12500, "A318 A319 A19N A320 A20N A321 A21N"),
  G("b737", "737 family", "737-300 to -900 and MAX", 390, "Narrowbody", 12500, "B733 B734 B735 B736 B737 B738 B739 B37M B38M B39M B3XM"),
  G("md80", "MD-80 / C919", "MD-82/83/88/90, C919", 375, "Narrowbody", 12000, "MD82 MD83 MD88 MD90 C919"),
  G("a220", "A220", "A220-100/300", 370, "Narrowbody", 11000, "BCS1 BCS3"),
  G("b717", "717 / Fokker 100", "717-200, Fokker 100", 345, "Narrowbody", 10000, "B712 F100"),
  G("ejet", "E-Jet E190/E195", "E190, E195 and E2", 290, "Narrowbody", 9000, "E190 E195 E290 E295"),
  G("rjl", "Large regional jet", "CRJ-700/900/1000, E170, E175, Superjet, ARJ21", 250, "Regional", 7500, "CRJ7 CRJ9 CRJX E170 E75L E75S SU95 AJ27"),
  G("rjs", "Small regional jet", "CRJ-100/200, ERJ-135/145, BAe 146, Avro RJ, Fokker 70", 200, "Regional", 6000, "CRJ1 CRJ2 E135 E145 B461 B462 B463 RJ85 RJ1H F70 J328"),
  G("tpl", "Large turboprop", "ATR 72, Dash 8-400, Saab 2000, Fokker 50", 165, "Regional", 5000, "AT72 AT73 AT75 AT76 DH8D SB20 F50"),
  G("tps", "Small turboprop", "ATR 42, Dash 8-100/200/300, Saab 340, Brasilia, Beech 1900", 140, "Regional", 4000, "AT43 AT45 AT46 DH8A DH8B DH8C SF34 E120 B190 JS41"),
  G("comm", "Commuter", "Caravan, Twin Otter, PC-12, King Air, Tecnam P2012", 100, "Regional", 3000, "C208 DHC6 PC12 BE20 P212"),
  G("bizl", "Large business jet", "Global, Gulfstream, Falcon 900/7X, Legacy, Challenger 600", 260, "Regional", 12000, "GLEX GL5T GL7T GLF4 GLF5 GLF6 GA5C GA7C F900 FA7X E35L CL60"),
  G("bizs", "Light / midsize business jet", "Citation, Phenom, Praetor, Learjet, Challenger 300/350, PC-24", 190, "Regional", 7500, "C56X C680 C68A C700 C750 C25B E55P E545 E550 LJ45 LJ60 CL30 CL35 GALX G280 F2TH PC24 H25B"),
];

export const HUB_PRICE = 450;      // an extra hub at an owned airline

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

// The demo pilot's starting logbook: [flight, dep, arr, type, days ago, landing rate]
export const SEED_FLIGHTS = [
  ["DAL1588", "KATL", "KMIA", "A321", 5, -148], ["DAL1437", "KATL", "KCHS", "B739", 8, -212], ["SKW4720", "KSLC", "KDEN", "E75L", 9, -96],
  ["DAL3010", "KGSP", "KATL", "B712", 14, -305], ["DAL3010", "KATL", "KGSP", "B712", 14, -187], ["DAL1061", "KSRQ", "KATL", "B752", 15, -164],
  ["DAL1061", "KATL", "KSRQ", "B752", 16, -251], ["RPA4343", "KDCA", "KBOS", "E75L", 17, -133], ["AAL553", "KCLT", "KMIA", "A319", 21, -278],
  ["AAL1128", "KMIA", "KJFK", "A321", 23, -192], ["DAL44", "KJFK", "LOWW", "B763", 30, -224], ["DAL45", "LOWW", "KJFK", "B763", 33, -341],
  ["DAL870", "KATL", "KLAX", "B752", 40, -176], ["DAL871", "KLAX", "KSFO", "B739", 41, -203],
];
export const SEED_OWNED = { DAL: { hubs: ["KATL"] }, AAL: { hubs: ["KCLT", "KMIA"] } };
export const SEED_RATINGS = ["b717", "a320", "b737", "b757"];   // PAY_GROUPS ids

// Sample traffic for the Live Map until the tracker reports real positions: [pilot index, flight, dep, arr, type]
export const LIVE_SAMPLE = [
  [0, "UAL617", "KDEN", "KORD", "B738"], [1, "BAW117", "EGLL", "KJFK", "B77W"], [3, "ACA854", "CYYZ", "EGLL", "B789"],
  [4, "DAL1588", "KATL", "KMIA", "A321"], [8, "QFA12", "KLAX", "YSSY", "A388"],
];
