// Virtual D-Side, live side: loads the center's SOP / LOA tables, sector shapes and nav data, and turns the VATSIM
// feed plus the hub's NTML into dside-core.js alerts. The EDST page passes in the feed it already has.
// LOA altitude checks exist for the centers in PACKS; every center gets MIT and CFR.

import { bindAirports, loadNavData, isNavReady, buildRouteAnchors, trimAnchorsAhead } from "./route-engine.js";
import { loadAirports, getAirport, hasAirport, isAirportsReady } from "./fca-metering.js";
import { fetchArtccBoundaries, pointInArtcc, artccForPoint, getArtccBounds } from "./artcc-scope.js";
import { onlineFacilities, primaryAirports, satellitePrimaries, matchFlight } from "./zdc-sop-match.js";
import { matchReference } from "./zdc-reference-match.js";
import { sectorsAtAltitude, densify } from "./zjx-sop-match.js";
import { buildDside, inRings, sectorSet } from "./dside-core.js";
import { parseRestriction, destCovers } from "./dside-ntml.js";

export const NTML_URL = "https://vatflow-hub-production.up.railway.app/hub/ntml";
const NTML_MS = 60000;
const NEAR_DEG = 5;                 // routes are only expanded this close to the center (about 40 minutes out)

const PACKS = {
  ZJX: { shapes: "data/vzjx-sectors.geojson", low: true, sopId: "ZJX SOP",
    load: async () => { const [s, r] = await Promise.all([import("./zjx-sop-data.js"), import("./zjx-reference-data.js")]);
      return { rows: s.ROWS, items: r.REF_ITEMS, fallback: s.SECTOR_FALLBACK, sectors: s.SECTORS }; } },
  ZDC: { shapes: "data/vzdc-sectors.geojson", low: false, sopId: "ZDC SOP",
    load: async () => { const [s, r] = await Promise.all([import("./zdc-sop-data.js"), import("./zdc-reference-data.js")]);
      return { rows: s.ROWS, items: r.REF_ITEMS, fallback: {}, sectors: s.SECTORS }; } },
};
export const hasLoaData = (artcc) => artcc in PACKS;

/** Sector GeoJSON -> {rings: Map(sector -> rings), areas: [{num, rings, floor, ceiling}]}. */
export function sectorShapes(geo, fallback = {}) {
  const rings = new Map(), areas = [];
  for (const ft of (geo && geo.features) || []) {
    const p = ft.properties || {};
    if (!p.sector || !ft.geometry) continue;
    const polys = ft.geometry.type === "MultiPolygon" ? ft.geometry.coordinates : [ft.geometry.coordinates];
    const r = polys.map((poly) => poly[0].map(([lon, lat]) => [lat, lon])), num = String(p.sector).padStart(2, "0");
    const all = String(p.stratum || "").toUpperCase() === "ALL";
    if (all || !rings.has(num)) rings.set(num, r);
    areas.push({ num, rings: r, floor: p.floor, ceiling: p.ceiling, all });
  }
  for (const [s, list] of Object.entries(fallback)) if (!rings.has(s)) rings.set(s, list.flatMap((x) => rings.get(x) || []));
  const banded = areas.filter((a) => !a.all);
  return { rings, areas: banded.length ? banded : areas };
}

/** vNAS controllers -> Map(sector -> callsign) of one center. A controller's active positions are all the sectors combined on him. */
export function sectorOwners(controllers, artcc) {
  const m = new Map();
  for (const c of controllers || []) {
    if (String(c.artccId || "").toUpperCase().replace(/^K(?=Z)/, "") !== artcc) continue;
    for (const p of c.positions || []) {
      const s = p && p.isActive && p.eramData && p.eramData.sectorId;
      if (s != null && s !== false && s !== "") m.set(String(s).padStart(2, "0"), (c.vatsimData && c.vatsimData.callsign) || "S" + s);
    }
  }
  return m;
}

const num = (v) => {
  const n = parseInt(String(v ?? "").toUpperCase().replace(/^F(?:L)?/, ""), 10);
  return Number.isFinite(n) && n > 0 ? (n >= 1000 ? Math.round(n / 100) : n) : null;
};
const onPath = (a) => ({ name: a.name, lat: a.ll[0], lon: a.ll[1] });

