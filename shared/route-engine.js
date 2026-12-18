/**
 * US enroute route expansion — fixes, navaids, airways, SID/STAR, preferred routes.
 * Data: data/nav/*.json (built from FAA NASR via scripts/build-nav-data.mjs).
 */

// Airway designators: US J/Q/V/T, Canadian/oceanic Y/W, international
// A/B/G/R/L/M/N/P and European upper U[LMNPQT]. Digits must follow the
// prefix immediately so fixes (5 letters), procedures (LETTERS+digit, e.g.
// DOTSS2) and NRS waypoints (KD60U — K prefix excluded) never match.
const AIRWAY_RE = /^(?:[ABGJLMNPQRTVWY]|U[LMNPQT])\d{1,4}[A-Z]?$/i;
const STAR_SID_RE = /^[A-Z]{3,5}\d[A-Z]?$/;
const NAV_BASE = "data/nav";

let navReady = false;
let navLoading = null;
let meta = null;
let fixes = {};
let navaids = {};
let airways = {};
let procedures = {};
let preferred = {};

let getAirportFn = () => null;
let hasAirportFn = () => false;

export function bindAirports(getAirport, hasAirport) {
  getAirportFn = getAirport || getAirportFn;
  hasAirportFn = hasAirport || hasAirportFn;
}

export function isNavReady() { return navReady; }

export function getNavMeta() { return meta; }

export function parseRouteTokens(route) {
  if (!route) return [];
  return route.toUpperCase().replace(/[\n\r]/g, " ").split(/\s+/).filter(Boolean).filter(t => t !== "DCT");
}

function cleanToken(t) {
  return (t || "").replace(/\/.*$/, "").toUpperCase();
}

