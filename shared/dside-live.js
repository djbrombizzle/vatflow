// Virtual D-Side, live side: loads the center's SOP / LOA tables, sector shapes and nav data, and turns the VATSIM
// feed plus the hub's NTML into dside-core.js alerts. The EDST page passes in the feed it already has.
// LOA altitude checks exist for the centers in PACKS; every center gets MIT and CFR.

import { bindAirports, loadNavData, isNavReady, buildRouteAnchors, trimAnchorsAhead, resolveToken } from "./route-engine.js";
import { loadAirports, getAirport, hasAirport, isAirportsReady } from "./fca-metering.js";
import { fetchArtccBoundaries, pointInArtcc, artccForPoint, getArtccBounds } from "./artcc-scope.js";
import { onlineFacilities, primaryAirports, satellitePrimaries, matchFlight } from "./zdc-sop-match.js";
import { matchReference } from "./zdc-reference-match.js";
import { sectorsAtAltitude, densify } from "./zjx-sop-match.js";
import { hhmmToMs } from "./command-center.js";
import { buildDside, project, inRings, sectorSet, distNm, speedOf } from "./dside-core.js";
import { wheelsUp, departureAt, sectorPlan, loadForecast, splitPlan, loadNotices, staffing, staffChanges, oddAlerts, disconnects, freqAlerts, rank } from "./dside-helpers.js";
import { parseRestriction, destCovers } from "./dside-ntml.js";
import { vnasRules, matchVnas } from "./dside-vnas.js";

export const NTML_URL = "https://vatflow-hub-production.up.railway.app/hub/ntml";
export const VNAS_URL = "https://vatflow-hub-production.up.railway.app/hub/vnas-restrictions?artcc=";
// Centers whose restrictions come from vNAS: all the ones without tables of our own (ZJX and ZDC have them, in PACKS). Those that have
// typed nothing in vNAS yet (ZMA, ZLA, ...) say so, and start working when they do. The Restrictions window of the EDST uses this list too.
export const VNAS_CENTERS = new Set(["ZAB", "ZAN", "ZAU", "ZBW", "ZDV", "ZFW", "ZHN", "ZHU", "ZID", "ZKC", "ZLA", "ZLC", "ZMA", "ZME", "ZMP", "ZNY", "ZOA", "ZOB",
  "ZSE", "ZSU", "ZTL", "ZUA"]);
const VNAS_MS = 60 * 60000;
const NTML_MS = 60000;
const NEAR_DEG = 8;                 // routes are only expanded this close to the center (about an hour out, for LOAD)

const PACKS = {
  ZJX: { shapes: "data/vzjx-sectors.geojson", low: true, sopId: "ZJX SOP",
    load: async () => { const [s, r] = await Promise.all([import("./zjx-sop-data.js"), import("./zjx-reference-data.js")]);
      return { rows: s.ROWS, items: r.REF_ITEMS, fallback: s.SECTOR_FALLBACK, sectors: s.SECTORS }; } },
  ZDC: { shapes: "data/vzdc-sectors.geojson", low: false, sopId: "ZDC SOP",
    load: async () => { const [s, r] = await Promise.all([import("./zdc-sop-data.js"), import("./zdc-reference-data.js")]);
      return { rows: s.ROWS, items: r.REF_ITEMS, fallback: {}, sectors: s.SECTORS }; } },
};
export const hasLoaData = (artcc) => artcc in PACKS;
export const hasVnas = (artcc) => !hasLoaData(artcc) && VNAS_CENTERS.has(artcc);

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

/**
 * Sector shapes with their altitudes, from REGION features ({bands: [{sector, floor, ceiling}]}, highest first): stacked sectors can't be told
 * apart by outline alone. null when the file has none. `below`: up to the next band's floor, so FL235 between "230B" and "240A" isn't lost.
 */
export function bandedAreas(geo) {
  const out = [];
  for (const ft of (geo && geo.features) || []) {
    const bands = ((ft.properties || {}).bands || []).slice().sort((a, b) => a.floor - b.floor);
    if (!bands.length || !ft.geometry) continue;
    const polys = ft.geometry.type === "MultiPolygon" ? ft.geometry.coordinates : [ft.geometry.coordinates];
    const rings = polys.map((poly) => poly[0].map(([lon, lat]) => [lat, lon]));
    bands.forEach((b, i) => out.push({ num: String(b.sector), rings, floor: b.floor, below: bands[i + 1] ? bands[i + 1].floor : 999 }));
  }
  return out.length ? out : null;
}

