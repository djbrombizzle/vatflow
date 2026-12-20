/**
 * Arrival demand forecast shared by the AAR graphs (Command Center, FSM, TBFM, VATSMART).
 *
 * Calibrated on two rebuilt events (data/event-ground: KMCO Halloween FNO 9 Oct 2026, ZDC Capital Christmas
 * 4 Dec 2026; scripts/build-event-ground.mjs, scored by scripts/replay-event-demand.mjs):
 *  - A pilot connected on the ground leaves on its own clock, not its P-time: parked, a median of 24 min
 *    still to wheels-up however long it has sat; taxiing, 8 min. The P-time is used for prefiles only.
 *  - Arrivals the feed doesn't show yet (not connected): UNSEEN[i] is the share of a bin's arrivals still
 *    not connected i*15 minutes before they land. Past 2 hours the share is held at the 2-hour value, so the
 *    allowance is a floor ("at least") there: scaling up a bin that is 80-90% unknown swung +12 / -20
 *    arrivals an hour in the replay; held, it never over-forecast.
 * Pure: no DOM, no fetch. Tests: node scripts/test-demand-forecast.mjs
 */

const MIN = 60e3;

/** Minutes still to wheels-up, connected on the ground: medians and deciles from the two events. */
export const PARKED_REMAIN_MIN = 24;
export const TAXI_REMAIN_MIN = 8;
export const PARKED_REMAIN_DECILES = [9, 13, 16, 19, 23, 26, 30, 35, 45, 61];
export const TAXI_REMAIN_DECILES = [1, 2, 4, 5, 7, 9, 11, 16, 24, 39];
/** At or above this groundspeed on the ground the aircraft is pushing back or taxiing (pushback logs 3-4 kt). */
export const MOVING_KT = 3;
export const AIRBORNE_KT = 50;

/** Share of arrivals not connected yet, by lead time 0, 15, ... 120 min. */
export const UNSEEN = [0, 0.02, 0.02, 0.04, 0.05, 0.12, 0.22, 0.36, 0.5];
export const UNSEEN_HOLD_MIN = 120;

/** Share of a time's arrivals not connected yet `leadMin` minutes ahead (0 for the past, held past 2 hours). */
export function unseenShare(leadMin) {
  if (!(leadMin > 0)) return 0;
  const L = Math.min(leadMin, UNSEEN_HOLD_MIN) / 15;
  const i = Math.floor(L), f = L - i;
  return i >= UNSEEN.length - 1 ? UNSEEN[UNSEEN.length - 1] : UNSEEN[i] + (UNSEEN[i + 1] - UNSEEN[i]) * f;
}

/** A connected aircraft on the ground that is moving (pushback or taxi). */
export const movingOnGround = (gs) => (gs || 0) >= MOVING_KT && (gs || 0) < AIRBORNE_KT;

/**
 * Wheels-up estimate (ms) for a pilot connected on the ground: now + the median time still to go.
 * `taxiMin` (a page's taxi setting) is the floor for a parked aircraft.
 */
export function connectedWheelsUp(gs, now, taxiMin = 0) {
  return now + (movingOnGround(gs) ? TAXI_REMAIN_MIN : Math.max(PARKED_REMAIN_MIN, taxiMin)) * MIN;
}

/** The same as ten equally likely wheels-up times [[ms, 0.1], ...], for charts that spread a flight over its bins. */
export function connectedWheelsUpSpread(gs, now) {
  return (movingOnGround(gs) ? TAXI_REMAIN_DECILES : PARKED_REMAIN_DECILES).map((m) => [now + m * MIN, 0.1]);
}

/**
 * Expected arrivals the feed doesn't show yet, per bin. `items` are the known arrivals:
 * {t (landing time, ms), connected (false for a prefile)}. Each 15-minute slice of a future bin gets
 * connected * u / (1 - u) - prefiles (u = unseenShare at the slice's lead), never below zero: prefiles are
 * part of the not-connected share already. Returns {expected: [n per bin], floorFrom: index of the first
 * bin past 2 hours (a floor, not an estimate), or -1}.
 */
export function expectedUnseen(items, { now, start, binMin, nBins }) {
  const slice = 15 * MIN, binMs = binMin * MIN;
  const end = start + nBins * binMs;
  const conn = new Map(), pre = new Map();
  for (const it of items) {
    if (it.t == null || it.t < now || it.t >= end) continue;
    const k = Math.floor((it.t - now) / slice);
    const m = it.connected === false ? pre : conn;
    m.set(k, (m.get(k) || 0) + 1);
  }
  const expected = new Array(nBins).fill(0);
  const keys = new Set([...conn.keys(), ...pre.keys()]);
  for (const k of keys) {
    const u = unseenShare(k * 15 + 7.5);
    const add = Math.max(0, ((conn.get(k) || 0) * u) / (1 - u) - (pre.get(k) || 0));
    if (!add) continue;
    // The slice [now + k*15, now + (k+1)*15) may straddle two bins: split it by overlap.
    const s0 = now + k * slice, s1 = s0 + slice;
    for (let b = Math.max(0, Math.floor((s0 - start) / binMs)); b < nBins; b++) {
      const b0 = start + b * binMs, b1 = b0 + binMs;
      if (b0 >= s1) break;
      const ov = Math.min(s1, b1) - Math.max(s0, b0);
      if (ov > 0) expected[b] += (add * ov) / slice;
    }
  }
  let floorFrom = -1;
  for (let b = 0; b < nBins; b++) if (start + (b + 1) * binMs > now + UNSEEN_HOLD_MIN * MIN) { floorFrom = b; break; }
  return { expected: expected.map((x) => Math.round(x * 10) / 10), floorFrom };
}

/** Tooltip text for an expected part of a bar. */
export function expectedTip(n, floor) {
  const v = n < 1 ? n.toFixed(1) : String(Math.round(n));
  return floor
    ? `At least ${v} more expected: pilots not connected yet (beyond 2 hours only a floor)`
    : `About ${v} more expected: pilots not connected yet, from past events`;
}