function haversineNm(la1, lo1, la2, lo2) {
  const R = 3440.065, toRad = d => d * Math.PI / 180;
  const dLa = toRad(la2 - la1), dLo = toRad(lo2 - lo1);
  const a = Math.sin(dLa / 2) ** 2 + Math.cos(toRad(la1)) * Math.cos(toRad(la2)) * Math.sin(dLo / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

/** FAA nav coverage bbox (matches data/nav meta.bbox). */
export function inNavCoverage(lat, lon) {
  const b = meta?.bbox;
  const minLat = b?.[0] ?? 23.5;
  const minLon = b?.[1] ?? -130;
  const maxLat = b?.[2] ?? 51.5;
  const maxLon = b?.[3] ?? -63;
  return lat >= minLat && lat <= maxLat && lon >= minLon && lon <= maxLon;
}

/** True when the filed destination is outside the US airport system we model. */
export function isInternationalRoute(arr, destination) {
  const code = (arr || "").toUpperCase();
  if (code.length >= 3) {
    if (code.startsWith("K")) return false;
    if (/^P[AHTGJF]/.test(code)) return false;
    if (/^T[JIP]/.test(code)) return false;
    if (/^MD[A-Z0-9]/.test(code)) return false;
    return true;
  }
  return !!(destination && !inNavCoverage(destination[0], destination[1]));
}

function pushAnchor(anchors, pt) {
  const last = anchors[anchors.length - 1];
  if (!last || last.ll[0] !== pt.ll[0] || last.ll[1] !== pt.ll[1]) {
    anchors.push(pt);
    return pt.ll;
  }
  return last.ll.slice();
}

function nearestCandidate(cands, refLL) {
  if (!cands || !cands.length) return null;
  if (!refLL || cands.length === 1) return cands[0];
  let best = cands[0], bd = 1e9;
  for (const c of cands) {
    const d = haversineNm(refLL[0], refLL[1], c[0], c[1]);
    if (d < bd) { bd = d; best = c; }
  }
  return best;
}

/**
 * Approximate magnetic variation over the lower 48, degrees, east positive
 * (2025 epoch, within about 3 degrees). Only used to turn a filed radial into
 * a true bearing, where 3 degrees is 1 nm per 20 nm of distance.
 */
export function approxMagVar(lat, lon) {
  const d = -91 - lon;
  return d >= 0 ? 0.45 * d : 0.62 * d * Math.max(0.6, lat / 38);
}

function destPoint(lat, lon, brgDeg, distNm) {
  const R = 3440.065, toRad = x => x * Math.PI / 180, toDeg = x => x * 180 / Math.PI;
  const d = distNm / R, b = toRad(brgDeg), la1 = toRad(lat);
  const la2 = Math.asin(Math.sin(la1) * Math.cos(d) + Math.cos(la1) * Math.sin(d) * Math.cos(b));
  const lo2 = toRad(lon) + Math.atan2(Math.sin(b) * Math.sin(d) * Math.cos(la1), Math.cos(d) - Math.sin(la1) * Math.sin(la2));
  return [+toDeg(la2).toFixed(5), +toDeg(lo2).toFixed(5)];
}

/** Fix-radial-distance (MERDN109034: 34 nm out on the MERDN 109 radial). */
function resolveFrd(id, ctx) {
  const m = /^([A-Z]{2,5})(\d{3})(\d{3})$/.exec(id);
  if (!m) return null;
  const rad = +m[2], dist = +m[3];
  if (rad > 360) return null;
  const base = resolveToken(m[1], ctx);
  if (!base || base.kind === "star" || base.kind === "sid") return null;
  const ll = dist ? destPoint(base.ll[0], base.ll[1], rad + approxMagVar(base.ll[0], base.ll[1]), dist) : base.ll.slice();
  return { name: id, ll, kind: "fix" };
}

export function resolveToken(name, ctx = {}) {
  const id = cleanToken(name);
  if (!id || id.length < 2) return null;
  const ref = ctx.refLL || null;
  const dep = (ctx.dep || "").toUpperCase();
  const arr = (ctx.arr || "").toUpperCase();

  if (id === dep || id === arr) return null;

  const frd = resolveFrd(id, ctx);
  if (frd) return frd;

  if (hasAirportFn(id) && id !== dep && id !== arr) {
    const apt = getAirportFn(id);
    if (apt) return { name: id, ll: apt.slice(), kind: "apt" };
  }

  // A name that is both a navaid and a fix (RIFLE: a Colorado VOR and a fix
  // off Long Island): with a reference point, take whichever is nearer.
  if (ref && navaids[id] && fixes[id]) {
    const nav = nearestCandidate(navaids[id], ref), fix = nearestCandidate(fixes[id], ref);
    if (nav && fix && haversineNm(ref[0], ref[1], fix[0], fix[1]) < haversineNm(ref[0], ref[1], nav[0], nav[1])) {
      return { name: id, ll: fix.slice(), kind: "fix" };
    }
  }

  if (navaids[id]) {
    const ll = nearestCandidate(navaids[id], ref);
    if (ll) return { name: id, ll: ll.slice(), kind: "nav" };
  }

  if (fixes[id]) {
    const ll = nearestCandidate(fixes[id], ref);
    if (ll) return { name: id, ll: ll.slice(), kind: "fix" };
  }

  if (procedures[id]) {
    const proc = procedures[id];
    const legs = proc.common?.length >= 2 ? proc.common : (proc.transitions && Object.values(proc.transitions)[0]);
    if (legs && legs.length) {
      const ll = [legs[0][1], legs[0][2]];
      return { name: id, ll, kind: proc.type === "STAR" ? "star" : "sid", procedure: proc };
    }
  }

  const prefix = id.match(/^([A-Z]{3,6})\d[A-Z]?$/);
  if (prefix) {
    const proc = findProcedure(id);
    if (proc) {
      const legs = proc.common?.length >= 2 ? proc.common : (proc.transitions && Object.values(proc.transitions)[0]);
      if (legs && legs.length) {
        const ll = [legs[0][1], legs[0][2]];
        return { name: id, ll, kind: proc.type === "STAR" ? "star" : "sid", procedure: proc };
      }
    }
  }

  return null;
}

function findProcedure(id) {
  const key = cleanToken(id);
  if (!key) return null;
  if (procedures[key]) return procedures[key];
  const m = key.match(/^([A-Z]{3,6})\d[A-Z]?$/);
  if (!m) return null;
  const pfx = m[1];
  const matches = Object.keys(procedures).filter(k => k.startsWith(pfx) && procedures[k].type);
  if (!matches.length) return null;
  const pick = matches.find(k => k === key) || matches.sort((a, b) => a.length - b.length)[0];
  return procedures[pick] || null;
}

function isProcedureId(tok) {
  return !!findProcedure(tok);
}

function mergeProcedureLegs(transLegs, commonLegs) {
  if (!transLegs?.length) return commonLegs || [];
  if (!commonLegs?.length) return transLegs;
  const out = transLegs.slice();
  const lastFix = transLegs[transLegs.length - 1][0];
  let start = 0;
  if (commonLegs[0][0] === lastFix) start = 1;
  return out.concat(commonLegs.slice(start));
}

/**
 * The runway transition (CIFP "RW01L", "RW01B" for all 01 parallels, "RW01" at a single-runway
 * end) of a procedure for the first runway in `runways` ("01L", "19C", "33") it publishes one for.
 */
export function procedureRunwayTransition(proc, runways) {
  const tr = proc && proc.transitions;
  if (!tr || !runways || !runways.length) return null;
  for (const raw of runways) {
    const m = /^0?(\d{1,2})([LRC]?)$/.exec(String(raw || "").toUpperCase().replace(/^RW/, ""));
    if (!m) continue;
    const num = m[1].padStart(2, "0"), side = m[2];
    for (const k of side ? [`RW${num}${side}`, `RW${num}B`] : [`RW${num}`, `RW${num}B`]) {
      if (tr[k]) return k;
    }
  }
  return null;
}

function joinLegs(...parts) {
  const out = [];
  for (const legs of parts) {
    for (const leg of legs || []) {
      if (out.length && out[out.length - 1][0] === leg[0]) continue;
      out.push(leg);
    }
  }
  return out;
}

function expandProcedure(proc, ctx = {}) {
  if (!proc) return [];
  const kind = proc.type === "STAR" ? "star" : "sid";
  let legs = [];
  const trName = ctx.transition ? cleanToken(ctx.transition) : null;
  const rwKey = procedureRunwayTransition(proc, ctx.runways);
  const rwLegs = rwKey ? proc.transitions[rwKey] : null;
  const enroute = trName && proc.transitions && proc.transitions[trName] ? proc.transitions[trName] : null;
  if (rwLegs) {
    // Runway in use known: SID = runway leg, common, enroute transition; STAR = the reverse order.
    legs = kind === "sid" ? joinLegs(rwLegs, proc.common, enroute) : joinLegs(enroute, proc.common, rwLegs);
    if (legs.length < 2) return [];
  } else if (enroute) {
    legs = mergeProcedureLegs(enroute, proc.common || []);
  } else if (proc.common?.length >= 2) {
    legs = proc.common;
  } else if (proc.w?.length >= 2) {
    legs = proc.w;
  } else {
    return [];
  }
  return legs.map(leg => ({
    name: leg[0] || "",
    ll: [leg[1], leg[2]],
    kind,
    ...(rwKey ? { rwy: rwKey } : {}),
  }));
}

function nearestWpIndex(wps, ll) {
  let best = 0, bd = 1e9;
  for (let i = 0; i < wps.length; i++) {
    const d = haversineNm(ll[0], ll[1], wps[i][1], wps[i][2]);
    if (d < bd) { bd = d; best = i; }
  }
  return best;
}

export function expandAirway(airwayId, fromLL, toLL) {
  const id = cleanToken(airwayId);
  const awy = airways[id];
  if (!awy || !awy.w || awy.w.length < 2) return [];
  const wps = awy.w;
  if (!fromLL && !toLL) {
    return wps.map(w => ({ name: w[0], ll: [w[1], w[2]], kind: "awy" }));
  }
  if (!fromLL) fromLL = [wps[0][1], wps[0][2]];
  if (!toLL) toLL = [wps[wps.length - 1][1], wps[wps.length - 1][2]];

  const i0 = nearestWpIndex(wps, fromLL);
  const i1 = nearestWpIndex(wps, toLL);
  if (i0 === i1) return [{ name: wps[i0][0], ll: [wps[i0][1], wps[i0][2]], kind: "awy" }];

  const fwd = i0 < i1 ? wps.slice(i0, i1 + 1) : wps.slice(i1, i0 + 1).reverse();
  const rev = i0 > i1 ? wps.slice(i1, i0 + 1) : wps.slice(i0, i1 + 1).reverse();
  const pick = fwd.length <= rev.length ? fwd : rev;
  return pick.map(w => ({ name: w[0], ll: [w[1], w[2]], kind: "awy" }));
}

function isAirwayToken(t) {
  return AIRWAY_RE.test(cleanToken(t));
}

function maybePreferredRoute(p) {
  const dep = (p.dep || "").toUpperCase();
  const arr = (p.arr || "").toUpperCase();
  if (!dep || !arr) return p.route || "";
  const key = `${dep}|${arr}`;
  const pr = preferred[key];
  if (!pr) return p.route || "";
  const toks = parseRouteTokens(p.route || "");
  if (toks.length <= 2 && toks.every(t => hasAirportFn(cleanToken(t)) || cleanToken(t) === "DCT")) {
    return pr;
  }
  return p.route || "";
}

/**
 * FAA preferred route for a city pair, or "". The table is keyed by FAA ids
 * (ATL|DFW); ICAO codes of US airports (KATL) are tried without the K.
 */
export function preferredRoute(dep, arr) {
  const faa = c => {
    const u = String(c || "").toUpperCase();
    return /^K[A-Z0-9]{3}$/.test(u) ? u.slice(1) : u;
  };
  const a = String(dep || "").toUpperCase(), b = String(arr || "").toUpperCase();
  return preferred[`${a}|${b}`] || preferred[`${faa(a)}|${faa(b)}`] || "";
}

function bearingDeg(la1, lo1, la2, lo2) {
  const y = Math.sin((lo2 - lo1) * Math.PI / 180) * Math.cos(la2 * Math.PI / 180);
  const x = Math.cos(la1 * Math.PI / 180) * Math.sin(la2 * Math.PI / 180)
    - Math.sin(la1 * Math.PI / 180) * Math.cos(la2 * Math.PI / 180) * Math.cos((lo2 - lo1) * Math.PI / 180);
  return (Math.atan2(y, x) * 180 / Math.PI + 360) % 360;
}

function angleDiff(a, b) {
  return Math.abs(((a - b) + 540) % 360 - 180);
}

function toLocalNm(lat, lon, lat0, lon0) {
  return [(lon - lon0) * 60 * Math.cos(lat0 * Math.PI / 180), (lat - lat0) * 60];
}

/** Index of first route anchor ahead of the aircraft. */
export function routeProgressIndex(anchors, lat, lon, hdg) {
  if (!anchors.length) return 0;
  if (anchors.length === 1) return 0;

  const PASS_NM = 12;
  let bestLeg = 0;
  let bestXt = Infinity;
  let bestAlong = 0;

  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i].ll;
    const b = anchors[i + 1].ll;
    const A = toLocalNm(a[0], a[1], lat, lon);
    const B = toLocalNm(b[0], b[1], lat, lon);
    const abx = B[0] - A[0], aby = B[1] - A[1];
    const apx = -A[0], apy = -A[1];
    const len2 = abx * abx + aby * aby;
    let t = len2 > 0 ? (apx * abx + apy * aby) / len2 : 0;
    t = Math.max(0, Math.min(1, t));
    const xt = Math.hypot(A[0] + t * abx, A[1] + t * aby);
    const along = Math.hypot(t * abx, t * aby);
    if (xt < bestXt) {
      bestXt = xt;
      bestLeg = i;
      bestAlong = along;
    }
  }

  const a = anchors[bestLeg].ll;
  const b = anchors[bestLeg + 1].ll;
  const legLen = haversineNm(a[0], a[1], b[0], b[1]);
  let idx = bestAlong >= legLen - 3 ? bestLeg + 1 : bestLeg;

  if (hdg != null) {
    while (idx < anchors.length - 1) {
      const d = haversineNm(lat, lon, anchors[idx].ll[0], anchors[idx].ll[1]);
      const brg = bearingDeg(lat, lon, anchors[idx].ll[0], anchors[idx].ll[1]);
      if (d > 5 && angleDiff(hdg, brg) > 110) idx++;
      else break;
    }
    if (idx < anchors.length - 1) {
      const dFix = haversineNm(lat, lon, anchors[idx].ll[0], anchors[idx].ll[1]);
      if (dFix < PASS_NM) {
        const brgNext = bearingDeg(lat, lon, anchors[idx + 1].ll[0], anchors[idx + 1].ll[1]);
        if (angleDiff(hdg, brgNext) < 95) idx++;
      }
    }
  }

  return Math.min(idx, anchors.length - 1);
}

