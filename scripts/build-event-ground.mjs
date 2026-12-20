#!/usr/bin/env node
/**
 * Rebuild a past VATSIM event's ground picture from StatSim (https://statsim.net), to calibrate how
 * the AAR demand graphs should count traffic still on the ground.
 *
 * For every arrival at the event's fields in the window, StatSim's flight page keeps a position log
 * from the moment the pilot connected. From it: when the pilot connected, first moved (pushback or
 * taxi) and got airborne, and when it landed. For the busiest origins, the departures list gives the
 * rate each origin actually pushed out during the event.
 *
 * What StatSim cannot give (needs the live recorder): the P-time, clearance (squawk), the tuned
 * frequency, prefiles, and pilots who connected but never departed (no-shows are not in its lists).
 *
 * Usage:
 *   node scripts/build-event-ground.mjs <event id> [--cache DIR] [--refresh]
 *   node scripts/build-event-ground.mjs --report data/event-ground/<file>.json
 * Events are listed in EVENTS below. Output: data/event-ground/<id>.json, then a printed report.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { summarize, report } from "./lib/event-ground-core.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname, "..");
const BASE = "https://statsim.net";
const UA = "VATFLOW-event-ground/1.0 (+https://vatflow.io)";
const HOUR = 3600e3;

/** t0 is the event start (the debriefs' t0). The window runs from 2 h before to 6 h after it. */
export const EVENTS = {
  "kmco-halloween-fno-2026-10-09": { name: "KMCO Halloween FNO", fields: ["KMCO"], t0: "2026-10-09T22:00Z" },
  "zdc-capital-christmas-2026-12-04": { name: "ZDC Capital Christmas", fields: ["KIAD", "KDCA", "KBWI"], t0: "2026-12-04T23:00Z" },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };

async function getText(url, tries = 3) {
  let last;
  for (let i = 0; i < tries; i++) {
    try {
      const r = await fetch(url, { headers: { "User-Agent": UA } });
      if (!r.ok) throw new Error("HTTP " + r.status);
      return await r.text();
    } catch (e) { last = e; await sleep(2000 * (i + 1)); }
  }
  throw new Error(url + ": " + (last && last.message));
}

/** StatSim list times are UTC "YYYY-MM-DD HH:MM". */
function parseUtc(s) {
  const m = String(s || "").trim().match(/^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})/);
  return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null;
}

/** Departed / Arrived tables of an airport page: {dep: [...], arr: [...]}, rows {id, cs, t, apt, ac}. */
export function parseAirportPage(html) {
  const i = html.indexOf("Arrived (");
  const part = (s) => {
    const out = [];
    const re = /<a href="\/flights\/detail\/(\d+)">([^<]*)<\/a><\/td>\s*<td>([^<]*)<\/td>\s*<td>(?:<a[^>]*>)?([^<]*)(?:<\/a>)?<\/td>\s*<td>([^<]*)<\/td>/g;
    let m;
    while ((m = re.exec(s))) out.push({ id: +m[1], cs: m[2].trim(), t: parseUtc(m[3]), apt: m[4].trim(), ac: m[5].trim() });
    return out;
  };
  return i < 0 ? { dep: part(html), arr: [] } : { dep: part(html.slice(0, i)), arr: part(html.slice(i)) };
}

/** The position log of a flight page: [{t, lat, lon, alt, spd}] in time order. */
export function parsePositions(html) {
  const m = html.match(/positions\s*=\s*(\[[\s\S]*?\]);/);
  if (!m) return [];
  let a;
  try { a = JSON.parse(m[1]); } catch (_) { return []; }
  return a.map((p) => ({ t: Date.parse(p.time), lat: p.lat, lon: p.lng, alt: p.alt, spd: p.spd }))
    .filter((p) => isFinite(p.t)).sort((x, y) => x.t - y.t);
}

const windowUrl = (icao, from, to) => {
  const f = (ms) => encodeURIComponent(new Date(ms).toISOString().slice(0, 16));
  return `${BASE}/flights/airport/${icao}/custom/${f(from)}/${f(to)}`;
};

async function cached(cacheDir, key, refresh, get) {
  const p = path.join(cacheDir, key);
  if (!refresh && fs.existsSync(p)) return fs.readFileSync(p, "utf8");
  const s = await get();
  fs.writeFileSync(p, s);
  await sleep(400); // be gentle with statsim.net
  return s;
}

async function build(id) {
  const ev = EVENTS[id];
  if (!ev) throw new Error(`unknown event ${id}; known: ${Object.keys(EVENTS).join(", ")}`);
  const cacheDir = opt("--cache") || path.join(os.tmpdir(), "vatflow-event-ground");
  fs.mkdirSync(cacheDir, { recursive: true });
  const refresh = args.includes("--refresh");
  const t0 = Date.parse(ev.t0), from = t0 - 2 * HOUR, to = t0 + 6 * HOUR;
  const apts = JSON.parse(fs.readFileSync(path.join(ROOT, "tropo/data/airports.json"), "utf8"));
  const ll = (icao) => (apts[icao] ? [apts[icao][3], apts[icao][4]] : null);

  const flights = [];
  for (const field of ev.fields) {
    const html = await cached(cacheDir, `apt-${field}-${from}-${to}.html`, refresh, () => getText(windowUrl(field, from, to)));
    const { arr } = parseAirportPage(html);
    console.error(`${field}: ${arr.length} arrivals`);
    let n = 0;
    for (const a of arr) {
      const page = await cached(cacheDir, `flight-${a.id}.html`, refresh, () => getText(`${BASE}/flights/detail/${a.id}`));
      flights.push({ ...a, dest: field, pos: parsePositions(page) });
      if (++n % 25 === 0) console.error(`  ${n}/${arr.length}`);
    }
  }

  // Origins that sent the event at least 4 arrivals: what they pushed out in the window, to anywhere.
  const byOrigin = {};
  for (const f of flights) byOrigin[f.apt] = (byOrigin[f.apt] || 0) + 1;
  const origins = {};
  for (const [o, n] of Object.entries(byOrigin)) {
    if (n < 4 || !/^[A-Z0-9]{4}$/.test(o)) continue;
    const html = await cached(cacheDir, `apt-${o}-${from}-${to}.html`, refresh, () => getText(windowUrl(o, from, to)));
    origins[o] = { toEvent: n, deps: parseAirportPage(html).dep.map((d) => d.t).filter(Boolean).sort((x, y) => x - y) };
  }

  const data = summarize({ id, name: ev.name, fields: ev.fields, t0, from, to, flights, origins, ll });
  const outDir = path.join(ROOT, "data", "event-ground");
  fs.mkdirSync(outDir, { recursive: true });
  const out = path.join(outDir, `${id}.json`);
  fs.writeFileSync(out, JSON.stringify(data));
  console.error(`wrote ${path.relative(ROOT, out)}`);
  return data;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const rep = opt("--report");
  const data = rep ? JSON.parse(fs.readFileSync(rep, "utf8")) : await build(args.find((a) => !a.startsWith("--") && a !== opt("--cache")));
  console.log(report(data));
}
