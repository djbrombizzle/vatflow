/**
 * VATFLOW TBFM: time-based arrival metering scheduler (a simulation aid, not the FAA system).
 *
 * schedule(flights, config, now) is pure: no DOM, no network, same inputs -> same output.
 * It follows the VATFLOW TBFM build brief (Dec 2026), which simplifies NASA's Dynamic Planner:
 *   1. ETAs to the outer meter arc (oma), meter fix (mf) and runway (rwy) come in with each flight.
 *   2. Flights are grouped into stream classes (meter fix + engine), then super stream classes
 *      (config.superStreams; by default every engine at one meter fix sequences together).
 *   3. Each super stream class is sequenced first come first served by meter fix ETA. Frozen
 *      flights keep their STAs; sequence-frozen flights keep their order; sequence constraints hold.
 *   4. Each flight gets the earliest meter fix STA that meets separation (miles in trail turned into
 *      seconds), the fix rate (30-second bins) and blocked intervals / slots.
 *   5-8. Of the first unscheduled flight of every super stream class, the one with the earliest
 *      runway ETA is scheduled next: its earliest runway STA (wake spacing, runway rate, blocked
 *      intervals); the delay the TRACON can't absorb (over maxTraconDelayMin) goes back to the meter
 *      fix STA, keeping the meter fix order, and the runway time is worked out again.
 *
 *   T_mf_rwy  = ETA_rwy - ETA_mf          PTA_rwy = STA_mf + T_mf_rwy
 *   delay_rwy = STA_rwy - PTA_rwy         excess  = max(0, delay_rwy - maxTraconDelay); STA_mf += excess
 *   T_oma_mf  = ETA_mf - ETA_oma          STA_oma = STA_mf - T_oma_mf - AMDT
 *   sepSeconds = milesInTrail / groundSpeedAtFix * 3600
 *
 * Freeze: a flight inside the freeze horizon (config.freeze: by "nm" from the airport, or "min" to the
 * meter fix) keeps its STA from then on (frozen: true); only a manual action or a reschedule changes
 * it. A manual STA is always frozen; a conflict it makes is reported, never fixed silently. A flight
 * first seen inside the horizon (a pop-up) takes the next open slot and never moves a frozen flight.
 *
 * Times are epoch ms. Flight in:
 *   { id, acid, type, engine: "J"|"T"|"P", wake: "L"|"M"|"H"|"J", mf, rwy?, distApt?, gs?, gsMf?,
 *     eta: { oma?, mf, rwy? }, status?: "active"|"gone", lowConf? }
 * State in (config.prev, the last result's flights by id): { sta, frozen, seqFrozen, manual, eta }.
 * Flight out adds: { sta: { oma, mf, rwy }, delay (s, STA_mf - ETA_mf), delayRwy (s), frozen,
 *   seqFrozen, manual, popup, superStream, streamClass, conflicts: [text], warnings: [text] }.
 */

const SEC = 1000, MIN = 60 * SEC, HOUR = 60 * MIN;
const BIN = 30 * SEC;

export const DEFAULTS = {
  mfGs: 320,                 // kt at the meter fix when the flight doesn't say
  mitNm: 5,                  // miles in trail at a meter fix
  finalKt: 140,              // runway spacing: wake miles at this speed
  rateIntervalMin: 15,       // acceptance rate checked over this many minutes (30-second bins)
  freeze: { by: "nm", nm: 220, min: 19 },
  seqFreezeMin: 5,
  maxTraconDelayMin: 3,
  amdtMin: 1,
  etaJumpMin: 3,
  goneHoldMin: 5,
};

/** Wake spacing on final in nm, leader -> follower (L light, M medium, H heavy, J super). */
export const WAKE_NM = {
  J: { J: 4, H: 6, M: 7, L: 8 },
  H: { J: 4, H: 4, M: 5, L: 6 },
  M: { J: 3, H: 3, M: 3, L: 5 },
  L: { J: 3, H: 3, M: 3, L: 3 },
};

/** Seconds between two flights crossing a point `nm` apart at `kt`. */
export const sepSeconds = (nm, kt) => (nm / Math.max(kt || 0, 60)) * 3600;

/** The rate (per hour) in force at time t: a number, or [{from, rate}] (from = ms, sorted or not). */
export function rateAt(rate, t) {
  if (rate == null) return null;
  if (typeof rate === "number") return rate;
  let r = null, best = -Infinity;
  for (const x of rate) if (x.from <= t && x.from > best) { best = x.from; r = x.rate; }
  return r;
}

