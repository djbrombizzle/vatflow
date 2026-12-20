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

/**
 * The parts of a METAR a pilot looks at first, for the flight briefing page. Returns null for text that is not
 * a METAR, else { icao, time ("172051Z"), wind, vis, sky, ceilingFt (lowest broken or overcast layer, or null),
 * visSm (statute miles, or null), temp, altimeter, category }, each a short plain sentence part or "".
 * category is the US flight category from ceiling and visibility: VFR, MVFR, IFR or LIFR ("" if neither is given).
 */
export function parseMetar(raw) {
  const text = String(raw || "").trim().replace(/^(METAR|SPECI)\s+/, ""), body = text.split(/\s(?:RMK|TEMPO|BECMG)\b/)[0];
  const m = /^([A-Z0-9]{4})\s+(\d{6}Z)\b/.exec(body);
  if (!m) return null;
  const w = /\b(VRB|\d{3})(\d{2,3})(?:G(\d{2,3}))?(KT|MPS)\b/.exec(body);
  const unit = w && (w[4] === "MPS" ? "m/s" : "kt");
  const wind = !w ? "" : +w[2] === 0 ? "Calm" : `${w[1] === "VRB" ? "Variable" : `${w[1]}\u00B0`} at ${+w[2]} ${unit}${w[3] ? `, gusting ${+w[3]}` : ""}`;
  // Visibility: statute miles ("10SM", "1 1/2SM", "3/4SM", "M1/4SM"), or metres as four digits ("9999" is 10 km or more).
  let visSm = null, vis = "";
  const sm = /(?:^|\s)(M)?(?:(\d+)\s)?(\d+)(?:\/(\d+))?SM\b/.exec(body), met = /\s(\d{4})(?:NDV)?\s/.exec(body.slice(m[0].length - 1) + " ");
  if (/\bCAVOK\b/.test(body)) { visSm = 10; vis = "10 km or more"; }
  else if (sm) {
    visSm = sm[4] ? (+(sm[2] || 0)) + +sm[3] / +sm[4] : +sm[3];
    vis = `${sm[1] ? "Less than " : ""}${sm[2] ? `${sm[2]} ` : ""}${sm[3]}${sm[4] ? `/${sm[4]}` : ""} SM`;
  } else if (met) {
    const metres = +met[1];
    visSm = metres >= 9999 ? 10 : metres / 1609.344;
    vis = metres >= 9999 ? "10 km or more" : metres >= 5000 ? `${Math.round(metres / 1000)} km` : `${metres} m`;
  }
  const COVER = { FEW: "Few", SCT: "Scattered", BKN: "Broken", OVC: "Overcast", VV: "Sky obscured, vertical visibility" };
  const layers = [...body.matchAll(/\b(FEW|SCT|BKN|OVC|VV)(\d{3})(CB|TCU)?\b/g)].map(l => ({ cover: l[1], ft: +l[2] * 100, cb: l[3] || "" }));
  const ceil = layers.filter(l => ["BKN", "OVC", "VV"].includes(l.cover)).map(l => l.ft), ceilingFt = ceil.length ? Math.min(...ceil) : null;
  const clear = /\b(CAVOK|SKC|CLR|NSC|NCD)\b/.test(body);
  const sky = layers.length ? layers.map(l => `${COVER[l.cover]} ${l.ft.toLocaleString("en-US")} ft${l.cb ? ` (${l.cb})` : ""}`).join(", ") : clear ? "Clear" : "";
  const t = /\s(M?\d{2})\/(M?\d{2})?(?=\s|$)/.exec(body), c = v => (v == null ? null : (v[0] === "M" ? -1 : 1) * +v.replace("M", ""));
  const temp = t ? `${c(t[1])}\u00B0C${t[2] ? `, dew point ${c(t[2])}\u00B0C` : ""}` : "";
  const a = /\bA(\d{4})\b/.exec(body), q = /\bQ(\d{4})\b/.exec(body);
  const altimeter = a ? `${a[1].slice(0, 2)}.${a[1].slice(2)} inHg` : q ? `${+q[1]} hPa` : "";
  const cl = ceilingFt ?? Infinity, v = visSm ?? Infinity;
  const category = ceilingFt == null && visSm == null && !clear ? "" : cl < 500 || v < 1 ? "LIFR" : cl < 1000 || v < 3 ? "IFR" : cl <= 3000 || v <= 5 ? "MVFR" : "VFR";
  return { icao: m[1], time: m[2], wind, vis, sky, ceilingFt, visSm, temp, altimeter, category };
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

// Airline price bands by the biggest aircraft tier in the fleet: [cheapest, dearest]. No band reaches
// into the widebody one, so an airline without widebodies never costs more than one with them. The
// smallest narrowbody airlines cost about what a regional does, so a regional pilot's first step up
// is a few hours away. Type ratings cost no money (see trainingBond), so airlines are the money gate.
export const AIRLINE_BANDS = { Regional: [500, 2000], Narrowbody: [400, 6000], Widebody: [10000, 22000] };
/**
 * Price of an airline. Its band comes from the biggest tier it flies; inside the band it
 * moves up with its routes (70%, full at 2,500 routes) and with how many aircraft groups it
 * flies (30%, full at 5), so a small airline with one type sits at the bottom.
 */
export function airlinePrice(pairs, topTier, groupCount) {
  const [lo, hi] = AIRLINE_BANDS[topTier] || AIRLINE_BANDS.Regional;
  const t = 0.7 * Math.min(1, Math.sqrt(pairs / 2500)) + 0.3 * Math.min(1, Math.max(0, groupCount - 1) / 4);
  return Math.round((lo + (hi - lo) * t) / 100) * 100;
}

/** An extra hub costs 5% of its airline's price. */
export function hubPrice(airlineValue) {
  return Math.max(50, Math.round((airlineValue * 0.05) / 50) * 50);
}

// A new pilot's free rating: nothing above the 737 / A320.
const STARTER_BIG = new Set(["b757", "wide", "a380"]);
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
  return category === "Minor" && groupIds.includes("a320") && !groupIds.some(id => STARTER_BIG.has(id));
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

/* ---------- pay ---------- */

// Pay on an aircraft group starts at the group's rate and rises $5 an hour for every 10 hours flown on it.
export const PAY_STEP = 5, PAY_STEP_HOURS = 10;
/** Hourly rate on an aircraft group from its starting rate and the pilot's minutes flown on that group. */
export function payRate(start, minutesOnType = 0) {
  return start + PAY_STEP * Math.floor(Math.max(0, minutesOnType) / (PAY_STEP_HOURS * 60));
}
/** Minutes flown per aircraft group, from accepted flights: { groupId: minutes }. groupOf(type) names a type's group. */
export function typeMinutes(flights, groupOf) {
  const out = {};
  for (const f of flights) {
    const g = groupOf(f.type);
    if (g && f.status === "Accepted") out[g] = (out[g] || 0) + f.minutes;
  }
  return out;
}

// Flight bonuses, paid with each flight and never taxed: a dollar amount per flight hour (international: the
// flight ends in another country than it started in; otherwise domestic), and on a cargo airline's flight
// half an hour of pay at the pilot's rate (the red eye bonus). vatflow-hub pays them from pay.json.
export const FLIGHT_BONUS = { intl: 5, dom: 3, cargoHours: 0.5 };
/** Bonuses for one flight: { route, redEye, total } in dollars. rate: the pilot's hourly pay on the aircraft. */
export function flightBonuses({ minutes, rate, intl, cargo }) {
  const cents = n => Math.round(n * 100) / 100;
  const route = cents((Math.max(0, minutes) / 60) * (intl ? FLIGHT_BONUS.intl : FLIGHT_BONUS.dom));
  const redEye = cargo ? cents(rate * FLIGHT_BONUS.cargoHours) : 0;
  return { route, redEye, total: cents(route + redEye) };
}
/** What tropo/data/pay.json holds for vatflow-hub: the pay scale, the flight bonuses and the cargo airlines. */
export function payFile(groups, airlines) {
  return {
    step: PAY_STEP, stepHours: PAY_STEP_HOURS, groups: groups.map(g => ({ id: g.id, start: g.start, types: g.types })),
    bonus: FLIGHT_BONUS, cargo: airlines.filter(a => a.cargo).map(a => a.code).sort(),
  };
}

// Sector bonus: on a day (UTC) with more than 3 flights, 5% of that day's flight pay for every flight over 3.
// It is paid when the day ends, at 0000Z, and is worked out on the day's pay before tax.
export const BONUS_AFTER = 3, BONUS_PER_FLIGHT = 0.05;
export const utcDay = ts => new Date(ts).toISOString().slice(0, 10);
/** Bonus for a day of `count` flights that paid `pay` in total. 6 flights paying $500: 3 over, 15%, $75. */
export function sectorBonus(count, pay) {
  return count > BONUS_AFTER ? Math.round(pay * BONUS_PER_FLIGHT * (count - BONUS_AFTER) * 100) / 100 : 0;
}
// Income tax: charged when the day ends (0000Z) on that day's flight pay. Each rate applies only to the part
// of the day's pay inside its bracket: [pay up to, rate]. The sector bonus is not taxed.
/* ---------- ranks ---------- */

/** Ranks by hours flown (accepted flights): [hours needed, name]. A rank is a title only: it changes no pay. */
export const RANKS = [[0, "Cadet"], [10, "Second Officer"], [40, "First Officer"], [100, "Senior First Officer"], [250, "Captain"], [500, "Senior Captain"], [1000, "Fleet Captain"], [2000, "Commander"]];
/** { name, index, next: {name, hours} | null, left: hours to the next rank } */
export function rankOf(hours) {
  const h = Math.max(0, Number(hours) || 0);
  let i = 0;
  while (i + 1 < RANKS.length && h >= RANKS[i + 1][0]) i++;
  const next = RANKS[i + 1] ? { name: RANKS[i + 1][1], hours: RANKS[i + 1][0] } : null;
  return { name: RANKS[i][1], index: i, next, left: next ? Math.round((next.hours - h) * 10) / 10 : 0 };
}

/* ---------- flight tracks ---------- */

/**
 * Figures from a flown track, pts: [[seconds, lat, lon, altFt, gsKt], ...] (the hub's /tropo/track).
 * { points, seconds, nm (along the track), maxAlt, maxGs, cruiseAlt (the altitude held longest, to 1,000 ft) }
 */
export function trackStats(pts) {
  const ok = (pts || []).filter(p => Array.isArray(p) && p.length >= 5 && p.every(Number.isFinite));
  if (ok.length < 2) return null;
  let nm = 0;
  const held = {};
  for (let i = 1; i < ok.length; i++) {
    nm += distNm({ lat: ok[i - 1][1], lon: ok[i - 1][2] }, { lat: ok[i][1], lon: ok[i][2] });
    const band = Math.round(ok[i][3] / 1000) * 1000;
    held[band] = (held[band] || 0) + (ok[i][0] - ok[i - 1][0]);
  }
  const cruise = Object.entries(held).sort((a, b) => b[1] - a[1] || b[0] - a[0])[0];
  return { points: ok.length, seconds: ok[ok.length - 1][0] - ok[0][0], nm: Math.round(nm), maxAlt: Math.max(...ok.map(p => p[3])), maxGs: Math.max(...ok.map(p => p[4])), cruiseAlt: Number(cruise[0]) };
}

/** Selling an airline: it sells for what it is worth, and the sale is taxed. */
export const AIRLINE_SALE_TAX = 0.20;
export function airlineSale(value, paid) {
  // An airline bought at a discount sells for what was paid for it, never more than it is worth.
  const worth = Math.max(0, Number(value) || 0), price = Number.isFinite(paid) ? Math.min(worth, Math.max(0, paid)) : worth;
  const tax = Math.round(price * AIRLINE_SALE_TAX * 100) / 100;
  return { price, tax, net: Math.round((price - tax) * 100) / 100 };
}
export const TAX_BRACKETS = [[1000, 0.10], [2000, 0.15], [3000, 0.20], [4000, 0.25], [5000, 0.30], [6000, 0.35], [Infinity, 0.40]];
/** Income tax on a day's flight pay. $10,000: 100 + 150 + 200 + 250 + 300 + 350 + 40% of 4,000 = $2,950. */
export function incomeTax(pay) {
  let tax = 0, from = 0;
  for (const [to, rate] of TAX_BRACKETS) {
    if (pay <= from) break;
    tax += (Math.min(pay, to) - from) * rate;
    from = to;
  }
  return Math.round(tax * 100) / 100;
}
/** A day's standing: { day, flights, pay, bonus, tax } for the accepted flights filed on that UTC day. */
export function dayTotals(flights, day) {
  const mine = flights.filter(f => f.status === "Accepted" && utcDay(f.ts) === day);
  const pay = Math.round(mine.reduce((s, f) => s + f.pay, 0) * 100) / 100;
  return { day, flights: mine.length, pay, bonus: sectorBonus(mine.length, pay), tax: incomeTax(pay) };
}
/** Days to settle now: finished days with flights, after `through` (the last day settled, "YYYY-MM-DD") and before `today`. */
export function dueDays(flights, through, today) {
  const days = [...new Set(flights.filter(f => f.status === "Accepted").map(f => utcDay(f.ts)))].filter(d => d > (through || "") && d < today).sort();
  return days.map(d => dayTotals(flights, d)).filter(t => t.bonus > 0 || t.tax > 0);
}

/* ---------- stock market ---------- */

/** An airline's purchase price from its data row; groupOf maps an aircraft type to its pay group ({id, tier}). */
export function airlineValue(a, groupOf) {
  const groups = [...new Set(a.types.map(t => groupOf[t]).filter(Boolean))];
  return airlinePrice(a.pairs, ["Widebody", "Narrowbody", "Regional"].find(t => groups.some(g => g.tier === t)), groups.length);
}
/** Base share price: a hundredth of the airline's purchase price. The hub multiplies it by the airline's market multiplier. */
export const SHARES_PER_AIRLINE = 100;
/**
 * An airline's daily multipliers for a chart: one { day, m } for each of the `days` days ending on `endDay`.
 * history: [[day, m]], a point for each day the multiplier changed (the hub's /tropo/stocks/CODE). It holds
 * between points and was 1 before the first; with no history at all it has always been `current`.
 */
export function priceSeries(history, current, endDay, days) {
  const hist = [...(history || [])].sort((a, b) => (a[0] < b[0] ? -1 : 1)), end = Date.parse(`${endDay}T00:00:00Z`), out = [];
  let i = 0, m = hist.length ? 1 : current;
  for (let n = days - 1; n >= 0; n--) {
    const day = new Date(end - n * 86400000).toISOString().slice(0, 10);
    while (i < hist.length && hist[i][0] <= day) m = hist[i++][1];
    out.push({ day, m });
  }
  return out;
}
/** Round axis values covering lo..hi: about `count` ticks on a 1, 2, 2.5 or 5 step. */
export function niceTicks(lo, hi, count = 4) {
  if (!(hi > lo)) return [lo];
  const raw = (hi - lo) / count, pow = 10 ** Math.floor(Math.log10(raw)), step = [1, 2, 2.5, 5, 10].map(k => k * pow).find(s => s >= raw);
  const out = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + step * 1e-9; v += step) out.push(Math.round(v * 1e6) / 1e6);
  return out;
}
export const baseSharePrice = value => Math.round(value / SHARES_PER_AIRLINE * 100) / 100;
export const sharePrice = (value, mult = 1) => Math.round(baseSharePrice(value) * mult * 100) / 100;

