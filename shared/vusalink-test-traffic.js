/**
 * Synthetic traffic for vUSAlink TEST MODE.
 *
 * Lets a controller practise the board — clearances, CDR swaps, directs,
 * crossings, handoffs — without a VATSIM position or a CPDLC logon. Nothing
 * here ever reaches the hub: TEST MODE short-circuits sendCpdlc.
 *
 * Rows match the shape mapLive() produces from the live feed, and carry
 * source:'manual' so they pass the ACL filters the way a controller's own
 * strips do. They are kept out of the persisted manual[] array, so they never
 * survive a reload or leak into a live session.
 *
 * Most of the fleet sits on the ground at KATL, which has CDRs for every
 * destination used here, so the clearance panel has something real to chew on.
 */

const ATL = { lat: 33.6367, lon: -84.4281 };

/** Filed routes chosen to match real CDRs, so the picker shows ON FILE. */
const GROUND = [
  {
    cs: "DAL1234", cruise: 330, type: "B739", dep: "KATL", arr: "KMCO",
    // ATLMCORP — swapping this to ATLMCOGA is the worked example in the docs.
    route: "SMLTZ3 WALET ZJAYX GRNCH5",
    squawk: "1200", assignedSquawk: "4517", alt: 0, gs: 0, hdg: 268,
    lat: ATL.lat + 0.004, lon: ATL.lon - 0.012,
  },
  {
    cs: "AAL892", cruise: 350, type: "A321", dep: "KATL", arr: "KBOS",
    route: "PENCL3 PENCL SOT MOL BROSS JFUND4",
    squawk: "1200", assignedSquawk: "2371", alt: 0, gs: 0, hdg: 92,
    lat: ATL.lat - 0.003, lon: ATL.lon + 0.008,
  },
  {
    cs: "SWA455", cruise: 340, type: "B738", dep: "KATL", arr: "KMDW",
    route: "HOBTT3 VARNM RMG NELLO BWG FITTE SHAIN3",
    squawk: "1200", assignedSquawk: "5124", alt: 0, gs: 12, hdg: 315,
    lat: ATL.lat + 0.009, lon: ATL.lon - 0.004,
  },
  {
    cs: "JBU701", cruise: 370, type: "A320", dep: "KATL", arr: "KJFK",
    route: "SMLTZ3 JACCC SOT GVE JAMIE CAMRN4",
    squawk: "1200", assignedSquawk: "3046", alt: 0, gs: 4, hdg: 175,
    lat: ATL.lat - 0.007, lon: ATL.lon - 0.009,
  },
];

/**
 * Airborne traffic. They fly (advanceTestFlights), so the probe, GPD and data blocks change as you watch:
 * - DAL2201 / AAL1850 head-on at FL350, about 7 minutes apart: a red conflict appears as they close.
 * - N812CP: an /A (no RNAV) on a Q route: Flight Ineligible for Route coding.
 * - AAL1850 carries STS/ and RMK/ remarks (the yellow * on the ACL).
 * - UAL219 goes northeast at FL340: yellow, the wrong altitude for its direction.
 * - SKW4402 isn't on CPDLC (no L box), for the voice-only paths.
 */
const AIRBORNE = [
  {
    cs: "UAL219", type: "B752/L", dep: "KATL", arr: "KIAD",
    route: "KATL PENCL3 PENCL SOT LVL AML KIAD",
    squawk: "4231", assignedSquawk: "4231", alt: 340, gs: 448, hdg: 41,
    lat: 34.92, lon: -82.71, cid: "21A",
  },
  {
    cs: "FDX1290", type: "B763/L", dep: "KMEM", arr: "KMIA",
    route: "KMEM ELVIS3 HLI MGM CTY LEESE4 KMIA",
    squawk: "6517", assignedSquawk: "6517", alt: 380, gs: 486, hdg: 148,
    lat: 32.14, lon: -85.03, cid: "47F", sector: "20",
  },
  {
    cs: "DAL2201", type: "A321/L", dep: "KBNA", arr: "KCLT",
    route: "KBNA VXV SPA KCLT",
    squawk: "3301", assignedSquawk: "3301", alt: 350, gs: 455, hdg: 90,
    lat: 34.60, lon: -84.40, cid: "6C2",
  },
  {
    cs: "AAL1850", type: "B38M/L", dep: "KCLT", arr: "KBNA",
    route: "KCLT SPA VXV KBNA",
    squawk: "5702", assignedSquawk: "5702", alt: 350, gs: 445, hdg: 270,
    lat: 34.60, lon: -82.40, cid: "9D4",
    rmk: "PBN/A1B1C1D1 DOF/261128 STS/MEDEVAC RMK/PATIENT ON BOARD REQ DIRECT ROUTING",
  },
  {
    cs: "N812CP", type: "BE58/A", dep: "KAGS", arr: "KTRI",
    route: "KAGS Q22 GRD KTRI",
    squawk: "4615", assignedSquawk: "4615", alt: 90, gs: 190, hdg: 335,
    lat: 33.95, lon: -82.10, cid: "3B7",
  },
  {
    cs: "SKW4402", cruise: 240, type: "CRJ9/L", dep: "KATL", arr: "KCHA",
    route: "KATL NOTWO2 NOTWO RMG KCHA",
    squawk: "2160", assignedSquawk: "2160", alt: 170, gs: 340, hdg: 330,
    lat: 34.05, lon: -84.75, noCpdlc: true,
  },
];

