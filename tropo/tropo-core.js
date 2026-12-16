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

export function paginate(rows, page, per) {
  const pages = Math.max(1, Math.ceil(rows.length / per));
  const p = Math.min(Math.max(1, page), pages);
  return { page: p, pages, total: rows.length, from: rows.length ? (p - 1) * per + 1 : 0, to: Math.min(rows.length, p * per), rows: rows.slice((p - 1) * per, p * per) };
}

/**
 * Demo schedules: each airline flies from every hub to a handful of airports,
 * out and back, on a type that suits the distance (long-range types only on legs of 700 nm or more). Deterministic for a seed.
 */
export function buildSchedules(airlines, airports, aircraft, seed = 7) {
  const rand = rng(seed);
  const out = [];
  for (const al of airlines) {
    let num = 100 + Math.floor(rand() * 900);
    const dests = [...new Set([...al.hubs, ...Object.keys(airports)])];
    for (const hub of al.hubs) {
      if (!airports[hub]) continue;
      const fitsFor = d => {
        const nm = distNm(airports[hub], airports[d]);
        return al.types.filter(t => aircraft[t] && nm <= aircraft[t].range && nm >= (aircraft[t].range > 4000 ? 700 : 50));
      };
      const pool = dests.filter(d => d !== hub && airports[d] && fitsFor(d).length);
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [pool[i], pool[j]] = [pool[j], pool[i]];
      }
      for (const d of pool.slice(0, 5)) {
        const nm = distNm(airports[hub], airports[d]);
        const fits = fitsFor(d);
        const type = fits[Math.floor(rand() * fits.length)];
        const minutes = blockMinutes(nm, aircraft[type].kt);
        const depMin = Math.floor(rand() * 96) * 15;
        for (const [dep, arr, off] of [[hub, d, 0], [d, hub, minutes + 50]]) {
          const t = (depMin + off) % 1440;
          out.push({
            id: `${al.code}${num}`, flight: `${al.code}${num}`, airline: al.code, dep, arr, type,
            distNm: Math.round(nm), minutes,
            depZ: `${String(Math.floor(t / 60)).padStart(2, "0")}${String(t % 60).padStart(2, "0")}Z`,
          });
          num++;
        }
      }
    }
  }
  return out;
}

/** Rank from total hours (name of the highest rank reached and the next one). */
export function rankFor(hours, ranks) {
  let cur = ranks[0], next = null;
  for (const r of ranks) {
    if (hours >= r.hours) cur = r;
    else { next = r; break; }
  }
  return { rank: cur, next, progress: next ? Math.min(1, (hours - cur.hours) / (next.hours - cur.hours)) : 1 };
}
