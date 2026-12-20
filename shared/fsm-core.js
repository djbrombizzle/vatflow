/**
 * Flight Schedule Monitor (fsm.html): the program logic of the Ground Delay Tools (GDT), kept
 * apart from the page so it can be tested (node scripts/test-fsm.mjs).
 *
 * Follows the FAA FSM User's Guide (version 13.0): GDP (DAS, UDP, GAAP), Ground Stop and
 * Compression programs, Ration By Schedule slot allocation with hourly Program Rates, Pop-Up and
 * Reserve rates, scope by tier or by center, origin airport and flight exemptions, Include Only
 * options, revisions and purges. Times are epoch ms (UTC); FSM writes them ddhhmm.
 */

const MIN = 60e3;
const HOUR = 3600e3;

/* ---------------------------------------------------------------- time */

const p2 = (n) => String(n).padStart(2, "0");

/** ms → "ddhhmm" (FSM's time fields: Start 231630). */
export function ddhhmm(ms) {
  if (ms == null || !isFinite(ms)) return "";
  const d = new Date(ms);
  return p2(d.getUTCDate()) + p2(d.getUTCHours()) + p2(d.getUTCMinutes());
}
/** ms → "hhmm". */
export function hhmm(ms) {
  if (ms == null || !isFinite(ms)) return "";
  const d = new Date(ms);
  return p2(d.getUTCHours()) + p2(d.getUTCMinutes());
}
/** ms → "dd/hhmm" (advisories: ARRIVALS ESTIMATED FOR 23/1630Z). */
export function ddSlashHhmm(ms) {
  const s = ddhhmm(ms);
  return s ? `${s.slice(0, 2)}/${s.slice(2)}` : "";
}

/**
 * "ddhhmm", "hhmm" or "dd/hhmm" (optional trailing Z) → ms, the instant nearest `now` with that
 * day of month (a month either side). hhmm alone: today, or tomorrow when `after` says so.
 */
export function parseDdhhmm(text, now, after = null) {
  const s = String(text || "").trim().toUpperCase().replace(/Z$/, "").replace("/", "");
  if (!/^\d{4}$|^\d{6}$/.test(s)) return null;
  const n = new Date(now);
  let dd, hh, mm;
  if (s.length === 6) [dd, hh, mm] = [+s.slice(0, 2), +s.slice(2, 4), +s.slice(4)];
  else [dd, hh, mm] = [n.getUTCDate(), +s.slice(0, 2), +s.slice(2)];
  if (hh > 23 || mm > 59 || dd < 1 || dd > 31) return null;
  if (s.length === 4) {
    let t = Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), dd, hh, mm);
    if (after != null) while (t <= after) t += 86400e3;
    return t;
  }
  let best = null;
  for (const dm of [-1, 0, 1]) {
    const y = n.getUTCFullYear(), m = n.getUTCMonth() + dm;
    const t = Date.UTC(y, m, dd, hh, mm);
    if (new Date(t).getUTCDate() !== dd) continue; // no 31st in that month
    if (best == null || Math.abs(t - now) < Math.abs(best - now)) best = t;
  }
  return best;
}

/** Whole UTC hours touched by [start, end): [hourStartMs, ...]. */
export function programHours(start, end) {
  const out = [];
  if (!(end > start)) return out;
  for (let h = Math.floor(start / HOUR) * HOUR; h < end; h += HOUR) out.push(h);
  return out;
}

/* ---------------------------------------------------------------- scope */

/** The 20 contiguous US centers, in the GDT Scope tab's order (ZAB … ZTL). */
export const US_CENTERS = ["ZAB", "ZAU", "ZBW", "ZDC", "ZDV", "ZFW", "ZHU", "ZID", "ZJX", "ZKC",
  "ZLA", "ZLC", "ZMA", "ZME", "ZMP", "ZNY", "ZOA", "ZOB", "ZSE", "ZTL"];
/** Canadian FIRs (second row of the Scope tab). */
export const CAN_CENTERS = ["CZE", "CZM", "CZQ", "CZU", "CZV", "CZW", "CZY"];
/** Oceanic / offshore (third row; never selectable for a GDP). */
export const OTHER_CENTERS = ["ZMC", "ZMO", "ZMR", "ZMZ"];
/** Canadian airport groups (Airports - Origin Non-Exempt: CZY_AP CYHZ CYOW CYUL CYYZ CYTZ CYQB). */
export const CAN_AIRPORT_GROUPS = {
  CZY_AP: ["CYHZ", "CYOW", "CYUL", "CYYZ", "CYTZ", "CYQB"],
  CZE_AP: ["CYEG", "CYYC", "CYXE", "CYQR"],
  CZW_AP: ["CYWG"],
  CZV_AP: ["CYVR", "CYYJ", "CYLW"],
  CZU_AP: ["CYUL", "CYOW", "CYQB"],
  CZM_AP: ["CYHZ", "CYQX", "CYYT"],
};
/** VATSIM FIR names (CZYZ …) or ICAO-ish codes for a Canadian center. */
const CAN_FIR = { CZE: "CZEG", CZM: "CZQM", CZQ: "CZQX", CZU: "CZUL", CZV: "CZVR", CZW: "CZWG", CZY: "CZYZ" };
export const canFir = (c) => CAN_FIR[c] || c;

/**
 * Centers selected by a tier scope. tier: "Internal" (own center), "1stTier" (own + neighbors),
 * "2ndTier" (+ their neighbors), "ALL" (the 20 US centers), "ALL+Canada". "+CZY_AP" style suffixes
 * add a Canadian airport group (returned as `airports`). neighbors: {ZNY: [...]} from
 * data/artcc-neighbors.json. Only contiguous US centers count as tiers (Canada via the suffix).
 */
export function tierScope(tier, center, neighbors = {}) {
  const [base, ...extra] = String(tier || "ALL").split("+");
  const us = new Set(US_CENTERS);
  const nb = (c) => (neighbors[c] || []).filter((x) => us.has(x));
  let centers;
  if (base === "Internal") centers = [center];
  else if (base === "1stTier") centers = [center, ...nb(center)];
  else if (base === "2ndTier") centers = [center, ...nb(center), ...nb(center).flatMap(nb)];
  else centers = [...US_CENTERS];
  const airports = [];
  for (const e of extra) {
    if (e === "Canada") centers.push(...CAN_CENTERS);
    else if (CAN_AIRPORT_GROUPS[e]) airports.push(...CAN_AIRPORT_GROUPS[e]);
  }
  return { centers: [...new Set(centers.filter((c) => us.has(c) || CAN_CENTERS.includes(c)))].sort((a, b) => order(a) - order(b)), airports: [...new Set(airports)] };
}
const ALL_ORDER = [...US_CENTERS, ...CAN_CENTERS, ...OTHER_CENTERS];
const order = (c) => (ALL_ORDER.indexOf(c) + 1) || 99;

