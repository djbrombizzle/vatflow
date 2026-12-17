/**
 * Tropo virtual airline: pure logic (no DOM), shared by the site and its tests.
 * Tests: node scripts/test-tropo.mjs
 */

const R_NM = 3440.065;
const rad = d => (d * Math.PI) / 180;
const deg = r => (r * 180) / Math.PI;

/** Great-circle distance in nautical miles between {lat, lon} points. */
export function distNm(a, b) {
  const dLat = rad(b.lat - a.lat), dLon = rad(b.lon - a.lon);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** Initial true course from a to b, 0-360. */
export function bearing(a, b) {
  const y = Math.sin(rad(b.lon - a.lon)) * Math.cos(rad(b.lat));
  const x = Math.cos(rad(a.lat)) * Math.sin(rad(b.lat)) - Math.sin(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon - a.lon));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}

/** Point a fraction f (0-1) of the way along the great circle from a to b. */
export function arcPoint(a, b, f) {
  const d = distNm(a, b) / R_NM;
  if (d < 1e-9) return { lat: a.lat, lon: a.lon };
  const A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
  const x = A * Math.cos(rad(a.lat)) * Math.cos(rad(a.lon)) + B * Math.cos(rad(b.lat)) * Math.cos(rad(b.lon));
  const y = A * Math.cos(rad(a.lat)) * Math.sin(rad(a.lon)) + B * Math.cos(rad(b.lat)) * Math.sin(rad(b.lon));
  const z = A * Math.sin(rad(a.lat)) + B * Math.sin(rad(b.lat));
  return { lat: deg(Math.atan2(z, Math.hypot(x, y))), lon: deg(Math.atan2(y, x)) };
}

/**
 * [lat, lon] pairs along the great circle, for a map line. Longitudes are
 * unwrapped (may pass ±180) so a Pacific crossing draws as one line.
 */
export function arcPoints(a, b, n = 32) {
  const out = [];
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const p = arcPoint(a, b, i / n);
    let lon = p.lon;
    if (prev != null) {
      while (lon - prev > 180) lon -= 360;
      while (lon - prev < -180) lon += 360;
    }
    prev = lon;
    out.push([p.lat, lon]);
  }
  return out;
}

/** Deterministic PRNG (mulberry32) so demo data is the same on every load. */
export function rng(seed) {
  let t = seed >>> 0;
  return () => {
    t = (t + 0x6d2b79f5) >>> 0;
    let r = Math.imul(t ^ (t >>> 15), 1 | t);
    r = (r + Math.imul(r ^ (r >>> 7), 61 | r)) ^ r;
    return ((r ^ (r >>> 14)) >>> 0) / 4294967296;
  };
}

