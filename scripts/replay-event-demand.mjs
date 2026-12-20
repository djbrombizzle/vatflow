#!/usr/bin/env node
/**
 * Replays the arrival demand forecast through past events (data/event-ground, built by
 * build-event-ground.mjs) and scores departure-time models against the landings that happened.
 * Each event is scored with calibration taken from the other events, never from itself.
 *
 *   node scripts/replay-event-demand.mjs [data/event-ground/a.json data/event-ground/b.json ...]
 * Models and method: scripts/lib/demand-replay.mjs.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { calibrate, score, MODELS } from "./lib/demand-replay.mjs";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(ROOT, "data", "event-ground");
const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : fs.readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => path.join(dir, f));
const events = files.map((f) => JSON.parse(fs.readFileSync(f, "utf8")));
if (events.length < 2) throw new Error("needs at least two events: each is calibrated on the others");

const f1 = (x) => (x >= 0 ? "+" : "") + x.toFixed(1);
for (const ev of events) {
  const others = events.filter((e) => e !== ev).flatMap((e) => e.flights);
  const cal = calibrate(others);
  const s = score(ev.flights, cal);
  console.log(`\n${ev.name}: forecasts every 15 min from t0-60 to t0+180, scored against actual landings`);
  console.log(`Hourly bins (what the AAR is read against): bias (forecast - actual) / mean absolute error, arrivals per hour`);
  console.log(`model     0-60 min         60-120 min       120-180 min`);
  for (const m of MODELS) console.log(`${m.padEnd(8)}` + s[m].hours.map((h) => `${f1(h.bias).padStart(6)} / ${h.mae.toFixed(1).padStart(4)}    `).join(""));
  console.log(`actual  ` + s.NOW15.hours.map((h) => `${h.act.toFixed(1).padStart(6)} landed/hr   `).join(""));
  console.log(`15-min bins, bias by lead (min):  ` + s.NOW15.q15.map((_, i) => String(i * 15).padStart(6)).join(""));
  for (const m of MODELS) console.log(`  ${m.padEnd(31)}` + s[m].q15.map((q) => f1(q.bias).padStart(6)).join(""));
}