/** The tier names offered in the Scope drop-down for an airport in `center`. */
export function tierNames() {
  return ["Internal", "1stTier", "2ndTier", "ALL", "Internal+CZY_AP", "1stTier+CZY_AP", "2ndTier+CZY_AP", "ALL+CZY_AP", "ALL+Canada"];
}

/** The advisory's scope text: "(1STTIER+CZY_AP) ZBW ZNY ZOB ZDC CYYZ …" / "ALL CONTIGUOUS US DEP". */
export function scopeText(scope) {
  if (!scope) return "ALL CONTIGUOUS US DEP";
  if (scope.by === "Tier" && /^ALL$/.test(scope.tier)) return "ALL CONTIGUOUS US DEP";
  const head = scope.by === "Tier" ? `(${String(scope.tier).toUpperCase()})` : scope.by === "Distance" ? `(${scope.distanceNm}NM)` : "(MANUAL)";
  const list = scope.by === "Distance" ? [`DEPARTURES WITHIN ${scope.distanceNm} NM`] : [...(scope.centers || []), ...(scope.airports || [])];
  return `${head} ${list.join(" ")}`.trim();
}

/* ---------------------------------------------------------------- flights */

/**
 * Why a flight is not controlled by the program, or "" when it is. f: {cs, eta, etd, active,
 * depCenter, dep, arrFix, type, carrier, depDistNm}. p: the GDT parameters (see modelProgram).
 * Order follows FSM: not in the program time, not included (Include Only), exempt by scope,
 * exempt airport, exempt individual flight, exempt by status (active), exempt by time to departure.
 */
export function exemptReason(f, p, now, ctd = null) {
  const s = p.scope || {};
  const inc = p.include || {};
  if (inc.arrFix && inc.arrFix !== "ALL" && f.arrFix !== inc.arrFix) return "NOT INCLUDED";
  if (inc.type && inc.type !== "ALL" && !typeMatches(f.type, inc.type)) return "NOT INCLUDED";
  if (inc.carrier && inc.carrier !== "ALL" && !String(inc.carrier).toUpperCase().split(/[\s,]+/).includes(f.carrier)) return "NOT INCLUDED";
  const ind = new Set((s.exemptFlights || []).map((x) => String(x).toUpperCase()));
  if (ind.has(f.cs)) return "EXEMPT FLIGHT";
  const exApt = new Set((s.exemptAirports || []).map((x) => String(x).toUpperCase()));
  if (exApt.has(f.dep)) return "EXEMPT AIRPORT";
  const nonExApt = new Set((s.airports || []).map((x) => String(x).toUpperCase()));
  let inScope;
  if (s.by === "Distance") {
    // Centers - Origin Exempt has priority over Non-Exempt; Non-Exempt adds centres outside the distance.
    const cEx = (s.centersExempt || []).includes(f.depCenter);
    inScope = !cEx && ((f.depDistNm != null && f.depDistNm <= (s.distanceNm || 0)) || (s.centersNonExempt || []).includes(f.depCenter));
  }
  else inScope = (s.centers || US_CENTERS).includes(f.depCenter) || nonExApt.has(f.dep);
  if (!inScope) return "OUT OF SCOPE";
  if (f.active) return "ACTIVE";
  if (s.exemptActiveOnly) return "";
  const within = s.exemptWithinMin ?? 45;
  // Exempt by departure time: the flight's CTD when it already has one, else its ETD (Appendix C, RBS++ Step 2b).
  const t = ctd ?? f.etd;
  if (t != null && within > 0 && t - now < within * MIN) return "DEP WITHIN " + within;
  return "";
}

/** FSM's taxi-in / taxi-out time (minutes): Wheel Arrival Time = IGTA - taxi. */
export const TAXI_IN_MIN = 10;
/**
 * Wheel Arrival Time (Appendix C.1): the arrival time capacity is rationed by, from the first
 * information received for the flight: IGTA - taxi-in, else BETA. null when neither is known.
 */
export function wheelArrival(f) {
  if (f.igta != null) return f.igta - TAXI_IN_MIN * MIN;
  return f.beta ?? null;
}
/**
 * Schedule-Arrival exemption (RBS++ Step 2g), an option (p.schedArr): a flight scheduled to arrive
 * before the program start but delayed into it is exempt, so it doesn't pay twice. Only for flights
 * not yet controlled by the program (a revision keeps its controlled flights).
 */
function schedArrival(f, p, had) {
  if (!p.schedArr || had != null || f.eta == null || f.eta < p.start) return "";
  const w = wheelArrival(f);
  return w != null && w < p.start ? "SCHED ARR" : "";
}
/** Minimum CTD Change (Appendix C.5.5): an EDCT that would move 2 minutes or less keeps its old time. */
export const MIN_CTD_CHANGE_MIN = 2;
function smallCtd(r, had, earliestDep) {
  if (had == null || r.edct == null) return r;
  const d = Math.abs(r.edct - had);
  if (!(d > 0 && d <= MIN_CTD_CHANGE_MIN * MIN && (had >= earliestDep || r.edct < earliestDep))) return r;
  const delay = Math.max(0, had - (r.etd ?? had));
  return { ...r, edct: had, cta: r.eta + delay, delayMin: Math.round(delay / MIN), smallCtd: true };
}
/** Include Only "Aircraft Type": ALL, JET, PROP, TURBO, or a list of type designators. */
function typeMatches(type, spec) {
  const t = String(type || "").toUpperCase();
  const s = String(spec).toUpperCase();
  if (s === "JET") return engineClass(t) === "J";
  if (s === "PROP") return engineClass(t) === "P";
  if (s === "TURBO") return engineClass(t) === "T";
  return s.split(/[\s,]+/).includes(t);
}
const PROPS = /^(C1\d\d|C2\d\d|PA\d\d|P28|SR2\d|BE\d\d|M20|DA\d\d|C17\d|C15\d|C182|C206|C210|PA46|P46T)$/;
const TURBOS = /^(AT\d\d|DH8\w|SF34|C208|PC12|BE20|B190|E120|JS\d\d|SW4|D328|TBM\d)$/;
/** Engine class for Color/Include by aircraft category: J (jet), T (turboprop), P (piston). */
export function engineClass(type) {
  const t = String(type || "").toUpperCase();
  if (TURBOS.test(t)) return "T";
  if (PROPS.test(t)) return "P";
  return "J";
}