export function fmtMoney(n) {
  const v = Number(n) || 0;
  return (v < 0 ? "-$" : "$") + Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** 89 -> "1h 29m", 39 -> "39m". */
export function fmtDuration(min) {
  const m = Math.max(0, Math.round(min));
  return m >= 60 ? `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m` : `${m}m`;
}

export function timeAgo(ts, now = Date.now()) {
  const s = Math.max(0, (now - ts) / 1000);
  const units = [[604800, "week"], [86400, "day"], [3600, "hour"], [60, "minute"]];
  for (const [len, name] of units) {
    const n = Math.floor(s / len);
    if (n >= 1) return `${n} ${name}${n > 1 ? "s" : ""} ago`;
  }
  return "just now";
}

/** Block time in minutes: cruise leg plus a fixed allowance for taxi, climb and descent. */
export function blockMinutes(nm, cruiseKt) {
  return Math.round((nm / Math.max(120, cruiseKt)) * 60 + 18);
}

/** Pilot pay for a flight: hourly rate for the aircraft's category, paid on block time. */
export function flightPay(minutes, ratePerHour) {
  return Math.round((minutes / 60) * ratePerHour * 100) / 100;
}

/** Jumpseat / airfare price between two airports. */
export function airfare(nm) {
  return Math.round((25 + nm * 0.06) * 100) / 100;
}

/** Totals for the dashboard tiles from a pilot's accepted flights. */
export function pilotStats(flights) {
  const ok = flights.filter(f => f.status === "Accepted");
  const minutes = ok.reduce((s, f) => s + f.minutes, 0);
  const rates = ok.map(f => f.landingRate).filter(Number.isFinite);
  return {
    flights: ok.length,
    hours: Math.round((minutes / 60) * 10) / 10,
    nm: Math.round(ok.reduce((s, f) => s + f.distNm, 0)),
    avgLanding: rates.length ? Math.round(rates.reduce((s, r) => s + r, 0) / rates.length) : null,
  };
}

const up = v => String(v ?? "").trim().toUpperCase();
/** "DFW, JFK" -> ["DFW", "JFK"]; an airport matches when its code ends with one (KDFW or DFW). */
function codeList(text) {
  return up(text).split(/[\s,]+/).filter(Boolean);
}
function codeMatch(icao, list) {
  return !list.length || list.some(c => icao === c || icao.endsWith(c));
}

/** Filter flights or schedules by { airline, dep, arr, type, status[] }; empty fields match everything. */
export function filterFlights(rows, f = {}) {
  const dep = codeList(f.dep), arr = codeList(f.arr);
  const status = Array.isArray(f.status) ? f.status : [];
  return rows.filter(r =>
    (!f.airline || r.airline === f.airline) &&
    (!f.type || r.type === f.type) &&
    codeMatch(r.dep, dep) && codeMatch(r.arr, arr) &&
    (!status.length || !r.status || status.includes(r.status)));
}

/**
 * Schedule flights grouped by city pair: one row per departure and arrival, with all its flight
 * numbers in `flights` (sorted by number). Rows keep the order in which their pair first appears.
 */
export function groupPairs(legs) {
  const pairs = new Map();
  for (const l of legs) {
    const key = `${l.dep}-${l.arr}`;
    if (!pairs.has(key)) pairs.set(key, { key, airline: l.airline, dep: l.dep, arr: l.arr, distNm: l.distNm, flights: [] });
    pairs.get(key).flights.push(l);
  }
  for (const p of pairs.values()) p.flights.sort((a, b) => a.flight.localeCompare(b.flight, "en", { numeric: true }));
  return [...pairs.values()];
}

/** rows sorted by value(row): numbers numerically, text alphabetically; dir -1 reverses. Stable; does not change rows. */
export function sortRows(rows, value, dir = 1) {
  return rows.map((r, i) => [value(r), i, r]).sort(([a, i], [b, j]) =>
    ((typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), "en", { numeric: true })) || i - j) * (dir < 0 ? -1 : 1)).map(x => x[2]);
}

export function paginate(rows, page, per) {
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const p = Math.min(Math.max(1, page), pages);
  return { page: p, pages, total: rows.length, from: rows.length ? (p - 1) * per + 1 : 0, to: Math.min(rows.length, p * per), rows: rows.slice((p - 1) * per, p * per) };
}

// Airline price bands by the biggest aircraft tier in the fleet: [cheapest, dearest]. The bands
// do not overlap, so an airline without widebodies never costs more than one with them.
export const AIRLINE_BANDS = { Regional: [1500, 10000], Narrowbody: [10000, 20000], Widebody: [20000, 40000] };
/**
 * Price of an airline. Its band comes from the biggest tier it flies; inside the band it
 * moves up with its routes (70%, full at 2,500 routes) and with how many aircraft groups it
 * flies (30%, full at 5), so a small airline with one type sits at the bottom.
 */
export function airlinePrice(pairs, topTier, groupCount) {
  const [lo, hi] = AIRLINE_BANDS[topTier] || AIRLINE_BANDS.Regional;
  const t = 0.7 * Math.min(1, Math.sqrt(pairs / 2500)) + 0.3 * Math.min(1, Math.max(0, groupCount - 1) / 4);
  return Math.round((lo + (hi - lo) * t) / 500) * 500;
}

/** An extra hub costs 5% of its airline's price. */
export function hubPrice(airlineValue) {
  return Math.max(50, Math.round((airlineValue * 0.05) / 50) * 50);
}

// A new pilot's free rating: nothing above the 737 / A320.
const STARTER_BIG = new Set(["b757", "wide", "vlw"]);
/** Aircraft groups (PAY_GROUPS ids) of a fleet that a new pilot may take as the free first rating. */
export function starterRatings(groupIds) {
  return groupIds.filter(id => !STARTER_BIG.has(id));
}
/**
 * May a new pilot take this airline as the free first one? Regional airlines, and Minor
 * airlines (under 400 routes) that fly the A320 or 737 family and nothing bigger.
 */
