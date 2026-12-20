/**
 * Replay of an event's arrival demand forecast (data/event-ground files). At each forecast time T the
 * models see only what the live feed would show then: who is connected, parked, taxiing or airborne.
 * They forecast landings per bin; the score compares that with the landings that happened.
 *
 * To score the departure-time models alone, every model gets the true flight time (wheels-up to landing)
 * and airborne flights get their true landing time. Real ETAs add their own error on top.
 *
 * Calibration (the remaining-time distributions and the pop-up curve) comes from the OTHER event, so a
 * model is never scored on the data it was tuned on. Tests: node scripts/test-event-ground.mjs
 */
import { stateAt, visibility } from "./event-ground-core.mjs";

/** Empirical distributions from one event: remaining minutes to wheels-up for parked and taxiing aircraft. */
export function calibrate(flights, a = -60, b = 240, stepMin = 5) {
  const parked = [], taxi = [];
  for (let t = a; t < b; t += stepMin) {
    for (const f of flights) {
      if (f.off == null) continue;
      const s = stateAt(f, t);
      if (s === "parked") parked.push(f.off - t);
      else if (s === "taxi") taxi.push(f.off - t);
    }
  }
  const sort = (x) => x.sort((p, q) => p - q);
  // Share of arrivals not yet connected L minutes before landing, for L = 0..300 every 15.
  const unseen = {};
  for (let L = 0; L <= 300; L += 15) {
    const v = visibility(flights, L, 0, 240);
    unseen[L] = v.n ? v.none / v.n : 0;
  }
  return { parked: sort(parked), taxi: sort(taxi), unseen };
}

const median = (xs) => (xs.length ? xs[Math.floor(xs.length / 2)] : 0);

/** Interpolated unseen share at a lead time (minutes), capped at 0.9 so the scale factor stays finite. */
export function unseenAt(cal, lead) {
  const L = Math.max(0, Math.min(300, lead));
  const lo = Math.floor(L / 15) * 15, hi = Math.min(300, lo + 15);
  const u = cal.unseen[lo] + (cal.unseen[hi] - cal.unseen[lo]) * ((L - lo) / 15 || 0);
  return Math.min(0.9, u);
}

/**
 * The models. Each returns, for a ground flight at time T, a list of [wheelsUpMin, weight].
 *  NOW15   wheels-up = T + 15 for anyone on the ground (the pages once the P-time has passed).
 *  STATE   parked: T + median remaining parked time; taxiing: T + median remaining taxi time.
 *  SPREAD  as STATE, but spread over the whole remaining-time distribution (weights add up to 1).
 * POPUP is SPREAD plus an allowance for arrivals not connected yet (added in forecast()).
 */
export const MODELS = ["NOW15", "STATE", "SPREAD", "POPUP"];

function wheelsUp(model, state, T, cal) {
  if (model === "NOW15") return [[T + 15, 1]];
  const dist = state === "taxi" ? cal.taxi : cal.parked;
  if (model === "STATE") return [[T + median(dist), 1]];
  // SPREAD / POPUP: 20 quantiles of the distribution, equal weight.
  const out = [];
  for (let k = 0; k < 20; k++) out.push([T + dist[Math.floor(((k + 0.5) / 20) * dist.length)], 1 / 20]);
  return out;
}

/** Forecast at time T: predicted landings in bins [T + i*bin, T + (i+1)*bin) for i < nBins. */
export function forecast(flights, T, model, cal, { binMin = 15, nBins = 12 } = {}) {
  const pred = new Array(nBins).fill(0);
  const add = (land, w) => {
    const i = Math.floor((land - T) / binMin);
    if (i >= 0 && i < nBins) pred[i] += w;
  };
  for (const f of flights) {
    const s = stateAt(f, T);
    if (s === "none" || s === "landed" || f.land == null) continue;
    if (s === "air") { add(f.land, 1); continue; }
    if (f.off == null) continue;
    const fly = f.land - f.off;
    for (const [off, w] of wheelsUp(model, s, T, cal)) add(Math.max(T, off) + fly, w);
  }
  if (model === "POPUP") {
    // Known demand covers (1 - unseen) of each bin's arrivals: scale up the missing share.
    for (let i = 0; i < nBins; i++) {
      const u = unseenAt(cal, (i + 0.5) * binMin);
      pred[i] = pred[i] / (1 - u);
    }
  }
  return pred;
}

export function actual(flights, T, { binMin = 15, nBins = 12 } = {}) {
  const out = new Array(nBins).fill(0);
  for (const f of flights) {
    if (f.land == null) continue;
    const i = Math.floor((f.land - T) / binMin);
    if (i >= 0 && i < nBins) out[i]++;
  }
  return out;
}

/** Sum consecutive 15-min bins into 60-min ones (what the AAR comparison is read against). */
export const toHours = (bins) => [0, 4, 8].map((s) => bins.slice(s, s + 4).reduce((x, y) => x + y, 0));

/**
 * Score every model at forecast times T = a, a+step, ... < b. For each lead (bin index) the bias
 * (mean of predicted - actual) and the mean absolute error, for 15-min and 60-min bins.
 */
export function score(flights, cal, { a = -60, b = 180, stepMin = 15 } = {}) {
  const res = {};
  for (const m of MODELS) {
    const q = Array.from({ length: 12 }, () => ({ bias: 0, mae: 0, n: 0 }));
    const h = Array.from({ length: 3 }, () => ({ bias: 0, mae: 0, n: 0, act: 0 }));
    for (let T = a; T < b; T += stepMin) {
      const p = forecast(flights, T, m, cal), r = actual(flights, T);
      p.forEach((x, i) => { q[i].bias += x - r[i]; q[i].mae += Math.abs(x - r[i]); q[i].n++; });
      const ph = toHours(p), rh = toHours(r);
      ph.forEach((x, i) => { h[i].bias += x - rh[i]; h[i].mae += Math.abs(x - rh[i]); h[i].n++; h[i].act += rh[i]; });
    }
    const fin = (o) => ({ ...o, bias: o.bias / o.n, mae: o.mae / o.n, ...(o.act != null ? { act: o.act / o.n } : {}) });
    res[m] = { q15: q.map(fin), hours: h.map(fin) };
  }
  return res;
}