/* ---------------------------------------------------------------- slots */

/**
 * Arrival slots of a program: each hour h gets rates[i] slots, spaced 60/rate minutes from the
 * hour (or from the program start in its first hour). Slots after the program end keep coming at
 * the last hour's rate for `overflowHours`, so a flight the program can't fit still gets one.
 * reserve[i] (UDP/GAAP): slots held back for pop-ups; fractional values add up across hours.
 * Reserved slots start at Earliest R-Slot (start + earliestRslotMin) and are spread over the hour.
 * Returns [{t, hour: i, reserved}].
 */
export function buildSlots({ start, end, rates, reserve = [], earliestRslotMin = 0, overflowHours = 8 }) {
  const hours = programHours(start, end);
  const slots = [];
  const rEarliest = start + earliestRslotMin * MIN;
  let acc = 0;
  const last = Math.max(1, +rates[hours.length - 1] || +rates[rates.length - 1] || 1);
  const n = hours.length + overflowHours;
  for (let i = 0; i < n; i++) {
    const h = Math.floor(start / HOUR) * HOUR + i * HOUR;
    const rate = i < hours.length ? Math.max(0, Math.round(+rates[i] || 0)) : last;
    if (!rate) continue;
    const gap = HOUR / rate;
    const list = [];
    for (let k = 0; k < rate; k++) {
      const t = Math.round(h + k * gap);
      if (t < start) continue;
      list.push({ t, hour: i, reserved: false, over: t >= end });
    }
    if (i < hours.length) {
      acc += Math.max(0, +reserve[i] || 0);
      let take = Math.floor(acc + 1e-9);
      acc -= take;
      const eligible = list.filter((s) => s.t >= rEarliest);
      take = Math.min(take, eligible.length);
      // Spread the reserved slots over the hour.
      for (let j = 0; j < take; j++) eligible[Math.floor(((j + 0.5) * eligible.length) / take)].reserved = true;
    }
    slots.push(...list);
  }
  return slots;
}

/* ---------------------------------------------------------------- the model */

/**
 * Model a GDT program.
 * flights: [{cs, eta, etd, ete, active, depCenter, dep, arrFix, type, carrier, depDistNm,
 *            popup?: true (not in the program when it was last run), edct?: issued EDCT}]
 * p: {type: "GDP-DAS" | "GDP-UDP" | "GDP-GAAP" | "GS" | "COMPRESSION",
 *     start, end, rates[], popups[], reserve[], delayLimit (also the Delay Ceiling), dasMult, earliestRslotMin,
 *     minEdctMin (no EDCT under it), schedArr (Schedule-Arrival exemption),
 *     scope: {by, tier, centers[], airports[], exemptAirports[], exemptFlights[], exemptActiveOnly, exemptWithinMin, distanceNm},
 *     include: {arrFix, type, carrier},
 *     revision?: {prev: {cs: edct}, start (revision start), purgeBefore, purgeAfter, keepEdcts}}
 * Returns {flights: [{...f, exempt, reason, control, cta, edct, delayMin, slot}], slots, hours: [...],
 *          controlled, exempt, totalDelayMin, maxDelayMin, avgDelayMin, unassigned}.
 *
 * GDP: Ration By Schedule (RBS++, Appendix C.3). Exempt flights keep their ETA and take the first slot
 * at or after it. Controlled flights, those holding a slot of the program first (by that slot), then the
 * others by scheduled arrival (wheelArrival), take the first free (not reserved) slot at or after their
 * ETA, at most delayLimit past their BETA; the delay moves their departure (EDCT = ETD + delay). Pop-ups (a revision's new
 * flights): UDP/GAAP give them a reserved slot when one is free, else a DAS delay; DAS gives the
 * DAS delay: the program's average delay x the Target Delay multiplier, at most the Delay Limit.
 * GS: included flights that would depart before the end are held to the end (EDCT = end).
 */
