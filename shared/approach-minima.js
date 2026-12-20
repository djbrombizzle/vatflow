/**
 * Weather against instrument approaches (pure; tests: node scripts/test-approach-minima.mjs).
 *
 * TYPICAL minima only. The FAA CIFP (data/nav/approaches.json) says which approaches exist but carries no
 * minima; the real ones are on each chart and vary with the runway, lighting, obstacles and aircraft category.
 * These are the usual US values for a Category C/D aircraft on a lit runway, rounded: a planning hint for
 * "which approaches will work", never a legal minimum.
 *
 * ceilingFt = height above the airport (DA/MDA as HAT, roughly), visSm = statute miles, rvrFt = RVR feet
 * (null where RVR minima aren't normally published).
 */

export const TYPICAL_MINIMA = Object.freeze({
  ILS: { ceilingFt: 200, visSm: 0.5, rvrFt: 1800, note: "Cat I, with touchdown zone and centerline lights (2400 RVR without)" },
  GLS: { ceilingFt: 200, visSm: 0.5, rvrFt: 1800, note: "like an ILS Cat I" },
  LPV: { ceilingFt: 250, visSm: 0.75, rvrFt: 4000, note: "200-250 ft, 1/2-3/4 SM; only if the RNAV (GPS) chart publishes LPV" },
  RNP: { ceilingFt: 300, visSm: 1, rvrFt: 5000, note: "RNAV (RNP) AR, 250-350 ft" },
  RNAV: { ceilingFt: 400, visSm: 1, rvrFt: 5000, note: "LNAV/VNAV ~300-400 ft, LNAV ~400-500 ft; LPV may be lower" },
  GPS: { ceilingFt: 500, visSm: 1, rvrFt: 5000, note: "legacy GPS (non-precision)" },
  LOC: { ceilingFt: 400, visSm: 1, rvrFt: 5000, note: "localizer only (glideslope out or not used)" },
  LDA: { ceilingFt: 500, visSm: 1, rvrFt: 5000, note: "offset localizer" },
  SDF: { ceilingFt: 500, visSm: 1, rvrFt: 5000 },
  "LOC/BC": { ceilingFt: 500, visSm: 1, rvrFt: 5000 },
  VOR: { ceilingFt: 500, visSm: 1, rvrFt: 5000 },
  "VOR/DME": { ceilingFt: 500, visSm: 1, rvrFt: 5000 },
  TACAN: { ceilingFt: 500, visSm: 1, rvrFt: 5000 },
  NDB: { ceilingFt: 600, visSm: 1, rvrFt: 5000 },
  "NDB/DME": { ceilingFt: 600, visSm: 1, rvrFt: 5000 },
  IGS: { ceilingFt: 500, visSm: 1, rvrFt: 5000 },
  CIRCLING: { ceilingFt: 800, visSm: 2, rvrFt: null, note: "Category C/D circling (A/B lower); no RVR for circling" },
  // FAA JO 7110.65 7-4-2: ceiling at least 500 ft above the MVA/MIA and visibility 3 SM or more.
  // With no MVA known, 1000 ft and 3 SM (basic VFR) is used.
  VISUAL: { ceilingFt: 1000, visSm: 3, rvrFt: null, note: "ceiling MVA/MIA + 500 ft and 3 SM (7110.65 7-4-2); 1000 ft / 3 SM with no MVA" },
});

/** Share above a typical minimum still called MARGINAL. */
export const MARGIN = 0.2;

/** Ceiling needed for a visual approach: MVA + 500 ft when the MVA is known, else 1000 ft. */
export function visualCeilingFt(mvaFt) {
  return Number.isFinite(mvaFt) && mvaFt > 0 ? mvaFt + 500 : TYPICAL_MINIMA.VISUAL.ceilingFt;
}

/**
 * Approaches for a runway: that runway's entries plus the circling-only ones (circling: true).
 * With no runway, every approach at the airport, each with its runway (null for circling).
 * Each entry: {id, type, name, runway, circling}.
 */
export function approachesFor(approachesJson, icao, runway) {
  const apt = approachesJson?.airports?.[String(icao || "").toUpperCase()];
  if (!apt) return [];
  const tag = (list, rwy) => (list || []).map(a => ({ ...a, runway: rwy, circling: rwy == null }));
  if (runway == null || runway === "") {
    return Object.entries(apt).flatMap(([r, list]) => tag(list, r === "CIRCLING" ? null : r));
  }
  const r = normRunway(runway);
  return [...tag(apt[r], r), ...tag(apt.CIRCLING, null)];
}

/** "9R" / "RWY 09R" / "09r" -> "09R" */
export function normRunway(rw) {
  const m = /(\d{1,2})\s*([LRC]?)\s*$/i.exec(String(rw || "").trim());
  return m ? m[1].padStart(2, "0") + m[2].toUpperCase() : String(rw || "").toUpperCase();
}

const fmtVis = v => (v >= 1 || v === 0 ? String(+v.toFixed(2)) : ({ 0.25: "1/4", 0.5: "1/2", 0.75: "3/4" }[v] || String(v))) + " SM";
const num = v => (v == null || v === "" || !Number.isFinite(+v) ? null : +v);