/* ---------- training bonds and flow-up ---------- */

/**
 * A type rating costs the pilot nothing: the airline that trains them pays, and the pilot owes it a bond
 * of the rating's price. Flight pay earned for that airline on the rating's aircraft counts the bond down
 * (the pay itself is not reduced). While a bond is open no airline trains the pilot again; they can also
 * pay off what is left. bond: { rating, name, airline, amt, left, types }.
 * Returns what is left of the bond after a flight ({ airline, type, pay }); 0 means cleared.
 */
export function bondAfter(bond, flight) {
  if (!bond || flight.airline !== bond.airline || !bond.types.includes(flight.type)) return bond ? bond.left : 0;
  return Math.max(0, Math.round((bond.left - (Number(flight.pay) || 0)) * 100) / 100);
}

/** Hours flown for one airline on the given aircraft types (accepted flights only). */
export function hoursFor(flights, airline, types) {
  const set = new Set(types);
  return flights.filter(f => f.status === "Accepted" && f.airline === airline && set.has(f.type)).reduce((n, f) => n + (Number(f.minutes) || 0), 0) / 60;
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

/* ---------- dispatcher: itinerary generator ---------- */

/**
 * A chain of flights, each leaving from where the one before arrived.
 * flights: [{id, dep, arr, ...}], only flights the pilot may fly (the caller filters airline, aircraft and time).
 * opts: start (airport), legs (count), conclude (airports; the last leg arrives at one of them),
 *       preferNew + flown (Set of "DEP-ARR" already flown), preferBases + bases (Set of airports).
 * Preferences weight the draw, they never rule a flight out; an airport nothing leaves from is a last resort. rnd: a Math.random stand-in for tests.
 * Returns {legs} or {error}: "start" (nothing leaves the start), "conclude" (no chain of that length
 * ends there), "route" (no chain of that length at all).
 */
export function generateItinerary(flights, opts, rnd = Math.random) {
  const n = Math.max(1, Math.floor(opts.legs) || 1);
  const from = new Map();                      // dep -> arr -> flights
  for (const f of flights) {
    if (f.dep === f.arr) continue;
    let m = from.get(f.dep);
    if (!m) from.set(f.dep, m = new Map());
    let list = m.get(f.arr);
    if (!list) m.set(f.arr, list = []);
    list.push(f);
  }
  if (!from.has(opts.start)) return { error: "start" };
  // ok[k]: the airports k legs can still be flown from (and end at a "conclude" airport). null: any airport.
  const end = opts.conclude?.length ? new Set(opts.conclude) : null;
  const ok = [end];
  for (let k = 1; k <= n; k++) {
    const next = ok[k - 1], s = new Set();
    for (const [dep, m] of from) for (const arr of m.keys()) if (!next || next.has(arr)) { s.add(dep); break; }
    ok.push(s);
  }
  if (!ok[n].has(opts.start)) return { error: end ? "conclude" : "route" };
  const bases = opts.bases || new Set(), flown = opts.flown || new Set();
  for (let attempt = 0; attempt < 30; attempt++) {
    const legs = [], used = new Set(), pairs = new Set();
    let at = opts.start, before = null;
    for (let left = n - 1; left >= 0; left--) {
      const choices = [];
      let total = 0;
      for (const [arr, list] of from.get(at) || []) {
        if (ok[left] && !ok[left].has(arr)) continue;
        const free = list.filter(f => !used.has(f.id + f.dep));
        if (!free.length) continue;
        const key = `${at}-${arr}`;
        let w = 1;
        if (opts.preferNew && !flown.has(key) && !pairs.has(key)) w *= 5;
        if (opts.preferBases && (bases.has(at) || bases.has(arr))) w *= 4;
        if (arr === before) w *= 0.2;          // straight back where we came from
        if (pairs.has(key)) w *= 0.1;          // the same city pair twice in one itinerary
        if (!from.has(arr)) w *= 0.02;         // nothing leaves there: the pilot would be stuck
        choices.push({ arr, free, w });
        total += w;
      }
      if (!choices.length) break;
      let x = rnd() * total, c = choices[choices.length - 1];
      for (const o of choices) { x -= o.w; if (x < 0) { c = o; break; } }
      const f = c.free[Math.min(c.free.length - 1, Math.floor(rnd() * c.free.length))];
      legs.push(f);
      used.add(f.id + f.dep);
      pairs.add(`${at}-${c.arr}`);
      before = at;
      at = c.arr;
    }
    if (legs.length === n) return { legs };
  }
  return { error: "route" };
}

/** Airport codes typed by a pilot ("DFW, KJFK") -> {airports: [ICAO], unknown: [typed]}. iata: ticket code -> ICAO. */
/** SimBrief's flight plan form, filled in for a bid: {flight "JBU2694", airline "JBU", dep, arr, type}. */
export function simbriefLink(b) {
  const flight = String(b.flight || ""), airline = String(b.airline || "");
  const num = airline && flight.startsWith(airline) ? flight.slice(airline.length) : flight;
  const q = new URLSearchParams({ orig: b.dep, dest: b.arr, type: b.type, airline, fltnum: num, units: "LBS" });
  return `https://www.simbrief.com/system/dispatch.php?${q}`;
}

export function parseAirports(text, airports, iata = {}) {
  const out = { airports: [], unknown: [] };
  for (const c of String(text || "").toUpperCase().split(/[^A-Z0-9]+/).filter(Boolean)) {
    const icao = airports[c] ? c : iata[c] && airports[iata[c]] ? iata[c] : null;
    if (!icao) out.unknown.push(c);
    else if (!out.airports.includes(icao)) out.airports.push(icao);
  }
  return out;
}

/* ---------- Career Upgrades filters ---------- */

/**
 * The airlines that pass the Career Upgrades filters.
 *   f    { name, code, region, type, group, hub, cats: [], hide, maxPrice, minRoutes, afford, rated, hasCallsign }
 *        name also matches the radio callsign; hub is a ticket or ICAO code ("DFW" or "KDFW")
 *   ctx  { owns(code), cost(airline), balance, rated(type), groupOf(type) -> pay group id }
 */
export function filterAirlines(airlines, f, ctx) {
  const q = String(f.name || "").trim().toLowerCase(), code = up(f.code), hub = up(f.hub);
  const num = v => (String(v ?? "").trim() === "" || !Number.isFinite(Number(v)) ? null : Number(v));
  const maxPrice = num(f.maxPrice), minRoutes = num(f.minRoutes), cats = f.cats || [];
  return airlines.filter(a =>
    (!q || a.name.toLowerCase().includes(q) || (a.callsign || "").toLowerCase().includes(q)) &&
    (!code || a.code.includes(code)) &&
    (!f.region || a.region === f.region) &&
    (!f.type || a.types.some(t => ctx.ratingOf(t) === f.type)) &&   // f.type is a type rating (aircraft family) id
    (!f.group || a.types.some(t => ctx.groupOf(t) === f.group)) &&
    (!hub || a.hubs.some(h => h === hub || h.endsWith(hub))) &&
    (!cats.length || cats.includes(a.category)) &&
    (!f.hide || !ctx.owns(a.code)) &&
    (maxPrice == null || ctx.cost(a) <= maxPrice) &&
    (minRoutes == null || a.pairs >= minRoutes) &&
    (!f.afford || ctx.owns(a.code) || ctx.cost(a) <= ctx.balance) &&
    (!f.rated || a.types.some(ctx.rated)));
}

/* ---------- challenges ---------- */

const WEEK_MS = 7 * 86400000;
/** Monday 0000Z of the week `now` is in (milliseconds). */
export function weekStart(now) {
  const d = new Date(now), day = (d.getUTCDay() + 6) % 7;   // Monday = 0
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() - day);
}
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
/** The first tier not claimed yet, or the last one when all are. tiers: [[goal, hours], ...] */
function nextTier(tiers, claimed, idOf) {
  return tiers.find(([goal]) => !claimed[idOf(goal)]) || tiers[tiers.length - 1];
}
export const CHALLENGE_TIERS = {
  airline: [[5, 1], [25, 3], [100, 10]],          // flights for one airline -> hours of pay
  network: [[10, 2], [25, 4]],                    // different airports landed at for one airline
  flights: [[10, 1], [50, 3], [100, 5], [250, 10], [500, 15]],
  butter: [[3, 0.5], [5, 1], [10, 2]],            // landings in a row softer than BUTTER_FPM
  countries: [[3, 1], [10, 3], [25, 6]],
};
export const BUTTER_FPM = -150, LONG_HAUL_NM = 3000;
export const WEEK_HOURS = { busy: 0.75, smooth: 0.5, airline: 0.5, fresh: 0.5, long: 0.5 };