/**
 * Acceptance rate check (30-second bins): `rate` per hour allows rate * I / 60 flights in any
 * 2 * I consecutive bins (I = intervalMin). Returns the earliest time >= t where adding one more
 * flight keeps every window that contains it under the count: when a window is full the candidate
 * moves to the first bin after that window.
 */
export function rateOk(times, rate, t, intervalMin = DEFAULTS.rateIntervalMin) {
  const n = Math.round((intervalMin * MIN) / BIN);
  for (let guard = 0; guard < 2000; guard++) {
    const r = rateAt(rate, t);
    if (!r) return t;
    const cap = Math.max(1, Math.floor((r * intervalMin) / 60 + 1e-9));
    const b = Math.floor(t / BIN);
    let moved = false;
    for (let w = b - n + 1; w <= b; w++) {
      let c = 0;
      for (const x of times) { const xb = Math.floor(x / BIN); if (xb >= w && xb < w + n) c++; }
      if (c >= cap) { t = Math.max(t, (w + n) * BIN); moved = true; break; }
    }
    if (!moved) return t;
  }
  return t;
}

/** Earliest time >= t outside every blocked interval [from, to). */
function clearOfBlocks(t, blocks) {
  for (let moved = true; moved;) {
    moved = false;
    for (const b of blocks) if (t >= b.from && t < b.to) { t = b.to; moved = true; }
  }
  return t;
}

/**
 * Earliest time >= t at one constraint point: at least sep(other, me) after any occupant before
 * it and sep(me, other) before any occupant after it, inside the rate and outside blocked intervals.
 * occ: [{t, f}] occupants; sepFn(leader, follower) in ms.
 */
function earliestAt(t, f, occ, sepFn, rate, intervalMin, blocks) {
  for (let guard = 0; guard < 500; guard++) {
    const t0 = t;
    t = clearOfBlocks(t, blocks);
    for (const o of occ) {
      if (o.t <= t && t - o.t < sepFn(o.f, f)) t = o.t + sepFn(o.f, f);
      else if (o.t > t && o.t - t < sepFn(f, o.f)) t = o.t + sepFn(o.f, f);
    }
    t = rateOk(occ.map((o) => o.t), rate, t, intervalMin);
    if (t === t0) return t;
  }
  return t;
}

/** Conflicts among fixed occupants (frozen or manual): pairs closer than their spacing. */
function pairConflicts(occ, sepFn, label) {
  const out = [];
  const s = [...occ].sort((a, b) => a.t - b.t);
  for (let i = 1; i < s.length; i++) {
    const a = s[i - 1], b = s[i];
    const need = sepFn(a.f, b.f);
    if (b.t - a.t < need - 500) out.push({ ids: [a.f.id, b.f.id], text: `${label}: ${a.f.acid || a.f.id} and ${b.f.acid || b.f.id} ${Math.round((b.t - a.t) / SEC)} s apart, need ${Math.round(need / SEC)} s` });
  }
  return out;
}

/** Engine class for stream classes: J jet, T turboprop, P piston. */
export function engineOf(type, table = {}) {
  const t = String(type || "").toUpperCase().split("/")[0];
  const e = table[t];
  if (e === "turboprop") return "T";
  if (e === "piston") return "P";
  return "J";
}

/** The active runway configuration: { name, arrivals: [rwy], fixRunway: {mf: rwy} }. */
export function activeConfig(config) {
  const list = config.runwayConfigs || {};
  return list[config.runwayConfig] || Object.values(list)[0] || { name: "", arrivals: [], fixRunway: {} };
}

/** Freeze test for one flight now: inside the STA freeze horizon / within seqFreezeMin of it. */
export function freezeState(f, config, now) {
  const fr = { ...DEFAULTS.freeze, ...(config.freeze || {}) };
  const seqMin = config.seqFreezeMin ?? DEFAULTS.seqFreezeMin;
  if (fr.by === "min") {
    const toMf = (f.eta.mf - now) / MIN;
    return { frozen: toMf <= fr.min, seqFrozen: toMf <= fr.min + seqMin };
  }
  if (f.distApt == null) return { frozen: false, seqFrozen: false };
  const nmIn = f.distApt - fr.nm;
  const minToHorizon = nmIn / Math.max(f.gs || 0, 120) * 60;
  return { frozen: nmIn <= 0, seqFrozen: minToHorizon <= seqMin };
}

