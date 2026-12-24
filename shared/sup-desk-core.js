/**
 * Tower SUP desk (sup.html): the pure parts.
 *
 * The SUP desk edits one airport's shared tower config on the vatflow hub (POST /taxi/config, the
 * same record the IDST page edits), so every tower screen for that airport follows it: the
 * VATFLOW Tower Cab in MSFS, the Web Cab (cab.html), the IDS page (ids.html), the IDST and the
 * Taxi Sequencer. Two fields are the SUP desk's own:
 *
 *   arrRunways  arrival runways, [] = from the ATIS / traffic
 *   ids         what the IDS pages show (sanitizeIds below); empty / "auto" = the IDS works it
 *               out itself, as before
 *
 * sanitizeIds must match vatflow-hub taxi-config.js sanitizeIds: the hub is what everyone reads back.
 */
import { normalizeRunway, sidBase } from "./taxi-estimate.js";

export const MAX_IDS_NOTAMS = 20;
export const MAX_IDS_TEXT = 80;
export const MAX_IDS_INTERVALS = 60;
export const FLOWS = ["NORTH", "EAST", "SOUTH", "WEST"];
/** Approach names offered on the desk (free text is allowed too). */
export const APPROACHES = ["ILS", "SVA", "VA", "RNAV", "LOC", "VOR", "CVFP", "LDA"];

/** Upper-case printable text, at most max characters; "" for anything else. */
export function idsText(v, max) {
  if (typeof v !== "string" && typeof v !== "number") return "";
  return String(v).toUpperCase().replace(/[^\x20-\x7E]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);
}

function triState(v) {
  return v === "on" || v === "off" ? v : "auto";
}

export function emptyIds() {
  return { approach: "", notams: [], splits: { LC: "", GC: "", CD: "" }, fta: "auto", ftd: "auto", flow: "", rnav: "auto", intervals: {} };
}

/** The IDS settings, cleaned up exactly as the hub stores them. */
export function sanitizeIds(raw) {
  const out = emptyIds();
  if (!raw || typeof raw !== "object") return out;
  out.approach = idsText(raw.approach, 16);
  if (Array.isArray(raw.notams)) {
    out.notams = raw.notams.map(l => idsText(l, MAX_IDS_TEXT)).filter(Boolean).slice(0, MAX_IDS_NOTAMS);
  }
  if (raw.splits && typeof raw.splits === "object") {
    for (const k of ["LC", "GC", "CD"]) out.splits[k] = idsText(raw.splits[k], 16);
  }
  out.fta = triState(raw.fta);
  out.ftd = triState(raw.ftd);
  out.flow = FLOWS.includes(raw.flow) ? raw.flow : "";
  out.rnav = triState(raw.rnav);
  if (raw.intervals && typeof raw.intervals === "object") {
    let n = 0;
    for (const [sid, txt] of Object.entries(raw.intervals)) {
      if (n >= MAX_IDS_INTERVALS) break;
      const b = sidBase(sid), t = idsText(txt, 16);
      if (/^[A-Z][A-Z0-9]{1,5}$/.test(b) && t) { out.intervals[b] = t; n++; }
    }
  }
  return out;
}

/** Runway list cleaned up as the hub does it: normalized, once each, at most 12. */
export function runwayList(list) {
  return Array.isArray(list) ? [...new Set(list.map(normalizeRunway).filter(Boolean))].slice(0, 12) : [];
}

/** The NOTAM textarea -> lines (blank lines dropped). */
export function notamLinesFromText(text) {
  return String(text || "").split(/\r?\n/).map(l => idsText(l, MAX_IDS_TEXT)).filter(Boolean).slice(0, MAX_IDS_NOTAMS);
}

/**
 * Runway ends [{id, hdg}] -> the airport's runways as pairs [[a, b]] ("09L" with "27R"), in heading order,
 * for the desk's runway table. A lone end (no opposite in the data) is a pair of one.
 */
export function runwayPairs(ends) {
  const ids = (ends || []).map(e => e.id).filter(Boolean), used = new Set(), out = [];
  const opp = id => {
    const m = /^(\d{2})([LCR]?)$/.exec(id);
    if (!m) return "";
    const n = ((+m[1] + 17) % 36) + 1, side = { L: "R", R: "L", C: "C", "": "" }[m[2]];
    return String(n).padStart(2, "0") + side;
  };
  for (const id of [...ids].sort()) {
    if (used.has(id)) continue;
    used.add(id);
    const o = opp(id);
    if (o && ids.includes(o) && !used.has(o)) { used.add(o); out.push([id, o]); } else out.push([id]);
  }
  return out;
}

/**
 * Which runway tokens a SID publishes, expanded to the airport's real ends ("08B" -> 08L, 08R).
 * Tokens with no matching end are left out.
 */
export function sidRunwayEnds(tokens, endIds) {
  const out = new Set();
  for (const t of tokens || []) {
    const id = normalizeRunway(t);
    if (!id) continue;
    if (id.endsWith("B")) { for (const s of ["L", "R", "C"]) if (endIds.includes(id.slice(0, 2) + s)) out.add(id.slice(0, 2) + s); }
    else if (endIds.includes(id)) out.add(id);
  }
  return [...out].sort();
}

/**
 * The record the desk posts: the stored config with the desk's draft on top, cleaned up.
 * draft: {rwyMode, activeRunways, arrRunways, sidRules, ids}
 */
export function deskPatch(draft) {
  const sidRules = {};
  for (const [sid, rwy] of Object.entries((draft && draft.sidRules) || {})) {
    const s = sidBase(sid), r = normalizeRunway(rwy);
    if (s && r) sidRules[s] = r;
  }
  return {
    rwyMode: draft && draft.rwyMode === "manual" ? "manual" : "atis",
    activeRunways: runwayList(draft && draft.activeRunways),
    arrRunways: runwayList(draft && draft.arrRunways),
    sidRules,
    ids: sanitizeIds(draft && draft.ids),
  };
}

/** True when two desk patches would store the same thing. */
export function samePatch(a, b) {
  return stable(deskPatch(a)) === stable(deskPatch(b));
}

/** JSON with object keys sorted, so key order never makes two equal records differ. */
function stable(v) {
  if (Array.isArray(v)) return "[" + v.map(stable).join(",") + "]";
  if (v && typeof v === "object") return "{" + Object.keys(v).sort().map(k => JSON.stringify(k) + ":" + stable(v[k])).join(",") + "}";
  return JSON.stringify(v);
}