export function modelProgram(flights, p, now) {
  const type = p.type || "GDP-UDP";
  if (type === "GS") return modelGroundStop(flights, p, now);
  const start = p.start, end = p.end;
  const udp = type === "GDP-UDP" || type === "GDP-GAAP";
  // DAS: the Pop-Up factor leaves room for unknown flights (PR 40, pop-ups 5 → 35 slots for known flights).
  const rates = (p.rates || []).map((r, i) => (type === "GDP-DAS" ? Math.max(0, (+r || 0) - (+(p.popups || [])[i] || 0)) : r));
  const slots = buildSlots({ start, end, rates, reserve: udp ? p.reserve || [] : [], earliestRslotMin: p.earliestRslotMin || 0 });
  const free = slots.map(() => true);
  // A flight's own slot is the one its ETA falls in: when free, it keeps its ETA (no delay).
  const find = (t, { reserved = false, any = false } = {}) => {
    let k0 = 0;
    while (k0 + 1 < slots.length && slots[k0 + 1].t <= t) k0++;
    for (let k = k0; k < slots.length; k++) {
      if (!free[k]) continue;
      if (!any && slots[k].reserved !== reserved) continue;
      return k;
    }
    return -1;
  };
  const take = (t, o) => { const k = find(t, o); if (k >= 0) free[k] = false; return k; };
  const ctlName = type === "GDP-DAS" ? "DAS" : type === "GDP-GAAP" ? "GAAP" : "UDP";
  const rev = p.revision || null;
  const prev = rev?.prev || {};
  const rows = [];
  // RBS++ Step 1 (inclusion): the flight's ETA or its scheduled (wheel) arrival time is in the program
  // time, or it holds a slot of the program being revised and its ETA is after the start.
  const inWin = (t) => t != null && t >= start && t < end;
  const inTime = flights.filter((f) => {
    if (f.eta == null) return false;
    if (inWin(f.eta)) return true;
    if (prev[f.cs] != null && f.eta >= start && !rev?.purgeAfter) return true;
    return !f.active && inWin(wheelArrival(f));
  }).sort((a, b) => a.eta - b.eta || a.cs.localeCompare(b.cs));
  const plus = (p.scope?.exemptActiveOnly ? 0 : p.scope?.exemptWithinMin ?? 45) * MIN;
  // A revision keeps the EDCTs of flights outside the revised period unless they are purged.
  const keep = [], ration = [];
  for (const f of inTime) {
    const had = prev[f.cs];
    const reason = exemptReason(f, p, now, had) || schedArrival(f, p, had);
    if (rev && had != null && !reason) {
      const cta0 = f.eta + Math.max(0, had - (f.etd ?? had));
      const before = rev.start && cta0 < rev.start;
      if ((before && !rev.purgeBefore) || (rev.keepEdcts && !f.popup)) { keep.push({ f, cta0, had }); continue; }
    }
    ration.push({ f, reason, had });
  }
  for (const { f, cta0, had } of keep) {
    const k = take(cta0, { any: true });
    rows.push({ ...f, exempt: false, reason: "", control: "KEPT", cta: k >= 0 ? Math.max(slots[k].t, cta0) : cta0, edct: had, delayMin: Math.round(Math.max(0, had - (f.etd ?? had)) / MIN), slot: k });
  }
  // Q1: exempt flights first, by ETA: they are where they are.
  for (const { f, reason } of ration) {
    if (!reason) continue;
    const k = take(f.eta, { any: true });
    rows.push({ ...f, exempt: true, reason, control: "EXEMPT", cta: f.eta, edct: null, delayMin: 0, slot: k });
  }
  const ctl = ration.filter((x) => !x.reason);
  const popups = ctl.filter((x) => x.f.popup);
  // Q2: flights that held a slot (by that slot), then Q3: the others by their scheduled arrival time
  // (wheel arrival = IGTA - taxi): a flight that is already late doesn't jump the queue. Each takes the
  // first free slot at or after its earliest arrival (its ETA, and no departure before now + Now Plus).
  const q2 = [], q3 = [];
  for (const x of ctl) {
    if (x.f.popup) continue;
    if (x.had != null) q2.push({ ...x, key: x.f.eta + Math.max(0, x.had - (x.f.etd ?? x.had)) });
    else q3.push({ ...x, key: wheelArrival(x.f) ?? x.f.eta });
  }
  const byKey = (a, b) => a.key - b.key || a.f.eta - b.f.eta || a.f.cs.localeCompare(b.f.cs);
  const ceiling = +p.delayLimit > 0 ? +p.delayLimit * MIN : Infinity;
  for (const { f, had } of [...q2.sort(byKey), ...q3.sort(byKey)]) {
    const ete = f.etd != null ? f.eta - f.etd : 0;
    const earliest = Math.max(f.eta, now + plus + ete);
    // Delay Ceiling: a flight is never given a slot more than the limit past its base ETA (BETA);
    // it is placed at BETA + limit outside the slot grid instead.
    const cap = (f.beta ?? f.eta) + ceiling;
    const k = find(earliest);
    const at = k >= 0 ? Math.max(slots[k].t, earliest) : earliest;
    if (at > cap && cap >= earliest) { rows.push(smallCtd(controlRow(f, cap, -1, now, ctlName, { ceiling: true }), had, now + plus)); continue; }
    if (k >= 0) free[k] = false;
    rows.push(smallCtd(controlRow(f, at, k, now, ctlName), had, now + plus));
  }
  const ctlRows = rows.filter((r) => !r.exempt);
  const avg0 = ctlRows.length ? ctlRows.reduce((s, r) => s + r.delayMin, 0) / ctlRows.length : 0;
  const dasMin = Math.min(Math.round(avg0 * (p.dasMult ?? 1)), p.delayLimit ?? 180);
  for (const { f } of popups) {
    const k = udp ? take(f.eta, { reserved: true }) : -1;
    if (k >= 0) { rows.push(controlRow(f, Math.max(slots[k].t, f.eta), k, now, "RSLOT")); continue; }
    rows.push(controlRow(f, f.eta + dasMin * MIN, -1, now, "DAS"));
  }
  // VATSIM option: no EDCT for a delay under p.minEdctMin (a flight that only moves to the next 90 s slot). The flight
  // keeps its slot but is exempt: no EDCT, no delay counted.
  const minE = +p.minEdctMin || 0;
  if (minE > 1) for (const r of rows) if (!r.exempt && r.control !== "KEPT" && r.delayMin < minE) Object.assign(r, { exempt: true, reason: `DELAY < ${minE} MIN`, control: "EXEMPT", edct: null, delayMin: 0 });
  rows.sort((a, b) => a.cta - b.cta || a.cs.localeCompare(b.cs));
  return summarize(rows, slots, free, p, flights, now);
}

function controlRow(f, cta, slot, now, control, extra = {}) {
  const delay = Math.max(0, cta - f.eta);
  return { ...f, exempt: false, reason: "", control, cta, slot, delayMin: Math.round(delay / MIN), edct: f.etd != null ? Math.max(f.etd + delay, now) : null, ...extra };
}

function modelGroundStop(flights, p, now) {
  const { start, end } = p;
  const rows = [];
  for (const f of flights) {
    if (f.eta == null) continue;
    // A GS includes flights by ETD (Excluded by Departure Time: ETD before the start or after the end).
    // Airborne flights are exempt by departure status. Held flights get a new ETD one minute after the end.
    const dep = f.active ? null : f.etd;
    const affected = f.active ? f.etd != null && f.etd >= start && f.etd < end : dep != null && dep >= start && dep < end;
    if (!affected) continue;
    const reason = exemptReason(f, { ...p, scope: { ...(p.scope || {}), exemptWithinMin: p.scope?.exemptActiveOnly ? 0 : p.scope?.exemptWithinMin ?? 0 } }, now);
    if (reason) { rows.push({ ...f, exempt: true, reason, control: "EXEMPT", cta: f.eta, edct: null, delayMin: 0, slot: -1 }); continue; }
    const edct = Math.max(end + MIN, now);
    const delay = Math.max(0, edct - dep);
    rows.push({ ...f, exempt: false, reason: "", control: "GS", cta: f.eta + delay, edct, delayMin: Math.round(delay / MIN), slot: -1 });
  }
  rows.sort((a, b) => a.cta - b.cta || a.cs.localeCompare(b.cs));
  return summarize(rows, [], [], p, flights, now);
}

