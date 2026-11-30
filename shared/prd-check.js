// Preferred Route Checker (prd-check.html): compares a departure's filed route with the FAA National Preferred
// Routes from its departure airport to its destination (data/prd/to-<DEST>.json, built by
// scripts/build-prd-data.mjs). Eligibility (altitude, aircraft class, equipment, hours) is the EDST Route Menu's
// (shared/edst-apr.js). No preferred route for the city pair, or none that applies to the flight: no flag.
// Tests: node scripts/test-prd-check.mjs

import { aprProblems } from "./edst-apr.js";
import { shortApt } from "./edst-acl-route.js";

/** SID / STAR with its version digit dropped (OZZZI2 -> OZZZI#), so a new chart number still matches. */
export function procBase(tok) {
  const m = /^([A-Z]{3,6})\d([A-Z]?)$/.exec(tok);
  return m ? `${m[1]}#${m[2]}` : tok;
}
const isProc = (t) => /#/.test(t);

/** Filed altitude ("35000", "FL350", "F350", "350") -> hundreds of feet, or 0. */
export function filedAltHundreds(a) {
  const s = String(a ?? "").toUpperCase().replace(/^F(?:L)?/, "");
  const n = parseInt(s, 10);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return n >= 1000 ? Math.round(n / 100) : n;
}

/**
 * Route string -> comparable tokens: airports, DCT, speed / level changes and "/..." suffixes dropped,
 * ERAM dots split, procedure versions dropped, repeats collapsed.
 */
export function routeTokens(route, dep, arr) {
  return routeParts(route, dep, arr).map((p) => p.t);
}

/** routeTokens with each token's text as written: [{t, raw}]. */
export function routeParts(route, dep, arr) {
  const drop = new Set(["DCT", "IFR", "VFR", "SID", "STAR", ""]);
  for (const a of [dep, arr]) {
    const s = String(a || "").toUpperCase();
    if (s) { drop.add(s); drop.add(shortApt(s)); }
  }
  const out = [];
  for (let raw of String(route || "").toUpperCase().split(/[\s.]+/)) {
    raw = raw.split("/")[0].replace(/[^A-Z0-9]/g, "");
    if (drop.has(raw)) continue;
    if (/^[NKM]\d{3,4}(?:[FASM]\d{3,4}|VFR)?$/.test(raw) && /\d{3}/.test(raw)) continue;   // N0450F350, M082F370
    const t = procBase(raw);
    if (!out.length || out[out.length - 1].t !== t) out.push({ t, raw });
  }
  return out;
}

/** Longest common subsequence: {len, a: Set of matched indexes in a, b: Set in b}. */
function lcs(a, b) {
  const n = a.length, m = b.length;
  const d = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    d[i][j] = a[i] === b[j] ? d[i + 1][j + 1] + 1 : Math.max(d[i + 1][j], d[i][j + 1]);
  const ia = new Set(), ib = new Set();
  for (let i = 0, j = 0; i < n && j < m;) {
    if (a[i] === b[j]) { ia.add(i); ib.add(j); i++; j++; }
    else if (d[i + 1][j] >= d[i][j + 1]) i++;
    else j++;
  }
  return { len: d[0][0], a: ia, b: ib };
}

/**
 * Compare filed tokens with one preferred route's tokens.
 * A SID at the start or a STAR at the end that the preferred route leaves open is accepted.
 * Returns {level: "match" | "close" | "mismatch", score (0..1), filedOff: [filed indexes not on the preferred
 * route], missing: [preferred tokens the filed route doesn't have]}.
 */
export function compareRoute(filed, pref) {
  let lo = 0, hi = filed.length;
  if (filed.length && isProc(filed[0]) && !(pref.length && isProc(pref[0])) && !pref.includes(filed[0])) lo = 1;
  if (hi > lo && isProc(filed[hi - 1]) && !(pref.length && isProc(pref[pref.length - 1])) && !pref.includes(filed[hi - 1])) hi--;
  const core = filed.slice(lo, hi);
  const L = lcs(core, pref);
  const filedOff = [];
  core.forEach((_, i) => { if (!L.a.has(i)) filedOff.push(i + lo); });
  const missing = pref.filter((_, j) => !L.b.has(j));
  let level = "mismatch";
  if (!filedOff.length && !missing.length) level = "match";
  else if (!missing.length && core.length) level = "close";               // every preferred item, in order, plus extras
  else if (pref.length >= 3 && missing.length === 1 && filedOff.length <= 1 && core.length) level = "close";
  const score = (2 * L.len) / Math.max(1, core.length + pref.length);
  return { level, score, filedOff, missing };
}

/** Preferred-route time window check needs a time: the filed departure time (HHMM) if it's soon, else now. */
export function checkTime(deptime, now = Date.now()) {
  const m = /^(\d{2})(\d{2})$/.exec(String(deptime || ""));
  if (!m || +m[1] > 23 || +m[2] > 59) return now;
  const d = new Date(now);
  let t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), +m[1], +m[2]);
  if (t < now - 6 * 3600e3) t += 86400e3;
  if (t > now + 18 * 3600e3) t -= 86400e3;
  return Math.max(t, now);
}

const RANK = { match: 0, close: 1, mismatch: 2 };

/**
 * Check one flight.
 * f: {dep, arr, route, type (FAA form, e.g. "B738/L"), tas, altitude, deptime}
 * rows: data/prd/to-<shortApt(arr)>.json rows (or [] / null when the destination has none).
 * Returns {status: "ok" | "check" | "flag" | "none" | "na", best, prefs: [{row, route, tokens, eligible,
 * problems, cmp}], filed: tokens, filedParts: [{t, raw}]}
 *   none: no preferred route for the city pair. na: there are some, but none applies to this flight
 *   (altitude, aircraft class, equipment or hours). Neither is flagged.
 */
export function checkFlight(f, rows, now = Date.now()) {
  const depS = shortApt(f.dep), depI = String(f.dep || "").toUpperCase();
  const arrS = shortApt(f.arr), arrI = String(f.arr || "").toUpperCase();
  const filedParts = routeParts(f.route, f.dep, f.arr);
  const filed = filedParts.map((p) => p.t);
  const flight = { type: f.type, tas: f.tas || 0, alt: filedAltHundreds(f.altitude) };
  const at = checkTime(f.deptime, now);
  const seen = new Set();
  const prefs = [];
  for (const row of rows || []) {
    const [orig, route] = row;
    if (orig !== depS && orig !== depI) continue;
    if (seen.has(route)) continue;
    seen.add(route);
    const parts = routeParts(route, orig, arrS).filter((p) => p.t !== arrI && p.t !== depI);
    const tokens = parts.map((p) => p.t);
    const problems = aprProblems(row, flight, at);
    prefs.push({ row, route, tokens, parts, eligible: !problems.length, problems, cmp: compareRoute(filed, tokens) });
  }
  const order = (a, b) => (b.eligible - a.eligible) || (RANK[a.cmp.level] - RANK[b.cmp.level]) || (b.cmp.score - a.cmp.score) || ((a.row[8] || 0) - (b.row[8] || 0));
  prefs.sort(order);
  if (!prefs.length) return { status: "none", best: null, prefs, filed, filedParts };
  const best = prefs[0];
  if (!best.eligible) return { status: "na", best: null, prefs, filed, filedParts };
  const status = best.cmp.level === "match" ? "ok" : best.cmp.level === "close" ? "check" : "flag";
  return { status, best, prefs, filed, filedParts };
}