export function starterAirline(category, groupIds) {
  if (category === "Regional") return true;
  return category === "Minor" && groupIds.some(id => id === "a320" || id === "b737") && !groupIds.some(id => STARTER_BIG.has(id));
}

/** Career Upgrades category: Cargo, Regional (nothing bigger than a regional jet), Major (400+ routes) or Minor. */
export function airlineCategory(al, aircraft) {
  if (al.cargo) return "Cargo";
  const small = new Set(["Regional jet", "Turboprop", "Light"]);
  if (!al.fleetGuess && al.types.every(t => small.has(aircraft[t]?.cat))) return "Regional";
  return al.pairs >= 400 ? "Major" : "Minor";
}

/**
 * An airline's flights from its routes file ({ dep: { arr: "numbers" } }, built by
 * scripts/build-tropo-data.mjs) as rows: { id, flight, airline, dep, arr, distNm }.
 * Flights are under the airline that operates them. No times, no aircraft: the
 * pilot picks the aircraft when bidding.
 */
export function expandLegs(code, routes, airports) {
  const out = [];
  for (const [dep, dests] of Object.entries(routes || {})) {
    const a = airports[dep];
    if (!a) continue;
    for (const [arr, nums] of Object.entries(dests)) {
      const b = airports[arr];
      if (!b) continue;
      const nm = Math.round(distNm(a, b));
      for (const n of nums.split(" ")) out.push({ id: `${code}${n}`, flight: `${code}${n}`, airline: code, dep, arr, distNm: nm });
    }
  }
  return out;
}

/* ---------- pay and seat ---------- */

export const PAY_YEARS = 20;
// A pilot moves up one pay year for every 100 flight hours, on every airline and aircraft at once.
export const HOURS_PER_PAY_YEAR = 100;
// Accepted flights in a tier's aircraft to move to the Captain pay scale there. Tiers are independent.
export const CAPTAIN_FLIGHTS = { Regional: 125, Narrowbody: 100, Widebody: 25 };

/** Pay year (1-20) from total flight hours. */
export function payYear(hours) {
  return Math.min(PAY_YEARS, Math.floor(Math.max(0, hours) / HOURS_PER_PAY_YEAR) + 1);
}

/**
 * Hourly rate, rounded to the nearest $5, for an aircraft group, from its year-20 Captain rate.
 * Captain: 90% in year 1, rising evenly to 100% in year 20. First Officer: tops out at
 * 68% of Captain; half of that in year 1, 70% in year 2, then rising evenly.
 */
export function payRate(top, seat, year) {
  const y = Math.min(PAY_YEARS, Math.max(1, Math.round(year)));
  const r5 = v => Math.round(v / 5) * 5;
  if (seat === "Captain") return r5(top * (0.9 + (0.1 * (y - 1)) / (PAY_YEARS - 1)));
  const fo = top * 0.68;
  return r5(y === 1 ? fo * 0.5 : fo * (0.7 + (0.3 * (y - 2)) / (PAY_YEARS - 2)));
}

/**
 * Seat per tier from the logbook: { Regional: { flights, need, captain }, ... }.
 * tierOf(type) names the tier an aircraft type counts toward.
 */
export function captainProgress(flights, tierOf) {
  const out = Object.fromEntries(Object.entries(CAPTAIN_FLIGHTS).map(([tier, need]) => [tier, { flights: 0, need, captain: false }]));
  for (const f of flights) {
    const t = out[tierOf(f.type)];
    if (t && f.status === "Accepted") t.flights++;
  }
  for (const t of Object.values(out)) t.captain = t.flights >= t.need;
  return out;
}

/* ---------- imported flights ---------- */

/**
 * The aircraft type (ICAO) for a FlightStats equipment code: the first of its candidate types that the
 * airline flies, else the first Tropo knows; null when the code or all its types are unknown.
 * table: equipment code -> "TYPE TYPE"; known(type) says whether Tropo has that aircraft.
 */
export function equipType(equip, table, fleet, known) {
  const types = (table[equip] || "").split(" ").filter(t => t && known(t));
  return types.find(t => fleet.includes(t)) || types[0] || null;
}

/** Imports still on the schedule: added after the schedule data was built (builtAt, ISO). */
export function liveImports(imports, builtAt) {
  const built = Date.parse(builtAt || "") || 0;
  return imports.filter(i => i.ts > built);
}
