#!/usr/bin/env node
/**
 * Builds TBFM adaptations (data/tbfm/<APT>.json) for the Command Center's Airport Status airports from
 * the navigation data: node scripts/build-tbfm-adaptations.mjs [KBOS KDFW ...]   (default: all but KATL,
 * which is hand-made). A file whose "hand": true is never overwritten.
 *
 * Meter fixes: one per STAR flow, on the STAR's common route about 45 nm out (TBFM's corner posts sit
 * 30-60 nm out); STARs that meet at the same fix share it. Runway configurations: the two directions of
 * the airport's main runway axis, arrivals on the (up to three) longest runways within 25 degrees of
 * the flow, each meter fix sent to the runway on its side. `gates` names, per STAR, the fix where its ETA is
 * taken when that STAR joins a meter fix within 3 nm without passing it. Rates from the Command Center's typical AAR.
 * All of it is a starting point for a simulation aid, to be tuned per airport.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const P = JSON.parse(fs.readFileSync(path.join(ROOT, "data/nav/procedures.json"), "utf8"));
const R = JSON.parse(fs.readFileSync(path.join(ROOT, "data/nav/runways.json"), "utf8"));
const OUT = path.join(ROOT, "data/tbfm");

/** Same table as DEFAULT_AAR in shared/command-center-app.js (typical VMC arrival rates). */
export const AAR = {
  KATL: 126, KBOS: 60, KBWI: 40, KCLE: 40, KCLT: 82, KCVG: 72, KDCA: 36, KDEN: 114, KDFW: 120, KDTW: 92, KEWR: 40,
  KFLL: 44, PHNL: 40, KIAD: 96, KIAH: 80, KJFK: 44, KLAS: 52, KLAX: 72, KLGA: 36, KMCO: 72, KMDW: 32, KMEM: 76,
  KMIA: 68, KMSP: 90, KORD: 112, KPDX: 40, KPHL: 48, KPHX: 72, KPIT: 60, KSAN: 28, KSEA: 48, KSFO: 54, KSLC: 64,
  KSTL: 52, KTPA: 52, KDAL: 20, KOKC: 40, KMSY: 30,
};
const NAMES = {
  KATL: "Atlanta Hartsfield-Jackson", KBOS: "Boston Logan", KBWI: "Baltimore/Washington", KCLE: "Cleveland Hopkins",
  KCLT: "Charlotte Douglas", KCVG: "Cincinnati/Northern Kentucky", KDAL: "Dallas Love Field", KDCA: "Washington National",
  KDEN: "Denver", KDFW: "Dallas/Fort Worth", KDTW: "Detroit Metro", KEWR: "Newark Liberty", KFLL: "Fort Lauderdale",
  KIAD: "Washington Dulles", KIAH: "Houston Bush", KJFK: "New York JFK", KLAS: "Las Vegas Harry Reid", KLAX: "Los Angeles",
  KLGA: "New York LaGuardia", KMCO: "Orlando", KMDW: "Chicago Midway", KMEM: "Memphis", KMIA: "Miami", KMSP: "Minneapolis-St Paul",
  KMSY: "New Orleans", KOKC: "Oklahoma City Will Rogers", KORD: "Chicago O'Hare", KPDX: "Portland", KPHL: "Philadelphia",
  KPHX: "Phoenix Sky Harbor", KPIT: "Pittsburgh", KSAN: "San Diego", KSEA: "Seattle-Tacoma", KSFO: "San Francisco",
  KSLC: "Salt Lake City", KSTL: "St. Louis Lambert", KTPA: "Tampa", PHNL: "Honolulu Daniel K. Inouye",
};
const ARTCC = {
  KATL: "ZTL", KBOS: "ZBW", KBWI: "ZDC", KCLE: "ZOB", KCLT: "ZTL", KCVG: "ZID", KDAL: "ZFW", KDCA: "ZDC", KDEN: "ZDV", KDFW: "ZFW",
  KDTW: "ZOB", KEWR: "ZNY", KFLL: "ZMA", KIAD: "ZDC", KIAH: "ZHU", KJFK: "ZNY", KLAS: "ZLA", KLAX: "ZLA", KLGA: "ZNY", KMCO: "ZJX",
  KMDW: "ZAU", KMEM: "ZME", KMIA: "ZMA", KMSP: "ZMP", KMSY: "ZHU", KOKC: "ZFW", KORD: "ZAU", KPDX: "ZSE", KPHL: "ZNY", KPHX: "ZAB",
  KPIT: "ZOB", KSAN: "ZLA", KSEA: "ZSE", KSFO: "ZOA", KSLC: "ZLC", KSTL: "ZKC", KTPA: "ZJX", PHNL: "ZHN",
};