/**
 * Remaining hub/EDST routeFixes ({name, lat, lon, kind?}) ahead of the aircraft.
 * Uses closest-segment progress (same as GPD) — not pairwise “next fix closer”,
 * which falsely cuts to arrival STAR bends while still hundreds of NM out.
 */
export function fixEntriesAheadOfAircraft(entries, lat, lon, hdg) {
  if (!entries || !entries.length) return entries || [];
  if (lat == null || lon == null || !Number.isFinite(lat) || !Number.isFinite(lon)) {
    return entries;
  }
  const indexed = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const la = e.lat != null ? +e.lat : (e.latitude != null ? +e.latitude : null);
    const lo = e.lon != null ? +e.lon : (e.longitude != null ? +e.longitude : null);
    if (la == null || lo == null || !Number.isFinite(la) || !Number.isFinite(lo)) continue;
    indexed.push({
      i,
      anchor: { name: e.name || "", ll: [la, lo], kind: e.kind || "fix" },
    });
  }
  if (indexed.length < 2) return entries;
  const anchors = indexed.map((x) => x.anchor);
  const idx = routeProgressIndex(anchors, lat, lon, hdg);
  const cutoff = indexed[Math.min(idx, indexed.length - 1)].i;
  return entries.slice(cutoff);
}

/** Keep only fixes ahead of the aircraft; prepend NOW. */
export function trimAnchorsAhead(anchors, p) {
  if (p.lat == null || p.lon == null || p.phase === "gnd" || !anchors.length) return anchors;

  let idx = routeProgressIndex(anchors, p.lat, p.lon, p.hdg);
  if (anchors[0]?.kind === "apt" && idx === 0 && anchors.length > 1) {
    const dDep = haversineNm(p.lat, p.lon, anchors[0].ll[0], anchors[0].ll[1]);
    if (dDep > 25) idx = 1;
  }

  let ahead = anchors.slice(idx);
  const pos = [p.lat, p.lon];
  if (ahead.length && haversineNm(pos[0], pos[1], ahead[0].ll[0], ahead[0].ll[1]) < 0.5) {
    ahead = ahead.slice(1);
  }
  return [{ name: "NOW", ll: pos, kind: "now" }, ...ahead];
}

