/**
 * Tropo virtual airline: demo data for the site template. Everything here is a
 * placeholder until the hub serves real airlines, schedules and PIREPs.
 */

// icao: [name, lat, lon]
const APT = {
  KATL: ["Atlanta", 33.6367, -84.4281], KMIA: ["Miami", 25.7932, -80.2906], KCLT: ["Charlotte", 35.214, -80.9431],
  KDFW: ["Dallas/Fort Worth", 32.8968, -97.038], KORD: ["Chicago O'Hare", 41.9786, -87.9048], KDEN: ["Denver", 39.8617, -104.6732],
  KLAX: ["Los Angeles", 33.9425, -118.4081], KSFO: ["San Francisco", 37.619, -122.3749], KSEA: ["Seattle", 47.449, -122.3093],
  KJFK: ["New York JFK", 40.6398, -73.7789], KEWR: ["Newark", 40.6925, -74.1687], KBOS: ["Boston", 42.3643, -71.0052],
  KIAD: ["Washington Dulles", 38.9445, -77.4558], KDCA: ["Washington National", 38.8521, -77.0377], KMCO: ["Orlando", 28.4294, -81.309],
  KFLL: ["Fort Lauderdale", 26.0726, -80.1527], KTPA: ["Tampa", 27.9755, -82.5332], KIAH: ["Houston", 29.9844, -95.3414],
  KPHX: ["Phoenix", 33.4343, -112.0116], KLAS: ["Las Vegas", 36.0801, -115.1522], KMSP: ["Minneapolis", 44.882, -93.2218],
  KDTW: ["Detroit", 42.2124, -83.3534], KSLC: ["Salt Lake City", 40.7884, -111.9778], KSDF: ["Louisville", 38.1744, -85.736],
  KMEM: ["Memphis", 35.0424, -89.9767], KCVG: ["Cincinnati", 39.0488, -84.6678], KTEB: ["Teterboro", 40.8501, -74.0608],
  KPBI: ["West Palm Beach", 26.6832, -80.0956], KCHS: ["Charleston", 32.8986, -80.0405], KGSP: ["Greenville-Spartanburg", 34.8957, -82.2189],
  KSRQ: ["Sarasota", 27.3954, -82.5544], KORF: ["Norfolk", 36.8946, -76.2012], KJAX: ["Jacksonville", 30.4941, -81.6879],
  KSFB: ["Orlando Sanford", 28.7776, -81.2375], PANC: ["Anchorage", 61.1744, -149.9964], PHNL: ["Honolulu", 21.3187, -157.9225],
  CYYZ: ["Toronto", 43.6772, -79.6306], CYVR: ["Vancouver", 49.1939, -123.1844], CYUL: ["Montreal", 45.4706, -73.7408],
  MYNN: ["Nassau", 25.039, -77.4662], MMUN: ["Cancun", 21.0365, -86.8771], EGLL: ["London Heathrow", 51.4706, -0.4619],
  EGKK: ["London Gatwick", 51.1481, -0.1903], EIDW: ["Dublin", 53.4213, -6.2701], LFPG: ["Paris CDG", 49.0128, 2.55],
  EHAM: ["Amsterdam", 52.3086, 4.7639], EDDF: ["Frankfurt", 50.0333, 8.5706], LOWW: ["Vienna", 48.1103, 16.5697],
  EKVG: ["Vagar", 62.0636, -7.2772], LEMD: ["Madrid", 40.4936, -3.5668],
};
export const AIRPORTS = Object.fromEntries(Object.entries(APT).map(([icao, [name, lat, lon]]) => [icao, { icao, name, lat, lon }]));

// Pay category -> hourly rate (USD per block hour).
export const PAY_SCALES = [
  { cat: "Turboprop", rate: 34, note: "ATR 72, Dash 8" },
  { cat: "Regional jet", rate: 46, note: "E175, CRJ-900" },
  { cat: "Business jet", rate: 58, note: "Global Express, Citation" },
  { cat: "Narrowbody", rate: 64, note: "A320 family, 737, 717, A220, 757" },
  { cat: "Widebody", rate: 96, note: "767, 777, 787, A330, A350" },
  { cat: "Heavy freighter", rate: 104, note: "747-8F, 777F, MD-11F" },
];

// type: [name, pay category, cruise kt, range nm]
const AC = {
  AT76: ["ATR 72-600", "Turboprop", 275, 700], DH8D: ["Dash 8-400", "Turboprop", 340, 1000],
  E175: ["Embraer E175", "Regional jet", 430, 1800], CRJ9: ["Bombardier CRJ-900", "Regional jet", 440, 1500],
  GLEX: ["Bombardier Global Express", "Business jet", 480, 6000], C56X: ["Cessna Citation Excel", "Business jet", 420, 1700],
  B712: ["Boeing 717-200", "Narrowbody", 440, 1400], BCS3: ["Airbus A220-300", "Narrowbody", 450, 3200],
  A319: ["Airbus A319", "Narrowbody", 450, 3000], A320: ["Airbus A320", "Narrowbody", 450, 3000],
  A321: ["Airbus A321", "Narrowbody", 450, 3000], A21N: ["Airbus A321neo", "Narrowbody", 450, 3500],
  B737: ["Boeing 737-700", "Narrowbody", 450, 3000], B738: ["Boeing 737-800", "Narrowbody", 450, 2900],
  B739: ["Boeing 737-900", "Narrowbody", 450, 2800], B38M: ["Boeing 737 MAX 8", "Narrowbody", 450, 3500],
  B752: ["Boeing 757-200", "Narrowbody", 460, 3900], B763: ["Boeing 767-300", "Widebody", 470, 5900],
  B772: ["Boeing 777-200", "Widebody", 490, 7500], B77W: ["Boeing 777-300ER", "Widebody", 490, 7300],
  B789: ["Boeing 787-9", "Widebody", 490, 7500], A333: ["Airbus A330-300", "Widebody", 470, 6300],
  A359: ["Airbus A350-900", "Widebody", 490, 8000], B748: ["Boeing 747-8F", "Heavy freighter", 490, 4200],
  B77L: ["Boeing 777F", "Heavy freighter", 490, 4900], MD11: ["McDonnell Douglas MD-11F", "Heavy freighter", 480, 3800],
};
export const AIRCRAFT = Object.fromEntries(Object.entries(AC).map(([type, [name, cat, kt, range]]) => [type, { type, name, cat, kt, range }]));