/**
 * Run the scheduler. config: the airport adaptation (see data/tbfm/KATL.json) plus runtime state:
 *   runwayConfig, mfRate {fix: rate}, rwyRate {rwy: rate}, mit {fix: nm}, superMit {super: nm},
 *   meteringOff [fix], blocked [{csp, from, to}] (csp = a meter fix or a runway),
 *   blockedSlots [{id, csp, t}], seqConstraints [{csp, lead, follow}], manual {id: STA_mf ms},
 *   prev {id: last output}, reschedule [id], rescheduleAll (true: frozen STAs recalculate too).
 */
export function schedule(flights, config, now) {
  const C = { ...DEFAULTS, ...config };
  const prev = config.prev || {};
  const firstRun = !Object.keys(prev).length;
  const manual = config.manual || {};
  const resched = new Set(config.reschedule || []);
  const ac = activeConfig(config);
  const interval = C.rateIntervalMin;
  const blocksAt = (csp) => (config.blocked || []).filter((b) => b.csp === csp);
  const off = new Set(config.meteringOff || []);
  const superOf = (f) => (config.superStreams && config.superStreams[`${f.mf}:${f.engine || "J"}`]) || f.mf;
  const mitFor = (f) => (config.superMit && config.superMit[superOf(f)]) ?? (config.mit && config.mit[f.mf]) ?? C.mitNm;
  // Spacing in whole seconds (rounded up), so every STA stays on a whole second.
  const mfSep = (a, b) => Math.ceil(a.blocked || b.blocked ? sepSeconds(C.mitNm, C.mfGs) : sepSeconds(mitFor(b), b.gsMf || C.mfGs)) * SEC;
  const rwySep = (a, b) => Math.ceil(sepSeconds(((WAKE_NM[a.wake] || WAKE_NM.M)[b.wake] ?? 3), C.finalKt)) * SEC;

  const out = [];
  const warnings = [];
  for (const f0 of [...flights].sort((a, b) => (a.eta.mf - b.eta.mf) || String(a.id).localeCompare(String(b.id)))) {
    if (!f0 || !f0.mf || !f0.eta || f0.eta.mf == null) continue;
    const p = prev[f0.id];
    const f = {
      ...f0, engine: f0.engine || "J", wake: f0.wake || "M",
      eta: { ...f0.eta, rwy: f0.eta.rwy ?? f0.eta.mf, oma: f0.eta.oma ?? null },
      conflicts: [], warnings: [],
    };
    f.streamClass = `${f.mf}:${f.engine}`;
    f.superStream = superOf(f);
    f.rwy = f0.rwy || (ac.fixRunway || {})[f.mf] || null;
    if (f.rwy && ac.arrivals && ac.arrivals.length && !ac.arrivals.includes(f.rwy)) f.warnings.push(`RUNWAY ${f.rwy} NOT ACTIVE`);
    if (p && p.eta && p.eta.mf != null && Math.abs(f.eta.mf - p.eta.mf) > C.etaJumpMin * MIN) f.warnings.push("ETA JUMP");
    if (f.lowConf) f.warnings.push("LOW CONFIDENCE ETA");
    const fz = freezeState(f, C, now);
    const keepPrev = p && p.sta && p.frozen && !config.rescheduleAll && !resched.has(f.id);
    f.manual = manual[f.id] != null;
    f.unmetered = off.has(f.mf);
    f.frozen = f.manual || !!keepPrev || (fz.frozen && !f.unmetered);
    f.seqFrozen = f.frozen || ((fz.seqFrozen || (p && p.seqFrozen)) && !f.unmetered && !config.rescheduleAll);
    // A pop-up first appears inside the freeze horizon; on the first run (nothing scheduled yet) there are none.
    f.popup = !firstRun && !p && fz.frozen && !f.manual && !f.unmetered;
    f.fixed = f.manual || !!keepPrev || f.status === "gone";
    if (f.manual) f.sta = { mf: manual[f.id] };
    else if (keepPrev || (f.status === "gone" && p && p.sta)) f.sta = { ...p.sta };
    else f.sta = null;
    f.prevSta = p && p.sta ? p.sta.mf : null;
    out.push(f);
  }

  // Occupants: fixed flights (frozen / manual / gone holding their slot) and blocked slots.
  const mfOcc = {}, rwyOcc = {};
  const occ = (m, k) => (m[k] || (m[k] = []));
  for (const b of config.blockedSlots || []) occ(mfOcc, b.csp).push({ t: b.t, f: { id: b.id, acid: "BLOCKED", blocked: true, wake: "M" } });
  for (const f of out) if (f.fixed) {
    occ(mfOcc, f.mf).push({ t: f.sta.mf, f });
    const tMfRwy = f.eta.rwy - f.eta.mf;
    if (f.sta.rwy == null) f.sta.rwy = f.sta.mf + tMfRwy;
    if (f.rwy) occ(rwyOcc, f.rwy).push({ t: f.sta.rwy, f });
  }
  // Unmetered fixes: STA = ETA, fixed on the runway too.
  for (const f of out) if (!f.fixed && f.unmetered) {
    f.sta = { mf: f.eta.mf, rwy: f.eta.rwy };
    occ(mfOcc, f.mf).push({ t: f.sta.mf, f });
    if (f.rwy) occ(rwyOcc, f.rwy).push({ t: f.sta.rwy, f });
  }
  const conflicts = [];
  for (const [k, list] of Object.entries(mfOcc)) conflicts.push(...pairConflicts(list.filter((o) => !o.f.unmetered), mfSep, k));
  for (const [k, list] of Object.entries(rwyOcc)) conflicts.push(...pairConflicts(list, rwySep, k));

  // Queues per super stream class: FCFS by meter fix ETA; sequence-frozen flights keep their
  // previous order (previous STA). Pop-ups go first: they take the next open slot among the frozen
  // flights (fixed occupants, never moved) and the flights not frozen yet are scheduled around them.
  const todo = out.filter((f) => !f.fixed && !f.unmetered);
  const queues = new Map();
  for (const f of todo) { const q = queues.get(f.superStream) || []; q.push(f); queues.set(f.superStream, q); }
  for (const q of queues.values()) {
    q.sort((a, b) => {
      if (a.popup !== b.popup) return a.popup ? -1 : 1;
      const ka = a.seqFrozen && a.prevSta != null ? a.prevSta : a.eta.mf;
      const kb = b.seqFrozen && b.prevSta != null ? b.prevSta : b.eta.mf;
      return ka - kb || String(a.id).localeCompare(String(b.id));
    });
    // Sequence constraints: the follower goes after its leader.
    for (const c of config.seqConstraints || []) {
      const li = q.findIndex((f) => f.id === c.lead), fi = q.findIndex((f) => f.id === c.follow);
      if (li >= 0 && fi >= 0 && fi < li) { const [f] = q.splice(fi, 1); q.splice(li, 0, f); }
    }
  }
  const lastInSuper = {};
  const leadSta = (f) => {
    let lb = -Infinity;
    for (const c of config.seqConstraints || []) if (c.follow === f.id) {
      const l = out.find((x) => x.id === c.lead);
      if (l && l.sta && l.sta.mf != null) lb = Math.max(lb, l.sta.mf + mfSep(l, f));
    }
    return lb;
  };
  const maxTracon = C.maxTraconDelayMin * MIN;
  for (let guard = 0; guard < 10000; guard++) {
    let pick = null;
    for (const q of queues.values()) if (q.length && (!pick || q[0].eta.rwy < pick.eta.rwy || (q[0].eta.rwy === pick.eta.rwy && String(q[0].id) < String(pick.id)))) pick = q[0];
    if (!pick) break;
    queues.get(pick.superStream).shift();
    const f = pick;
    const mfList = occ(mfOcc, f.mf);
    const prevSame = lastInSuper[f.superStream];
    let lb = Math.max(f.eta.mf, leadSta(f), prevSame ? prevSame.sta.mf + mfSep(prevSame, f) : -Infinity);
    const tMfRwy = f.eta.rwy - f.eta.mf;
    let staMf = earliestAt(lb, f, mfList, mfSep, config.mfRate && config.mfRate[f.mf], interval, blocksAt(f.mf));
    let staRwy = staMf + tMfRwy;
    if (f.rwy) {
      const rList = occ(rwyOcc, f.rwy);
      for (let it = 0; it < 50; it++) {
        const pta = staMf + tMfRwy;
        staRwy = earliestAt(pta, f, rList, rwySep, config.rwyRate && config.rwyRate[f.rwy], interval, blocksAt(f.rwy));
        const excess = Math.max(0, staRwy - pta - maxTracon);
        if (excess <= 0) break;
        const next = earliestAt(staMf + excess, f, mfList, mfSep, config.mfRate && config.mfRate[f.mf], interval, blocksAt(f.mf));
        if (next === staMf) break;
        staMf = next;
      }
      rList.push({ t: staRwy, f });
    }
    f.sta = { mf: staMf, rwy: staRwy };
    mfList.push({ t: staMf, f });
    lastInSuper[f.superStream] = f;
  }

  for (const f of out) {
    if (!f.sta) continue;
    if (f.sta.rwy == null) f.sta.rwy = f.sta.mf + (f.eta.rwy - f.eta.mf);
    f.sta.oma = f.eta.oma != null ? f.sta.mf - (f.eta.mf - f.eta.oma) - C.amdtMin * MIN : null;
    f.delay = Math.round((f.sta.mf - f.eta.mf) / SEC);
    f.delayRwy = Math.round((f.sta.rwy - f.eta.rwy) / SEC);
    f.totalDelay = f.delayRwy;
    for (const c of conflicts) if (c.ids.includes(f.id)) f.conflicts.push(c.text);
    for (const w of f.warnings) warnings.push(`${f.acid || f.id}: ${w}`);
    delete f.fixed; delete f.prevSta;
  }
  return { at: now, flights: out, conflicts, warnings, runwayConfig: ac.name || config.runwayConfig || "" };
}