const rad = (d) => (d * Math.PI) / 180, deg = (r) => (r * 180) / Math.PI;
export function distNm(a, b) {
  const dLat = rad(b[0] - a[0]), dLon = rad(b[1] - a[1]);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a[0])) * Math.cos(rad(b[0])) * Math.sin(dLon / 2) ** 2;
  return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
}
export function brg(a, b) {
  const y = Math.sin(rad(b[1] - a[1])) * Math.cos(rad(b[0]));
  const x = Math.cos(rad(a[0])) * Math.sin(rad(b[0])) - Math.sin(rad(a[0])) * Math.cos(rad(b[0])) * Math.cos(rad(b[1] - a[1]));
  return (deg(Math.atan2(y, x)) + 360) % 360;
}
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);
const OCT = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
const octant = (b) => OCT[Math.round(b / 45) % 8];
const FLOW = ["NORTH", "NORTHEAST", "EAST", "SOUTHEAST", "SOUTH", "SOUTHWEST", "WEST", "NORTHWEST"];
const project = (ll, b, nm) => {
  const d = nm / 3440.065, la = rad(ll[0]), lo = rad(ll[1]), t = rad(b);
  const la2 = Math.asin(Math.sin(la) * Math.cos(d) + Math.cos(la) * Math.sin(d) * Math.cos(t));
  const lo2 = lo + Math.atan2(Math.sin(t) * Math.sin(d) * Math.cos(la), Math.cos(d) - Math.sin(la) * Math.sin(la2));
  return [+deg(la2).toFixed(5), +deg(lo2).toFixed(5)];
};

/** The meter fix of one STAR: [name, lat, lon], or null. */
export function starMeterPoint(p, apt) {
  const near = (pts) => pts.filter((x) => { const d = distNm([x[1], x[2]], apt); return d >= 20 && d <= 75; });
  const score = (x) => Math.abs(distNm([x[1], x[2]], apt) - 45);
  const common = (p.common || []).filter((x) => x && x[0]);
  const cand = near(common);
  if (cand.length) return cand.sort((a, b) => score(a) - score(b))[0];
  // No common route in range: the point most enroute transitions share (their merge point).
  const tr = Object.entries(p.transitions || {}).filter(([k]) => !/^RW/.test(k)).map(([, v]) => v);
  const count = new Map();
  for (const t of tr) for (const x of new Set(near(t).map((y) => y[0]))) count.set(x, (count.get(x) || 0) + 1);
  const all = new Map(tr.flat().map((x) => [x[0], x]));
  const best = [...count.entries()].sort((a, b) => b[1] - a[1] || score(all.get(a[0])) - score(all.get(b[0])))[0];
  if (best && best[1] >= Math.max(2, tr.length / 2)) return all.get(best[0]);
  // A common route that starts farther out: its point nearest 45 nm.
  if (common.length) { const x = [...common].sort((a, b) => score(a) - score(b))[0]; const d = distNm([x[1], x[2]], apt); if (d >= 12 && d <= 110) return x; }
  return null;
}

/** Runway configurations: the main axis both ways. */
export function runwayConfigs(rwys, ll) {
  const longest = Math.max(...rwys.map((r) => r[4]));
  const usable = rwys.filter((r) => r[4] >= Math.min(5000, longest * 0.6));
  const clusters = [];
  for (const r of usable) {
    let c = clusters.find((x) => angDiff(x.h, r[3]) <= 20);
    if (!c) clusters.push((c = { h: r[3], len: 0, rw: [] }));
    c.len += r[4]; c.rw.push(r);
  }
  clusters.sort((a, b) => b.len - a.len || a.h - b.h);
  const main = clusters[0];
  const flows = [main.h, (main.h + 180) % 360];
  const out = {};
  for (const h of flows) {
    const arr = usable.filter((r) => angDiff(r[3], h) <= 25).sort((a, b) => b[4] - a[4]).slice(0, 3);
    if (!arr.length) continue;
    const name = FLOW[Math.round(h / 45) % 8];
    out[name] = { name, flowHdg: h, arrivals: arr.map((r) => r[0]), rw: arr };
  }
  return out;
}

/** Each meter fix to the arrival runway on its side of the flow. */
export function assignRunways(cfg, fixes, apt) {
  // Lateral position across the landing direction (positive = right of an arriving aircraft).
  const side = (ll) => { const b = brg(apt, ll), d = distNm(apt, ll); return Math.sin(rad(b - cfg.flowHdg)) * d; };
  const rw = [...cfg.rw].sort((a, b) => side([a[1], a[2]]) - side([b[1], b[2]]));
  const fx = Object.entries(fixes).sort((a, b) => side(a[1].ll) - side(b[1].ll));
  const map = {};
  fx.forEach(([k], i) => { map[k] = rw[Math.min(rw.length - 1, Math.floor((i * rw.length) / fx.length))][0]; });
  return map;
}