/** opts: {artcc, base ("../../"), fetchJson (tests)} */
export function createDsideLive({ artcc, base = "", fetchJson } = {}) {
  const getJson = fetchJson || ((u) => fetch(u).then((r) => { if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); }));
  const pack = PACKS[artcc] || null;
  const st = { ready: false, err: "", data: null, shapes: null, low: [], ntml: { at: 0, items: [], err: "", lastPollAt: null } };
  const next = new Map();           // another center -> its sector areas ("via ZJX78COMBINED"), for the centers in PACKS
  const routes = new Map();         // dep|arr|route -> anchors
  const lastAlt = new Map();        // callsign -> {alt, at, trend}
  let loading = null;

  function load() {
    if (loading) return loading;
    loading = (async () => {
      await Promise.all([
        isAirportsReady() ? null : loadAirports(),
        fetchArtccBoundaries(base),
        isNavReady() ? null : loadNavData(base + "data/nav"),
      ]);
      bindAirports(getAirport, hasAirport);
      if (!getArtccBounds(artcc)) throw new Error("no boundary for " + artcc);
      if (pack) {
        const [d, geo, low] = await Promise.all([pack.load(), getJson(base + pack.shapes),
          pack.low ? getJson(base + "data/artcc-boundaries-low.geojson") : null]);
        st.data = { ...d, primaries: primaryAirports(d.rows), satPrimaries: satellitePrimaries(d.rows) };
        st.shapes = sectorShapes(geo, d.fallback);
        for (const ft of (low && low.features) || []) {
          if (String((ft.properties || {}).id || "").toUpperCase() !== artcc || !ft.geometry) continue;
          const polys = ft.geometry.type === "MultiPolygon" ? ft.geometry.coordinates : [ft.geometry.coordinates];
          st.low.push(...polys.map((poly) => poly[0].map(([lon, lat]) => [lat, lon])));
        }
      }
      st.ready = true; st.err = "";
    })().catch((e) => { loading = null; st.err = (e && e.message) || "load failed"; throw e; });
    return loading;
  }

  async function refreshNtml(now = Date.now()) {
    if (now - st.ntml.at < NTML_MS) return;
    st.ntml.at = now;
    try {
      const j = await getJson(NTML_URL);
      st.ntml.err = j.enabled === false ? "NTML IS OFF ON THE HUB" : j.error ? "NTML: " + j.error : "";
      st.ntml.lastPollAt = j.lastPollAt || null;
      st.ntml.items = (j.items || []).map((x) => ({ ...x, p: parseRestriction(x.restriction) }));
      const need = new Set(st.ntml.items.filter((x) => x.providing === artcc).flatMap((x) => (x.p.sectors || []).map((s) => s.artcc)));
      for (const id of need) {
        if (next.has(id) || !PACKS[id]) continue;
        try { next.set(id, sectorShapes(await getJson(base + PACKS[id].shapes)).areas); } catch (_) { /* shown as not checked; tried again next time */ }
      }
    } catch (e) { st.ntml.err = "NTML NOT REACHABLE"; }        // keeps the last list
  }

  const inside = (la, lo) => pointInArtcc(artcc, la, lo) === true || inRings(la, lo, st.low);
  function anchors(dep, arr, route) {
    const k = `${dep}|${arr}|${route}`;
    let a = routes.get(k);
    if (!a) {
      try { a = buildRouteAnchors({ dep, arr, route }, { includeNow: false }).anchors.filter((x) => x.ll); } catch (_) { a = []; }
      if (routes.size > 4000) routes.clear();
      routes.set(k, a);
    }
    return a;
  }

  /**
   * One pass. feed: VATSIM v3 data. opts: {mine: [sector...] or null, horizonMin, cleared(cs) -> hundreds | null,
   * routeOf(cs) -> amended route | "", acked(cs, key), now,
   * vnas: the vNAS feed's controllers}
   */
  function run(feed, opts = {}) {
    if (!st.ready) return { alerts: [], streams: [], traffic: [], watched: 0 };
    const now = opts.now || Date.now(), box = getArtccBounds(artcc);
    const flat = box.flat(3).filter(Number.isFinite), [s, w, n, e] = flat;
    const nearBox = (la, lo) => la > s - NEAR_DEG && la < n + NEAR_DEG && lo > w - NEAR_DEG && lo < e + NEAR_DEG;
    const stops = st.ntml.items.filter((x) => x.p.kind === "reroute" && x.providing === artcc);
    const flights = [], ground = [], seen = new Set();
    for (const p of feed.pilots || []) {
      const fp = p.flight_plan;
      if (!fp || !fp.arrival || fp.flight_rules === "V" || p.latitude == null) continue;
      if (!nearBox(p.latitude, p.longitude)) continue;
      const cs = String(p.callsign || "").toUpperCase(), alt = Math.round((p.altitude || 0) / 100);
      const f = { callsign: cs, dep: String(fp.departure || "").toUpperCase(), arr: String(fp.arrival || "").toUpperCase(),
        type: fp.aircraft_faa || fp.aircraft_short || fp.aircraft || "", altitude: fp.altitude, rules: fp.flight_rules,
        route: (opts.routeOf && opts.routeOf(cs)) || fp.route || "", lat: p.latitude, lon: p.longitude, gs: p.groundspeed || 0, hdg: p.heading, alt };
      if (f.gs < 50) {
        if (stops.some((x) => destCovers(x.p.dests, f.arr))) f.all = anchors(f.dep, f.arr, f.route).map(onPath);
        ground.push(f); continue;
      }
      seen.add(cs);
      const was = lastAlt.get(cs);
      let trend = was ? was.trend : null;
      if (was && now - was.at >= 10000) { trend = alt - was.alt > 2 ? 1 : alt - was.alt < -2 ? -1 : 0; lastAlt.set(cs, { alt, at: now, trend }); }
      else if (!was) lastAlt.set(cs, { alt, at: now, trend: null });
      f.trend = trend;
      f.filed = num(fp.altitude);
      f.cleared = opts.cleared ? opts.cleared(cs) ?? null : null;
      const all = anchors(f.dep, f.arr, f.route);
      if (all.length < 2) {                            // route not readable: listed in the traffic, not checked
        if (inside(f.lat, f.lon)) flights.push({ ...f, all: [], ahead: [], passes: true });
        continue;
      }
      f.all = all.map(onPath);
      f.ahead = trimAnchorsAhead(all, { lat: f.lat, lon: f.lon, hdg: f.hdg }).filter((a) => a.kind !== "now" && a.ll).map(onPath);
      f.passes = inside(f.lat, f.lon) || densify(f.all.map((a) => [a.lat, a.lon]), 0.4).some(([la, lo]) => inside(la, lo));
      if (f.passes) flights.push(f);
    }
    for (const cs of lastAlt.keys()) if (!seen.has(cs)) lastAlt.delete(cs);

    const on = onlineFacilities(feed.controllers), d = st.data, ll = (id) => getAirport(id);
    const env = { artcc, now, inside, horizonMin: opts.horizonMin || 20, mine: sectorSet(opts.mine), cats: opts.cats, acked: opts.acked,
      open: (fac) => on.has(fac), artccAt: (la, lo) => artccForPoint(la, lo), shapes: st.shapes && st.shapes.rings,
      depArtcc: (icao) => { const p = ll(icao); return p ? artccForPoint(p[0], p[1]) : null; }, sopId: pack && pack.sopId };
    // Who works which sector of the next center: vNAS, and the sectors the NTML names even when vNAS doesn't show them.
    env.nextCenter = (id) => {
      const areas = next.get(id);
      if (!areas) return null;
      const owners = sectorOwners(opts.vnas, id);
      for (const x of st.ntml.items) for (const s of x.p.sectors || []) if (s.artcc === id && !owners.has(s.sector)) owners.set(s.sector, "S" + s.sector);
      return { areas, owners };
    };
    if (d) {
      env.sop = (f) => matchFlight(f, { rows: d.rows, ll, primaries: d.primaries, satPrimaries: d.satPrimaries,
        extraFixes: f.all.map((a) => a.name), facilityOpen: env.open });
      env.loa = (f) => matchReference(f, d.items, { extraFixes: f.all.map((a) => a.name) });
      env.hit = (f, pr) => sectorsAtAltitude(pr.pts.map((p) => [p.lat, p.lon]), st.shapes.areas,
        Math.max(f.cleared || 0, f.filed || 0, f.alt) * 100, null, ll(f.arr));
    }
    return { ...buildDside({ flights, ground, items: st.ntml.items }, env), watched: flights.length };
  }

  return { artcc, load, refreshNtml, run, state: st, sectors: () => (st.data ? st.data.sectors : null) };
}