/** Last result's flights by id, the `prev` of the next run (only what the scheduler reads back). */
export function prevOf(result) {
  const m = {};
  for (const f of result.flights) m[f.id] = { sta: f.sta, frozen: f.frozen, seqFrozen: f.seqFrozen, manual: f.manual, eta: f.eta };
  return m;
}

/**
 * Find slot: the next valid meter fix opening for flight `id` at or after `after` (default its ETA),
 * against every other flight's STA in `result`, the separation, the fix rate and blocked intervals.
 */
export function findSlot(result, config, id, after = null) {
  const C = { ...DEFAULTS, ...config };
  const f = result.flights.find((x) => x.id === id);
  if (!f) return null;
  const mfSep = (a, b) => Math.ceil(sepSeconds((config.mit && config.mit[f.mf]) ?? C.mitNm, b.gsMf || C.mfGs)) * SEC;
  const occ = result.flights.filter((x) => x.id !== id && x.mf === f.mf && x.sta).map((x) => ({ t: x.sta.mf, f: x }));
  for (const b of config.blockedSlots || []) if (b.csp === f.mf) occ.push({ t: b.t, f: { id: b.id, wake: "M" } });
  const blocks = (config.blocked || []).filter((b) => b.csp === f.mf);
  return earliestAt(after ?? f.eta.mf, f, occ, mfSep, config.mfRate && config.mfRate[f.mf], C.rateIntervalMin, blocks);
}