function toRow(f, airborne) {
  const routeRaw = airborne ? f.route : `${f.dep} ${f.route} ${f.arr}`;
  return {
    cs: f.cs,
    type: f.type,
    alt: f.alt,
    cruise: String(f.cruise || f.alt),       // filed altitude
    hs: "/" + (f.gs || ""),
    cid: "",
    squawk: f.squawk,
    assignedSquawk: f.assignedSquawk,
    hdg: f.hdg,
    gs: f.gs,
    lat: f.lat,
    lon: f.lon,
    route: routeRaw.replace(/\s+/g, " ").trim(),
    _routeRaw: airborne ? f.route : `${f.dep} ${f.route} ${f.arr}`,
    routeFixes: null,
    cat: null,
    dep: f.dep,
    arr: f.arr,
    // Treated as a controller strip so the ACL filters let it through.
    source: "manual",
    onFreq: true,
    test: true,
    rmk: f.rmk || "",
    noCpdlc: !!f.noCpdlc,
    testCid: f.cid || "",
    testSector: f.sector || "",
  };
}

/** Every synthetic aircraft, ground first so departures sort to the top. */
export function makeTestFlights() {
  return GROUND.map((f) => toRow(f, false)).concat(AIRBORNE.map((f) => toRow(f, true)));
}

/** Callsigns in the synthetic fleet on CPDLC — used to mark them connected. */
export function testCallsigns() {
  return makeTestFlights().filter((a) => !a.noCpdlc).map((a) => a.cs);
}

/** Pretend CRC CIDs (as vUSALink App would learn them from QF readouts): {cs: {cid, sector}}. */
export function testCids() {
  const out = {};
  for (const a of makeTestFlights()) if (a.testCid) out[a.cs] = { cid: a.testCid, sector: a.testSector };
  return out;
}

const CLIMB_FPM = 2000;

/**
 * Moves the airborne test aircraft dtSec seconds along their heading at their groundspeed, and climbs or descends
 * them toward the altitude you assigned (assigned: {cs: FL}) at 2,000 ft/min. Ground aircraft stay put.
 */
export function advanceTestFlights(rows, dtSec, assigned = {}) {
  for (const a of rows || []) {
    if (!a || !a.test || !(a.alt > 0) || !(a.gs > 0)) continue;
    const nm = (a.gs * dtSec) / 3600;
    const brg = ((+a.hdg || 0) * Math.PI) / 180;
    a.lat += (nm * Math.cos(brg)) / 60;
    a.lon += (nm * Math.sin(brg)) / (60 * Math.cos((a.lat * Math.PI) / 180));
    const want = assigned[a.cs];
    if (want != null && Number.isFinite(+want) && +want !== a.alt) {
      const step = (CLIMB_FPM / 100) * (dtSec / 60);
      a.alt = Math.abs(+want - a.alt) <= step ? +want : a.alt + Math.sign(+want - a.alt) * step;
      a.alt = Math.round(a.alt * 10) / 10;
    }
  }
}

/** Pilot requests the test fleet sends now and then (CPDLC downlinks), so the request paths get practised. */
const REQUESTS = [
  { cs: "UAL219", message: "REQUEST CLIMB TO FL380" },
  { cs: "FDX1290", message: "REQUEST DIRECT TO CTY" },
  { cs: "DAL2201", message: "REQUEST DESCENT TO FL310" },
  { cs: "AAL1850", message: "REQUEST WEATHER DEVIATION UP TO 20NM LEFT OF ROUTE" },
  { cs: "N812CP", message: "REQUEST CLIMB TO 11000" },
];

/** The n-th pilot request (cycles through the list). */
export function testRequest(n) {
  return REQUESTS[((n % REQUESTS.length) + REQUESTS.length) % REQUESTS.length];
}

/**
 * How a synthetic pilot answers an uplink. Mostly WILCO, with the occasional
 * STANDBY-then-WILCO and a rare UNABLE so the W box, the amber timeout and the
 * UNABLE path all get exercised rather than only the happy one.
 *
 * rand is injectable so tests are deterministic.
 */
export function simulateReply(message, rand) {
  const r = typeof rand === "function" ? rand() : Math.random();
  const msg = (message || "").toUpperCase();
  // A clearance the aircraft cannot take is the interesting failure to practise.
  if (/CLEARED TO THE/.test(msg) && r < 0.12) {
    return { reply: "UNABLE", delayMs: 4000 };
  }
  if (r < 0.2) return { reply: "STANDBY", delayMs: 2500, then: { reply: "WILCO", delayMs: 6000 } };
  return { reply: "WILCO", delayMs: 2000 + Math.floor(r * 4000) };
}