export function buildAdaptation(icao) {
  const rwys = R[icao];
  if (!rwys || !rwys.length) throw new Error(`${icao}: no runways in the nav data`);
  const ll = [+(rwys.reduce((a, r) => a + r[1], 0) / rwys.length).toFixed(4), +(rwys.reduce((a, r) => a + r[2], 0) / rwys.length).toFixed(4)];
  const fixes = {};
  const stars = Object.entries(P).filter(([, p]) => p.type === "STAR" && (p.apt || []).includes(icao)).sort(([a], [b]) => a.localeCompare(b));
  for (const [name, p] of stars) {
    const m = starMeterPoint(p, ll);
    if (!m) continue;
    const base = name.replace(/\d[A-Z]?$/, "");
    // STARs meeting at the same fix, or within 3 nm of one already chosen, share it.
    let key = fixes[m[0]] ? m[0] : Object.keys(fixes).find((k) => distNm(fixes[k].ll, [m[1], m[2]]) < 3);
    if (!key) { key = m[0]; fixes[key] = { stars: [], ll: [m[1], m[2]], corner: octant(brg(ll, [m[1], m[2]])) }; }
    if (!fixes[key].stars.includes(base)) fixes[key].stars.push(base);
    // A STAR merged into a nearby fix it doesn't pass: its ETA is measured at its own point.
    if (m[0] !== key) (fixes[key].gates || (fixes[key].gates = {}))[base] = m[0];
  }
  let note = "VATFLOW TBFM adaptation (simulation aid, not FAA data), generated by scripts/build-tbfm-adaptations.mjs from the nav data: meter fixes on each STAR's common route about 45 nm out, configurations from the main runway axis, rates from the typical AAR. Tune before use.";
  if (!Object.keys(fixes).length) {
    // No STARs in the nav data (Honolulu): meter points on a 40 nm arc in each quadrant; ETAs are straight-line estimates.
    for (const b of [45, 135, 225, 315]) fixes[`ARC${octant(b)}`] = { stars: [], ll: project(ll, b, 40), corner: octant(b), arc: true };
    note += " No STARs in the nav data: the meter points are 40 nm arc points by quadrant and every ETA is low confidence.";
  }
  const cfgs = runwayConfigs(rwys, ll);
  const aar = AAR[icao] || 40;
  const runwayConfigsOut = {};
  const rwyRate = {};
  for (const c of Object.values(cfgs)) {
    runwayConfigsOut[c.name] = { name: c.name, arrivals: c.arrivals, fixRunway: assignRunways(c, fixes, ll) };
    for (const r of c.arrivals) rwyRate[r] = Math.ceil(aar / c.arrivals.length);
  }
  const nFix = Object.keys(fixes).length;
  const mfRate = {};
  for (const k of Object.keys(fixes)) mfRate[k] = Math.max(10, Math.round((aar * 1.4) / nFix));
  return {
    apt: icao, name: NAMES[icao] || icao, ll, artcc: ARTCC[icao] || null, generated: true, note,
    meterFixes: fixes, outerArcNm: 150, runwayConfig: Object.keys(runwayConfigsOut)[0], runwayConfigs: runwayConfigsOut,
    aar, rwyRate, mfRate, mitNm: 5, mfGs: 320, finalKt: 140,
    freeze: { by: "nm", nm: 220, min: 19 }, seqFreezeMin: 5, maxTraconDelayMin: 3, amdtMin: 1,
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const list = process.argv.slice(2).length ? process.argv.slice(2).map((s) => s.toUpperCase()) : Object.keys(AAR).filter((a) => a !== "KATL");
  for (const icao of list) {
    const file = path.join(OUT, `${icao}.json`);
    if (fs.existsSync(file) && JSON.parse(fs.readFileSync(file, "utf8")).hand) { console.log(`${icao}: hand-made, kept`); continue; }
    const A = buildAdaptation(icao);
    fs.writeFileSync(file, JSON.stringify(A, null, 2) + "\n");
    const c = A.runwayConfigs;
    console.log(`${icao}: ${Object.keys(A.meterFixes).length} meter fixes (${Object.entries(A.meterFixes).map(([k, v]) => `${k}:${v.stars.join("/") || "arc"}`).join(" ")}) · ${Object.values(c).map((x) => `${x.name} ${x.arrivals.join("/")}`).join(" | ")}`);
  }
  const all = fs.readdirSync(OUT).filter((f) => /^[A-Z0-9]{4}\.json$/.test(f)).map((f) => f.slice(0, 4)).sort();
  fs.writeFileSync(path.join(OUT, "index.json"), JSON.stringify(all) + "\n");
  console.log(`index.json: ${all.length} airports`);
}