/**
 * Load graph: ETAs and STAs at the runways (or one constraint point) per `binMin` bins over the next
 * `hours`, with the acceptance rate scaled to the bin. Returns [{t, eta, sta}].
 */
export function loadBins(result, now, { binMin = 5, hours = 1, csp = null } = {}) {
  const n = Math.ceil((hours * 60) / binMin);
  const t0 = Math.floor(now / (binMin * MIN)) * binMin * MIN;
  const bins = Array.from({ length: n }, (_, i) => ({ t: t0 + i * binMin * MIN, eta: 0, sta: 0 }));
  for (const f of result.flights) {
    if (csp && f.mf !== csp && f.rwy !== csp) continue;
    const useMf = csp && f.mf === csp;
    const e = useMf ? f.eta.mf : f.eta.rwy, s = f.sta ? (useMf ? f.sta.mf : f.sta.rwy) : null;
    const be = Math.floor((e - t0) / (binMin * MIN)), bs = s == null ? -1 : Math.floor((s - t0) / (binMin * MIN));
    if (be >= 0 && be < n) bins[be].eta++;
    if (bs >= 0 && bs < n) bins[bs].sta++;
  }
  return bins;
}

/** Whole minutes for the timeline and m:ss for hover (sign kept: negative = behind its slot). */
export function fmtDelay(sec) {
  const s = Math.round(sec || 0);
  const a = Math.abs(s);
  return { min: Math.sign(s) * Math.round(a / 60), mmss: `${s < 0 ? "-" : ""}${Math.floor(a / 60)}:${String(a % 60).padStart(2, "0")}` };
}