// Airlines a pilot can buy into in career mode. value = price of the airline (first hub and first type included).
const AL = [
  ["UPS", "UPS Airlines", "North America", "Cargo", "KSDF PANC KMIA KDFW", "B752 B763 B748 MD11", 5790],
  ["DAL", "Delta Air Lines", "North America", "Major", "KATL KDTW KMSP KSLC KJFK KSEA KBOS KLAX", "B712 A321 B739 B752 BCS3 B763 A359", 5700],
  ["UAL", "United Airlines", "North America", "Major", "KORD KDEN KIAH KEWR KSFO KIAD KLAX", "A320 B738 B38M B772 B789", 5280],
  ["AAL", "American Airlines", "North America", "Major", "KDFW KCLT KMIA KORD KPHX KDCA KJFK", "A319 A321 B738 B772", 4420],
  ["SWA", "Southwest Airlines", "North America", "Major", "KDAL KDEN KLAS KPHX KMCO KATL", "B737 B738 B38M", 3670],
  ["EZY", "easyJet", "Europe", "Major", "EGKK EHAM LFPG LEMD", "A319 A320", 3470],
  ["AAY", "Allegiant Air", "North America", "Minor", "KSFB KLAS KPBI KCVG", "A319 A320", 3150],
  ["ACA", "Air Canada", "North America", "Major", "CYYZ CYVR CYUL", "BCS3 A320 A321 B77W B789 A333", 3110],
  ["EJA", "NetJets", "North America", "Charter", "KTEB KPBI KLAS KIAD", "GLEX C56X", 2840],
  ["AFR", "Air France", "Europe", "Major", "LFPG", "A320 A321 B77W B789 A359", 2810],
  ["JBU", "JetBlue", "North America", "Major", "KJFK KBOS KFLL KMCO", "A320 A321 BCS3", 2760],
  ["BAW", "British Airways", "Europe", "Major", "EGLL EGKK", "A320 A21N B772 B789 A359", 2740],
  ["ASA", "Alaska Airlines", "North America", "Major", "KSEA PANC KSFO KLAX", "B738 B739 B38M E175", 2520],
  ["EIN", "Aer Lingus", "Europe", "Major", "EIDW", "A320 A21N A333", 2210],
  ["DLH", "Lufthansa", "Europe", "Major", "EDDF", "A320 A321 A359 B748", 2180],
  ["AUA", "Austrian Airlines", "Europe", "Major", "LOWW", "A320 A321 B772", 1890],
  ["RPA", "Republic Airways", "North America", "Regional", "KDCA KEWR KORD", "E175", 1540],
  ["MXY", "Breeze Airways", "North America", "Minor", "KTPA KCHS KORF", "BCS3", 1480],
  ["JIA", "PSA Airlines", "North America", "Regional", "KCLT KDCA", "CRJ9", 1320],
  ["FLI", "Atlantic Airways", "Europe", "Minor", "EKVG", "A320", 980],
];
export const AIRLINES = AL.map(([code, name, region, category, hubs, types, value]) => ({
  code, name, region, category, value,
  hubs: hubs.split(" ").filter(h => AIRPORTS[h]),
  types: types.split(" "),
}));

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
  ["DAL1588", "KATL", "KMIA", "A321", 5, -148], ["DAL1921", "KATL", "KCHS", "B739", 8, -212], ["EJA117", "KTEB", "KIAD", "GLEX", 9, -96],
  ["DAL3010", "KGSP", "KATL", "B712", 14, -305], ["DAL3010", "KATL", "KGSP", "B712", 14, -187], ["DAL1061", "KSRQ", "KATL", "B752", 15, -164],
  ["DAL1061", "KATL", "KSRQ", "B752", 16, -251], ["MXY1550", "KORF", "KJAX", "BCS3", 17, -133], ["AAL722", "KCLT", "KMIA", "A319", 21, -278],
  ["AAL1204", "KMIA", "KJFK", "A321", 23, -192], ["DAL44", "KJFK", "LOWW", "B763", 30, -224], ["DAL45", "LOWW", "KJFK", "B763", 33, -341],
  ["DAL870", "KATL", "KLAX", "B752", 40, -176], ["DAL871", "KLAX", "KSFO", "B739", 41, -203],
];
export const SEED_OWNED = {
  DAL: { hubs: ["KATL"], types: ["B712", "A321", "B739", "B752", "B763"] },
  AAL: { hubs: ["KCLT", "KMIA"], types: ["A319", "A321"] },
};