/** Default GS end: start + 1 hour, rounded up to the next quarter hour (GS Start 1902 → End 2015). */
export function defaultGsEnd(start) {
  const q = 15 * MIN;
  return Math.ceil((start + HOUR) / q) * q;
}
/** Default program end: the end of a 15-minute bin (minute 14, 29, 44 or 59). */
export function defaultGdpEnd(start, hours = 4) {
  const q = 15 * MIN;
  return Math.ceil((start + hours * HOUR) / q) * q - MIN;
}

/**
 * Compression (Appendix C.5): move controlled flights up into open slots (cancelled, dropped out,
 * unassigned). assigned: {cs: {cta, eta, etd, carrier?}} the running program's flights; slots: open
 * slot times, or {t, carrier, floor} for a slot a flight of `carrier` left (floor: where that flight is
 * now). Open slots nobody owns (flights gone, unassigned) are filled first; then the others, latest
 * floor first. For each, a flight of the same carrier moves first (intra-airline substitution), else the
 * first flight in CTA order (inter-airline). A flight never takes a slot before its own ETA, moves at
 * least the minimum move-up time (1 minute), and the slot it leaves is open in turn until the slot's
 * position reaches its floor. Returns [{cs, from, to, edct, delayMin}] for the flights that move.
 */
export function compress(assigned, slots, now, opts = {}) {
  const minMove = (opts.minMoveMin ?? 1) * MIN;
  const fl = Object.entries(assigned).map(([cs, a]) => ({ cs, ...a })).filter((a) => a.etd != null && a.etd > now).sort((a, b) => a.cta - b.cta || a.cs.localeCompare(b.cs));
  const used = new Set(Object.values(assigned).map((a) => a.cta));
  const open = slots.map((x) => (typeof x === "number" ? { t: x } : { ...x })).filter((o) => o.t > now && !used.has(o.t))
    .map((o) => ({ ...o, floor: o.carrier ? o.floor ?? Infinity : Infinity }))
    .sort((a, b) => b.floor - a.floor || a.t - b.t);
  const moves = [];
  for (const o of open) {
    for (;;) {
      if (o.t >= o.floor) break;
      const ok = (x) => x.cta - o.t >= minMove && x.eta <= o.t;
      const f = (o.carrier && fl.find((x) => ok(x) && x.carrier === o.carrier)) || fl.find(ok);
      if (!f) break;
      const from = f.cta;
      f.cta = o.t;
      moves.push({ cs: f.cs, from, to: o.t, edct: null, delayMin: Math.round(Math.max(0, o.t - f.eta) / MIN) });
      o.t = from;
    }
  }
  // A flight moved more than once keeps its first "from" and its last "to".
  const last = new Map();
  for (const m of moves) { const x = last.get(m.cs); last.set(m.cs, x ? { ...m, from: x.from } : m); }
  const out = [...last.values()];
  // EDCT follows the CTA: ETD + (CTA - ETA), never before its base ETD.
  for (const m of out) {
    const a = assigned[m.cs];
    m.edct = Math.max(a.etd + (m.to - a.eta), a.betd ?? -Infinity, now);
  }
  return out;
}

function summarize(rows, slots, free, p, flights, now) {
  const ctl = rows.filter((r) => !r.exempt);
  const total = ctl.reduce((s, r) => s + r.delayMin, 0);
  const hours = programHours(p.start, p.end).map((h, i) => {
    const inH = (t) => t >= h && t < h + HOUR;
    const orig = flights.filter((f) => f.eta != null && inH(f.eta));
    const mod = rows.filter((r) => inH(r.cta));
    const c = ctl.filter((r) => inH(r.cta));
    return {
      hour: h, pr: p.type === "GS" ? null : +(p.rates || [])[i] || 0,
      reserve: +(p.reserve || [])[i] || 0, popup: +(p.popups || [])[i] || 0,
      demand: orig.length, modeled: mod.length, exempt: mod.filter((r) => r.exempt).length,
      controlled: c.length, delay: c.reduce((s, r) => s + r.delayMin, 0),
      maxDelay: c.reduce((m, r) => Math.max(m, r.delayMin), 0),
      avgDelay: c.length ? Math.round(c.reduce((s, r) => s + r.delayMin, 0) / c.length) : 0,
    };
  });
  const unassigned = slots.filter((s, k) => free[k] && !s.over && !s.reserved && s.t > now).map((s) => s.t);
  return {
    flights: rows, slots, hours, unassigned,
    controlled: ctl.length, exempt: rows.length - ctl.length, totalDelayMin: total,
    maxDelayMin: ctl.reduce((m, r) => Math.max(m, r.delayMin), 0),
    avgDelayMin: ctl.length ? Math.round(total / ctl.length) : 0,
  };
}

/**
 * Compress Flights (Chapter 16): the running GDP's controlled flights move up into open slots.
 * flights: model input records; base: the program's parameters (start, end, rates); edcts: {cs: ms}
 * the issued EDCTs; opts.toLastCta: compress every controlled flight (else only CTAs up to the end).
 * Returns a model like modelProgram's: moved flights have control "COMP" and a new EDCT, the others "KEPT".
 */
