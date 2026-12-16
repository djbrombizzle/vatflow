/**
 * Tropo virtual airline: career rules (pay, prices, ranks) and sample data for
 * the parts the hub does not serve yet (other pilots, the starting logbook).
 * Airlines, airports, aircraft and flights are real: tropo/data/, built by
 * scripts/build-tropo-data.mjs.
 */

// Pay category -> hourly rate (USD per block hour).
export const PAY_SCALES = [
  { cat: "Light", rate: 26, note: "Piston singles and twins" },
  { cat: "Turboprop", rate: 34, note: "ATR 72, Dash 8" },
  { cat: "Regional jet", rate: 46, note: "E175, CRJ-900" },
  { cat: "Business jet", rate: 58, note: "Global Express, Citation" },
  { cat: "Narrowbody", rate: 64, note: "A320 family, 737, 717, A220, 757" },
  { cat: "Widebody", rate: 96, note: "767, 777, 787, 747, A330, A350, A380" },
];

export const HUB_PRICE = 450;      // an extra hub at an owned airline
export const RATING_PRICE = 600;   // an extra type rating at an owned airline

export const RANKS = [
  { name: "Cadet", hours: 0 }, { name: "Second Officer", hours: 25 }, { name: "First Officer", hours: 100 },
  { name: "Senior First Officer", hours: 300 }, { name: "Captain", hours: 600 }, { name: "Senior Captain", hours: 1200 },
  { name: "Training Captain", hours: 2500 },
];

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
export const SEED_OWNED = {
  DAL: { hubs: ["KATL"], types: ["B712", "A321", "B739", "B752", "B763"] },
  AAL: { hubs: ["KCLT", "KMIA"], types: ["A319", "A321"] },
};

// Sample traffic for the Live Map until the tracker reports real positions: [pilot index, flight, dep, arr, type]
export const LIVE_SAMPLE = [
  [0, "UAL617", "KDEN", "KORD", "B738"], [1, "BAW117", "EGLL", "KJFK", "B77W"], [3, "ACA854", "CYYZ", "EGLL", "B789"],
  [4, "DAL1588", "KATL", "KMIA", "A321"], [8, "QFA12", "KLAX", "YSSY", "A388"],
];