export function buildRouteAnchorsForAircraft(p, opts = {}) {
  const base = buildRouteAnchors(p, { ...opts, includeNow: false });
  let anchors = base.anchors;
  const useNow = opts.includeNow !== false && p.lat != null && p.lon != null && p.phase !== "gnd";
  if (useNow) anchors = trimAnchorsAhead(anchors, p);
  return { ...base, anchors };
}

/**
 * @returns {{ anchors: Array, unresolved: string[], expandedRoute: string }}
 */
/**
 * For a flight from outside nav coverage: the index of the first route token
 * of the tail that chains back from the destination inside coverage (each
 * point within 900 nm of the next, airways passing near it), and where that
 * first token sits. Tokens before it are the foreign part of the route.
 */
function inboundTailStart(tokens, destination, dep, arr) {
  let ref = destination, start = tokens.length, first = null;
  for (let i = tokens.length - 1; i >= 0; i--) {
    const tok = cleanToken(tokens[i]);
    // The destination (or departure) filed as a route token is not a point on
    // the way: skip it, or a route ending "... GRNCH5 KMCO" loses its whole tail.
    if (tok === dep || tok === arr) { if (start === i + 1) start = i; continue; }
    if (isAirwayToken(tok)) {
      const w = airways[tok] && airways[tok].w;
      if (!w || !w.length) break;
      const k = nearestWpIndex(w, ref);
      if (haversineNm(ref[0], ref[1], w[k][1], w[k][2]) > 250) break;
      start = i;
      continue;
    }
    const r = resolveToken(tok, { refLL: ref, dep, arr });
    if (!r || !inNavCoverage(r.ll[0], r.ll[1]) || haversineNm(ref[0], ref[1], r.ll[0], r.ll[1]) > 900) break;
    ref = r.ll; first = r.ll; start = i;
  }
  return { start, ref: start < tokens.length ? first : null };
}

