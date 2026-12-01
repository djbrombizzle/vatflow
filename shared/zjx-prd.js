// ZJX Crossings "Preferred routes" tab: FAA preferred-route compliance (shared/prd-check.js) with the ZJX SOP
// and LOAs taking priority. A ZJX SOP or LOA rule that names a routing for the flight governs: when the filed
// route follows it, a different FAA preferred route is not flagged; when it doesn't, the flag is the SOP/LOA one.
// Pure functions; tests: node scripts/test-zjx-sop-match.mjs

import { procBase } from "./prd-check.js";

/** "LPERD SNFLD#" → ["LPERD", "SNFLD#"]; procedure versions dropped like the filed route. */
export const altTokens = alt => String(alt || "").toUpperCase().split(/\s+/).filter(Boolean).map(t => (t.endsWith("#") ? t : procBase(t)));

/**
 * How well the route follows one alternative: "ok" (every item on it), "partial" (only a SID/STAR missing,
 * e.g. a STAR to be assigned later), "no".
 */
export function altCompliance(alt, have) {
  const toks = altTokens(alt);
  const miss = toks.filter(t => !have.has(t));
  if (!miss.length) return "ok";
  return miss.every(t => t.endsWith("#")) && miss.length < toks.length ? "partial" : "no";
}

/**
 * Required-routing groups for a flight from matched LOA items (those with `rte`). Rules from the same document
 * in the same direction are alternatives to one another (the LOA lists them per qualifier: "from ZTL20",
 * "entering ZJX50/49", RNAV / non-RNAV …), so the route has to follow one of them.
 * matches: [{item}] (matchReference results). have: Set of route tokens (filed + expanded, procBase'd).
 * Returns [{key, doc, from, to, items, alts, level: "ok"|"partial"|"no", via}]
 */
export function routeGroups(matches, have) {
  const groups = new Map();
  for (const { item } of matches) {
    if (!item.rte || !item.rte.length) continue;
    const key = `${item.doc}|${item.from}>${item.to}`;
    if (!groups.has(key)) groups.set(key, { key, doc: item.doc, from: item.from, to: item.to, items: [], alts: [] });
    const g = groups.get(key);
    g.items.push(item);
    for (const a of item.rte) if (!g.alts.includes(a)) g.alts.push(a);
  }
  const rank = { ok: 0, partial: 1, no: 2 };
  return [...groups.values()].map(g => {
    let level = "no", via = "";
    for (const a of g.alts) {
      const c = altCompliance(a, have);
      if (rank[c] < rank[level]) { level = c; via = a; }
      if (level === "ok") break;
    }
    return { ...g, level, via };
  });
}

/**
 * Final status. prd: checkFlight() result (or null while loading). groups: routeGroups(). sopRoutes: SOP rows
 * whose routing the filed route already follows ([{row}]).
 *   ok       on the FAA preferred route and no SOP/LOA routing broken
 *   sop      follows the ZJX SOP/LOA routing; the FAA preferred route differs or doesn't exist (SOP/LOA governs)
 *   sopcheck the SOP/LOA routing is only partly there (STAR not filed)
 *   sopflag  doesn't follow the SOP/LOA routing (it takes priority over any FAA preferred route)
 *   check / flag / none / na / wait   FAA preferred route result, no SOP/LOA routing applies
 */
export function priorityStatus(prd, groups, sopRoutes = []) {
  if (groups.some(g => g.level === "no")) return "sopflag";
  if (groups.some(g => g.level === "partial")) return "sopcheck";
  const governed = groups.length > 0 || sopRoutes.length > 0;
  if (!prd) return governed ? "sop" : "wait";
  if (prd.status === "ok") return "ok";
  if (governed) return "sop";
  return prd.status;
}