/* ---------------------------------------------------------------- VATSIM flights in */

const R_NM = 3440.065;
export function distNm(a, b) {
  const r = Math.PI / 180;
  const x = Math.sin(((b[0] - a[0]) * r) / 2) ** 2 + Math.cos(a[0] * r) * Math.cos(b[0] * r) * Math.sin(((b[1] - a[1]) * r) / 2) ** 2;
  return 2 * R_NM * Math.asin(Math.sqrt(x));
}
function brg(a, b) {
  const r = Math.PI / 180;
  const y = Math.sin((b[1] - a[1]) * r) * Math.cos(b[0] * r);
  const x = Math.cos(a[0] * r) * Math.sin(b[0] * r) - Math.sin(a[0] * r) * Math.cos(b[0] * r) * Math.cos((b[1] - a[1]) * r);
  return ((Math.atan2(y, x) / r) + 360) % 360;
}
const angDiff = (a, b) => Math.abs(((a - b + 540) % 360) - 180);

/** STAR (gate key) or last fix of a filed route: OZZZI2 -> OZZZI. */
export function routeStar(route, apt) {
  const toks = String(route || "").toUpperCase().split(/\s+/).map((t) => t.split("/")[0].replace(/[^A-Z0-9]/g, "")).filter(Boolean);
  for (let i = toks.length - 1; i >= 0; i--) {
    const t = toks[i];
    if (t === "DCT" || t === apt || t === apt.replace(/^K/, "")) continue;
    const m = t.match(/^([A-Z]{3,5})\d[A-Z]?$/);
    if (m) return m[1];
    if (/^[A-Z]{3,5}$/.test(t)) return t;
    return null;
  }
  return null;
}

/**
 * The meter fix of a flight: the one whose STARs include the filed STAR (or the filed STAR's own
 * fix). Without one, the meter fix nearest the flight's bearing from the airport, marked low
 * confidence (the brief: "use the nearest STAR flow and mark the ETA low confidence").
 * Returns { mf, star, lowConf } or null.
 */
export function meterFixFor(route, A, from = null) {
  const star = routeStar(route, A.apt);
  for (const [k, v] of Object.entries(A.meterFixes || {})) if (star && (k === star || (v.stars || []).includes(star))) return { mf: k, star, lowConf: false };
  if (!from || !A.ll) return null;
  const b = brg(A.ll, from);
  let best = null, d = Infinity;
  for (const [k, v] of Object.entries(A.meterFixes || {})) { const x = angDiff(brg(A.ll, v.ll), b); if (x < d) { d = x; best = k; } }
  return best ? { mf: best, star: null, lowConf: true } : null;
}

const HEAVY = /^(A30\d|A31\d|A33\d|A34\d|A35\d|B74\d|B76\d|B77\w|B78\w|MD11|DC10|A124|IL76|C17|C5M?|K35R|KC10|B52)$/;
/** Wake category: the flight plan's letter when it has one, else from the type. */
export function wakeOf(type, fpWake = "", engine = "J") {
  if (/^[LMHJ]$/.test(fpWake || "")) return fpWake;
  const t = String(type || "").toUpperCase().split("/")[0];
  if (t === "A388" || t === "A225") return "J";
  if (HEAVY.test(t)) return "H";
  if (engine === "P") return "L";
  return "M";
}

export const TERMINAL_KT = 190, TERMINAL_PAD_MIN = 1.5;

/**
 * One VATSIM pilot as a scheduler flight. p: {callsign, lat, lon, alt, gs, hdg, phase, dep, arr,
 * route, type, wake}; r: the ETA engine's answer ({gateEta, eta} from gate-eta.js) or null when the
 * route couldn't be expanded. Returns null (not an arrival / no estimate), { passed: true, ... }
 * once past the meter fix, or the flight.
 */