export function buildRouteAnchors(p, opts = {}) {
  const dep = (p.dep || "").toUpperCase();
  const arr = (p.arr || "").toUpperCase();
  const origin = opts.origin || (dep && getAirportFn(dep) ? getAirportFn(dep).slice() : null);
  const destination = opts.destination || (arr && getAirportFn(arr) ? getAirportFn(arr).slice() : null);
  const routeStr = maybePreferredRoute(p);
  const tokens = parseRouteTokens(routeStr);
  const intl = isInternationalRoute(arr, destination);

  const anchors = [];
  const unresolved = [];
  const oceanicSkipped = [];
  let refLL = origin;
  let intlTruncated = false;

  if (origin) anchors.push({ name: dep || "DEP", ll: origin.slice(), kind: "apt" });

  // Inbound from overseas (EDDF→KPHL): the route's foreign part is outside our
  // nav data, and a foreign name can match a US one (CON, Connaught → Concord
  // NH; Q60 over Europe → the Virginia Q60). Walk back from the destination
  // and keep only the tail that chains inside coverage.
  let startIdx = 0, inboundTrimmed = false;
  if (!intl && origin && destination && !inNavCoverage(origin[0], origin[1])) {
    const cut = inboundTailStart(tokens, destination, dep, arr);
    startIdx = cut.start;
    if (cut.ref) refLL = cut.ref;
    for (let i = 0; i < startIdx; i++) oceanicSkipped.push(cleanToken(tokens[i]));
    inboundTrimmed = startIdx > 0;
  }

  for (let i = startIdx; i < tokens.length; i++) {
    if (intlTruncated) {
      oceanicSkipped.push(cleanToken(tokens[i]));
      continue;
    }

    const raw = tokens[i];
    const tok = cleanToken(raw);
    const nextTok = i + 1 < tokens.length ? cleanToken(tokens[i + 1]) : "";
    const nextProc = nextTok ? findProcedure(nextTok) : null;

    // Transition fix before STAR/SID — consumed by procedure expansion, not a standalone point
    if (nextProc && nextProc.transitions && nextProc.transitions[tok]) continue;

    if (isAirwayToken(tok)) {
      let toLL = null;
      // Exit fix named on the airway itself: use that waypoint.
      const awyPts = airways[tok] && airways[tok].w;
      const exitWp = awyPts && nextTok && awyPts.find(w => w[0] === nextTok);
      if (exitWp) toLL = [exitWp[1], exitWp[2]];
      else for (let j = i + 1; j < tokens.length; j++) {
        const nxt = resolveToken(tokens[j], { refLL, dep, arr });
        if (nxt) { toLL = nxt.ll; break; }
        if (isAirwayToken(tokens[j])) break;
      }
      if (!refLL) { if (!intl) unresolved.push(tok); intlTruncated = intl; continue; }
      const expanded = expandAirway(tok, refLL, toLL);
      if (!expanded.length) { if (!intl) unresolved.push(tok); intlTruncated = intl; continue; }
      for (const pt of expanded) {
        if (intl && !inNavCoverage(pt.ll[0], pt.ll[1])) {
          intlTruncated = true;
          break;
        }
        refLL = pushAnchor(anchors, { ...pt, via: tok });   // via: the airway it was flown on
      }
      if (intlTruncated) {
        for (let j = i + 1; j < tokens.length; j++) oceanicSkipped.push(cleanToken(tokens[j]));
        break;
      }
      continue;
    }

    const hasDigit = /\d/.test(tok);
    const atEdge = i <= 1 || i >= tokens.length - 2;
    const atArrivalEdge = i >= tokens.length - 2;
    const knownPoint = !!(navaids[tok] || fixes[tok] || hasAirportFn(tok));
    const proc = (hasDigit || (atEdge && !knownPoint)) ? findProcedure(tok) : null;
    if (proc) {
      if (intl && atArrivalEdge && proc.type === "STAR") {
        intlTruncated = true;
        oceanicSkipped.push(tok);
        for (let j = i + 1; j < tokens.length; j++) oceanicSkipped.push(cleanToken(tokens[j]));
        break;
      }
      const prevTok = i > 0 ? cleanToken(tokens[i - 1]) : "";
      const transition = proc.transitions?.[prevTok] ? prevTok : null;
      const runways = proc.type === "STAR" ? opts.arrRunways : opts.depRunways;
      const legs = expandProcedure(proc, { transition, refLL, runways });
      for (const pt of legs) {
        if (intl && !inNavCoverage(pt.ll[0], pt.ll[1])) {
          intlTruncated = true;
          break;
        }
        refLL = pushAnchor(anchors, { ...pt, via: tok });
      }
      if (intlTruncated) {
        for (let j = i + 1; j < tokens.length; j++) oceanicSkipped.push(cleanToken(tokens[j]));
        break;
      }
      continue;
    }

    const resolved = resolveToken(tok, { refLL, dep, arr });
    if (!resolved) {
      if (intl) {
        intlTruncated = true;
        oceanicSkipped.push(tok);
        for (let j = i + 1; j < tokens.length; j++) oceanicSkipped.push(cleanToken(tokens[j]));
        break;
      }
      if (!hasAirportFn(tok) && tok.length >= 2) unresolved.push(tok);
      continue;
    }
    if (intl && !inNavCoverage(resolved.ll[0], resolved.ll[1])) {
      intlTruncated = true;
      oceanicSkipped.push(tok);
      for (let j = i + 1; j < tokens.length; j++) oceanicSkipped.push(cleanToken(tokens[j]));
      break;
    }
    // A point over 900 nm from the last one is usually a look-alike name somewhere else. A long
    // first leg is real, though (KPDX direct HRO182015 on a transcon): keep the point when it
    // lies on the way to the destination.
    const legNm = refLL ? haversineNm(refLL[0], refLL[1], resolved.ll[0], resolved.ll[1]) : 0;
    const onTheWay = destination && refLL && legNm + haversineNm(resolved.ll[0], resolved.ll[1], destination[0], destination[1])
      <= 1.15 * haversineNm(refLL[0], refLL[1], destination[0], destination[1]) + 100;
    if (legNm > 900 && !onTheWay) {
      if (intl) {
        intlTruncated = true;
        oceanicSkipped.push(tok);
        for (let j = i + 1; j < tokens.length; j++) oceanicSkipped.push(cleanToken(tokens[j]));
        break;
      }
      unresolved.push(tok);
      continue;
    }

    refLL = pushAnchor(anchors, resolved);
  }

  if (destination) {
    const last = anchors[anchors.length - 1];
    if (!last || last.ll[0] !== destination[0] || last.ll[1] !== destination[1]) {
      anchors.push({ name: arr || "ARR", ll: destination.slice(), kind: "apt" });
    }
  }

  return {
    anchors,
    unresolved,
    oceanicSkipped,
    truncatedInternational: intlTruncated || inboundTrimmed,
    expandedRoute: routeStr,
  };
}