/**
 * A pilot's challenges, made from their own logbook. A reward is a number of hours of pay, so it keeps
 * its weight as the pilot moves up: weekly and personal ones use `rate` (the starting hourly rate of the
 * pilot's best pay group), an airline's use that airline's own rate.
 *   flights  the logbook (only accepted flights count)
 *   o.now    time in ms;  o.rate  $/h;  o.claims  {id: time claimed}
 *   o.owned  [{code, name, rate}] the pilot's airlines;  o.airports  {ICAO: {country}}
 * Weekly challenges run Monday 0000Z to Monday 0000Z; their targets come from the flights before that
 * week, so they do not move during it. Returns [{id, group: "week"|"career", title, desc, n, goal, unit,
 * hours, reward, done, claimed}].
 */
export function buildChallenges(flights, o) {
  const now = o.now, claims = o.claims || {}, owned = o.owned || [], airports = o.airports || {};
  const all = flights.filter(f => f.status === "Accepted").sort((a, b) => a.ts - b.ts);
  const start = weekStart(now), wid = new Date(start).toISOString().slice(0, 10);
  const before = all.filter(f => f.ts < start), week = all.filter(f => f.ts >= start && f.ts < start + WEEK_MS);
  const money = (hours, rate) => Math.max(5, Math.round((hours * rate) / 5) * 5);
  const out = [];
  const add = (group, id, title, desc, n, goal, hours, rate, unit = "") => {
    n = Math.min(goal, Math.max(0, Math.round(n)));
    out.push({ id, group, title, desc, n, goal, unit, hours, reward: money(hours, rate), done: n >= goal, claimed: !!claims[id] });
  };
  const fpm = n => `${Math.round(n)} fpm`;
  const softer = (f, than) => Number.isFinite(f.landingRate) && f.landingRate > than;

  /* this week */
  const recent = before.filter(f => f.ts >= start - 4 * WEEK_MS).length / 4;
  const busy = clamp(Math.round(recent) + 1, 3, 10);
  add("week", `w-${wid}-busy`, "Busy week", before.length ? `Fly ${busy} flights this week. You averaged ${recent.toFixed(1)} a week over the last four.` : `Fly ${busy} flights this week.`,
    week.length, busy, WEEK_HOURS.busy, o.rate);

  const rates = before.map(f => f.landingRate).filter(Number.isFinite);
  const avg = rates.length >= 3 ? rates.reduce((s, r) => s + r, 0) / rates.length : null;
  const target = avg == null ? -200 : clamp(Math.round(avg), -300, -80);
  add("week", `w-${wid}-smooth`, "Smoother than usual",
    avg == null ? `Make 3 landings softer than ${fpm(target)} this week.`
      : `Your average landing is ${fpm(avg)}. Make 3 landings softer than ${Math.round(avg) === target ? "that" : fpm(target)} this week.`,
    week.filter(f => softer(f, target)).length, 3, WEEK_HOURS.smooth, o.rate);

  if (owned.length) {
    const pick = [...owned].sort((a, b) => a.code.localeCompare(b.code))[Math.floor(start / WEEK_MS) % owned.length];
    add("week", `w-${wid}-airline`, `${pick.name} week`, `Fly 3 flights for ${pick.name} this week.`,
      week.filter(f => f.airline === pick.code).length, 3, WEEK_HOURS.airline, o.rate);
  }

  const seen = new Set(before.map(f => f.arr));
  add("week", `w-${wid}-fresh`, "New horizons", "Land at 2 airports you had never landed at before this week.",
    new Set(week.map(f => f.arr).filter(a => !seen.has(a))).size, 2, WEEK_HOURS.fresh, o.rate);

  const typical = before.length ? before.reduce((s, f) => s + (f.distNm || 0), 0) / before.length : 0;
  const far = clamp(Math.ceil((typical * 1.25) / 50) * 50, 300, 4500);
  add("week", `w-${wid}-long`, "Stretch your legs", before.length ? `Fly one leg of ${far.toLocaleString("en-US")} NM or more this week. Your usual leg is ${Math.round(typical).toLocaleString("en-US")} NM.` : `Fly one leg of ${far} NM or more this week.`,
    Math.max(0, ...week.map(f => f.distNm || 0)), far, WEEK_HOURS.long, o.rate, "NM");

  /* career */
  for (const a of owned) {
    const mine = all.filter(f => f.airline === a.code);
    const [goal, hours] = nextTier(CHALLENGE_TIERS.airline, claims, g => `a-${a.code}-${g}`);
    add("career", `a-${a.code}-${goal}`, `${a.name}: ${goal} flights`, `Fly ${goal} flights for ${a.name}.`, mine.length, goal, hours, a.rate);
    const [apts, h2] = nextTier(CHALLENGE_TIERS.network, claims, g => `n-${a.code}-${g}`);
    add("career", `n-${a.code}-${apts}`, `${a.name} network`, `Land at ${apts} different airports flying for ${a.name}.`, new Set(mine.map(f => f.arr)).size, apts, h2, a.rate);
  }
  {
    const [goal, hours] = nextTier(CHALLENGE_TIERS.flights, claims, g => `f-${g}`);
    add("career", `f-${goal}`, `${goal} flights`, `Log ${goal} flights in total.`, all.length, goal, hours, o.rate);
  }
  {
    let best = 0, run = 0;
    for (const f of all) { run = softer(f, BUTTER_FPM) ? run + 1 : 0; best = Math.max(best, run); }
    const [goal, hours] = nextTier(CHALLENGE_TIERS.butter, claims, g => `b-${g}`);
    add("career", `b-${goal}`, "Butter", `Make ${goal} landings in a row softer than ${fpm(BUTTER_FPM)}. Your best run is ${best}.`, best, goal, hours, o.rate);
  }
  {
    const n = new Set(all.map(f => airports[f.arr]?.country).filter(Boolean)).size;
    const [goal, hours] = nextTier(CHALLENGE_TIERS.countries, claims, g => `c-${g}`);
    add("career", `c-${goal}`, "Passport stamps", `Land in ${goal} different countries.`, n, goal, hours, o.rate);
  }
  add("career", "long-haul", "Long hauler", `Fly one leg of ${LONG_HAUL_NM.toLocaleString("en-US")} NM or more.`, Math.max(0, ...all.map(f => f.distNm || 0)), LONG_HAUL_NM, 2, o.rate, "NM");
  return out;
}