/** The standard vZDC splits (ZDC Standard 2-Way / 3-Way Depiction). Only ZDC has them; a center without an entry gets no split advice. */
export const SPLITS = {
  ZDC: [
    { name: "2-WAY", positions: [{ id: "ZDC32", freq: "133.72", sectors: ["05", "20", "32", "37", "52"] },
      { id: "ZDC12", freq: "126.87", sectors: ["09", "12", "17", "19", "36", "51", "54", "58", "59"] }] },
    { name: "3-WAY", positions: [{ id: "ZDC32", freq: "133.72", sectors: ["05", "20", "32", "37", "52"] },
      { id: "ZDC12", freq: "126.87", sectors: ["09", "12", "36", "54"] }, { id: "ZDC19", freq: "125.45", sectors: ["17", "19", "51", "58", "59"] }] },
  ],
};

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
  const st = { ready: false, err: "", data: null, shapes: null, low: [], ntml: { at: 0, items: [], err: "", lastPollAt: null }, vnas: { at: 0, err: "", data: null } };
  const next = new Map();           // another center -> its sector areas ("via ZJX78COMBINED"), for the centers in PACKS
  const routes = new Map();         // dep|arr|route -> anchors
  const lastAlt = new Map();        // callsign -> {alt, at, trend}
  let staff = null, seenIn = new Map(), inSince = new Map(), onRte = new Map(), shown = new Map(), notices = [], nbrs = new Set([artcc]);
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
        st.shapes.load = bandedAreas(geo) || st.shapes.areas;
        for (const ft of (low && low.features) || []) {
          if (String((ft.properties || {}).id || "").toUpperCase() !== artcc || !ft.geometry) continue;
          const polys = ft.geometry.type === "MultiPolygon" ? ft.geometry.coordinates : [ft.geometry.coordinates];
          st.low.push(...polys.map((poly) => poly[0].map(([lon, lat]) => [lat, lon])));
        }
      }
      if (hasVnas(artcc)) {                        // outlines only: these files have no altitudes, so LOAD by sector stays off
        const geo = await Promise.all(["high", "low", "uta"].map((x) => getJson(base + `data/artcc-sectors-${x}.geojson`)));
        st.strata = new Map();
        geo.forEach((g, i) => { for (const ft of g.features || []) {
          const p = ft.properties || {}, s = String(p.sector).padStart(2, "0"), k = i === 1 ? "low" : "high";
          if (p.artcc === artcc) st.strata.set(s, (st.strata.get(s) || k) === k ? k : "both");
        } });
        st.shapes = sectorShapes({ features: geo.flatMap((g) => g.features || []).filter((ft) => (ft.properties || {}).artcc === artcc) });
      }
      try { const n = await getJson(base + "data/artcc-neighbors.json"); nbrs = new Set([artcc, ...((n.neighbors || n)[artcc] || [])]); } catch (_) { /* own center only */ }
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

  /** The center's vNAS restrictions, through the hub, once an hour (5 minutes after a failure). Keeps the last list. */
  async function refreshVnas(now = Date.now()) {
    if (!hasVnas(artcc) || now - st.vnas.at < VNAS_MS) return;
    st.vnas.at = now;
    try {
      const j = await getJson(VNAS_URL + artcc);
      if (!j || !j.ok) throw new Error((j && j.error) || "no data");
      st.vnas.data = vnasRules(j); st.vnas.err = "";
    } catch (e) { st.vnas.err = "NOT REACHABLE"; st.vnas.at = now - VNAS_MS + 5 * 60000; }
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
   * inner: rows between the center's own sectors too (watching it, not working it),
   * vnas: the vNAS feed's controllers, me: our callsign, freqs: see freqAlerts (null: not on a position),
   * tools: {load, loadAt, deps, split, splitAt, staff, vnas, rank} (false: off), prefiles (true: on)}. Returns also notices [{key, kind, text}], load rows, departures and staff.
   */
  function run(feed, opts = {}) {
    if (!st.ready) return { alerts: [], streams: [], traffic: [], notices: [], load: [], departures: [], staff: new Map(), watched: 0 };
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
        route: (opts.routeOf && opts.routeOf(cs)) || fp.route || "", lat: p.latitude, lon: p.longitude, gs: p.groundspeed || 0, hdg: p.heading, alt, code: p.transponder, deptime: fp.deptime };
      if (f.gs < 50) {
        if (stops.some((x) => destCovers(x.p.dests, f.arr))) f.all = anchors(f.dep, f.arr, f.route).map(onPath);
        ground.push(f); continue;
      }
      seen.add(cs);
      const was = lastAlt.get(cs);
      let trend = was ? was.trend : null;
      // Climbing or descending, over the last minute of real updates. The feed is often served twice with the same data, which
      // isn't "level", and neither is a slow climb between two updates.
      const upd = Date.parse(p.last_updated) || now, log = was ? was.log : [];
      if (!log.length || upd > log[log.length - 1].at) {
        log.push({ alt, at: upd });
        while (log.length > 2 && upd - log[1].at >= 45000) log.shift();
        if (upd - log[0].at >= 10000) { const dif = alt - log[0].alt; trend = dif > 2 ? 1 : dif < -2 ? -1 : 0; }
      }
      lastAlt.set(cs, { log, trend });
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
      inner: !!opts.inner, shown: (cs, key) => shown.has(cs + "|" + key),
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
    const tools = opts.tools || {}, vn = tools.vnas !== false && st.vnas.data;
    if (vn) {
      const spot = (name) => { const x = resolveToken(name, { refLL: [(s + n) / 2, (w + e) / 2] }); return (x && x.ll) || null; };
      env.vnas = (f, pr) => matchVnas(f, pr, vn.rules, { artcc, mine: env.mine, inner: env.inner, shapes: env.shapes, strata: st.strata, artccAt: env.artccAt, resolve: spot,
        dest: ll(f.arr), ends: (id) => { const q = ll(id); return q ? inside(q[0], q[1]) : null; },
        path: densify(f.all.map((a) => [a.lat, a.lon]), 0.1).map(([lat, lon]) => ({ lat, lon })) });
    }
    const res = buildDside({ flights, ground, items: st.ntml.items }, env), ships = res.ships, cats = opts.cats || {};
    delete res.ships;
    const want = (a) => cats[a.cat] !== false && !(opts.acked && opts.acked(a.cs, a.key));
    const ours = (f) => (env.mine && env.shapes ? [...env.mine].some((x) => inRings(f.lat, f.lon, env.shapes.get(x))) : inside(f.lat, f.lon));
    for (const f of flights) { if (!ours(f)) inSince.delete(f.callsign); else if (!inSince.has(f.callsign)) inSince.set(f.callsign, now); }
    const every = new Set((feed.pilots || []).map((p) => String(p.callsign || "").toUpperCase()));
    for (const cs of inSince.keys()) if (!every.has(cs)) inSince.delete(cs);
    res.alerts.push(...oddAlerts(flights, { ours, on: onRte, now }).filter(want));
    for (const cs of onRte.keys()) if (!every.has(cs)) onRte.delete(cs);
    if (opts.freqs && cats.FREQ !== false) {
      const edge = (f) => { // NM outside our airspace, roughly: the way back along its route
        if (inside(f.lat, f.lon)) return 0;
        const a = f.all.filter((x) => inside(x.lat, x.lon));
        return a.length ? Math.min(...a.map((x) => distNm(f.lat, f.lon, x.lat, x.lon))) : 0;
      };
      const left = (f) => { const x = ships.find((y) => y.f === f); return x && x.pr.entry == null ? edge(f) : 0; };
      res.alerts.push(...freqAlerts(flights, opts.freqs, { ours, since: (cs) => (inSince.has(cs) ? (now - inSince.get(cs)) / 60000 : 0), gone: left }).filter(want));
    }
    const dc = disconnects(seenIn, flights.map((f) => { const q = ll(f.arr); return { callsign: f.callsign, alt: f.alt, near: q ? distNm(f.lat, f.lon, q[0], q[1]) : null, ours: ours(f) }; }), every, now);
    seenIn = dc.state;
    if (cats.ODD !== false) notices.push(...dc.notices);
    const cur = staffing(opts.vnas, nbrs, String(opts.me || "").toUpperCase());
    if ((opts.vnas || []).length) {
      const heading = (id) => ships.filter(({ f, pr }) => pr.exit != null && pr.exit / speedOf(f) * 60 <= 30
        && (() => { const p = pr.pts[Math.min(pr.exitI + 3, pr.pts.length - 1)]; return artccForPoint(p.lat, p.lon) === id; })()).length;
      const ch = staffChanges(staff, cur, { artcc, now, heading });
      staff = ch.state;
      if (tools.staff !== false) notices.push(...ch.notices);
    }
    notices = notices.filter((x) => x.until > now && !(x.kind === "STAFF" && tools.staff === false) && !(x.kind === "ODD" && cats.ODD === false));
    const areas = st.shapes && st.shapes.load, deps = [], allDeps = [], departures = [];
    if (tools.load !== false && (tools.deps !== false || tools.prefiles)) {
      const onNet = new Set((feed.pilots || []).map((p) => String(p.callsign || "").toUpperCase())), waiting = tools.deps === false ? [] : [...ground];
      for (const p of (tools.prefiles && feed.prefiles) || []) {                  // at its airport, until the pilot connects
        const fp = p.flight_plan, cs = String(p.callsign || "").toUpperCase(), q = fp && ll(String(fp.departure || "").toUpperCase());
        if (!q || !fp.arrival || fp.flight_rules === "V" || onNet.has(cs) || !nearBox(q[0], q[1])) continue;
        const f = { callsign: cs, dep: fp.departure.toUpperCase(), arr: fp.arrival.toUpperCase(), type: fp.aircraft_faa || fp.aircraft_short || fp.aircraft || "",
          altitude: fp.altitude, route: fp.route || "", lat: q[0], lon: q[1], gs: 0, deptime: fp.deptime, prefile: true };
        if (wheelsUp(f, hhmmToMs(f.deptime, now), now).counted) waiting.push(f);  // old ones aren't even listed: most never connect
      }
      for (const f of waiting) {
        const q = ll(f.dep);
        if (!q || distNm(f.lat, f.lon, q[0], q[1]) > 6) continue;               // landed somewhere, or not at its airport
        const all = anchors(f.dep, f.arr, f.route);
        if (all.length < 2) continue;
        const path = all.map(onPath).slice(1);
        f.filed = num(f.altitude);
        const pr = project({ lat: f.lat, lon: f.lon, ahead: path }, inside);
        if (pr.entry == null) continue;
        const up = wheelsUp(f, hhmmToMs(f.deptime, now), now), offMin = (up.at - now) / 60000;
        const plan = sectorPlan(departureAt(f, pr, offMin), { areas, inside, start: offMin, until: offMin + 120, center: artcc });
        if (up.counted && plan.length) allDeps.push({ f, pr, offMin });           // the split looks at the whole center
        if (!plan.length || (env.mine && !plan.some((x) => env.mine.has(x.s)))) continue;
        if (plan[0].from > 60) continue;                                          // reaches us after the forecast
        departures.push({ cs: f.callsign, dep: f.dep, arr: f.arr, type: f.type, state: up.state, counted: up.counted, offMin, ptime: f.deptime || "", plan });
        if (up.counted) deps.push({ f, pr, offMin });
      }
      departures.sort((a, b) => b.counted - a.counted || a.offMin - b.offMin || a.cs.localeCompare(b.cs));
    }
    const load = tools.load === false ? [] : loadForecast(ships, { areas, mine: env.mine, inside, deps });
    const split = load.length && tools.split !== false && areas && SPLITS[artcc]
      ? splitPlan(ships, { areas, inside, deps: allDeps, splits: SPLITS[artcc], limit: tools.splitAt || 30 }) : null;
    const all = [...(load.length ? loadNotices(load, tools.loadAt || 15, now) : []), ...notices];
    res.alerts = steady(res, want, now, flights);
    res.alerts = tools.rank === false ? res.alerts.sort((a, b) => a.act - b.act || a.cs.localeCompare(b.cs)) : rank(res.alerts);
    return { ...res, notices: all.filter((x) => !(opts.acked && opts.acked("*", x.key))), load, split, departures, staff: cur, watched: flights.length };
  }

  /**
   * Keeps an LOA or MIT alert for a minute after it stops being true, so a shaky projection doesn't make it blink. Not when the
   * reason is real: acknowledged, switched off, an assigned altitude that meets it, past the fix, or the aircraft is gone.
   */
  function steady(res, want, now, flights) {
    const out = [...res.alerts], has = new Set(out.map((a) => a.cs + "|" + (a.cat === "DV" ? "LOA" : a.cat)));
    const fl = new Map(flights.map((f) => [f.callsign, f]));
    for (const a of out) shown.set(a.cs + "|" + a.key, { a, at: now });
    for (const [k, s] of shown) {
      if (s.at === now) continue;
      const gone = (now - s.at) / 60000, f = fl.get(s.a.cs), fam = s.a.cat === "DV" ? "LOA" : s.a.cat;
      if (!["LOA", "MIT"].includes(fam) || gone > 1 || gone < 0 || !f || !want(s.a) || (s.a.at != null && s.a.at - gone < 1)
        || (fam === "LOA" && f.cleared !== s.a.cleared)) { shown.delete(k); continue; }
      if (has.has(s.a.cs + "|" + fam)) continue;
      has.add(s.a.cs + "|" + fam);
      out.push({ ...s.a, act: Math.max(0, s.a.act - gone), at: s.a.at == null ? null : s.a.at - gone });
    }
    return out;
  }

  return { artcc, load, refreshNtml, refreshVnas, run, forget: () => shown.clear(), state: st, sectors: () => (st.data ? st.data.sectors : null) };
}