export function buildRoutePathLLs(p, opts = {}) {
  const useAircraft = opts.includeNow && p.lat != null && p.lon != null && p.phase !== "gnd";
  const { anchors } = useAircraft
    ? buildRouteAnchorsForAircraft(p, opts)
    : buildRouteAnchors(p, opts);
  const path = [];
  for (const a of anchors) {
    if (!a.ll) continue;
    if (!path.length) path.push(a.ll.slice());
    else {
      const prev = path[path.length - 1];
      if (prev[0] !== a.ll[0] || prev[1] !== a.ll[1]) path.push(a.ll.slice());
    }
  }
  return path;
}

export function buildRouteSegments(p, opts = {}) {
  const useAircraft = opts.includeNow && p.lat != null && p.lon != null && p.phase !== "gnd";
  const { anchors } = useAircraft
    ? buildRouteAnchorsForAircraft(p, opts)
    : buildRouteAnchors(p, opts);
  const segs = [];
  for (let i = 0; i < anchors.length - 1; i++) {
    const a = anchors[i].ll, b = anchors[i + 1].ll;
    const dist = haversineNm(a[0], a[1], b[0], b[1]);
    if (dist < 0.01) continue;
    segs.push({
      from: anchors[i].name,
      to: anchors[i + 1].name,
      ll0: a.slice(),
      ll1: b.slice(),
      mid: [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2],
      distNm: dist,
    });
  }
  return segs;
}

export function loadNavData(base = NAV_BASE) {
  if (navReady) return Promise.resolve(meta);
  if (navLoading) return navLoading;
  navLoading = Promise.all([
    fetch(`${base}/meta.json`).then(r => r.json()),
    fetch(`${base}/fixes.json`).then(r => r.json()),
    fetch(`${base}/navaids.json`).then(r => r.json()),
    fetch(`${base}/airways.json`).then(r => r.json()),
    fetch(`${base}/procedures.json`).then(r => r.json()),
    fetch(`${base}/preferred.json`).then(r => r.json()),
  ]).then(([m, f, n, a, pr, pf]) => {
    meta = m;
    fixes = f || {};
    navaids = n || {};
    airways = a || {};
    procedures = pr || {};
    preferred = pf || {};
    navReady = true;
    return meta;
  }).catch(err => {
    navLoading = null;
    throw err;
  });
  return navLoading;
}

/** Seed nav data in tests or offline demo. */
export function seedNavData(data) {
  if (!data) return;
  meta = data.meta || meta;
  fixes = data.fixes || fixes;
  navaids = data.navaids || navaids;
  airways = data.airways || airways;
  procedures = data.procedures || procedures;
  preferred = data.preferred || preferred;
  navReady = true;
}