export function toFlight(p, A, now, r, engineTable = {}) {
  if (!p || String(p.arr || "").toUpperCase() !== A.apt) return null;
  const pos = p.lat != null ? [p.lat, p.lon] : null;
  const air = p.phase === "air" && pos;
  const m = meterFixFor(p.route, A, pos);
  if (!m) return null;
  const engine = engineOf(p.type, engineTable);
  const base = {
    id: p.callsign, acid: p.callsign, type: String(p.type || "").split("/")[0], engine, wake: wakeOf(p.type, p.wake, engine),
    mf: m.mf, star: m.star, dep: p.dep, lat: p.lat, lon: p.lon, alt: p.alt, gs: p.gs, hdg: p.hdg,
    air: !!air, distApt: air ? Math.round(distNm(pos, A.ll)) : null, lowConf: m.lowConf, status: "active",
  };
  const mfLL = A.meterFixes[m.mf].ll;
  const mfApt = distNm(mfLL, A.ll);
  let etaMf = null, etaRwy = null;
  if (r && r.gateEta != null) { etaMf = r.gateEta; etaRwy = r.eta; }
  else if (r && r.eta != null) return { ...base, passed: true, eta: { rwy: r.eta } };
  else if (air && (p.gs || 0) > 80) {
    const toMf = distNm(pos, mfLL);
    if (distNm(pos, A.ll) < mfApt) return null; // inside the TRACON with no route: not metered
    etaMf = now + (toMf / p.gs) * 3600e3;
    etaRwy = etaMf + ((mfApt + 10) / TERMINAL_KT * 60 + TERMINAL_PAD_MIN) * 60e3;
    base.lowConf = true;
  } else return null;
  let etaOma = null;
  const arc = A.outerArcNm || 0;
  if (air && arc && base.distApt > arc) etaOma = etaMf - ((arc - mfApt) / Math.max(p.gs || 0, 300)) * 3600e3;
  return { ...base, eta: { oma: etaOma, mf: Math.round(etaMf / 1000) * 1000, rwy: Math.round(etaRwy / 1000) * 1000 } };
}

/* ---------------------------------------------------------------- shared state -> config */

/** An empty shared state (the hub's tbfm-sync.js shape). */
export function emptyShared(apt) {
  return { apt, rev: 0, metering: true, meteringOff: [], runwayConfig: null, mfRate: {}, rwyRate: {}, mit: {},
    blocked: [], blockedSlots: [], seqConstraints: [], manual: {}, frozen: {}, reschedAll: 0, resched: {}, log: [] };
}

/** A rate table: the adaptation's base rate, then the shared rate changes from their times. */
function rateTable(base, changes) {
  const list = Array.isArray(changes) ? changes : [];
  if (!list.length) return base;
  return [{ from: 0, rate: base ?? null }, ...list];
}

/**
 * The scheduler config from the airport adaptation A, the shared state S (hub or practice), the last
 * local result's prev, and what this client has already applied of the reschedule requests (seen =
 * {all, ids: {cs: ts}}). Frozen STAs in S are adopted by every client. Returns { config, seen }.
 */
export function configFrom(A, S, prev = {}, seen = { all: 0, ids: {} }) {
  S = S || emptyShared(A.apt);
  const fixes = Object.keys(A.meterFixes || {});
  const mfRate = {}, rwyRate = {};
  for (const k of new Set([...Object.keys(A.mfRate || {}), ...Object.keys(S.mfRate || {})])) mfRate[k] = rateTable((A.mfRate || {})[k], S.mfRate[k]);
  for (const k of new Set([...Object.keys(A.rwyRate || {}), ...Object.keys(S.rwyRate || {})])) rwyRate[k] = rateTable((A.rwyRate || {})[k], S.rwyRate[k]);
  const p = { ...prev };
  for (const [cs, v] of Object.entries(S.frozen || {})) p[cs] = { ...(p[cs] || {}), sta: { mf: v.mf, rwy: v.rwy ?? null, oma: v.oma ?? null }, frozen: true, seqFrozen: true };
  const ids = [];
  const nextSeen = { all: seen.all || 0, ids: { ...(seen.ids || {}) } };
  for (const [cs, ts] of Object.entries(S.resched || {})) if (!(nextSeen.ids[cs] >= ts)) { ids.push(cs); nextSeen.ids[cs] = ts; delete p[cs]; }
  const all = (S.reschedAll || 0) > (seen.all || 0);
  if (all) { nextSeen.all = S.reschedAll; for (const cs of Object.keys(p)) if (!(S.manual || {})[cs]) delete p[cs]; }
  const config = {
    ...A,
    runwayConfig: S.runwayConfig && (A.runwayConfigs || {})[S.runwayConfig] ? S.runwayConfig : A.runwayConfig,
    mfRate, rwyRate,
    mit: { ...(S.mit || {}) },
    meteringOff: S.metering === false ? fixes : [...(S.meteringOff || [])],
    blocked: [...(S.blocked || [])], blockedSlots: [...(S.blockedSlots || [])], seqConstraints: [...(S.seqConstraints || [])],
    manual: { ...(S.manual || {}) }, prev: p, reschedule: ids, rescheduleAll: all,
  };
  return { config, seen: nextSeen };
}

