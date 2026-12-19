// Replays a recorded event through the Virtual D-Side and prints how much it would have said, to tune false alerts.
//   node scripts/replay-dside.mjs [debriefs/kmco-halloween-fno-2026-10-09.html] [--artcc ZJX] [--sectors 66,68] [--list] [--at 180]
// Tracks, types and filed routes are the recorded ones. The debrief has no altitudes or assigned altitudes: FL350 cruise
// with a 3:1 descent is assumed, and every aircraft shows as "altitude not known" (the worst case for alert count).
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { seedAirports } from "../shared/fca-metering.js";
import { seedNavData } from "../shared/route-engine.js";
import { seedArtccBoundaries } from "../shared/artcc-scope.js";
import { bindAirports } from "../shared/route-engine.js";
import { getAirport, hasAirport } from "../shared/fca-metering.js";
import { distNm } from "../shared/dside-core.js";
import { parseRestriction } from "../shared/dside-ntml.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const json = (p) => JSON.parse(readFileSync(join(root, p), "utf8"));

/** A ready createDsideLive for Node: everything from the repo, no network. ntml: rows of GET /hub/ntml. */
export async function offlineDside(artcc, ntml = []) {
  const apts = json("tropo/data/airports.json");
  seedAirports(Object.fromEntries(Object.entries(apts).map(([k, v]) => [k, [v[3], v[4]]])));
  seedNavData({ meta: json("data/nav/meta.json"), fixes: json("data/nav/fixes.json"), navaids: json("data/nav/navaids.json"),
    airways: json("data/nav/airways.json"), procedures: json("data/nav/procedures.json"), preferred: json("data/nav/preferred.json") });
  seedArtccBoundaries(json("data/artcc-boundaries-high.geojson"));
  bindAirports(getAirport, hasAirport);
  globalThis.fetch = async (u) => {
    const s = String(u);
    if (/VATSpy\.dat/.test(s)) return { ok: true, text: async () => "[Airports]\n" + Object.entries(apts).map(([k, v]) => `${k}|${v[0]}|${v[3]}|${v[4]}`).join("\n") };
    return { ok: true, json: async () => (/hub\/ntml/.test(s) ? { enabled: true, error: null, items: ntml } : json(s)) };
  };
  const { createDsideLive } = await import("../shared/dside-live.js");
  const d = createDsideLive({ artcc });
  await d.load();
  await d.refreshNtml();
  return d;
}

export function eventData(file) {
  const s = readFileSync(join(root, file), "utf8"), i = s.indexOf("{", s.indexOf("const DATA"));
  let depth = 0, j = i, str = false;
  for (; j < s.length; j++) {
    const c = s[j];
    if (str) { if (c === "\\") j++; else if (c === '"') str = false; continue; }
    if (c === '"') str = true; else if (c === "{") depth++; else if (c === "}" && !--depth) break;
  }
  return JSON.parse(s.slice(i, j + 1));
}

/** The VATSIM feed at minute m of the event. Tracks have a point a minute and end at the landing. */
export function feedAt(ev, m, dest = "KMCO") {
  const pilots = [];
  for (const f of ev.fl) {
    if (!f.rt || f.land == null) continue;
    const at = (x) => { const i = Math.floor(x), u = x - i, a = f.tr[i], b = f.tr[i + 1]; return [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u]; };
    const k = m - (f.land - (f.tr.length - 1));
    if (k < 2 || k + 1 >= f.tr.length) continue;
    const [la, lo] = at(k), [pa, po] = at(k - 2), end = f.tr[f.tr.length - 1], start = f.tr[0];
    const gs = Math.round(distNm(pa, po, la, lo) * 30);
    const y = (la - pa), x = (lo - po) * Math.cos(la * Math.PI / 180);
    const alt = Math.min(35000, distNm(la, lo, end[0], end[1]) * 333, distNm(la, lo, start[0], start[1]) * 300);
    pilots.push({ callsign: f.cs, latitude: la, longitude: lo, groundspeed: gs, heading: (Math.atan2(x, y) * 180 / Math.PI + 360) % 360, altitude: alt,
      flight_plan: { departure: f.o, arrival: f.apt || dest, route: f.rt, aircraft_faa: f.ac, altitude: "35000", flight_rules: "I" } });
  }
  return { pilots, controllers: [{ callsign: "ATL_CTR", facility: 6 }, { callsign: "MIA_CTR", facility: 6 }, { callsign: "DC_CTR", facility: 6 }, { callsign: "JAX_CTR", facility: 6 }] };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const arg = (n, d) => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : d; };
  const file = process.argv[2] && !process.argv[2].startsWith("--") ? process.argv[2] : "debriefs/kmco-halloween-fno-2026-10-09.html";
  const ev = eventData(file), T0 = Date.parse(ev.t0), artcc = arg("--artcc", "ZJX"), mine = arg("--sectors", "");
  const rows = ["MCO VIA ZJAYX 20 MIT", "MCO VIA GRNCH / PRICY STAR 15 MIT"].map((r, i) => ({ id: "r" + i, requesting: "F11", providing: artcc, restriction: r, startAt: T0, stopAt: T0 + 6 * 3600e3 }));
  const d = await offlineDside(artcc, rows);
  const uniq = new Map(), notes = new Map(); let n = 0, sum = 0, max = 0, ms = 0, wat = 0;
  for (let m = 60; m <= 300; m++) {
    const now = T0 + m * 60000, feed = feedAt(ev, m);
    const a = process.hrtime.bigint();
    const r = d.run(feed, { now, mine: mine ? mine.split(",") : null, horizonMin: +arg("--horizon", 15), cats: { DV: process.argv.includes("--dv") } });
    ms += Number(process.hrtime.bigint() - a) / 1e6;
    n++; sum += r.alerts.length; max = Math.max(max, r.alerts.length); wat += r.watched;
    for (const x of r.notices) notes.set(x.key, x.text);
    for (const x of r.alerts) { const k = x.cs + "|" + x.key; if (!uniq.has(k)) uniq.set(k, { ...x, m, n: 0 }); uniq.get(k).n++; }
    if (+arg("--at", -1) === m) for (const x of r.alerts) console.log(`${String(Math.round(x.act)).padStart(4)}  ${x.cs.padEnd(8)} ${x.status.padEnd(6)} ${x.text}  [${x.src.join(", ")}]${x.unsure ? " ?" : ""}`);
  }
  const cat = {}, by = {};
  for (const x of uniq.values()) { cat[x.cat] = (cat[x.cat] || 0) + 1; const k = x.cat + " " + x.text.replace(/^\d+ NM OFF/, "# NM OFF").replace(/: \d+ NM BEHIND \S+, NEED (\d+)/, " $1 MIT") + " [" + x.src.join(", ") + "]"; by[k] = (by[k] || 0) + 1; }
  console.log(`${n} minutes, ${Math.round(wat / n)} aircraft watched on average, ${Math.round(ms / n)} ms a pass`);
  console.log(`alerts on screen: ${(sum / n).toFixed(1)} average, ${max} most; ${uniq.size} in all`, cat);
  const load = d.run(feedAt(ev, 180), { now: T0 + 180 * 60000 }).load.slice(0, 5);
  console.log("notices", notes.size, [...notes.values()].slice(0, 8), "\nload at 180:", load.map((r) => `${r.name} ${r.now}/${r.in15}/${r.in30} peak ${r.peak}`).join(", "));
  for (const [k, v] of Object.entries(by).sort((a, b) => b[1] - a[1]).slice(0, process.argv.includes("--list") ? 99 : 25)) console.log(String(v).padStart(4), k);
}