export function modelCompression(flights, base, edcts, now, opts = {}) {
  const p = { ...base, type: "COMPRESSION" };
  const slots = buildSlots({ start: base.start, end: base.end, rates: base.rates || [], reserve: [] });
  const byCs = new Map(flights.map((f) => [f.cs, f]));
  const assigned = {};
  for (const [cs, t] of Object.entries(edcts || {})) {
    const f = byCs.get(cs);
    if (!f || f.eta == null || f.active) continue;
    const delay = Math.max(0, +t - (f.etd ?? +t));
    const cta = f.eta + delay;
    if (!opts.toLastCta && cta >= base.end) continue;
    // The slot it was issued: EDCT + ETE. A flight now later than that slot (it left late) leaves it open.
    const issued = f.etd != null ? snap(+t + (f.eta - f.etd), slots) : null;
    assigned[cs] = { cta, eta: f.eta, etd: f.etd, carrier: f.carrier, issued: issued != null && cta > issued + MIN ? issued : null };
  }
  // Open slots are the program's slots no assigned flight sits in (to the minute). One a late flight
  // left belongs to its carrier until the flight's new arrival time (its floor).
  const taken = new Set(Object.values(assigned).map((a) => Math.round(snap(a.cta, slots) / MIN)));
  const owner = new Map();
  for (const a of Object.values(assigned)) if (a.issued != null && !owner.has(a.issued)) owner.set(a.issued, { carrier: a.carrier, floor: a.cta });
  const open = slots.filter((x) => !x.over || opts.toLastCta).map((x) => x.t).filter((t) => !taken.has(Math.round(t / MIN)))
    .map((t) => (owner.get(t)?.carrier ? { t, ...owner.get(t) } : t));
  const moves0 = compress(Object.fromEntries(Object.entries(assigned).map(([cs, a]) => [cs, { ...a, cta: snap(a.cta, slots) }])), open, now, { minMoveMin: opts.minMoveMin });
  // Remove Small CTD Change: a new EDCT 2 minutes or less from the issued one isn't sent.
  const moves = moves0.filter((m) => Math.abs(m.edct - +edcts[m.cs]) > MIN_CTD_CHANGE_MIN * MIN);
  const mv = new Map(moves.map((m) => [m.cs, m]));
  const rows = [];
  for (const f of flights) {
    if (f.eta == null || f.eta < base.start || f.eta >= base.end + 8 * HOUR) continue;
    const a = assigned[f.cs];
    const m = mv.get(f.cs);
    if (m) rows.push({ ...f, exempt: false, reason: "", control: "COMP", cta: m.to, edct: m.edct, delayMin: m.delayMin, slot: -1, was: a.cta });
    else if (a) rows.push({ ...f, exempt: false, reason: "", control: "KEPT", cta: a.cta, edct: +edcts[f.cs], delayMin: Math.round((a.cta - f.eta) / MIN), slot: -1, was: a.cta });
    else if (f.eta < base.end) rows.push({ ...f, exempt: true, reason: f.active ? "ACTIVE" : "NOT CONTROLLED", control: "EXEMPT", cta: f.eta, edct: null, delayMin: 0, slot: -1 });
  }
  rows.sort((x, y) => x.cta - y.cta || x.cs.localeCompare(y.cs));
  const out = summarize(rows, slots, slots.map(() => false), p, flights, now);
  out.moves = moves;
  return out;
}
const snap = (t, slots) => { let best = t, d = Infinity; for (const s of slots) { const x = Math.abs(s.t - t); if (x < d) { d = x; best = s.t; } } return d <= 2 * MIN ? best : t; };

/**
 * Blanket (Section 2.6; Appendix C.5.6): add (minutes > 0) or release (minutes < 0; -999 releases all)
 * delay for the controlled flights in scope. A flight whose EDCT is before now + Now Plus isn't
 * changed. Released delay never puts a flight before its own ETA, nor its EDCT before now + Now Plus.
 * An EDCT that would move 2 minutes or less keeps its old time (Remove Small CTD Change).
 */
export function modelBlanket(flights, base, edcts, minutes, now, scope) {
  const p = { ...base, type: "BLANKET", scope: scope || base.scope };
  const sc = p.scope || {};
  const plus = (sc.exemptActiveOnly ? 0 : sc.exemptWithinMin ?? 45) * MIN;
  const dz = now + plus;
  const byCs = new Map(flights.map((f) => [f.cs, f]));
  const rows = [];
  for (const [cs, t] of Object.entries(edcts || {})) {
    const f = byCs.get(cs);
    if (!f || f.eta == null) continue;
    const ctd = +t;
    const delay0 = Math.max(0, Math.round((ctd - (f.etd ?? ctd)) / MIN));
    const slot0 = f.eta + delay0 * MIN;
    const reason = f.active ? "ACTIVE" : exemptReason(f, { ...p, scope: { ...sc, exemptWithinMin: plus / MIN } }, now, ctd);
    if (reason || f.etd == null) { rows.push({ ...f, exempt: true, reason: reason || "NO ETD", control: "KEPT", cta: slot0, edct: ctd, delayMin: delay0, slot: -1 }); continue; }
    const ete = f.eta - f.etd;
    let slot = minutes <= -999 ? f.eta : slot0 + minutes * MIN;
    if (slot < f.eta) slot = f.eta;
    let edct = slot - ete;
    if (edct < dz) { edct = dz; slot = dz + ete; }
    let control = "BLKT";
    if (Math.abs(edct - ctd) <= MIN_CTD_CHANGE_MIN * MIN) { edct = ctd; slot = slot0; control = "KEPT"; }
    const delay = Math.max(0, Math.round((edct - f.etd) / MIN));
    rows.push({ ...f, exempt: false, reason: "", control, cta: slot, edct, delayMin: delay, slot: -1, was: delay0 });
  }
  rows.sort((x, y) => x.cta - y.cta || x.cs.localeCompare(y.cs));
  return summarize(rows, [], [], p, flights, now);
}

/**
 * Airborne Holding (Section 2.1; Appendix C.6): no ground delay. The flights in the program, in order
 * of the chosen time (p.holdBy: "ETA" (default), "BETA" or "WHEEL" = Wheel Arrival Time), are spaced
 * one after the other at the effective rate (Program Rate - Pop-Up factor) of the time the last one
 * lands: the first lands at its time, each next one at the later of its own time and the previous
 * one + 60/rate minutes. Holding = that slot - its time (ASLOT - ETA).
 */
export function modelAirborne(flights, p, now) {
  const by = p.holdBy || "ETA";
  const used = (f) => (by === "BETA" ? f.beta ?? f.eta : by === "WHEEL" ? wheelArrival(f) ?? f.eta : f.eta);
  const h0 = Math.floor(p.start / HOUR) * HOUR;
  const rates = p.rates || [];
  const rateAt = (t) => {
    const i = Math.max(0, Math.floor((t - h0) / HOUR));
    const r = i < rates.length ? +rates[i] || 0 : +rates[rates.length - 1] || 0;
    const pop = i < rates.length ? +(p.popups || [])[i] || 0 : 0;
    return Math.max(1, r - pop);
  };
  const list = flights.map((f) => ({ f, t: used(f) })).filter((x) => x.t != null && x.t >= p.start && x.t < p.end).sort((a, b) => a.t - b.t || a.f.cs.localeCompare(b.f.cs));
  const rows = [];
  let last = null;
  for (const { f, t } of list) {
    if (last == null) last = t;
    else {
      last += Math.round(HOUR / rateAt(last));
      if (t > last) last = t;
    }
    const hold = Math.round((last - t) / MIN);
    rows.push({ ...f, eta: t, exempt: false, reason: "", control: "HOLD", cta: last, edct: null, delayMin: hold, hold, slot: -1 });
  }
  return summarize(rows, [], [], { ...p, type: "AIRBORNE" }, flights, now);
}