/* One limit against the weather: worst of ceiling and visibility (RVR first when both have it). */
function check(wx, mins) {
  const parts = [], why = [];
  let worst = "OK";
  const rank = { OK: 0, MARGINAL: 1, BELOW: 2 };
  const take = (have, need, label, unit) => {
    const s = have < need ? "BELOW" : have < need * (1 + MARGIN) ? "MARGINAL" : "OK";
    if (rank[s] > rank[worst]) worst = s;
    if (s !== "OK") why.push(`${label} ${unit(have)} ${s === "BELOW" ? "below" : "near"} ${unit(need)}`);
    parts.push(label);
  };
  if (wx.ceilingFt != null && mins.ceilingFt) take(wx.ceilingFt, mins.ceilingFt, "ceiling", v => `${v} ft`);
  if (wx.rvrFt != null && mins.rvrFt) take(wx.rvrFt, mins.rvrFt, "RVR", v => `${v}`);
  else if (wx.visSm != null && mins.visSm) take(wx.visSm, mins.visSm, "vis", fmtVis);
  return { status: worst, why: why.join(", "), checked: parts };
}

const minsFor = (a) => {
  const base = TYPICAL_MINIMA[a.type] || TYPICAL_MINIMA.VOR;
  if (!a.circling) return base;
  const c = TYPICAL_MINIMA.CIRCLING;
  return { ceilingFt: Math.max(base.ceilingFt, c.ceilingFt), visSm: Math.max(base.visSm, c.visSm), rvrFt: null };
};

/**
 * Weather against a list of approaches (from approachesFor).
 * wx: {ceilingFt (null = no ceiling), visSm, rvrFt (the runway's RVR; wins over visibility), mvaFt (optional)}.
 * Returns [{id, name, type, runway, status: "OK"|"MARGINAL"|"BELOW", why, lpv?}] sorted best first, with
 * `.visual` ({status, why}) and `.summary` (approachSummary) attached to the array.
 * RNAV (GPS) is judged on LNAV (the CIFP can't say whether LPV is published); `lpv` gives the LPV verdict
 * "if published".
 */
export function wxVsApproaches(wxIn, approaches) {
  const wx = { ceilingFt: num(wxIn?.ceilingFt), visSm: num(wxIn?.visSm), rvrFt: num(wxIn?.rvrFt), mvaFt: num(wxIn?.mvaFt) };
  const order = { OK: 0, MARGINAL: 1, BELOW: 2 };
  const res = (approaches || []).map(a => {
    const c = check(wx, minsFor(a));
    const out = { id: a.id, name: a.name, type: a.type, runway: a.runway ?? null, status: c.status,
      why: c.why || (c.checked.length ? "above typical minimums" : "no ceiling / visibility to check") };
    if (a.type === "RNAV" && !a.circling) {
      const l = check(wx, TYPICAL_MINIMA.LPV);
      out.why = `LNAV: ${out.why}`;
      out.lpv = { status: l.status, why: `LPV if published: ${l.why || "above typical minimums"}` };
    }
    if (a.circling) out.why = `circling: ${out.why}`;
    return out;
  }).sort((x, y) => order[x.status] - order[y.status]);
  const vmins = { ...TYPICAL_MINIMA.VISUAL, ceilingFt: visualCeilingFt(wx.mvaFt) };
  const v = check({ ...wx, rvrFt: null }, vmins);
  res.visual = { status: v.status, why: v.why || `ceiling ${vmins.ceilingFt} ft / 3 SM met` };
  // An unknown ceiling and visibility can't make visuals possible
  if (wx.ceilingFt == null && wx.visSm == null) res.visual = { status: "BELOW", why: "no ceiling / visibility reported" };
  res.summary = approachSummary(res);
  return res;
}

/** One line: "VISUALS POSSIBLE", "ILS 27L ONLY", "ALL APPROACHES BELOW TYPICAL MINIMUMS", ... */
export function approachSummary(results) {
  if (results.visual?.status === "OK") return "VISUALS POSSIBLE";
  if (!results.length) return "NO INSTRUMENT APPROACHES KNOWN";
  const up = s => s.toUpperCase();
  const ok = results.filter(r => r.status !== "BELOW");
  const lpvOnly = results.filter(r => r.status === "BELOW" && r.lpv && r.lpv.status !== "BELOW");
  const lpvTxt = lpvOnly.length ? ` (${lpvOnly.map(r => up(r.name)).join(" / ")}: LPV IF PUBLISHED)` : "";
  if (!ok.length) return lpvOnly.length ? `LPV ONLY IF PUBLISHED: ${lpvOnly.map(r => up(r.name)).join(" / ")}` : "ALL APPROACHES BELOW TYPICAL MINIMUMS";
  if (ok.length === results.length) return ok.some(r => r.status === "MARGINAL") ? "ALL APPROACHES AVAILABLE, SOME MARGINAL" : "ALL APPROACHES ABOVE TYPICAL MINIMUMS";
  return `${ok.map(r => up(r.name)).join(" / ")} ONLY${lpvTxt}`;
}