/** Newly frozen STAs this client should publish: frozen now, not manual, not already shared. */
export function newlyFrozen(result, S) {
  const out = {};
  for (const f of result.flights) if (f.frozen && !f.manual && !f.unmetered && f.status !== "gone" && f.sta && !(S && S.frozen && S.frozen[f.id])) out[f.id] = { mf: f.sta.mf, rwy: f.sta.rwy, oma: f.sta.oma };
  return out;
}

/**
 * Practice mode (hub offline, or not allowed to control): the hub's ops applied to a state kept in
 * this browser only. Same shapes as tbfm-sync.js; returns the new state (or the same one on a bad op).
 */
export function applyLocal(S0, m, now) {
  const S = JSON.parse(JSON.stringify(S0 || emptyShared(m.apt)));
  const id = () => "L" + Math.random().toString(36).slice(2, 8);
  const csp = String(m.csp || "").toUpperCase();
  const logIt = (op, detail, o, n) => { S.log.unshift({ at: now, cid: null, name: "PRACTICE", op, detail, old: o ?? null, new: n ?? null }); S.log.length = Math.min(S.log.length, 300); };
  switch (m.op) {
    case "metering": if (m.fix) { S.meteringOff = S.meteringOff.filter((x) => x !== m.fix); if (!m.on) S.meteringOff.push(m.fix); } else S.metering = !!m.on; logIt("metering", m.fix || "ALL", null, m.on ? "ON" : "OFF"); break;
    case "config": logIt("config", "runway configuration", S.runwayConfig, m.runwayConfig); S.runwayConfig = m.runwayConfig; break;
    case "rate": { const k = m.kind === "rwy" ? "rwyRate" : "mfRate"; const from = m.from || now; S[k][csp] = [...(S[k][csp] || []).filter((x) => x.from !== from), { from, rate: +m.rate }].sort((a, b) => a.from - b.from); logIt("rate", csp, null, +m.rate); break; }
    case "mit": logIt("mit", csp, S.mit[csp] ?? null, +m.nm); S.mit[csp] = +m.nm; break;
    case "block-add": if (!(m.to > m.from)) return S0; S.blocked.push({ id: id(), csp, from: m.from, to: m.to }); logIt("block-add", csp); break;
    case "block-del": S.blocked = S.blocked.filter((b) => b.id !== m.id); logIt("block-del", ""); break;
    case "slot-add": S.blockedSlots.push({ id: id(), csp, t: m.t, label: String(m.label || "").toUpperCase() }); logIt("slot-add", csp); break;
    case "slot-del": S.blockedSlots = S.blockedSlots.filter((b) => b.id !== m.id); logIt("slot-del", ""); break;
    case "seq-add": S.seqConstraints = S.seqConstraints.filter((c) => !(c.lead === m.follow && c.follow === m.lead)); S.seqConstraints.push({ id: id(), csp, lead: m.lead, follow: m.follow }); logIt("seq-add", csp, null, `${m.lead} BEFORE ${m.follow}`); break;
    case "seq-del": S.seqConstraints = S.seqConstraints.filter((c) => c.id !== m.id); logIt("seq-del", ""); break;
    case "manual": logIt("manual", m.cs, S.manual[m.cs] ?? null, m.t || null); if (m.t) { S.manual[m.cs] = m.t; delete S.frozen[m.cs]; } else delete S.manual[m.cs]; break;
    case "freeze": for (const [cs, v] of Object.entries(m.sta || {})) if (!S.frozen[cs] && S.manual[cs] == null) S.frozen[cs] = { ...v, at: now }; return S;
    case "resched": logIt("resched", m.cs, S.frozen[m.cs] ? S.frozen[m.cs].mf : null, null); delete S.frozen[m.cs]; S.resched[m.cs] = now; break;
    case "resched-all": logIt("resched-all", "ALL", `${Object.keys(S.frozen).length} frozen`, null); S.frozen = {}; S.reschedAll = now; break;
    default: return S0;
  }
  S.rev++;
  return S;
}