/**
 * Purge (Section 11.6, "Purge ETD modeling rules"): every controlled flight is released. A flight
 * whose CTD is within the minimum notification time keeps it; later ones get back their own ETD
 * (base ETD), or now + notification when that has passed. Taxiing flights use the taxied minimum.
 * edcts {cs: ms}; notify {taxied, gs, gdp} minutes; program "GDP" | "GS".
 */
export function modelPurge(flights, edcts, now, notify = {}, program = "GDP") {
  const n = (program === "GS" ? notify.gs ?? 20 : notify.gdp ?? 45) * MIN;
  const nTaxi = (notify.taxied ?? 20) * MIN;
  const rows = [];
  for (const f of flights) {
    const t = edcts ? edcts[f.cs] : f.ctd;
    if (t == null && !(program === "GS" && f.gs)) continue;
    const ctd = t != null ? +t : null;
    const min = f.taxiing ? nTaxi : n;
    let etd;
    if (f.active) etd = f.etd;
    else if (ctd != null && ctd <= now + min) etd = ctd;
    else {
      // use_time: the flight's own departure estimate (ERTD), else its original (OETD), else IGTD.
      const cand = f.etd ?? f.oetd ?? f.igtd ?? null;
      etd = cand != null && cand > now + min ? cand : now + min;
    }
    const was = ctd != null && f.etd != null ? Math.max(0, Math.round((ctd - f.etd) / MIN)) : 0;
    const eta = f.eta != null && f.etd != null && etd != null ? f.eta + (etd - f.etd) : f.eta;
    rows.push({ ...f, exempt: false, reason: "", control: "PURGED", cta: eta, edct: null, newEtd: etd, delayMin: f.etd != null && etd != null ? Math.max(0, Math.round((etd - f.etd) / MIN)) : 0, was, slot: -1 });
  }
  rows.sort((a, b) => (a.cta ?? 0) - (b.cta ?? 0));
  const start = rows.length ? Math.min(...rows.map((r) => r.cta ?? now)) : now;
  return summarize(rows, [], [], { type: "PURGE", start: now, end: Math.max(now + HOUR, start) }, flights, now);
}

/**
 * Data Graph statistics of a modeled program (Section 5): Total # Flts, Affected Flts, Total/Max/Avg
 * Delay, Max/Avg Air Hold (airborne holding left after the ground delay, against the program rate),
 * Stack (flights pushed past the end), Unrec Delay (delay already taken if the program were cancelled
 * at cancelTime), % Unrec, Delay Var (standard deviation of the carriers' average delays), EMA/EMF
 * (equity metrics: assigned delay against the airborne-holding model, 1 = same; per carrier / flight),
 * Avg Dly Diff (compression: average delay after minus before).
 */
export const STATS = ["total", "affected", "totalDelay", "maxDelay", "avgDelay", "maxHold", "avgHold", "stack", "unrec", "pctUnrec", "delayVar", "ema", "emf", "avgDiff"];
export function programStats(model, p, flights, now, cancelTime = p.start) {
  const rows = model.flights;
  const ctl = rows.filter((r) => !r.exempt);
  const total = ctl.reduce((s, r) => s + r.delayMin, 0);
  // Airborne holding left: modeled arrival times against the program rate (no reduction for pop-ups).
  let maxHold = 0, sumHold = 0;
  if (rows.some((r) => r.control === "HOLD")) { // an Airborne Holding model: its delay is the holding
    for (const r of rows) { maxHold = Math.max(maxHold, r.hold || 0); sumHold += r.hold || 0; }
    sumHold = rows.length ? sumHold / rows.length : 0;
  } else if (p.rates && p.rates.length && p.type !== "GS") {
    const air = modelAirborne(rows.map((r) => ({ ...r, eta: r.cta })), { start: p.start, end: p.end + 8 * HOUR, rates: [...p.rates, ...Array(8).fill(p.rates[p.rates.length - 1])] }, now);
    for (const r of air.flights) { maxHold = Math.max(maxHold, r.hold); sumHold += r.hold; }
    sumHold = air.flights.length ? sumHold / air.flights.length : 0;
  }
  const stack = rows.filter((r) => r.cta >= p.end).length;
  let unrec = 0;
  for (const r of ctl) {
    if (r.etd == null || r.edct == null) continue;
    if (r.edct <= cancelTime) unrec += r.delayMin;
    else if (r.etd < cancelTime) unrec += Math.round((cancelTime - r.etd) / MIN);
  }
  const byCar = new Map();
  for (const r of ctl) { const c = r.carrier || "--"; const o = byCar.get(c) || { n: 0, d: 0 }; o.n++; o.d += r.delayMin; byCar.set(c, o); }
  const avgs = [...byCar.values()].map((o) => o.d / o.n);
  const mean = avgs.length ? avgs.reduce((a, b) => a + b, 0) / avgs.length : 0;
  const delayVar = avgs.length ? Math.sqrt(avgs.reduce((s, a) => s + (a - mean) ** 2, 0) / avgs.length) : 0;
  // Equity: the delay each flight would take holding in the air in ETA order, vs the delay assigned.
  let emf = 1, ema = 1;
  if (p.rates && p.rates.length && ctl.length) {
    const hold = modelAirborne(rows.map((r) => ({ ...r })), { start: p.start, end: p.end + 8 * HOUR, rates: [...p.rates, ...Array(8).fill(p.rates[p.rates.length - 1])] }, now);
    const hm = new Map(hold.flights.map((r) => [r.cs, r.hold]));
    const diffs = ctl.map((r) => Math.abs(r.delayMin - (hm.get(r.cs) ?? 0)));
    emf = Math.max(1, Math.round(1 + diffs.reduce((a, b) => a + b, 0) / diffs.length / 5));
    const carD = new Map();
    ctl.forEach((r, i) => { const c = r.carrier || "--"; const o = carD.get(c) || { n: 0, d: 0 }; o.n++; o.d += diffs[i]; carD.set(c, o); });
    const cd = [...carD.values()].map((o) => o.d / o.n);
    ema = Math.max(1, Math.round(1 + cd.reduce((a, b) => a + b, 0) / cd.length / 5));
  }
  // Compression rows carry `was`, the CTA before compressing: the change in delay is always <= 0.
  const was = ctl.filter((r) => r.was != null && r.was > 1e11);
  const avgDiff = was.length ? Math.round((was.reduce((s, r) => s + (r.delayMin - (r.was - r.eta) / MIN), 0) / was.length) * 10) / 10 : 0;
  return {
    total: rows.length, affected: ctl.length, totalDelay: total, maxDelay: model.maxDelayMin, avgDelay: ctl.length ? Math.round((total / ctl.length) * 10) / 10 : 0,
    maxHold, avgHold: Math.round(sumHold * 10) / 10, stack, unrec, pctUnrec: total ? Math.round((unrec / total) * 10000) / 100 : 0,
    delayVar: Math.round(delayVar * 100) / 100, ema, emf, avgDiff: p.type === "COMPRESSION" ? avgDiff : 0,
  };
}

/**
 * Power Run scenarios (Section 2.8, Table 3-8): [{label, params}] variations of p.
 * by: "GDP Distance" | "GDP Data Time" | "GDP Data Time & Distance" | "GDP Center Group" | "GDP Center Group & Data Time"
 *     | "GS Center Group" | "GS Time Period" | "GS Center Group & Time Period" | "Start Time" | "Minutes of Adjustment".
 * o: {startDist, endDist, step, center, neighbors, now, nStart, nEnd, minAdj, maxAdj, adjStep, earliest, latest, timeStep}
 */
export function powerRunScenarios(by, p, o = {}) {
  const out = [];
  const dists = () => { const a = []; for (let d = o.startDist ?? 200; d <= (o.endDist ?? 2600) && a.length < 30; d += Math.max(1, o.step ?? 200)) a.push(d); return a; };
  const times = () => [0, 15, 30, 45, 60].map((m) => ({ m, now: (o.now ?? p.start) + m * MIN }));
  const tiers = ["Internal", "1stTier", "2ndTier", "ALL"];
  const tierP = (t) => ({ ...p, scope: { ...(p.scope || {}), by: "Tier", tier: t, centers: tierScope(t, o.center, o.neighbors || {}).centers } });
  const distP = (d) => ({ ...p, scope: { ...(p.scope || {}), by: "Distance", distanceNm: d } });
  if (by === "GDP Distance") for (const d of dists()) out.push({ label: `*${d}*`, params: distP(d) });
  else if (by === "GDP Data Time") for (const t of times()) out.push({ label: `*${ddhhmm(t.now).slice(2)}*`, params: p, now: t.now });
  else if (by === "GDP Data Time & Distance") for (const t of times().slice(0, 3)) for (const d of dists().slice(0, 6)) out.push({ label: `*${ddhhmm(t.now).slice(2)}/${d}*`, params: distP(d), now: t.now });
  else if (by === "GDP Center Group" || by === "GS Center Group") for (const t of tiers) out.push({ label: `*${t}*`, params: tierP(t) });
  else if (by === "GDP Center Group & Data Time") for (const t of tiers) for (const x of times().slice(0, 3)) out.push({ label: `*${t}/${ddhhmm(x.now).slice(2)}*`, params: tierP(t), now: x.now });
  else if (by === "GS Time Period" || by === "GS Center Group & Time Period") {
    const ns = Math.max(1, o.nStart ?? 2), ne = Math.max(1, o.nEnd ?? 2);
    const groups = by === "GS Time Period" ? [null] : tiers;
    for (const g of groups) for (let i = 0; i < ns; i++) for (let j = 0; j < ne; j++) {
      const start = p.start + i * 15 * MIN, end = p.end + j * 15 * MIN;
      const q = { ...(g ? tierP(g) : p), start, end };
      out.push({ label: `*${g ? g + "/" : ""}${hhmm(start)}-${hhmm(end)}*`, params: q });
    }
  } else if (by === "Start Time") {
    for (let t = o.earliest ?? p.start, k = 0; t <= (o.latest ?? p.start + HOUR) && k < 20; t += (o.timeStep ?? 15) * MIN, k++) out.push({ label: `*${hhmm(t)}*`, params: { ...p, start: t } });
  } else if (by === "Minutes of Adjustment") {
    for (let m = o.minAdj ?? -30, k = 0; m <= (o.maxAdj ?? 30) && k < 30; m += Math.max(1, o.adjStep ?? 10), k++) out.push({ label: `*${m > 0 ? "+" : ""}${m}*`, params: { ...p, adjust: m } });
  }
  return out;
}

/** Demand by hour (original ETAs, or modeled CTAs) for a program window, split by status. */
export function demandByHour(items, start, nHours, timeOf = (x) => x.eta) {
  const out = Array.from({ length: nHours }, (_, i) => ({ hour: start + i * HOUR, total: 0 }));
  for (const x of items) {
    const t = timeOf(x);
    if (t == null) continue;
    const i = Math.floor((t - start) / HOUR);
    if (i >= 0 && i < nHours) out[i].total++;
  }
  return out;
}

/** Demand by origin center for the Demand By Center component: [{center, total, exempt, controlled}]. */
export function demandByCenter(rows) {
  const m = new Map();
  for (const r of rows) {
    const c = r.depCenter || "UNKN";
    const o = m.get(c) || { center: c, total: 0, exempt: 0, controlled: 0, delay: 0 };
    o.total++;
    if (r.exempt) o.exempt++; else { o.controlled++; o.delay += r.delayMin; }
    m.set(c, o);
  }
  return [...m.values()].sort((a, b) => order(a.center) - order(b.center) || a.center.localeCompare(b.center));
}

/** Delay statistics by carrier (Carrier Statistics report): [{carrier, flights, controlled, exempt, total, avg, max}]. */
export function carrierStats(rows) {
  const m = new Map();
  for (const r of rows) {
    const c = r.carrier || "----";
    const o = m.get(c) || { carrier: c, flights: 0, controlled: 0, exempt: 0, total: 0, max: 0 };
    o.flights++;
    if (r.exempt) o.exempt++; else { o.controlled++; o.total += r.delayMin; o.max = Math.max(o.max, r.delayMin); }
    m.set(c, o);
  }
  return [...m.values()].map((o) => ({ ...o, avg: o.controlled ? Math.round(o.total / o.controlled) : 0 })).sort((a, b) => b.flights - a.flights || a.carrier.localeCompare(b.carrier));
}
