/**
 * Command Center page (command-center.html): a Traffic Situation Display in
 * the style of the FAA ATCSCC tools, with Motif-style windows for Flight Count,
 * Times, Monitor/Alert, the Flight Schedule Monitor, OIS, Airport Status,
 * ATCSCC advisories, the National Playbook, the CDR tool and FEA/FCA.
 *
 * Read only towards everyone else: it reads the VATSIM feed, the vatflow-hub
 * state (programs, EDCTs, ground stops, restrictions) and the shared FCAs, and
 * never pushes. Advisories, FEAs, filters and settings stay in this browser.
 * Logic lives in shared/command-center.js (tests: scripts/test-command-center.mjs).
 */
import * as CC from "./command-center.js";
import { init as initFcaStore, getFcas, FCAS_CHANGED } from "./fca-store.js";
import { getAirport, hasAirport, airportArtcc, airportEntries } from "./fca-metering.js";
import { buildRoutePathLLs, bindAirports, isNavReady } from "./route-engine.js";
import { artccSectors, sectorAt } from "./aoc-artcc.js";
import { normPrograms } from "./mit-monitor.js";
import { getAccessApiBase } from "./vatflow-access-api.js";
import { VATSIM_FEED_MS } from "./vatflow-refresh.js";

const VATSIM_URL = "https://data.vatsim.net/v3/vatsim-data.json";
const LS_KEY = "vatflow.commandCenter.v1";
const HORIZON_MIN = 120;
const BIN_MIN = 15;
const NB = HORIZON_MIN / BIN_MIN;
const RADAR_URL = "https://mesonet.agron.iastate.edu/cache/tile.py/1.0.0/nexrad-n0q-900913/{z}/{x}/{y}.png";
const AWC_SIGMET = "https://aviationweather.gov/api/data/airsigmet?format=json";
/** vUSAlink hub relays AWC (which sends no CORS header); the same relay the EDST uses. */
const SIGMET_HUB = "https://web-production-3d9fe.up.railway.app/hub/airsigmet";

/** Typical VMC arrival rates for the OEP 35 (used by Monitor/Alert and Airport Status when no program is set). */
const DEFAULT_AAR = {
  KATL: 126, KBOS: 60, KBWI: 40, KCLE: 40, KCLT: 82, KCVG: 72, KDCA: 36, KDEN: 114, KDFW: 120, KDTW: 92, KEWR: 40,
  KFLL: 44, PHNL: 40, KIAD: 96, KIAH: 80, KJFK: 44, KLAS: 52, KLAX: 72, KLGA: 36, KMCO: 72, KMDW: 32, KMEM: 76,
  KMIA: 68, KMSP: 90, KORD: 112, KPDX: 40, KPHL: 48, KPHX: 72, KPIT: 60, KSAN: 28, KSEA: 48, KSFO: 54, KSLC: 64,
  KSTL: 52, KTPA: 52,
};

const SCHEMES = {
  TSD: { label: "TSD (classic)", bg: "#87ceeb", land: "#000000", landW: 0.7, artcc: "#d01010", sector: "#5a6a78", lbl: "#3a3a3a", ac: "#e00000",
    other: "#6f7f8a", block: "#000", apt: "#e00000", fea: "#ffff00", fca: "#b000b0", zoomLight: true, ccfpBg: "#ffffff", ccfpFg: "#000", sua: "#e00000", tracon: "#e00000" },
  ETMS: { label: "ETMS (grey)", bg: "#505050", land: "#b4b4b4", landW: 0.6, artcc: "#e03a3a", sector: "#9a9a9a", lbl: "#e0e0e0", ac: "#ff40ff",
    other: "#9aa", block: "#fff", apt: "#5ab0ff", fea: "#ffff40", fca: "#ff80ff", zoomLight: true, ccfpBg: "#303030", ccfpFg: "#fff", sua: "#ff6060", tracon: "#e08080" },
  CCSD: { label: "CCSD (black)", bg: "#000000", land: "#5ad000", landW: 0.7, artcc: "#b04040", sector: "#2f7f2f", lbl: "#a8ffa8", ac: "#ffff00",
    other: "#707070", block: "#ffff00", apt: "#ff5050", fea: "#ffff00", fca: "#ff60ff", zoomLight: false, ccfpBg: "#000", ccfpFg: "#8cf", sua: "#c05050", tracon: "#808080" },
};
const FIX_COLORS = ["#0018e0", "#e000e0", "#00b000", "#e07000", "#d8d800", "#00c8c8", "#8b4513", "#7000c0", "#e00000", "#708090"];
const REASONS = ["WEATHER / THUNDERSTORMS", "WEATHER / LOW CEILINGS", "WEATHER / WIND", "VOLUME / VOLUME", "RUNWAY-TAXIWAY / CONSTRUCTION",
  "EQUIPMENT / OUTAGE", "OTHER / VIP MOVEMENT", "OTHER / EVENT"];

/* ================================================================ state */

const DEFAULTS = {
  scheme: "TSD",
  layers: { artcc: true, artccLbl: true, hi: false, lo: false, uta: false, tracon: false, sua: false, oep: true, apts: false, status: false,
    fca: true, fcaOff: false, fea: true, radar: false, sigmet: false, alerts: true },
  filters: [],
  showAll: false,
  blocks: "sel",
  icon: 1,
  defMap: 10,
  maps: {},
  aars: {},
  advisories: [],
  feas: [],
  wins: {},
  fsmApt: "KLGA",
  view: "CONUS",
  alertApts: true,
  recenter: false,
  zoomClick: false,
};
const S = loadState();
function loadState() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return { ...DEFAULTS, ...o, layers: { ...DEFAULTS.layers, ...(o.layers || {}) } };
  } catch (_) {
    return structuredClone(DEFAULTS);
  }
}
let saveTimer = 0;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try { localStorage.setItem(LS_KEY, JSON.stringify(S)); } catch (_) {}
  }, 200);
}

const R = {
  flights: [], byCs: new Map(), feedAt: 0, feedState: "wait",
  hub: { rates: {}, edcts: {}, groundStops: {}, restrictions: {} }, hubState: "wait",
  programs: {}, fcas: [], neighbors: {},
  pathCache: new Map(), paths: new Map(), etas: new Map(), tracks: [], sectorNow: new Map(),
  loads: new Map(), aptLoads: new Map(), alerts: [],
  sectors: { LOW: [], HIGH: [], UTA: [] }, sectorById: new Map(), sectorGeo: {},
  plays: null, cdrIndex: null, cdr: {}, cdrRows: [], cdrSel: -1,
  sigmets: [], sel: null, hover: null, highlight: null,
  alertSel: null, fsmModel: null, fsmSel: null, advSel: null, advMode: null, playSel: null, feaSel: null,
  navReady: false, lastNow: Date.now(), viewStack: [],
};

/* ================================================================ helpers */

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const sch = () => SCHEMES[S.scheme] || SCHEMES.TSD;
const zTime = (ms) => (ms ? CC.fmtZ(ms) : "--");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let toastTimer = 0;
function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.style.display = "block";
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.style.display = "none"), 3500);
}
const artccOf = (icao) => {
  try { return airportArtcc(icao); } catch (_) { return null; }
};
function aptLL(icao) {
  if (!icao) return null;
  return getAirport(icao) || getAirport(CC.normApt(icao)) || null;
}
const NA = (lat, lon) => lat != null && lat > 5 && lat < 75 && lon > -180 && lon < -40;
function hhmmInput(ms) {
  const d = new Date(ms);
  return `${String(d.getUTCHours()).padStart(2, "0")}${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

/* ================================================================ map */

let map, canvas, ctx;
const L_ = {};
const renderers = {};

function initMap() {
  map = L.map("map", { zoomControl: false, attributionControl: false, zoomSnap: 0, zoomDelta: 0.5, wheelPxPerZoomLevel: 110,
    minZoom: 1.2, maxZoom: 12, doubleClickZoom: true, preferCanvas: true, inertia: false });
  const panes = { wx: 210, land: 220, sect: 300, bnd: 320, alertPane: 330, ovl: 400, rte: 410 };
  for (const [name, z] of Object.entries(panes)) {
    map.createPane(name).style.zIndex = z;
    renderers[name] = name === "alertPane" || name === "ovl" ? L.svg({ pane: name }) : L.canvas({ pane: name, padding: 0.3 });
  }
  map.getPane("wx").style.pointerEvents = "none";
  map.getPane("land").style.pointerEvents = "none";
  for (const k of ["land", "artcc", "artccLbl", "hi", "lo", "uta", "tracon", "sua", "oep", "apts", "status", "fca", "fea", "sigmet", "alerts", "routes", "selRoute", "draw"]) {
    L_[k] = L.layerGroup().addTo(map);
  }
  canvas = $("#acCanvas");
  ctx = canvas.getContext("2d");
  map.on("move zoom resize viewreset", () => {
    drawAircraft();
    if (isOpen("flightCount")) renderFlightCount();
  });
  map.on("moveend", () => {
    updateZoomPanel();
    if (S.layers.artccLbl) drawArtccLabels();
  });
  map.on("click", onMapClick);
  map.on("dblclick", onMapDbl);
  map.on("mousemove", onMapMove);
  new ResizeObserver(() => { map.invalidateSize(); sizeCanvas(); }).observe($("#mapwrap"));
  sizeCanvas();
  setView(CC.VIEWS[S.view] ? S.view : "CONUS", false);
}

function sizeCanvas() {
  const w = $("#mapwrap");
  const dpr = window.devicePixelRatio || 1;
  canvas.width = w.clientWidth * dpr;
  canvas.height = w.clientHeight * dpr;
  canvas.style.width = w.clientWidth + "px";
  canvas.style.height = w.clientHeight + "px";
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawAircraft();
}

/** Zoom level that shows `widthNm` across the map at latitude `lat`. */
function zoomForWidth(widthNm, lat) {
  const px = $("#mapwrap").clientWidth || 1000;
  const mpp = (widthNm * 1852) / px;
  return Math.log2((156543.03 * Math.cos((lat * Math.PI) / 180)) / mpp);
}
function widthNmNow() {
  const b = map.getBounds();
  const c = map.getCenter();
  return CC.distNm(c.lat, b.getWest(), c.lat, b.getEast()) || 0;
}
function pushView() {
  R.viewStack.push([map.getCenter(), map.getZoom()]);
  if (R.viewStack.length > 20) R.viewStack.shift();
}
function setView(key, push = true) {
  const v = CC.VIEWS[key];
  if (!v) return;
  if (push && map._loaded) pushView();
  S.view = key;
  save();
  map.setView(v.center, Math.max(1.2, zoomForWidth(v.widthNm, Math.min(Math.abs(v.center[0]), 60))), { animate: false });
}
function setWidth(nm) {
  pushView();
  const c = map.getCenter();
  map.setView(c, Math.max(1.2, Math.min(12, zoomForWidth(nm, Math.min(Math.abs(c.lat), 70)))), { animate: false });
}

/** Longitude moved to the copy of the world nearest the map centre. */
function wrapLon(lon) {
  const c = map.getCenter().lng;
  while (lon - c > 180) lon -= 360;
  while (lon - c < -180) lon += 360;
  return lon;
}

function applyScheme() {
  const s = sch();
  document.documentElement.style.setProperty("--map-bg", s.bg);
  document.documentElement.style.setProperty("--lbl", s.lbl);
  document.documentElement.style.setProperty("--ccfp-bg", s.ccfpBg);
  document.documentElement.style.setProperty("--ccfp-fg", s.ccfpFg);
  document.documentElement.style.setProperty("--ccfp-line", s.ccfpFg);
  $("#zoompanel").classList.toggle("light", s.zoomLight);
  drawLand();
  drawBoundaries();
  drawSectors();
  drawOverlays();
  drawAircraft();
}

/* ---------------------------------------------------------------- base map */

let landGeo = null;
async function loadLand() {
  try {
    const [us, world] = await Promise.all([
      fetch("https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json").then((r) => r.json()),
      fetch("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json").then((r) => r.json()),
    ]);
    const tj = window.topojson;
    landGeo = {
      states: tj.mesh(us, us.objects.states, (a, b) => a !== b),
      countries: tj.mesh(world, world.objects.countries),
    };
    drawLand();
  } catch (err) {
    console.warn("base map:", err);
    toast("Base map did not load");
  }
}
function shiftGeo(geo, dLon) {
  const sh = (c) => (typeof c[0] === "number" ? [c[0] + dLon, c[1]] : c.map(sh));
  return { ...geo, coordinates: sh(geo.coordinates) };
}
function drawLand() {
  L_.land.clearLayers();
  if (!landGeo) return;
  const s = sch();
  const style = { color: s.land, weight: s.landW, fill: false, interactive: false, pane: "land", renderer: renderers.land };
  for (const d of [-360, 0]) {
    L.geoJSON(d ? shiftGeo(landGeo.countries, d) : landGeo.countries, { style, interactive: false, pane: "land" }).addTo(L_.land);
  }
  L.geoJSON(landGeo.states, { style: { ...style, weight: s.landW * 0.9 }, interactive: false, pane: "land" }).addTo(L_.land);
}

/* ---------------------------------------------------------------- airspace */

let artccGeo = null;
async function loadAirspace() {
  const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [b, hi, lo, uta, nb] = await Promise.all([
    get("data/artcc-boundaries-high.geojson"),
    get("data/artcc-sectors-high.geojson"),
    get("data/artcc-sectors-low.geojson"),
    get("data/artcc-sectors-uta.geojson"),
    get("data/artcc-neighbors.json"),
  ]);
  artccGeo = b;
  R.neighbors = nb || {};
  R.sectorGeo = { HIGH: hi, LOW: lo, UTA: uta };
  for (const [st, geo] of Object.entries(R.sectorGeo)) {
    if (!geo) continue;
    const ids = [...new Set(geo.features.map((f) => f.properties.artcc))];
    R.sectors[st] = ids.flatMap((id) => artccSectors(geo, id));
    for (const s of R.sectors[st]) R.sectorById.set(s.id + "/" + st, s);
  }
  drawBoundaries();
  drawSectors();
}
function drawBoundaries() {
  L_.artcc.clearLayers();
  if (!artccGeo || !S.layers.artcc) { drawArtccLabels(); return; }
  L.geoJSON(artccGeo, { style: { color: sch().artcc, weight: 1.1, fill: false }, interactive: false, pane: "bnd",
    filter: (f) => !String(f.properties.id || "").includes("-") }).addTo(L_.artcc);
  drawArtccLabels();
}
function drawArtccLabels() {
  L_.artccLbl.clearLayers();
  if (!artccGeo || !S.layers.artcc || !S.layers.artccLbl) return;
  const seen = new Set();
  for (const f of artccGeo.features) {
    const id = String(f.properties.id || "");
    if (!id || id.includes("-") || seen.has(id)) continue;
    seen.add(id);
    const c = labelPoint(f.geometry);
    if (!c) continue;
    L.marker(c, { interactive: false, icon: L.divIcon({ className: "", html: `<div style="font:bold 12px var(--mono);color:${sch().artcc};transform:translate(-50%,-50%);white-space:nowrap">${esc(id)}</div>`, iconSize: [0, 0] }) }).addTo(L_.artccLbl);
  }
}
/** A point inside the largest ring of a polygon (centroid if inside, else the bbox centre of the ring). */
function labelPoint(g) {
  const polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
  let best = null, area = 0;
  for (const p of polys) {
    const r = p[0];
    let a = 0, cx = 0, cy = 0;
    for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
      const k = r[j][0] * r[i][1] - r[i][0] * r[j][1];
      a += k; cx += (r[j][0] + r[i][0]) * k; cy += (r[j][1] + r[i][1]) * k;
    }
    if (Math.abs(a) > area) {
      area = Math.abs(a);
      best = [cy / (3 * a), cx / (3 * a), r];
    }
  }
  if (!best) return null;
  const ring = best[2].map(([lo, la]) => [la, lo]);
  if (CC.pointInRing(best[0], best[1], ring)) return [best[0], best[1]];
  const lats = ring.map((p) => p[0]), lons = ring.map((p) => p[1]);
  return [(Math.min(...lats) + Math.max(...lats)) / 2, (Math.min(...lons) + Math.max(...lons)) / 2];
}
function drawSectors() {
  const s = sch();
  for (const [key, st] of [["hi", "HIGH"], ["lo", "LOW"], ["uta", "UTA"]]) {
    L_[key].clearLayers();
    const geo = R.sectorGeo[st];
    if (!geo || !S.layers[key]) continue;
    L.geoJSON(geo, { style: { color: s.sector, weight: 0.7, fill: false, dashArray: st === "LOW" ? "3 3" : null }, interactive: false, pane: "sect" }).addTo(L_[key]);
    for (const f of geo.features) {
      const c = labelPoint(f.geometry);
      if (c) L.marker(c, { interactive: false, pane: "sect", icon: L.divIcon({ className: "", html: `<div style="font:10px var(--mono);color:${s.sector};transform:translate(-50%,-50%)">${esc(f.properties.label || f.properties.id)}</div>`, iconSize: [0, 0] }) }).addTo(L_[key]);
    }
  }
}
let traconGeo = null, suaGeo = null;
async function drawTracon() {
  L_.tracon.clearLayers();
  if (!S.layers.tracon) return;
  if (!traconGeo) traconGeo = await fetch("data/pct-sectors.geojson").then((r) => r.json()).catch(() => null);
  if (!traconGeo || !S.layers.tracon) return;
  L.geoJSON(traconGeo, { style: { color: sch().tracon, weight: 0.8, fill: false }, interactive: false, pane: "sect" }).addTo(L_.tracon);
}
async function drawSua() {
  L_.sua.clearLayers();
  if (!S.layers.sua) return;
  if (!suaGeo) {
    try {
      const res = await fetch("data/sua.geojson.gz");
      const stream = res.body.pipeThrough(new DecompressionStream("gzip"));
      suaGeo = JSON.parse(await new Response(stream).text());
    } catch (err) {
      console.warn("SUA:", err);
      return;
    }
  }
  if (!S.layers.sua) return;
  L.geoJSON(suaGeo, {
    style: { color: sch().sua, weight: 0.8, fill: true, fillOpacity: 0.02 },
    pane: "sect",
    onEachFeature: (f, l) => l.bindTooltip(`${esc(f.properties.name)}<br>${esc(f.properties.type)} ${f.properties.floorFt ?? ""}-${f.properties.ceilFt ?? ""} ft`, { sticky: true }),
  }).addTo(L_.sua);
}
function drawAirports() {
  L_.oep.clearLayers();
  L_.apts.clearLayers();
  const s = sch();
  if (S.layers.oep) {
    for (const icao of CC.OEP35) {
      const ll = aptLL(icao);
      if (!ll) continue;
      L.circleMarker(ll, { radius: 2.5, color: s.apt, fillColor: s.apt, fillOpacity: 1, weight: 1, pane: "bnd" })
        .bindTooltip(icao.replace(/^K/, ""), { permanent: true, direction: "right", className: "lbl", offset: [3, 0] })
        .on("click", () => openFsm(icao))
        .addTo(L_.oep);
    }
  }
  if (S.layers.apts) {
    for (const [icao, ll] of airportEntries()) {
      if (!/^[KPCM]/.test(icao) || !NA(ll[0], ll[1])) continue;
      L.circleMarker(ll, { radius: 1.6, color: s.apt, weight: 0.8, fill: false, pane: "sect", interactive: false }).addTo(L_.apts);
    }
  }
}

/* ---------------------------------------------------------------- weather */

let radarLayer = null;
function drawRadar() {
  if (radarLayer) { map.removeLayer(radarLayer); radarLayer = null; }
  if (!S.layers.radar) return;
  const bucket = Math.floor(Date.now() / 300000);
  radarLayer = L.tileLayer(`${RADAR_URL}?_=${bucket}`, { pane: "wx", opacity: 0.75, maxNativeZoom: 9, attribution: "NEXRAD: Iowa Environmental Mesonet" }).addTo(map);
}
async function loadSigmets() {
  if (!S.layers.sigmet) { L_.sigmet.clearLayers(); return; }
  let data = null;
  try {
    const r = await fetch(SIGMET_HUB, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ want: [] }) });
    const j = r.ok ? await r.json() : null;
    if (j && j.ok !== false && Array.isArray(j.entries)) data = j.entries;
  } catch (_) {}
  for (const u of data ? [] : [AWC_SIGMET, "https://corsproxy.io/?url=" + encodeURIComponent(AWC_SIGMET)]) {
    try {
      const r = await fetch(u, { cache: "no-store" });
      if (r.ok) { data = await r.json(); break; }
    } catch (_) {}
  }
  if (!data) { toast("Convective SIGMETs did not load"); return; }
  R.sigmets = data.filter((x) => /CONVECTIVE/i.test(x.hazard || "") || /CONVECTIVE/.test(x.rawAirSigmet || ""));
  drawSigmets();
}
function drawSigmets() {
  L_.sigmet.clearLayers();
  if (!S.layers.sigmet) return;
  for (const sg of R.sigmets) {
    const pts = (sg.coords || []).map((c) => [c.lat, c.lon]);
    if (pts.length < 3) continue;
    const tops = sg.altitudeHi1 || sg.altitudeHi2;
    const mov = sg.movementDir != null ? `${String(sg.movementDir).padStart(3, "0")}/${sg.movementSpd ?? 0}` : "LTL";
    const label = `SIGMET: ${sg.seriesId || ""}\nTOPS: ${tops ? Math.round(tops / 100) : "---"}\nMOV: ${mov}\nVALID: ${zTime((sg.validTimeTo || 0) * 1000)}`;
    const poly = L.polygon(pts, { color: "#3a78ff", weight: 1.4, dashArray: "4 3", fillColor: "#3a78ff", fillOpacity: 0.12, pane: "ovl", renderer: renderers.ovl });
    poly.bindTooltip(label, { permanent: true, className: "ccfp", direction: "right", offset: [6, 0] });
    poly.addTo(L_.sigmet);
    if (sg.movementDir != null && sg.movementSpd) {
      const c = poly.getBounds().getCenter();
      const dir = (sg.movementDir + 180) % 360; // "MOV FROM": arrow points where it goes
      const len = Math.min(120, 20 + sg.movementSpd * 2) / 60;
      const end = [c.lat + len * Math.cos((dir * Math.PI) / 180), c.lng + (len * Math.sin((dir * Math.PI) / 180)) / Math.cos((c.lat * Math.PI) / 180)];
      L.polyline([c, end], { color: "#18b818", weight: 3, pane: "ovl", renderer: renderers.ovl }).addTo(L_.sigmet);
    }
  }
}

/* ---------------------------------------------------------------- overlays */

function drawOverlays() {
  drawAirports();
  drawFcas();
  drawFeas();
  drawAlertSectors();
  drawStatusDots();
  drawSigmets();
}
function drawFcas() {
  L_.fca.clearLayers();
  if (!S.layers.fca) return;
  for (const f of R.fcas) {
    if (!f.points || f.points.length < 2 || (!f.enabled && !S.layers.fcaOff)) continue;
    L.polyline(f.points, { color: f.color || sch().fca, weight: 3, opacity: f.enabled ? 0.95 : 0.4, pane: "ovl", renderer: renderers.ovl })
      .bindTooltip(`FCA ${esc(f.name || f.id)}${f.enabled ? "" : " (off)"}`, { sticky: true })
      .addTo(L_.fca);
  }
}
function drawFeas() {
  L_.fea.clearLayers();
  if (!S.layers.fea) return;
  const s = sch();
  for (const f of S.feas) {
    const opts = { color: s.fea, weight: f.kind === "line" ? 5 : 1.5, fillColor: "#fff8a0", fillOpacity: 0.35, pane: "ovl", renderer: renderers.ovl };
    const l = f.kind === "line" ? L.polyline(f.pts, opts) : L.polygon(f.pts, opts);
    l.bindTooltip(esc(f.name), { sticky: true }).on("click", () => { R.feaSel = f.id; openWin("fea"); renderFea(); });
    l.addTo(L_.fea);
  }
}
function drawAlertSectors() {
  L_.alerts.clearLayers();
  if (!S.layers.alerts) return;
  for (const a of R.alerts) {
    if (a.type !== "sector") continue;
    const area = R.sectorById.get(a.id + "/" + a.stratum);
    if (!area) continue;
    const latlngs = area.rings.map((r) => r.map(([lo, la]) => [la, lo]));
    const color = a.level === "red" ? "#e01010" : "#e0c000";
    L.polygon(latlngs, { color, weight: R.alertSel === a.key ? 3 : 1.4, fillColor: `url(#cc-hatch-${a.level})`, fillOpacity: 1, pane: "alertPane", renderer: renderers.alertPane })
      .bindTooltip(`${esc(a.id)} ${a.stratum} &middot; peak ${a.peak} / MAP ${a.map}`, { sticky: true })
      .on("click", () => openAlertGraph(a.key))
      .addTo(L_.alerts);
  }
  ensureHatch();
}
function ensureHatch() {
  const svg = renderers.alertPane._container;
  if (!svg || svg.querySelector("#cc-hatch-red")) return;
  const NS = "http://www.w3.org/2000/svg";
  const defs = document.createElementNS(NS, "defs");
  for (const [lv, c] of [["red", "#e01010"], ["yellow", "#e0c000"]]) {
    const p = document.createElementNS(NS, "pattern");
    p.setAttribute("id", `cc-hatch-${lv}`);
    p.setAttribute("width", "7");
    p.setAttribute("height", "7");
    p.setAttribute("patternUnits", "userSpaceOnUse");
    p.setAttribute("patternTransform", "rotate(45)");
    p.innerHTML = `<line x1="0" y1="0" x2="0" y2="7" stroke="${c}" stroke-width="1.4"/>`;
    defs.appendChild(p);
  }
  svg.insertBefore(defs, svg.firstChild);
}
function drawStatusDots() {
  L_.status.clearLayers();
  if (!S.layers.status) return;
  const col = { green: "#1fbf1f", yellow: "#f0e000", red: "#e01010", orange: "#f08a00", blue: "#2050e0" };
  for (const st of airportStatuses()) {
    const ll = aptLL(st.icao);
    if (!ll) continue;
    L.circleMarker(ll, { radius: 6, color: "#222", weight: 1, fillColor: col[st.color], fillOpacity: 1, pane: "ovl", renderer: renderers.ovl })
      .bindTooltip(`${st.icao.replace(/^K/, "")} &middot; ${esc(st.reason)}`, { direction: "top" })
      .on("click", () => openFsm(st.icao))
      .addTo(L_.status);
  }
}

/* ---------------------------------------------------------------- aircraft */

const PLANE = new Path2D("M0,-7 L1.2,-2.5 L7,1 L7,2.4 L1.2,1 L1,4.8 L3.2,6.4 L3.2,7.4 L0,6.4 L-3.2,7.4 L-3.2,6.4 L-1,4.8 L-1.2,1 L-7,2.4 L-7,1 L-1.2,-2.5 Z");
function visibleFlights() {
  const filt = S.filters;
  const out = [];
  for (const f of R.flights) {
    if (!f.air || f.lat == null) continue;
    let color = null;
    if (filt.length) {
      color = CC.flightColor(f, filt, artccOf);
      if (!color && !S.showAll) continue;
    }
    if (R.highlight && R.highlight.has(f.cs)) color = S.scheme === "TSD" ? "#ff8c00" : "#00ffff";
    out.push({ f, color: color || (filt.length ? sch().other : sch().ac) });
  }
  return out;
}
function drawAircraft() {
  if (!ctx || !map) return;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  ctx.clearRect(0, 0, w, h);
  const s = sch();
  const scale = (S.icon || 1) * (map.getZoom() >= 7 ? 1.15 : map.getZoom() < 3.5 ? 0.75 : 0.9);
  const vis = visibleFlights();
  // Others under, filtered on top.
  vis.sort((a, b) => (a.color === s.other) - (b.color === s.other)).reverse();
  for (const { f, color } of vis) {
    const p = map.latLngToContainerPoint([f.lat, wrapLon(f.lon)]);
    if (p.x < -20 || p.y < -20 || p.x > w + 20 || p.y > h + 20) continue;
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(((f.hdg || 0) * Math.PI) / 180);
    ctx.scale(scale, scale);
    ctx.fillStyle = color;
    ctx.fill(PLANE);
    ctx.restore();
  }
  const blocks = [];
  if (R.sel) blocks.push(R.sel);
  if (R.hover && R.hover !== R.sel) blocks.push(R.hover);
  if (S.blocks === "all") for (const { f, color } of vis) if (color !== s.other && !blocks.includes(f.cs)) blocks.push(f.cs);
  ctx.font = "11px 'Courier New', monospace";
  for (const cs of blocks) {
    const f = R.byCs.get(cs);
    if (!f || f.lat == null) continue;
    const p = map.latLngToContainerPoint([f.lat, wrapLon(f.lon)]);
    if (cs === R.sel) {
      ctx.strokeStyle = s.block;
      ctx.lineWidth = 1;
      ctx.strokeRect(p.x - 9, p.y - 9, 18, 18);
    }
    const lines = [`${f.cs} ${f.type || ""}`, `${String(Math.round(f.alt / 100)).padStart(3, "0")} ${f.gs}`, `${f.dep || "----"} ${f.arr || "----"}`];
    const edct = edctFor(f.cs);
    if (edct) lines.push(`EDCT ${zTime(edct)}`);
    ctx.fillStyle = s.block;
    ctx.strokeStyle = s.block;
    ctx.beginPath();
    ctx.moveTo(p.x + 9, p.y - 6);
    ctx.lineTo(p.x + 18, p.y - 16);
    ctx.stroke();
    lines.forEach((t, i) => ctx.fillText(t, p.x + 20, p.y - 22 + i * 12));
  }
}
function pickFlight(cp, maxPx = 10) {
  let best = null, bd = maxPx * maxPx;
  for (const { f } of visibleFlights()) {
    const p = map.latLngToContainerPoint([f.lat, wrapLon(f.lon)]);
    const d = (p.x - cp.x) ** 2 + (p.y - cp.y) ** 2;
    if (d < bd) { bd = d; best = f; }
  }
  return best;
}

/* ---------------------------------------------------------------- map clicks / drawing */

let drawing = null;
function startDraw(kind) {
  drawing = { kind, pts: [] };
  document.body.classList.add("draw");
  map.doubleClickZoom.disable();
  L_.draw.clearLayers();
}
function finishDraw() {
  if (!drawing) return;
  const d = drawing;
  cancelDraw();
  const need = d.kind === "line" ? 2 : 3;
  if (d.pts.length < need) { toast(`An FEA ${d.kind} needs at least ${need} points`); return; }
  const n = S.feas.length + 1;
  const fea = { id: "fea_" + Date.now(), name: `FEA${String(n).padStart(2, "0")}`, kind: d.kind, pts: d.pts, altLo: 0, altHi: 0, rate: 0 };
  S.feas.push(fea);
  R.feaSel = fea.id;
  save();
  drawFeas();
  openWin("fea");
  renderFea();
}
function cancelDraw() {
  drawing = null;
  document.body.classList.remove("draw");
  setTimeout(() => map.doubleClickZoom.enable(), 300);
  L_.draw.clearLayers();
}
function redrawDraft() {
  L_.draw.clearLayers();
  if (!drawing || !drawing.pts.length) return;
  const o = { color: sch().fea, weight: 3, dashArray: "6 4", pane: "ovl", renderer: renderers.ovl };
  (drawing.kind === "polygon" && drawing.pts.length > 2 ? L.polygon(drawing.pts, { ...o, fillOpacity: 0.2 }) : L.polyline(drawing.pts, o)).addTo(L_.draw);
  for (const p of drawing.pts) L.circleMarker(p, { radius: 3, color: sch().fea, pane: "ovl", renderer: renderers.ovl }).addTo(L_.draw);
}
function onMapClick(e) {
  if (drawing) {
    const last = drawing.pts[drawing.pts.length - 1];
    if (!last || last[0] !== e.latlng.lat || last[1] !== e.latlng.lng) drawing.pts.push([+e.latlng.lat.toFixed(4), +e.latlng.lng.toFixed(4)]);
    redrawDraft();
    return;
  }
  closeMenus();
  const f = pickFlight(e.containerPoint);
  if (f) { selectFlight(f.cs); return; }
  if (S.zoomClick) { pushView(); map.setView(e.latlng, map.getZoom() + 1); return; }
  if (S.recenter) { pushView(); map.panTo(e.latlng); return; }
  if (R.sel) { R.sel = null; L_.selRoute.clearLayers(); drawAircraft(); }
}
function onMapDbl(e) {
  if (drawing) {
    L.DomEvent.stop(e);
    // The dblclick's second click added a duplicate point: drop it.
    if (drawing.pts.length > 1) {
      const a = drawing.pts[drawing.pts.length - 1], b = drawing.pts[drawing.pts.length - 2];
      if (Math.abs(a[0] - b[0]) < 0.05 && Math.abs(a[1] - b[1]) < 0.05) drawing.pts.pop();
    }
    finishDraw();
  }
}
let moveTimer = 0;
function onMapMove(e) {
  if (moveTimer) return;
  moveTimer = setTimeout(() => {
    moveTimer = 0;
    const f = pickFlight(e.containerPoint, 8);
    const cs = f ? f.cs : null;
    if (cs !== R.hover) { R.hover = cs; drawAircraft(); }
    $("#map").style.cursor = drawing ? "crosshair" : cs ? "pointer" : "";
  }, 40);
}
function selectFlight(cs, center = false) {
  R.sel = cs;
  const f = R.byCs.get(cs);
  if (!f) return;
  if (center && f.lat != null) map.panTo([f.lat, wrapLon(f.lon)]);
  drawSelRoute();
  drawAircraft();
  openWin("finfo");
  renderFinfo();
}
function drawSelRoute() {
  L_.selRoute.clearLayers();
  const f = R.sel && R.byCs.get(R.sel);
  if (!f) return;
  const path = R.paths.get(f.cs);
  if (!path) return;
  L.polyline(path.map(([a, b]) => [a, wrapLon(b)]), { color: S.scheme === "TSD" ? "#0018e0" : "#00ffff", weight: 2, dashArray: "6 4", pane: "rte", renderer: renderers.rte, interactive: false }).addTo(L_.selRoute);
}

/* ================================================================ data */

async function fetchFeed() {
  try {
    const r = await fetch(VATSIM_URL, { cache: "no-store" });
    if (!r.ok) throw new Error("HTTP " + r.status);
    const d = await r.json();
    const flights = [
      ...(d.pilots || []).filter((p) => p.flight_plan || p.groundspeed >= 50).map((p) => CC.normFlight(p)),
      ...(d.prefiles || []).filter((p) => p.flight_plan).map((p) => CC.normFlight(p, { prefile: true })),
    ];
    R.flights = flights;
    R.byCs = new Map(flights.map((f) => [f.cs, f]));
    R.feedAt = Date.parse(d.general?.update_timestamp || "") || Date.now();
    R.feedState = "ok";
  } catch (err) {
    console.warn("VATSIM feed:", err);
    R.feedState = "bad";
  }
  drawAircraft();
  renderStatusBar();
  if (isOpen("flightCount")) renderFlightCount();
  await recompute();
}

function relevant(f) {
  if (f.air) return NA(f.lat, f.lon) || NA(...(aptLL(f.arr) || [null, null]));
  const d = aptLL(f.dep);
  return d && NA(d[0], d[1]);
}
const pathKey = (f) => `${f.dep}|${f.arr}|${f.route}`;
function buildFullPath(f) {
  if (R.navReady) {
    try {
      const path = buildRoutePathLLs({ dep: f.dep, arr: f.arr, route: f.route, phase: "gnd" }, {});
      if (path && path.length >= 2) {
        // A route that wanders off (unresolved tokens far away) is worse than a straight line.
        const a = aptLL(f.dep), b = aptLL(f.arr);
        if (!(a && b) || CC.pathLengthNm(path) < 2.2 * CC.distNm(a[0], a[1], b[0], b[1]) + 150) return path;
      }
    } catch (_) {}
  }
  const a = aptLL(f.dep), b = aptLL(f.arr);
  return a && b ? [a, b] : null;
}
function pathFor(f) {
  let full = R.pathCache.get(pathKey(f));
  if (full === undefined) {
    full = buildFullPath(f);
    R.pathCache.set(pathKey(f), full);
  }
  if (f.air) {
    if (full) return CC.trimPathFrom(full, f.lat, f.lon);
    const b = aptLL(f.arr);
    return b ? [[f.lat, f.lon], b] : null;
  }
  return full;
}

let computing = false, again = false;
async function recompute() {
  if (computing) { again = true; return; }
  computing = true;
  try {
    const now = Date.now();
    R.lastNow = now;
    const paths = new Map();
    let t0 = performance.now();
    for (const f of R.flights) {
      if (!relevant(f)) continue;
      const p = pathFor(f);
      if (p) paths.set(f.cs, p);
      if (performance.now() - t0 > 25) { await sleep(0); t0 = performance.now(); }
    }
    R.paths = paths;
    const etas = new Map(), tracks = [];
    for (const f of R.flights) {
      const p = paths.get(f.cs);
      if (!p) continue;
      const eta = CC.etaAlong(f, p, now);
      if (eta) etas.set(f.cs, eta);
      tracks.push({ cs: f.cs, active: f.air, dep: f.dep, arr: f.arr, pts: CC.predictTrack(f, p, { now, horizonMin: HORIZON_MIN, stepMin: 4 }) });
      if (performance.now() - t0 > 25) { await sleep(0); t0 = performance.now(); }
    }
    R.etas = etas;
    R.tracks = tracks;
    computeAlerts(now);
    drawAlertSectors();
    drawStatusDots();
    drawSelRoute();
    renderOpenWins();
  } catch (err) {
    console.error("recompute:", err);
  } finally {
    computing = false;
    if (again) { again = false; recompute(); }
  }
}

/* ---------------------------------------------------------------- Monitor/Alert */

function locateSector(lat, lon, alt) {
  if (alt < 8000) return null;
  const s = sectorAt(R.sectors, lat, lon, alt);
  return s ? `${s.id}/${s.stratum}` : null;
}
function mapFor(key) {
  if (S.maps[key] != null) return +S.maps[key];
  if (/^APT:/.test(key)) return Math.max(1, Math.round(aarFor(key.slice(4)) / 4));
  return +S.defMap || 10;
}
function aarFor(icao) {
  return +S.aars[icao] || R.programs[icao]?.aar || DEFAULT_AAR[icao] || 0;
}
function monitoredAirports() {
  const set = new Set(CC.OEP35);
  for (const k of Object.keys(R.programs)) set.add(k);
  for (const k of Object.keys(S.aars)) if (+S.aars[k] > 0) set.add(k);
  return [...set];
}
function computeAlerts(now) {
  const loads = CC.sectorLoads(R.tracks, locateSector, { now, horizonMin: HORIZON_MIN, binMin: BIN_MIN });
  if (S.alertApts) {
    const apts = new Set(monitoredAirports());
    for (const f of R.flights) {
      const apt = CC.normApt(f.arr);
      if (!apts.has(apt)) continue;
      const eta = R.etas.get(f.cs);
      if (!eta) continue;
      const b = Math.floor((eta - now) / (BIN_MIN * 60e3));
      if (b < 0 || b >= NB) continue;
      const key = "APT:" + apt;
      if (!loads.has(key)) loads.set(key, { active: new Array(NB).fill(0), proposed: new Array(NB).fill(0), flights: Array.from({ length: NB }, () => new Set()) });
      const L0 = loads.get(key);
      L0[f.air ? "active" : "proposed"][b]++;
      L0.flights[b].add(f.cs);
    }
  }
  R.loads = loads;
  R.alerts = CC.alertList(loads, mapFor).map((a) => {
    const apt = a.id.startsWith("APT:");
    const [id, stratum] = apt ? [a.id.slice(4), "APT"] : a.id.split("/");
    return { ...a, key: a.id, id, stratum, type: apt ? "airport" : "sector" };
  });
  const sn = new Map();
  for (const f of R.flights) if (f.air && f.lat != null) { const k = locateSector(f.lat, f.lon, f.alt); if (k) sn.set(f.cs, k.split("/")[0]); }
  R.sectorNow = sn;
}

/* ---------------------------------------------------------------- hub / programs */

let hubRetry = 0;
function connectHub() {
  let ws;
  try { ws = new WebSocket(getAccessApiBase().replace(/^http/, "ws")); } catch (_) { R.hubState = "bad"; renderStatusBar(); return; }
  ws.onopen = () => { hubRetry = 0; };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    if (m.type !== "state") return; // read only: never push
    R.hub = { rates: m.rates || {}, edcts: m.edcts || {}, groundStops: m.groundStops || {}, restrictions: m.restrictions || {} };
    R.programs = normPrograms(R.hub.rates);
    R.hubState = "ok";
    renderStatusBar();
    drawStatusDots();
    renderOpenWins();
  };
  ws.onclose = () => {
    R.hubState = hubRetry > 2 ? "bad" : "wait";
    renderStatusBar();
    hubRetry = Math.min(hubRetry + 1, 6);
    setTimeout(connectHub, 2000 * hubRetry);
  };
  ws.onerror = () => { try { ws.close(); } catch (_) {} };
}
function edctFor(cs) {
  for (const k in R.hub.edcts) {
    const e = R.hub.edcts[k];
    if (e && String(e.cs || k).toUpperCase() === cs) return +e.t || null;
  }
  for (const f of R.fcas) {
    const r = f.releases && f.releases[cs];
    if (r && (r.edct || r.t)) return +(r.edct || r.t);
  }
  return null;
}
function groundStops() {
  return Object.values(R.hub.groundStops || {}).filter(Boolean).map((g) => ({ ...g, airport: CC.normApt(g.airport) }));
}
function localActive(kind) {
  const now = Date.now();
  return S.advisories.filter((a) => a.kind === kind && a.until && a.until > now);
}
/** Airports with EDCTs: {apt: [{cs, edct, delayMin}]} */
function edctsByAirport() {
  const out = {};
  for (const k in R.hub.edcts) {
    const e = R.hub.edcts[k];
    const cs = String(e?.cs || k).toUpperCase();
    const f = R.byCs.get(cs);
    if (!f || !e.t) continue;
    const apt = CC.normApt(f.arr);
    const etd = CC.hhmmToMs(f.deptime, Date.now());
    (out[apt] ||= []).push({ cs, edct: +e.t, delayMin: etd ? Math.max(0, Math.round((+e.t - etd) / 60e3)) : null });
  }
  return out;
}
function airportStatuses() {
  const now = Date.now();
  const gs = new Set(groundStops().map((g) => g.airport));
  for (const a of localActive("gs")) gs.add(a.apt);
  const ed = edctsByAirport();
  const gdpLocal = new Set(localActive("gdp").filter((a) => !a.proposed).map((a) => a.apt));
  return monitoredAirports().map((icao) => {
    const etas = R.flights.filter((f) => CC.normApt(f.arr) === icao && R.etas.has(f.cs)).map((f) => R.etas.get(f.cs));
    const aar = aarFor(icao);
    const d = CC.arrivalDelay(etas, aar, now, 120);
    const st = CC.airportStatus({ groundStop: gs.has(icao), gdp: !!ed[icao]?.length || gdpLocal.has(icao), delayMin: d.maxMin });
    const nextHr = etas.filter((t) => t >= now && t < now + 3600e3).length;
    return { icao, ...st, aar, nextHr, delay: d };
  });
}

/* ================================================================ menus */

function menuDefs() {
  const lay = (key, label, after) => ({ label, chk: () => S.layers[key], act: () => { S.layers[key] = !S.layers[key]; save(); after && after(); } });
  return [
    { label: "Display", items: [
      { hd: "Color scheme" },
      ...Object.entries(SCHEMES).map(([k, s]) => ({ label: s.label, chk: () => S.scheme === k, act: () => { S.scheme = k; save(); applyScheme(); } })),
      { sep: 1 }, { hd: "Views" },
      ...Object.entries(CC.VIEWS).map(([k, v]) => ({ label: v.label, act: () => setView(k) })),
      { sep: 1 },
      { label: "Data blocks: selected only", chk: () => S.blocks === "sel", act: () => { S.blocks = "sel"; save(); drawAircraft(); } },
      { label: "Data blocks: all filtered flights", chk: () => S.blocks === "all", act: () => { S.blocks = "all"; save(); drawAircraft(); } },
      { label: "Larger aircraft icons", chk: () => S.icon > 1, act: () => { S.icon = S.icon > 1 ? 1 : 1.45; save(); drawAircraft(); } },
      { sep: 1 },
      { label: "Times window", act: () => openWin("times") },
      { label: "Flight Count window", act: () => openWin("flightCount") },
    ] },
    { label: "Maps", items: [
      lay("artcc", "ARTCC boundaries", drawBoundaries),
      lay("artccLbl", "ARTCC labels", drawArtccLabels),
      lay("hi", "High sectors", drawSectors),
      lay("lo", "Low sectors", drawSectors),
      lay("uta", "Ultra-high sectors", drawSectors),
      lay("tracon", "TRACONs (partial)", drawTracon),
      lay("sua", "Military / special use airspace", drawSua),
      { sep: 1 },
      lay("oep", "35 primary airports", drawAirports),
      lay("apts", "All airports", drawAirports),
      lay("status", "Airport status (delays)", drawStatusDots),
    ] },
    { label: "Flights", items: [
      { label: "Add filter\u2026", k: "F", act: () => { openWin("flightCount"); setTimeout(() => $("#fcAdd")?.focus(), 30); } },
      { label: "Find flight\u2026", act: findFlight },
      { sep: 1 }, { hd: "Quick filters" },
      ...["PHL", "EWR", "JFK", "LGA", "BOS", "TEB"].map((a) => ({ label: `${a} arrivals and departures`, act: () => setFilters(CC.parseFilterSpec(a)) })),
      { label: "Northeast airports", act: () => setFilters(["BOS", "LGA", "PHL", "TEB", "JFK", "EWR"].flatMap((a) => CC.parseFilterSpec(a))) },
      { label: "Military aircraft", act: () => setFilters(CC.parseFilterSpec("MIL")) },
      { label: "All traffic", act: () => setFilters([]) },
      { sep: 1 },
      { label: "Show unfiltered flights in grey", chk: () => S.showAll, act: () => { S.showAll = !S.showAll; save(); drawAircraft(); } },
    ] },
    { label: "Alerts", items: [
      { label: "Monitor/Alert list", act: () => openWin("alerts") },
      { label: "Show alerted sectors on map", chk: () => S.layers.alerts, act: () => { S.layers.alerts = !S.layers.alerts; save(); drawAlertSectors(); } },
      { label: "Include airport alerts", chk: () => S.alertApts, act: () => { S.alertApts = !S.alertApts; save(); recompute(); } },
      { label: "Set default MAP\u2026", act: () => {
        const v = prompt("Default Monitor Alert Parameter (aircraft per 15 minutes) for sectors:", S.defMap);
        if (v != null && +v > 0) { S.defMap = Math.round(+v); save(); recompute(); }
      } },
    ] },
    { label: "Weather", items: [
      lay("radar", "NEXRAD radar mosaic", drawRadar),
      lay("sigmet", "Convective SIGMETs (forecast boxes)", loadSigmets),
    ] },
    { label: "Reroute", items: [
      { label: "National Playbook", act: () => openWin("playbook") },
      { label: "CDR tool", act: () => openWin("cdr") },
      { sep: 1 },
      { label: "Clear routes from map", act: () => L_.routes.clearLayers() },
    ] },
    { label: "FEA/FCA", items: [
      { label: "Draw FEA line", act: () => startDraw("line") },
      { label: "Draw FEA polygon", act: () => startDraw("polygon") },
      { label: "FEA/FCA list", act: () => openWin("fea") },
      { sep: 1 },
      lay("fea", "Show FEAs", drawFeas),
      lay("fca", "Show VATFLOW FCAs", () => { drawFcas(); if (isOpen("fea")) renderFea(); }),
      lay("fcaOff", "Include inactive FCAs", () => { drawFcas(); if (isOpen("fea")) renderFea(); }),
      { sep: 1 },
      { label: "Open FCA Builder \u2197", act: () => window.open("FCA-builderv02.html", "_blank") },
      { label: "Open IDST \u2197", act: () => window.open("idst.html", "_blank") },
    ] },
    { label: "Tools", items: [
      { label: "Flight Schedule Monitor (FSM)", act: () => openFsm(S.fsmApt) },
      { label: "OIS (programs and ground stops)", act: () => openWin("ois") },
      { label: "Airport Status", act: () => openWin("status") },
      { label: "Advisories", act: () => openWin("adv") },
      { sep: 1 },
      { label: "New Operations Plan\u2026", act: () => composeAdv("ops") },
      { label: "New Ground Stop advisory\u2026", act: () => composeAdv("gs") },
      { label: "New free-text advisory\u2026", act: () => composeAdv("free") },
      { sep: 1 },
      { label: "VATSMART \u2197", act: () => window.open(`vatsmart.html?apt=${S.fsmApt}`, "_blank") },
    ] },
    { label: "Help", right: true, items: [
      { label: "Command Center help", act: () => openHelpFn() },
    ] },
  ];
}
let openHelpFn = () => {};
let menuOpen = -1;
function renderMenus() {
  const mb = $("#menubar");
  const defs = menuDefs();
  mb.innerHTML = defs.map((m, i) => `<div class="mb${m.right ? " right" : ""}${menuOpen === i ? " open" : ""}" data-m="${i}"><u>${m.label[0]}</u>${m.label.slice(1)}
    <div class="menu">${m.items.map((it, j) => it.sep ? '<div class="msep"></div>' : it.hd ? `<div class="mhd">${esc(it.hd)}</div>`
      : `<div class="mi${it.chk && it.chk() ? " chk" : ""}" data-i="${j}">${esc(it.label)}${it.k ? `<span class="k">${it.k}</span>` : ""}</div>`).join("")}</div></div>`).join("")
    + `<div id="rsvm" title="Reduced vertical separation minimum airspace">RVSM</div>`;
  mb.onclick = (e) => {
    const mi = e.target.closest(".mi");
    const top = e.target.closest(".mb");
    if (mi && top) {
      const it = defs[+top.dataset.m].items[+mi.dataset.i];
      menuOpen = -1;
      renderMenus();
      it.act && it.act();
      return;
    }
    if (top && !e.target.closest(".menu")) {
      menuOpen = menuOpen === +top.dataset.m ? -1 : +top.dataset.m;
      renderMenus();
    }
  };
  mb.onmouseover = (e) => {
    const top = e.target.closest(".mb");
    if (top && menuOpen >= 0 && +top.dataset.m !== menuOpen) { menuOpen = +top.dataset.m; renderMenus(); }
  };
}
function closeMenus() {
  if (menuOpen >= 0) { menuOpen = -1; renderMenus(); }
}

/* ================================================================ zoom panel */

function renderZoomPanel() {
  const z = $("#zoompanel");
  z.innerHTML = `<button class="zb" data-z="out">Zoom Out</button>
    ${CC.ZOOM_STEPS_NM.map((n) => `<button class="zb" data-w="${n}">${n}</button>`).join("")}
    <button class="zb" data-z="in">Zoom In</button>
    <button class="zb" data-z="undo">Undo</button>
    <button class="zb" data-z="def">Default</button>
    <div class="zlbl" id="zoomNow"></div>
    <label class="zchk"><input type="checkbox" id="zRecenter"${S.recenter ? " checked" : ""}>Recenter on Click</label>
    <label class="zchk"><input type="checkbox" id="zZoom"${S.zoomClick ? " checked" : ""}>Zoom on Click</label>`;
  z.onclick = (e) => {
    const b = e.target.closest(".zb");
    if (!b) return;
    if (b.dataset.w) setWidth(+b.dataset.w);
    else if (b.dataset.z === "out") { pushView(); map.setZoom(map.getZoom() - 0.7); }
    else if (b.dataset.z === "in") { pushView(); map.setZoom(map.getZoom() + 0.7); }
    else if (b.dataset.z === "undo") { const v = R.viewStack.pop(); if (v) map.setView(v[0], v[1], { animate: false }); }
    else if (b.dataset.z === "def") setView("CONUS");
  };
  $("#zRecenter").onchange = (e) => { S.recenter = e.target.checked; save(); };
  $("#zZoom").onchange = (e) => { S.zoomClick = e.target.checked; save(); };
}
function updateZoomPanel() {
  const w = widthNmNow();
  const el = $("#zoomNow");
  if (el) el.textContent = `${Math.round(w)} nm`;
  let best = -1, bd = Infinity;
  CC.ZOOM_STEPS_NM.forEach((n, i) => { const d = Math.abs(Math.log(n / w)); if (d < bd) { bd = d; best = i; } });
  document.querySelectorAll("#zoompanel .zb[data-w]").forEach((b, i) => b.classList.toggle("on", i === best && bd < 0.12));
}

/* ================================================================ windows */

const WIN = {
  flightCount: { title: "Flight Count", w: 250, pos: "bl", render: () => renderFlightCount() },
  times: { title: "Times", w: 200, pos: "tr", render: () => renderTimes() },
  alerts: { title: "Monitor/Alert", w: 330, h: 330, pos: [8, 8], render: () => renderAlerts() },
  alertGraph: { title: "Alert Graph", w: 380, pos: [8, 350], render: () => renderAlertGraph() },
  fsm: { title: "Flight Schedule Monitor", w: 900, h: 600, pos: [60, 20], render: () => renderFsm() },
  ois: { title: "OIS \u2014 Operational Information System", w: 720, h: 520, pos: [120, 30], render: () => renderOis() },
  status: { title: "Airport Status", w: 430, h: 480, pos: [200, 40], render: () => renderStatus() },
  adv: { title: "ATCSCC Advisories", w: 760, h: 520, pos: [140, 50], render: () => renderAdv() },
  playbook: { title: "National Playbook", w: 820, h: 540, pos: [100, 30], render: () => renderPlaybook() },
  cdr: { title: "CDR Tool", w: 900, h: 460, pos: [80, 60], render: () => renderCdr() },
  fea: { title: "FEA/FCA", w: 460, h: 470, pos: [240, 40], render: () => renderFea() },
  finfo: { title: "Flight Information", w: 330, pos: "tr2", render: () => renderFinfo() },
};
let zTop = 600;
function isOpen(id) {
  const el = document.getElementById("win-" + id);
  return !!el && !el.classList.contains("hidden");
}
function winEl(id) {
  let el = document.getElementById("win-" + id);
  if (el) return el;
  const def = WIN[id];
  const st = S.wins[id] || {};
  el = document.createElement("div");
  el.className = "win";
  el.id = "win-" + id;
  el.innerHTML = `<div class="wt"><button class="wbtn" data-a="min" title="Minimize">v</button><span class="tt">${esc(def.title)}</span><button class="wbtn" data-a="close" title="Close">x</button></div><div class="wb"></div>`;
  $("#wins").appendChild(el);
  const wrap = $("#mapwrap");
  const W = wrap.clientWidth, H = wrap.clientHeight;
  el.style.width = (st.w || def.w) + "px";
  if (st.h || def.h) el.style.height = Math.min(st.h || def.h, H - 16) + "px";
  let x, y;
  if (st.x != null) { x = st.x; y = st.y; }
  else if (def.pos === "bl") { x = 8; y = H - 140; }
  else if (def.pos === "tr") { x = W - (def.w + 14); y = 8; }
  else if (def.pos === "tr2") { x = W - (def.w + 14); y = 110; }
  else [x, y] = def.pos;
  el.style.left = Math.max(0, Math.min(x, W - 80)) + "px";
  el.style.top = Math.max(0, Math.min(y, H - 30)) + "px";
  if (st.min) el.classList.add("min");
  const tb = el.querySelector(".wt");
  tb.addEventListener("mousedown", (e) => {
    if (e.target.closest(".wbtn")) return;
    focusWin(el);
    const sx = e.clientX, sy = e.clientY, ox = el.offsetLeft, oy = el.offsetTop;
    const mv = (ev) => {
      el.style.left = Math.max(-el.offsetWidth + 60, Math.min(wrap.clientWidth - 40, ox + ev.clientX - sx)) + "px";
      el.style.top = Math.max(0, Math.min(wrap.clientHeight - 20, oy + ev.clientY - sy)) + "px";
    };
    const up = () => {
      document.removeEventListener("mousemove", mv);
      document.removeEventListener("mouseup", up);
      rememberWin(id);
    };
    document.addEventListener("mousemove", mv);
    document.addEventListener("mouseup", up);
    e.preventDefault();
  });
  el.addEventListener("mousedown", () => focusWin(el));
  el.querySelector('[data-a="min"]').onclick = () => { el.classList.toggle("min"); rememberWin(id); };
  el.querySelector('[data-a="close"]').onclick = () => closeWin(id);
  L.DomEvent.disableClickPropagation(el);
  L.DomEvent.disableScrollPropagation(el);
  // Resizable windows keep their size.
  if (def.h) {
    el.style.resize = "both";
    el.style.overflow = "hidden";
    new ResizeObserver(() => rememberWin(id, true)).observe(el);
  }
  return el;
}
function rememberWin(id, sizeOnly = false) {
  const el = document.getElementById("win-" + id);
  if (!el) return;
  const st = (S.wins[id] ||= {});
  if (!sizeOnly) { st.x = el.offsetLeft; st.y = el.offsetTop; st.min = el.classList.contains("min"); }
  if (WIN[id].h && el.offsetWidth > 50) { st.w = el.offsetWidth; st.h = el.offsetHeight; }
  st.open = !el.classList.contains("hidden");
  save();
}
function focusWin(el) {
  document.querySelectorAll(".win.focus").forEach((w) => w.classList.remove("focus"));
  el.classList.add("focus");
  el.style.zIndex = ++zTop;
}
function openWin(id) {
  const el = winEl(id);
  el.classList.remove("hidden", "min");
  focusWin(el);
  (S.wins[id] ||= {}).open = true;
  save();
  WIN[id].render();
  return el;
}
function closeWin(id) {
  const el = document.getElementById("win-" + id);
  if (el) el.classList.add("hidden");
  (S.wins[id] ||= {}).open = false;
  save();
  if (id === "fea") { R.highlight = null; drawAircraft(); }
  if (id === "finfo") { R.sel = null; L_.selRoute.clearLayers(); drawAircraft(); }
}
function body(id) {
  return winEl(id).querySelector(".wb");
}
function setTitle(id, t) {
  winEl(id).querySelector(".tt").textContent = t;
}
function renderOpenWins() {
  for (const id of Object.keys(WIN)) if (isOpen(id) && !["adv", "playbook", "cdr"].includes(id)) WIN[id].render();
}

/* ---------------------------------------------------------------- Flight Count */

function setFilters(list) {
  S.filters = list.map((f, i) => ({ ...f, color: CC.FILTER_COLORS[i % CC.FILTER_COLORS.length] }));
  save();
  openWin("flightCount");
  drawAircraft();
}
function renderFlightCount() {
  const b = body("flightCount");
  const bounds = map.getBounds().pad(0.02);
  const vis = (f) => bounds.contains([f.lat, wrapLon(f.lon)]);
  const rows = CC.flightCountRows(R.flights, S.filters, { artccOf, visible: vis });
  const focus = document.activeElement && document.activeElement.id === "fcAdd" ? document.activeElement.value : null;
  b.innerHTML = `<table class="grid" id="fcTable"><thead><tr><th>Arr</th><th>Dep</th><th>Actv</th><th>Visib</th><th></th></tr></thead><tbody>
    ${rows.map((r, i) => `<tr><td style="color:${r.color}">${esc(r.arr)}</td><td style="color:${r.color}">${esc(r.dep)}</td><td class="num" style="color:${r.color}">${r.actv}</td><td class="num" style="color:${r.color}">${r.visib}</td><td class="x" ${i ? `data-del="${i - 1}" title="Remove filter"` : ""}>${i ? "x" : ""}</td></tr>`).join("")}
    </tbody></table>
    <div class="row"><input class="f" id="fcAdd" placeholder="PHL, ARR EWR, DEP ZNY, MIL" style="flex:1;min-width:0"><button class="btn" id="fcGo">Add</button></div>`;
  const inp = $("#fcAdd", b);
  if (focus != null) { inp.value = focus; inp.focus(); }
  const add = () => {
    const list = CC.parseFilterSpec(inp.value);
    if (!list.length) return;
    setFilters([...S.filters, ...list]);
  };
  $("#fcGo", b).onclick = add;
  inp.onkeydown = (e) => { if (e.key === "Enter") add(); };
  b.querySelectorAll("[data-del]").forEach((td) => (td.onclick = () => { S.filters.splice(+td.dataset.del, 1); setFilters(S.filters); }));
}
function findFlight() {
  const cs = (prompt("Callsign:") || "").trim().toUpperCase();
  if (!cs) return;
  const f = R.byCs.get(cs);
  if (!f) { toast(`${cs} is not in the feed`); return; }
  if (f.lat == null) { selectFlight(cs); toast(`${cs} is a prefile`); return; }
  pushView();
  map.setView([f.lat, wrapLon(f.lon)], Math.max(map.getZoom(), 6));
  selectFlight(cs);
}

/* ---------------------------------------------------------------- Times */

function renderTimes() {
  const now = Date.now();
  const b = body("times");
  b.innerHTML = `<div id="timesBody">
    <div class="tr"><span>Current:</span><b>${CC.fmtZ(now)}</b></div>
    <div class="tr"><span>Data:</span><span>${R.feedAt ? new Date(R.feedAt).toISOString().slice(11, 19).replace(/:/g, "").slice(0, 4) + "Z" : "--"}</span></div>
    <div class="tr"><span>Next Telcon:</span><span>${CC.fmtZ(CC.nextTelcon(now))}</span></div>
    <div class="tr"><span>Flights:</span><span>${R.flights.filter((f) => f.air).length} act / ${R.flights.filter((f) => !f.air).length} prop</span></div>
  </div>`;
}
function renderStatusBar() {
  const age = R.feedAt ? Math.round((Date.now() - R.feedAt) / 1000) : null;
  $("#feedStat").textContent = `FEED ${R.feedState === "bad" ? "ERR" : age != null ? age + "s" : "--"}`;
  $("#hubStat").textContent = `HUB ${R.hubState === "ok" ? "OK" : R.hubState === "bad" ? "OFF" : "--"}`;
}

/* ---------------------------------------------------------------- Alerts */

function binLabel(i) {
  return CC.fmtZ(Math.floor(R.lastNow / (BIN_MIN * 60e3)) * BIN_MIN * 60e3 + i * BIN_MIN * 60e3).slice(0, 4);
}
function renderAlerts() {
  const b = body("alerts");
  const rows = R.alerts;
  b.innerHTML = `<div class="row small"><span>Next ${HORIZON_MIN} min in ${BIN_MIN}-min bins. Sector MAP ${S.defMap}; airports AAR/4.</span></div>
    <table class="grid"><thead><tr><th>Element</th><th>Type</th><th>First</th><th>Peak/MAP</th><th>Alert</th></tr></thead><tbody>
    ${rows.length ? rows.map((a) => `<tr data-k="${esc(a.key)}" class="${R.alertSel === a.key ? "sel" : ""}"><td><b>${esc(a.id)}</b></td><td>${a.type === "airport" ? "APT" : a.stratum}</td><td>${binLabel(a.firstAlert)}</td><td class="num">${a.peak}/${a.map}</td><td><span class="chip lv-${a.level}">${a.level === "red" ? "ACTIVE" : "PROPOSED"}</span></td></tr>`).join("")
      : `<tr><td colspan="5" class="muted">No sector or airport is over its MAP in the next 2 hours.</td></tr>`}
    </tbody></table>
    <div class="hint">Red: active (airborne) flights alone exceed the MAP. Yellow: active plus proposed (not yet departed) flights exceed it. Click an element for its timeline and graph.</div>`;
  b.querySelectorAll("tr[data-k]").forEach((tr) => (tr.onclick = () => openAlertGraph(tr.dataset.k)));
}
function openAlertGraph(key) {
  R.alertSel = key;
  openWin("alertGraph");
  if (isOpen("alerts")) renderAlerts();
  drawAlertSectors();
  const a = R.alerts.find((x) => x.key === key);
  if (a && a.type === "sector") {
    const area = R.sectorById.get(key);
    if (area) {
      const [la0, lo0, la1, lo1] = area.bbox;
      const b = L.latLngBounds([la0, lo0], [la1, lo1]);
      if (!map.getBounds().contains(b)) { pushView(); map.fitBounds(b.pad(1.5)); }
    }
  }
}
function renderAlertGraph() {
  const key = R.alertSel;
  const b = body("alertGraph");
  const L0 = key && R.loads.get(key);
  if (!L0) { b.innerHTML = `<div class="muted">Pick an element in the Monitor/Alert list.</div>`; return; }
  const id = key.replace(/^APT:/, "").replace(/\/.*/, "");
  const strat = key.startsWith("APT:") ? "Airport" : `Sector ${key.split("/")[1]}`;
  setTitle("alertGraph", `Alert Graph \u2014 ${id} ${strat}`);
  const map0 = mapFor(key);
  const bins = L0.active.map((a, i) => ({ a, p: L0.proposed[i], lv: CC.alertLevel(a, L0.proposed[i], map0) }));
  const maxY = Math.max(map0 + 2, ...bins.map((x) => x.a + x.p)) + 1;
  const W = 360, H = 170, x0 = 26, y0 = 10, gw = W - x0 - 6, gh = H - y0 - 24;
  const bw = gw / NB;
  const y = (v) => y0 + gh - (v / maxY) * gh;
  const step = maxY > 20 ? 4 : 2;
  let svg = `<svg width="${W}" height="${H}" style="background:#fff;display:block">`;
  svg += `<rect x="${x0}" y="${y0}" width="${gw}" height="${gh}" fill="#1830a0"/>`;
  for (let v = 0; v <= maxY; v += step) svg += `<text x="${x0 - 3}" y="${y(v) + 3}" font-size="9" text-anchor="end">${v}</text>`;
  bins.forEach((bn, i) => {
    const x = x0 + i * bw + 3;
    svg += `<rect x="${x}" y="${y(bn.a)}" width="${bw - 6}" height="${y(0) - y(bn.a)}" fill="#e01010"/>`;
    svg += `<rect x="${x}" y="${y(bn.a + bn.p)}" width="${bw - 6}" height="${y(bn.a) - y(bn.a + bn.p)}" fill="#f0f000"/>`;
    svg += `<text x="${x0 + i * bw + bw / 2}" y="${H - 10}" font-size="9" text-anchor="middle">${binLabel(i)}</text>`;
  });
  svg += `<line x1="${x0}" x2="${x0 + gw}" y1="${y(map0)}" y2="${y(map0)}" stroke="#000" stroke-width="2.5"/>`;
  svg += `<line x1="${x0}" x2="${x0 + gw}" y1="${y(map0)}" y2="${y(map0)}" stroke="#fff" stroke-width="1" stroke-dasharray="3 3"/>`;
  svg += `</svg>`;
  b.innerHTML = `<div class="wmenu"><span>Chart</span></div>
    <div class="row small"><span class="sw" style="background:#e01010"></span>Active <span class="sw" style="background:#f0f000"></span>Proposed <span style="display:inline-block;width:16px;border-top:3px solid #000"></span> MAP</div>
    ${svg}
    <div class="row"><b>Cap:(${map0})</b><div class="tl">${bins.map((bn, i) => `<div class="c lv-${bn.lv}" data-b="${i}" title="${binLabel(i)}: ${bn.a} active, ${bn.p} proposed">${bn.a + bn.p}</div>`).join("")}</div></div>
    <div class="row small"><span>MAP</span><input class="f" id="agMap" value="${map0}" style="width:50px"><button class="btn" id="agSet">Set</button><button class="btn" id="agReset">Default</button></div>
    <div id="agFl" class="small"></div>`;
  $("#agSet", b).onclick = () => { const v = +$("#agMap", b).value; if (v > 0) { S.maps[key] = Math.round(v); save(); computeAlerts(R.lastNow); renderOpenWins(); drawAlertSectors(); } };
  $("#agReset", b).onclick = () => { delete S.maps[key]; save(); computeAlerts(R.lastNow); renderOpenWins(); drawAlertSectors(); };
  b.querySelectorAll(".tl .c").forEach((c) => (c.onclick = () => {
    const i = +c.dataset.b;
    const list = [...L0.flights[i]].map((cs) => R.byCs.get(cs)).filter(Boolean);
    $("#agFl", b).innerHTML = `<b>${binLabel(i)}Z:</b> ${list.map((f) => `<a href="#" data-cs="${esc(f.cs)}" style="color:${f.air ? "#c00" : "#886600"}">${esc(f.cs)}</a>`).join(" ")}`;
    $("#agFl", b).querySelectorAll("a").forEach((a) => (a.onclick = (e) => { e.preventDefault(); selectFlight(a.dataset.cs, true); }));
    R.highlight = new Set(list.map((f) => f.cs));
    drawAircraft();
  }));
}

/* ---------------------------------------------------------------- Flight info */

function renderFinfo() {
  const b = body("finfo");
  const f = R.sel && R.byCs.get(R.sel);
  if (!f) { b.innerHTML = `<div class="muted">Click an aircraft.</div>`; return; }
  const now = Date.now();
  const eta = R.etas.get(f.cs);
  const etd = f.air ? null : CC.departureTime(f, now);
  const edct = edctFor(f.cs);
  const path = R.paths.get(f.cs);
  const ete = eta && (etd || now) ? Math.round((eta - (etd || now)) / 60e3) : null;
  const status = f.air ? "Active" : f.prefile ? "Proposed (prefile)" : "Proposed (on ground)";
  b.innerHTML = `<div style="font:12px/1.45 var(--mono)">
    <div><b>Flight Id: ${esc(f.cs)}</b> &nbsp; ${esc(f.type)}</div>
    <div>Status: ${status}${edct ? " &middot; <b>EDCT</b>" : ""}</div>
    <div>Orig: ${esc(f.dep || "----")} (${esc(artccOf(f.dep) || "---")}) &nbsp; Dest: ${esc(f.arr || "----")} (${esc(artccOf(f.arr) || "---")})</div>
    <div>ETD: ${etd ? zTime(etd) : f.air ? "airborne" : "--"} &nbsp; ETE: ${ete != null ? `${Math.floor(ete / 60)}:${String(ete % 60).padStart(2, "0")}` : "--"} &nbsp; ETA: ${zTime(eta)}</div>
    <div>CTD/EDCT: ${edct ? zTime(edct) : "--"}</div>
    <div>Alt: ${f.air ? String(Math.round(f.alt / 100)).padStart(3, "0") : "---"} &nbsp; Filed: ${String(Math.round(f.fpAlt / 100)).padStart(3, "0")} &nbsp; GS: ${f.gs || "--"} &nbsp; TAS: ${f.tas || "--"}</div>
    <div>Arr fix: ${esc(CC.arrivalFixOf(f.route, f.arr))} &nbsp; Sector: ${esc(R.sectorNow.get(f.cs) || "--")}</div>
    <div class="sunk" style="padding:3px;margin-top:3px;max-height:90px;overflow:auto;white-space:normal">${esc(f.route || "(no route)")}</div>
    <div class="row"><button class="btn" id="fiFsm">FSM ${esc(CC.normApt(f.arr).replace(/^K/, ""))}</button>${f.lat != null ? '<button class="btn" id="fiCtr">Center</button>' : ""}${path ? "" : '<span class="muted small">route not resolved</span>'}</div>
  </div>`;
  $("#fiFsm", b).onclick = () => openFsm(CC.normApt(f.arr));
  if ($("#fiCtr", b)) $("#fiCtr", b).onclick = () => { pushView(); map.setView([f.lat, wrapLon(f.lon)], Math.max(map.getZoom(), 6)); };
}

/* ---------------------------------------------------------------- FSM */

function openFsm(icao) {
  S.fsmApt = CC.normApt(icao || S.fsmApt);
  R.fsmModel = null;
  save();
  openWin("fsm");
}
function fsmArrivals(apt) {
  const now = Date.now();
  const out = [];
  for (const f of R.flights) {
    if (CC.normApt(f.arr) !== apt) continue;
    const eta = R.etas.get(f.cs);
    if (!eta) continue;
    const dep = aptLL(f.dep), arr = aptLL(f.arr);
    out.push({
      cs: f.cs, f, eta, active: f.air, etd: f.air ? null : CC.departureTime(f, now), dep: f.dep,
      key: CC.arrivalFixOf(f.route, f.arr), depCenter: artccOf(f.dep),
      depDistNm: dep && arr ? CC.distNm(dep[0], dep[1], arr[0], arr[1]) : null, edct: edctFor(f.cs),
    });
  }
  return out.sort((a, b) => a.eta - b.eta);
}
function renderFsm() {
  const b = body("fsm");
  const apt = S.fsmApt;
  const now = Date.now();
  const arrs = fsmArrivals(apt);
  const counts = {};
  arrs.forEach((a) => (counts[a.key] = (counts[a.key] || 0) + 1));
  const keys = Object.keys(counts).sort((a, b) => counts[b] - counts[a] || a.localeCompare(b));
  const top = keys.slice(0, FIX_COLORS.length - 1);
  const colorOf = (k) => (top.includes(k) ? FIX_COLORS[top.indexOf(k)] : FIX_COLORS[FIX_COLORS.length - 1]);
  const aar = aarFor(apt);
  const hour0 = Math.floor(now / 3600e3) * 3600e3;
  const model = R.fsmModel && R.fsmModel.apt === apt ? R.fsmModel : null;
  const ctaBy = new Map((model ? model.m.flights : []).map((r) => [r.cs, r]));
  const timeOf = (a) => (ctaBy.get(a.cs)?.cta ?? a.eta);
  const PX = 7;
  // Time line (4 hour columns).
  const cols = [0, 1, 2, 3].map((h) => {
    const t0 = hour0 + h * 3600e3;
    const inCol = arrs.filter((a) => timeOf(a) >= t0 && timeOf(a) < t0 + 3600e3);
    const byMin = {};
    const marks = inCol.map((a) => {
      const m = Math.floor((timeOf(a) - t0) / 60e3);
      const k = (byMin[m] = (byMin[m] || 0) + 1) - 1;
      const r = ctaBy.get(a.cs);
      const cls = r && !r.exempt && r.delayMin > 0 ? "ctl" : a.active ? "" : "prop";
      return `<div class="fsmMark ${cls}${R.fsmSel === a.cs ? " sel" : ""}" data-cs="${esc(a.cs)}" title="${esc(a.cs)} ${esc(a.dep)} ${esc(a.key)} ETA ${zTime(a.eta)}${r && r.delayMin ? ` CTA ${zTime(r.cta)} +${r.delayMin}` : ""}" style="top:${m * PX + 1}px;left:${22 + (k % 6) * 11}px;background:${colorOf(a.key)}"></div>`;
    });
    const ticks = Array.from({ length: 12 }, (_, i) => `<div class="fsmTick" style="top:${i * 5 * PX - 4}px">${String(i * 5).padStart(2, "0")} -</div>`).join("");
    return { head: `${String(new Date(t0).getUTCDate()).padStart(2, "0")}/${CC.fmtZ(t0).slice(0, 4)}`, sub: `${inCol.length}/${aar || "--"}`, html: `<div class="fsmCol" style="height:${60 * PX + 4}px">${ticks}${marks.join("")}</div>` };
  });
  // Demand graph: next 8 hours, hourly, stacked by arrival fix.
  const bins = CC.demandBins(arrs.map((a) => ({ ...a, eta: timeOf(a) })), { start: hour0, binMin: 60, count: 8 });
  const W = 470, H = 200, x0 = 28, y0 = 8, gw = W - x0 - 8, gh = H - y0 - 26;
  const maxY = Math.max(10, aar + 4, ...bins.map((x) => x.total));
  const yy = (v) => y0 + gh - (v / maxY) * gh;
  const bw = gw / bins.length;
  let svg = `<svg width="${W}" height="${H}" style="background:#fff;display:block">`;
  const stepY = maxY > 60 ? 20 : maxY > 30 ? 10 : 5;
  for (let v = 0; v <= maxY; v += stepY) svg += `<line x1="${x0}" x2="${x0 + gw}" y1="${yy(v)}" y2="${yy(v)}" stroke="#ddd"/><text x="${x0 - 3}" y="${yy(v) + 3}" font-size="9" text-anchor="end">${v}</text>`;
  bins.forEach((bn, i) => {
    let acc = 0;
    const x = x0 + i * bw + 4;
    for (const k of keys) {
      const n = bn.byKey[k];
      if (!n) continue;
      svg += `<rect x="${x}" y="${yy(acc + n)}" width="${bw - 8}" height="${yy(acc) - yy(acc + n)}" fill="${colorOf(k)}" stroke="#000" stroke-width=".4"><title>${esc(k)}: ${n}</title></rect>`;
      acc += n;
    }
    svg += `<text x="${x + (bw - 8) / 2}" y="${H - 12}" font-size="9" text-anchor="middle">${CC.fmtZ(bn.t).slice(0, 4)}</text><text x="${x + (bw - 8) / 2}" y="${yy(acc) - 2}" font-size="9" text-anchor="middle">${acc || ""}</text>`;
  });
  const nowX = x0 + ((now - hour0) / 3600e3) * bw;
  svg += `<line x1="${nowX}" x2="${nowX}" y1="${y0}" y2="${y0 + gh}" stroke="#e07000" stroke-width="2"/>`;
  if (aar) svg += `<line x1="${x0}" x2="${x0 + gw}" y1="${yy(aar)}" y2="${yy(aar)}" stroke="#000" stroke-width="2"/><text x="${x0 + gw - 2}" y="${yy(aar) - 3}" font-size="9" text-anchor="end">AAR ${aar}</text>`;
  svg += `</svg>`;
  const sel = R.fsmSel && arrs.find((a) => a.cs === R.fsmSel);
  const selR = sel && ctaBy.get(sel.cs);
  const info = sel
    ? `Flight Id: <b>${esc(sel.cs)}</b> &nbsp; ${esc(sel.f.type)}<br>Status: ${sel.active ? "Active" : "Proposed"}${sel.edct ? " (EDCT)" : ""}<br>Orig: ${esc(sel.dep)} (${esc(sel.depCenter || "---")}) &nbsp; Dest: ${esc(apt)}<br>ETD: ${zTime(sel.etd)} &nbsp; ETA: ${zTime(sel.eta)} &nbsp; Fix: ${esc(sel.key)}<br>CTD: ${zTime(selR?.edct || sel.edct)} &nbsp; CTA: ${zTime(selR && !selR.exempt ? selR.cta : null)}<br>Delay: ${selR ? selR.delayMin + " min" + (selR.exempt ? " (exempt)" : "") : "--"}`
    : `Flight Id: NONE<br>Status: --<br>Orig: ---- &nbsp; Dest: ${esc(apt)}<br>ETD: -- &nbsp; ETA: --<br>CTD: -- &nbsp; CTA: --<br>Delay: --`;
  const defStart = model ? model.o.start : hour0 + 3600e3;
  const defEnd = model ? model.o.end : hour0 + 4 * 3600e3;
  b.innerHTML = `<div class="wmenu"><span id="fsmGo">Airport</span><span id="fsmRefresh">Refresh</span><span id="fsmVs">VATSMART \u2197</span></div>
    <div class="row" style="justify-content:space-between;font:bold 14px var(--mono);padding:2px 4px">
      <span><input class="f y" id="fsmApt" value="${esc(apt.replace(/^K/, ""))}" style="width:60px;font-weight:bold"> ${CC.mmddyyyy(now)}</span>
      <span>${arrs.length} arrivals &middot; AAR <input class="f" id="fsmAar" value="${aar || ""}" style="width:42px" title="Arrival rate used by FSM, Monitor/Alert and Airport Status (blank: program or default)"></span>
      <span>${CC.fmtZ(now)}</span></div>
    <div class="legend" style="padding:2px 4px">Color by Arrival Fix: ${top.map((k) => `<label><span class="sw" style="background:${colorOf(k)}"></span>${esc(k)} (${counts[k]})</label>`).join("")}${keys.length > top.length ? `<label><span class="sw" style="background:${FIX_COLORS[FIX_COLORS.length - 1]}"></span>Other</label>` : ""}
      <span class="muted" style="font-weight:normal">&#9670; active &#9632; proposed &#9679; controlled (model)</span></div>
    <div class="fsm">
      <div class="fsmTL"><div class="fsmHead" style="grid-template-columns:repeat(4,1fr)">${cols.map((c) => `<div>${c.head}<br><span style="font-weight:normal">${c.sub}</span></div>`).join("")}</div>
        <div class="fsmCols" style="grid-template-columns:repeat(4,1fr)">${cols.map((c) => c.html).join("")}</div></div>
      <div>
        <div class="sunk" style="padding:2px"><div class="small" style="padding:2px"><b>${esc(apt.replace(/^K/, ""))} ${CC.fmtZ(now)}</b> &middot; Current demand (stacked by arrival fix), 60-minute increments${model ? " &middot; <b>with modelled GDP</b>" : ""}</div>${svg}</div>
        <div class="sunk" style="padding:4px;margin-top:4px;font:11px/1.4 var(--mono)">${info}</div>
        <div style="margin-top:4px;border:1px solid #888;padding:4px">
          <b>GDP modelling (ration by schedule)</b>
          <div class="row small">Rate <input class="f" id="gRate" value="${model ? model.o.aar : Math.max(1, Math.round((aar || 30) * 0.75))}" style="width:40px">
            Start <input class="f" id="gStart" value="${hhmmInput(defStart)}" style="width:46px" title="HHMM UTC">
            End <input class="f" id="gEnd" value="${hhmmInput(defEnd)}" style="width:46px" title="HHMM UTC">
            Scope <select class="f" id="gScope">${[["all", "All"], ["tier1", "Tier 1"], ["dist", "Distance"]].map(([v, l]) => `<option value="${v}"${model?.o.scopeMode === v ? " selected" : ""}>${l}</option>`).join("")}</select>
            <input class="f" id="gDist" value="${model?.o.dist || 1000}" style="width:46px" title="Distance (nm) for a distance scope">nm</div>
          <div class="row small">Reason <select class="f" id="gReason">${REASONS.map((r) => `<option${model?.o.reason === r ? " selected" : ""}>${r}</option>`).join("")}</select>
            <button class="btn" id="gRun">Model</button>${model ? '<button class="btn" id="gClear">Clear</button>' : ""}</div>
          ${model ? `<div class="small" style="margin:3px 0"><b>Controlled ${model.m.controlled}</b> &middot; Exempt ${model.m.exempt} &middot; <b>Max ${model.m.maxDelayMin}</b> &middot; Avg ${model.m.avgDelayMin} &middot; Total ${model.m.totalDelayMin} min &middot; Scope: ${esc(model.o.scopeText)}</div>
            <div style="max-height:150px;overflow:auto"><table class="grid"><thead><tr><th>ACID</th><th>ORIG</th><th>ETD</th><th>EDCT</th><th>ETA</th><th>CTA</th><th>DLA</th></tr></thead><tbody>
            ${model.m.flights.map((r) => `<tr data-cs="${esc(r.cs)}"><td>${esc(r.cs)}</td><td>${esc(r.dep)}</td><td>${zTime(r.etd)}</td><td>${r.exempt ? (r.active ? "AIR" : "EXEMPT") : zTime(r.edct)}</td><td>${zTime(r.eta)}</td><td>${zTime(r.cta)}</td><td class="num">${r.delayMin}</td></tr>`).join("")}</tbody></table></div>
            <div class="row"><button class="btn" id="gProp">Proposed GDP advisory</button><button class="btn" id="gAct">Actual GDP advisory</button><a href="FCA-builderv02.html" target="_blank" class="small">Issue EDCTs from an FCA \u2197</a></div>` : `<div class="hint">Model a program rate over a window: proposed flights get the first free arrival slot at or after their ETA, and their departure moves by the same delay. Airborne flights and flights outside the scope are exempt. Nothing is sent: EDCTs are issued from an FCA.</div>`}
        </div>
      </div>
    </div>`;
  setTitle("fsm", `Flight Schedule Monitor \u2014 ${apt}`);
  const go = () => openFsm($("#fsmApt", b).value);
  $("#fsmApt", b).onkeydown = (e) => { if (e.key === "Enter") go(); };
  $("#fsmGo", b).onclick = go;
  $("#fsmRefresh", b).onclick = () => recompute();
  $("#fsmVs", b).onclick = () => window.open(`vatsmart.html?apt=${apt}`, "_blank");
  $("#fsmAar", b).onchange = (e) => {
    const v = +e.target.value;
    if (v > 0) S.aars[apt] = Math.round(v); else delete S.aars[apt];
    save();
    computeAlerts(R.lastNow);
    renderOpenWins();
    drawStatusDots();
  };
  b.querySelectorAll(".fsmMark, tr[data-cs]").forEach((m) => (m.onclick = () => { R.fsmSel = m.dataset.cs; renderFsm(); const f = R.byCs.get(m.dataset.cs); if (f && f.lat != null) selectFlight(f.cs); }));
  $("#gRun", b).onclick = () => runGdpModel(apt, arrs);
  if ($("#gClear", b)) $("#gClear", b).onclick = () => { R.fsmModel = null; renderFsm(); };
  if ($("#gProp", b)) $("#gProp", b).onclick = () => issueGdpAdvisory(true);
  if ($("#gAct", b)) $("#gAct", b).onclick = () => issueGdpAdvisory(false);
}
function parseHhmmField(v, now, after) {
  let t = CC.hhmmToMs(v, now);
  if (t == null) return null;
  if (after != null) while (t <= after) t += 86400e3;
  return t;
}
function runGdpModel(apt, arrs) {
  const b = body("fsm");
  const now = Date.now();
  const aar = Math.round(+$("#gRate", b).value);
  const start = parseHhmmField($("#gStart", b).value, now);
  const end = parseHhmmField($("#gEnd", b).value, now, start);
  if (!(aar > 0) || start == null || end == null) { toast("Enter a rate, a start and an end (HHMM)"); return; }
  const scopeMode = $("#gScope", b).value;
  const dist = +$("#gDist", b).value || 1000;
  const center = artccOf(apt);
  let scope = { mode: "all" }, scopeText = "ALL CONTIGUOUS US DEPARTURES";
  if (scopeMode === "tier1") {
    const centers = [center, ...(R.neighbors[center] || [])].filter(Boolean);
    scope = { mode: "centers", centers };
    scopeText = `(1STTIER) ${centers.join(" ")}`;
  } else if (scopeMode === "dist") {
    scope = { mode: "distance", distanceNm: dist };
    scopeText = `(${dist}NM) DEPARTURES WITHIN ${dist} NM`;
  }
  const m = CC.modelGdp(arrs, { aar, start, end, now, scope });
  R.fsmModel = { apt, m, o: { aar, start, end, scopeMode, dist, scopeText, reason: $("#gReason", b).value, artcc: center } };
  renderFsm();
}
function issueGdpAdvisory(proposed) {
  const md = R.fsmModel;
  if (!md) return;
  const now = Date.now();
  const num = CC.nextAdvisoryNumber(S.advisories, now);
  const text = CC.gdpAdvisory(md.m, { num, airport: md.apt, artcc: md.o.artcc, now, aar: md.o.aar, start: md.o.start, end: md.o.end, scopeText: md.o.scopeText, reason: md.o.reason, proposed, remarks: proposed ? "MODELLED IN VATFLOW COMMAND CENTER" : "" });
  addAdvisory({ num, kind: "gdp", proposed, apt: md.apt, until: md.o.end, title: `${md.apt.replace(/^K/, "")} ${proposed ? "PROPOSED " : ""}GDP`, text,
    gdp: { aar: md.o.aar, start: md.o.start, end: md.o.end, max: md.m.maxDelayMin, avg: md.m.avgDelayMin, scope: md.o.scopeText, reason: md.o.reason } });
}

/* ---------------------------------------------------------------- OIS */

function renderOis() {
  const b = body("ois");
  const now = Date.now();
  const ed = edctsByAirport();
  const gdpRows = Object.entries(ed).map(([apt, list]) => {
    const t = list.map((x) => x.edct).sort((a, c) => a - c);
    const d = list.map((x) => x.delayMin).filter((x) => x != null);
    return { apt, start: zTime(t[0]), end: zTime(t[t.length - 1]), fac: "VATFLOW", reason: "EDCTS ISSUED", max: d.length ? Math.max(...d) : "--", avg: d.length ? Math.round(d.reduce((s, x) => s + x, 0) / d.length) : "--", aar: aarFor(apt) || "--" };
  });
  for (const a of localActive("gdp")) {
    gdpRows.push({ apt: a.apt, start: zTime(a.gdp.start), end: zTime(a.gdp.end), fac: a.gdp.scope, reason: a.gdp.reason + (a.proposed ? " (PROPOSED)" : ""), max: a.gdp.max, avg: a.gdp.avg, aar: a.gdp.aar });
  }
  const gsRows = groundStops().map((g) => ({ apt: g.airport, time: g.until ? zTime(+g.until || Date.parse(g.until)) : "--", fac: g.scope || "ALL", reason: "VATFLOW" }));
  for (const a of localActive("gs")) gsRows.push({ apt: a.apt, time: zTime(a.until), fac: (a.facilities || []).join("/"), reason: a.reason || "" });
  const delays = airportStatuses().filter((s) => s.delay.maxMin > 15 || s.color === "orange");
  const restr = Object.values(R.hub.restrictions || {}).filter(Boolean);
  const table = (title, head, rows) => `<div style="margin-bottom:6px"><div class="oishd">${title}</div><table class="grid ois"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.join("") : `<tr><td colspan="${head.length}" class="muted">NONE</td></tr>`}</tbody></table></div>`;
  b.innerHTML = `<div style="display:grid;grid-template-columns:120px 1fr;gap:6px">
    <div style="text-align:center;font:bold 11px var(--ui)">VATFLOW<br>OIS<br>SYSTEM<div style="font:bold 13px var(--mono);margin-top:10px">${CC.mmddyyyy(now)}</div><div style="font:bold 22px var(--mono);margin-top:6px">${new Date(now).toISOString().slice(11, 19)}</div><div class="small muted" style="margin-top:8px">Hub ${R.hubState === "ok" ? "connected" : "offline"}<br>Refreshes with the feed</div></div>
    <div>
    ${table("GROUND DELAY PROGRAMS", ["ARPT", "START", "END", "FACILITIES", "REASON", "MAX", "AVG", "AAR"], gdpRows.map((r) => `<tr><td><b>${esc(r.apt.replace(/^K/, ""))}</b></td><td>${r.start}</td><td>${r.end}</td><td>${esc(r.fac)}</td><td>${esc(r.reason)}</td><td class="num">${r.max}</td><td class="num">${r.avg}</td><td class="num">${r.aar}</td></tr>`))}
    ${table("GROUND STOPS", ["ARPT", "TIME", "FACILITIES", "REASON"], gsRows.map((r) => `<tr><td><b>${esc(r.apt.replace(/^K/, ""))}</b></td><td>${r.time}</td><td>${esc(r.fac)}</td><td>${esc(r.reason)}</td></tr>`))}
    ${table("DELAY INFO", ["ARPT", "A/D", "DD", "TIME", "REASON"], delays.map((s) => `<tr><td><b>${esc(s.icao.replace(/^K/, ""))}</b></td><td>A</td><td class="num">+${s.delay.maxMin}</td><td>${CC.fmtZ(now)}</td><td>${esc(s.reason)}</td></tr>`))}
    ${table("RESTRICTIONS (NTML)", ["REQ", "PROV", "RESTRICTION", "START", "STOP"], restr.map((r) => `<tr><td>${esc(r.requesting)}</td><td>${esc(r.providing)}</td><td>${esc(r.restriction)}</td><td>${esc(r.start || "")}</td><td>${esc(r.stop || "")}</td></tr>`))}
    ${table("FLOW CONSTRAINED AREAS", ["FCA", "STATUS", "RELEASES"], R.fcas.map((f) => `<tr><td>${esc(f.name || f.id)}</td><td>${f.enabled ? "ACTIVE" : "OFF"}</td><td class="num">${Object.keys(f.releases || {}).length || 0}</td></tr>`))}
    </div></div>`;
}

/* ---------------------------------------------------------------- Airport status */

function renderStatus() {
  const b = body("status");
  const list = airportStatuses().sort((a, c) => ["red", "orange", "yellow", "blue", "green"].indexOf(a.color) - ["red", "orange", "yellow", "blue", "green"].indexOf(c.color) || a.icao.localeCompare(c.icao));
  b.innerHTML = `<div class="row"><label><input type="checkbox" id="stMap"${S.layers.status ? " checked" : ""}> Show on map</label></div>
    <table class="grid"><thead><tr><th></th><th>ARPT</th><th>STATUS</th><th>ARR 1HR</th><th>AAR</th><th>DLA</th></tr></thead><tbody>
    ${list.map((s) => `<tr data-a="${esc(s.icao)}"><td><span class="dot st-${s.color}"></span></td><td><b>${esc(s.icao.replace(/^K/, ""))}</b></td><td>${esc(s.reason)}</td><td class="num">${s.nextHr}</td><td class="num">${s.aar || "--"}</td><td class="num">${s.delay.maxMin}</td></tr>`).join("")}</tbody></table>
    <div style="margin-top:6px;font-size:11px"><b>Legend</b>${CC.STATUS_LEGEND.map((l) => `<div class="row" style="flex-wrap:nowrap;align-items:flex-start"><span class="dot st-${l.color}" style="flex:0 0 auto;margin-top:2px"></span><span>${esc(l.text)}</span></div>`).join("")}
    <div class="muted">Delays are estimated from arrival demand against the rate (program, FSM or default AAR). Ground stops and EDCTs come from VATFLOW.</div></div>`;
  $("#stMap", b).onchange = (e) => { S.layers.status = e.target.checked; save(); drawStatusDots(); };
  b.querySelectorAll("tr[data-a]").forEach((tr) => (tr.onclick = () => openFsm(tr.dataset.a)));
}

/* ---------------------------------------------------------------- Advisories */

function addAdvisory(a) {
  const adv = { id: "adv_" + Date.now(), at: Date.now(), ...a };
  S.advisories.unshift(adv);
  S.advisories = S.advisories.slice(0, 200);
  save();
  R.advSel = adv.id;
  R.advMode = null;
  openWin("adv");
  renderAdv();
  renderOpenWins();
  drawStatusDots();
}
function composeAdv(kind) {
  R.advMode = kind;
  openWin("adv");
  renderAdv();
}
function renderAdv() {
  const b = body("adv");
  const sel = S.advisories.find((a) => a.id === R.advSel) || S.advisories[0];
  let right;
  if (R.advMode === "gs") right = gsForm();
  else if (R.advMode === "ops") right = `<div class="advsub">NEW OPERATIONS PLAN (edit before issuing)</div><textarea class="f" id="advText" style="width:100%;height:360px">${esc(buildOpsPlan())}</textarea><div class="row"><button class="btn" id="advIssue">Issue</button><button class="btn" id="advCancel">Cancel</button></div>`;
  else if (R.advMode === "free") right = `<div class="advsub">NEW ADVISORY</div><div class="row">Title <input class="f" id="advTitle" value="INFORMATIONAL" style="flex:1"></div><textarea class="f" id="advText" style="width:100%;height:280px" placeholder="Advisory text"></textarea><div class="row"><button class="btn" id="advIssue">Issue</button><button class="btn" id="advCancel">Cancel</button></div>`;
  else if (sel) right = `<div class="advhd">ATCSCC Advisory</div><div class="advsub">${esc(sel.text.split("\n")[0])}</div><div class="advtxt sunk">${esc(sel.text.split("\n").slice(1).join("\n"))}</div>
      <div class="row"><button class="btn" id="advCopy">Copy</button><button class="btn" id="advDel">Delete</button>${sel.until ? `<span class="small">${sel.until > Date.now() ? "Active until" : "Ended"} ${zTime(sel.until)}</span>` : ""}${sel.until && sel.until > Date.now() ? '<button class="btn" id="advEnd">Cancel program</button>' : ""}</div>`;
  else right = `<div class="hint">No advisories yet. Issue one from Tools (operations plan, ground stop, free text), from the FSM (GDP) or from the Playbook and CDR tool (reroutes). Advisories are kept in this browser; copy one to post it on Discord or in the event channel.</div>`;
  b.innerHTML = `<div class="wmenu"><span data-n="ops">New Ops Plan</span><span data-n="gs">New Ground Stop</span><span data-n="free">New Free Text</span></div>
    <div style="display:grid;grid-template-columns:250px 1fr;gap:6px;margin-top:4px">
      <div style="max-height:440px;overflow:auto"><table class="grid"><thead><tr><th>No.</th><th>Time</th><th>Advisory</th></tr></thead><tbody>
      ${S.advisories.map((a) => `<tr data-id="${a.id}" class="${sel && a.id === sel.id && !R.advMode ? "sel" : ""}"><td>${String(a.num).padStart(3, "0")}</td><td>${zTime(a.at)}</td><td>${esc(a.title)}</td></tr>`).join("") || '<tr><td colspan="3" class="muted">NONE</td></tr>'}
      </tbody></table></div>
      <div>${right}</div>
    </div>`;
  b.querySelectorAll("[data-n]").forEach((s) => (s.onclick = () => composeAdv(s.dataset.n)));
  b.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => { R.advSel = tr.dataset.id; R.advMode = null; renderAdv(); }));
  const on = (id, fn) => { const el = $("#" + id, b); if (el) el.onclick = fn; };
  on("advCancel", () => { R.advMode = null; renderAdv(); });
  on("advCopy", () => { navigator.clipboard?.writeText(sel.text); toast("Advisory copied"); });
  on("advDel", () => { S.advisories = S.advisories.filter((a) => a.id !== sel.id); save(); R.advSel = null; renderAdv(); renderOpenWins(); drawStatusDots(); });
  on("advEnd", () => { sel.until = Date.now(); save(); renderAdv(); renderOpenWins(); drawStatusDots(); });
  on("advIssue", () => {
    const now = Date.now();
    const num = CC.nextAdvisoryNumber(S.advisories, now);
    if (R.advMode === "ops") {
      const text = $("#advText", b).value.replace(/ADVZY \d{3}/, `ADVZY ${String(num).padStart(3, "0")}`);
      addAdvisory({ num, kind: "ops", title: "OPERATIONS PLAN", text });
    } else if (R.advMode === "free") {
      const title = $("#advTitle", b).value || "INFORMATIONAL";
      addAdvisory({ num, kind: "free", title: title.toUpperCase(), text: CC.freeAdvisory({ num, now, title, text: $("#advText", b).value }) });
    } else if (R.advMode === "gs") {
      const apt = CC.normApt($("#gsApt", b).value);
      const until = parseHhmmField($("#gsUntil", b).value, now, now);
      if (!apt || !until) { toast("Enter an airport and an end time"); return; }
      const facilities = $("#gsFac", b).value.toUpperCase().split(/[\s,/]+/).filter(Boolean);
      const reason = $("#gsReason", b).value;
      const flights = R.flights.filter((f) => CC.normApt(f.arr) === apt && !f.air && (!facilities.length || facilities.includes("ALL") || facilities.includes(artccOf(f.dep)))).length;
      const text = CC.groundStopAdvisory({ num, airport: apt, artcc: artccOf(apt), now, until, facilities, reason, probability: $("#gsProb", b).value, flights, remarks: $("#gsCmt", b).value });
      addAdvisory({ num, kind: "gs", apt, until, facilities, reason, title: `${apt.replace(/^K/, "")} GROUND STOP`, text });
    }
  });
  if (R.advMode === "gs") {
    const upd = () => {
      const apt = CC.normApt($("#gsApt", b).value);
      const c = artccOf(apt);
      const tier = $("#gsTier", b).value;
      const fac = tier === "all" ? ["ALL"] : tier === "own" ? [c] : [c, ...(R.neighbors[c] || [])];
      $("#gsFac", b).value = fac.filter(Boolean).join(" ");
    };
    $("#gsApt", b).onchange = upd;
    $("#gsTier", b).onchange = upd;
    upd();
  }
}
function gsForm() {
  const now = Date.now();
  return `<div class="advsub">NEW CDM GROUND STOP</div>
    <div class="row">Airport <input class="f y" id="gsApt" value="${esc(S.fsmApt.replace(/^K/, ""))}" style="width:60px"> Until <input class="f" id="gsUntil" value="${hhmmInput(Math.ceil((now + 3600e3) / 900e3) * 900e3)}" style="width:50px">Z
      Probability of extension <select class="f" id="gsProb"><option>LOW</option><option selected>MEDIUM</option><option>HIGH</option></select></div>
    <div class="row">Departure facilities <select class="f" id="gsTier"><option value="tier1">1st tier</option><option value="own">Own center</option><option value="all">All</option></select> <input class="f" id="gsFac" style="flex:1"></div>
    <div class="row">Reason <select class="f" id="gsReason">${REASONS.map((r) => `<option>${r}</option>`).join("")}</select></div>
    <div class="row">Comments <input class="f" id="gsCmt" style="flex:1"></div>
    <div class="row"><button class="btn" id="advIssue">Issue</button><button class="btn" id="advCancel">Cancel</button></div>
    <div class="hint">This writes the advisory and marks the airport stopped in this Command Center (OIS, Airport Status). It does not stop departures in VATFLOW: a ground stop that holds aircraft is set in Airport TMU.</div>`;
}
function buildOpsPlan() {
  const now = Date.now();
  const validFrom = Math.floor(now / 3600e3) * 3600e3;
  const validTo = validFrom + 6 * 3600e3;
  const terminal = [], enroute = [];
  const until = (t) => (t ? `UNTIL ${CC.fmtZ(t).slice(0, 4)}` : "");
  const gs = [...groundStops().map((g) => ({ apt: g.airport, until: +g.until || null })), ...localActive("gs").map((a) => ({ apt: a.apt, until: a.until }))];
  const gdps = [...Object.keys(edctsByAirport()).map((apt) => ({ apt })), ...localActive("gdp").map((a) => ({ apt: a.apt, until: a.until, proposed: a.proposed }))];
  const statuses = airportStatuses();
  for (const s of statuses) if (s.color === "yellow" || s.color === "red") terminal.push(`${s.icao.replace(/^K/, "")}-VOLUME/ARRIVAL DELAYS ${s.delay.maxMin} MIN`);
  for (const g of gs) terminal.push(`${g.apt.replace(/^K/, "")}-GROUND STOP ${until(g.until)}`.trim());
  for (const g of gdps) terminal.push(`${g.apt.replace(/^K/, "")}-${g.proposed ? "PROPOSED " : ""}GROUND DELAY PROGRAM ${until(g.until)}`.trim());
  const byCenter = {};
  for (const a of R.alerts) if (a.type === "sector" && a.level === "red") (byCenter[a.id.slice(0, 3)] ||= []).push(a.id);
  for (const [c, list] of Object.entries(byCenter)) enroute.push(`${c}-VOLUME ${list.join(" ")}`);
  if (R.sigmets.length) {
    const centers = new Set();
    for (const sg of R.sigmets) {
      const pts = sg.coords || [];
      if (!pts.length) continue;
      const lat = pts.reduce((s, p) => s + p.lat, 0) / pts.length, lon = pts.reduce((s, p) => s + p.lon, 0) / pts.length;
      const s = sectorAt(R.sectors, lat, lon, 30000);
      if (s) centers.add(s.id.slice(0, 3));
    }
    if (centers.size) enroute.push(`${[...centers].sort().join("/")}-TSTMS`);
  }
  for (const f of R.fcas.filter((x) => x.enabled)) enroute.push(`FCA ${String(f.name || f.id).toUpperCase()}-ACTIVE`);
  const sections = [];
  const rr = S.advisories.filter((a) => a.kind === "reroute" && a.until > now);
  sections.push({ title: "ROUTES", items: rr.length ? rr.map((a) => ({ when: until(a.until), text: `${a.name} ${a.action || "RQD"}` })) : [{ when: "", text: "NONE" }] });
  const restr = Object.values(R.hub.restrictions || {}).filter(Boolean);
  const byProv = {};
  for (const r of restr) (byProv[String(r.providing || "OTHER").toUpperCase()] ||= []).push({ when: r.stop ? `UNTIL ${String(r.stop).replace(/\D/g, "").slice(-4)}` : "", text: String(r.restriction || "").toUpperCase() });
  for (const g of gs) { const c = artccOf(g.apt) || "OTHER"; (byProv[c] ||= []).push({ when: until(g.until), text: `${g.apt.replace(/^K/, "")} GROUND STOP` }); }
  for (const g of gdps) { const c = artccOf(g.apt) || "OTHER"; (byProv[c] ||= []).push({ when: until(g.until), text: `${g.apt.replace(/^K/, "")} ${g.proposed ? "GROUND DELAY PROGRAM PSBL" : "GROUND DELAY PROGRAM"}` }); }
  for (const [c, items] of Object.entries(byProv).sort()) sections.push({ title: c, items });
  const parts = new Set(Object.keys(byProv).filter((c) => /^Z/.test(c)));
  return CC.opsPlanAdvisory({ num: CC.nextAdvisoryNumber(S.advisories, now), now, validFrom, validTo, terminal, enroute, sections, telcon: CC.nextTelcon(now), participation: parts.size ? [...parts].sort().join("/") : "ALL CENTERS" });
}

/* ---------------------------------------------------------------- route drawing */

const ROUTE_COLORS = ["#0018e0", "#008a00", "#d000d0", "#e07000", "#008b8b", "#8b4513"];
function drawRouteStrings(rows, label) {
  if (!R.navReady) { toast("Navigation data is still loading"); return; }
  L_.routes.clearLayers();
  const all = [];
  rows.forEach((r, i) => {
    const dep = /^[A-Z]{4}$/.test(r.dep || "") ? r.dep : /^[A-Z]{3}$/.test(r.dep || "") && !/^Z/.test(r.dep) ? CC.normApt(r.dep) : "";
    const arr = (String(r.arr || "").split(/\s+/).find((x) => /^[A-Z]{3,4}$/.test(x)) || "");
    let path = [];
    try { path = buildRoutePathLLs({ dep, arr: arr ? CC.normApt(arr) : "", route: r.route, phase: "gnd" }, {}); } catch (_) {}
    if (path.length < 2) return;
    all.push(...path);
    L.polyline(path, { color: ROUTE_COLORS[i % ROUTE_COLORS.length], weight: 2.2, pane: "rte", renderer: renderers.rte })
      .bindTooltip(`${esc(label)}: ${esc(r.origin || r.dep || "")} ${esc(r.route)}`, { sticky: true })
      .addTo(L_.routes);
  });
  if (all.length) { pushView(); map.fitBounds(L.latLngBounds(all).pad(0.15)); toast(`${label}: drew ${L_.routes.getLayers().length} route(s)`); }
  else toast("Those routes could not be resolved");
}

/* ---------------------------------------------------------------- Playbook */

async function loadPlays() {
  if (R.plays) return R.plays;
  try { R.plays = await fetch("data/playbook/plays.json").then((r) => r.json()); } catch (_) { R.plays = { plays: [] }; }
  return R.plays;
}
let pbQuery = "";
async function renderPlaybook() {
  const b = body("playbook");
  if (!R.plays) { b.innerHTML = '<div class="muted">Loading the playbook\u2026</div>'; await loadPlays(); }
  const all = R.plays.plays || [];
  const list = CC.searchPlays(all, pbQuery);
  const play = all.find((p) => p.name === R.playSel) || null;
  b.style.height = "100%";
  b.innerHTML = `<div class="pb" style="height:100%">
    <div style="display:flex;flex-direction:column;min-height:0">
      <div style="font:bold 16px var(--ui);color:#0a246a;padding:2px">Playbook <span style="font-size:11px">Table Of Contents</span></div>
      <input class="f" id="pbQ" placeholder="Search: BOS, ZTL, SWAP\u2026" value="${esc(pbQuery)}">
      <div class="small muted">${list.length} of ${all.length} plays &middot; change for ${esc(R.plays.cycle || "?")}</div>
      <div class="pbtoc sunk" style="flex:1">${list.map((p) => `<div data-p="${esc(p.name)}" class="${p.name === R.playSel ? "sel" : ""}">${esc(p.name)}</div>`).join("")}</div>
    </div>
    <div class="pbmain sunk">${play ? `<div class="pbtitle">${esc(play.name)}</div>
      <div><b>Impacted Area or Flow:</b> ${esc(play.area || "")}</div>
      <div><b>Facilities Included:</b> ${esc(play.facilities.join("/"))}</div>
      ${play.instructions ? `<div><b>Instructions:</b> ${esc(play.instructions)}</div>` : ""}
      <div class="row" style="margin:6px 0"><button class="btn" id="pbDraw">Draw on TSD</button><button class="btn" id="pbFlt">Filter affected flights</button>
        <select class="f" id="pbAct"><option>RQD</option><option>RMD</option><option>FYI</option></select> for <input class="f" id="pbHrs" value="4" style="width:30px"> hr <button class="btn" id="pbAdv">Issue reroute advisory</button></div>
      <table class="grid"><thead><tr><th>ORIGIN</th><th>FILTERS</th><th>ROUTE</th><th>DEST</th><th>REMARKS</th></tr></thead><tbody>
      ${play.routes.map((r, i) => `<tr><td style="color:${ROUTE_COLORS[i % ROUTE_COLORS.length]}"><b>${esc(r.origin)}</b></td><td>${esc(r.filters)}</td><td style="white-space:normal">${esc(r.route)}</td><td>${esc(r.dest)}</td><td style="white-space:normal">${esc(r.remarks)}</td></tr>`).join("")}
      </tbody></table>
      <div class="small muted" style="margin-top:6px">Source: FAA ATCSCC National Severe Weather Playbook (fly.faa.gov), built ${esc(R.plays.builtAt || "")}.</div>`
      : `<div class="pbtitle">National Severe Weather Playbook</div><div class="hint">Pick a play from the table of contents. Draw its routes on the TSD, see which flights it would move, or issue a reroute advisory.</div>`}</div>
  </div>`;
  const q = $("#pbQ", b);
  q.oninput = () => { pbQuery = q.value; const pos = q.selectionStart; renderPlaybook().then(() => { const n = $("#pbQ", body("playbook")); n.focus(); n.setSelectionRange(pos, pos); }); };
  b.querySelectorAll("[data-p]").forEach((d) => (d.onclick = () => { R.playSel = d.dataset.p; renderPlaybook(); }));
  if (!play) return;
  $("#pbDraw", b).onclick = () => drawRouteStrings(play.routes.map((r) => ({ dep: r.origin.split(/\s+/)[0], arr: r.dest, route: r.route, origin: r.origin })), play.name);
  $("#pbFlt", b).onclick = () => {
    const dests = [...new Set(play.routes.flatMap((r) => r.dest.split(/\s+/)).filter((x) => /^[A-Z]{3,4}$/.test(x)))];
    if (!dests.length) { toast("This play has no destination airports to filter on"); return; }
    setFilters(dests.slice(0, 8).map((d) => ({ arr: d, dep: "ALL" })));
  };
  $("#pbAdv", b).onclick = () => {
    const now = Date.now();
    const num = CC.nextAdvisoryNumber(S.advisories, now);
    const end = now + (+$("#pbHrs", b).value || 4) * 3600e3;
    const action = $("#pbAct", b).value;
    const text = CC.rerouteAdvisory({ num, now, start: now, end, name: play.name, area: play.area, action, facilities: play.facilities, routes: play.routes });
    addAdvisory({ num, kind: "reroute", name: play.name, action, until: end, title: `${play.name} ${action}`, text });
  };
}

/* ---------------------------------------------------------------- CDR tool */

async function cdrIndex() {
  if (!R.cdrIndex) R.cdrIndex = await fetch("data/cdr/index.json").then((r) => r.json()).catch(() => ({ prefix: {} }));
  return R.cdrIndex;
}
async function cdrFile(orig) {
  if (R.cdr[orig] !== undefined) return R.cdr[orig];
  R.cdr[orig] = await fetch(`data/cdr/${orig}.json`).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  return R.cdr[orig];
}
const cdrQ = { code: "", orig: "", dest: "", fix: "", route: "", play: "" };
async function runCdrQuery() {
  const idx = await cdrIndex();
  const origins = new Set(Object.values(idx.prefix || {}));
  let want = [];
  if (cdrQ.orig) want = [CC.normApt(cdrQ.orig)].filter((o) => origins.has(o));
  else if (cdrQ.code.length >= 3) { const o = idx.prefix[cdrQ.code.slice(0, 3).toUpperCase()]; if (o) want = [o]; }
  else if (cdrQ.dest || cdrQ.fix || cdrQ.route || cdrQ.play) want = [...origins];
  else { toast("Enter an origin, a route code, or something to search for"); return; }
  if (want.length > 10) toast(`Searching ${want.length} airports\u2026`);
  const byOrig = {};
  await Promise.all(want.map(async (o) => { const d = await cdrFile(o); if (d) byOrig[o] = d; }));
  R.cdrRows = CC.searchCdrs(byOrig, cdrQ).slice(0, 2000);
  R.cdrSel = new Set();
  renderCdr();
}
function renderCdr() {
  const b = body("cdr");
  const sel = R.cdrSel instanceof Set ? R.cdrSel : (R.cdrSel = new Set());
  const fld = (k, l, w) => `<div><div class="small"><b>${l}</b></div><input class="f y" data-q="${k}" value="${esc(cdrQ[k])}" style="width:${w}px"></div>`;
  b.innerHTML = `<div class="wmenu"><span>Program</span><span>Settings</span><span>Reports</span><span>Window</span><span>Help</span></div>
    <div style="background:#000;color:#fff;font:12px var(--mono);text-align:center;padding:3px">CDR TOOL &middot; FAA CODED DEPARTURE ROUTES &middot; ${(R.cdrIndex && R.cdrIndex.generated) ? esc(String(R.cdrIndex.generated).slice(0, 10)) : ""}</div>
    <div style="border:1px solid #888;padding:3px;margin:3px 0"><b class="small">Query Fields: Operational</b>
      <div class="row">${fld("code", "Route Code", 90)}${fld("orig", "Origin", 60)}${fld("dest", "Destination", 60)}${fld("fix", "Departure Fix", 70)}${fld("route", "Route String", 220)}${fld("play", "Remarks / Play", 120)}</div>
      <div class="row"><button class="btn" id="cdrGo">Query</button><button class="btn" id="cdrClr">Clear</button><button class="btn" id="cdrMap">Send to Map</button><button class="btn" id="cdrAdv">Reroute advisory</button><span class="small muted">Select rows (click, ctrl-click) to send them to the map.</span></div></div>
    <div class="small"><b>Query Results: Operational</b></div>
    <div style="max-height:270px;overflow:auto"><table class="grid"><thead><tr><th>RCode</th><th>Orig</th><th>Dest</th><th>Route String</th><th>DepFix</th><th>DCNTR</th><th>ACNTR</th><th>Coord</th><th>Remarks</th></tr></thead><tbody>
    ${R.cdrRows.map((r, i) => `<tr data-i="${i}" class="${sel.has(i) ? "sel" : ""}"><td>${esc(r.code)}</td><td>${esc(r.orig)}</td><td>${esc(r.dest)}</td><td style="white-space:normal;min-width:260px">${esc(r.orig)} ${esc(r.route)} ${esc(r.dest)}</td><td>${esc(r.depFix)}</td><td>${esc(artccOf(r.orig) || "")}</td><td>${esc(artccOf(r.dest) || "")}</td><td>${r.coord === "Y" ? "Y" : ""}</td><td>${esc(r.play)}</td></tr>`).join("")}
    </tbody></table></div><div class="small">${R.cdrRows.length} records</div>`;
  b.querySelectorAll("[data-q]").forEach((inp) => {
    inp.oninput = () => (cdrQ[inp.dataset.q] = inp.value.trim().toUpperCase());
    inp.onkeydown = (e) => { if (e.key === "Enter") runCdrQuery(); };
  });
  $("#cdrGo", b).onclick = runCdrQuery;
  $("#cdrClr", b).onclick = () => { Object.keys(cdrQ).forEach((k) => (cdrQ[k] = "")); R.cdrRows = []; renderCdr(); };
  b.querySelectorAll("tr[data-i]").forEach((tr) => (tr.onclick = (e) => {
    const i = +tr.dataset.i;
    if (!(e.ctrlKey || e.metaKey)) sel.clear();
    sel.has(i) ? sel.delete(i) : sel.add(i);
    renderCdr();
  }));
  const chosen = () => (sel.size ? [...sel].map((i) => R.cdrRows[i]) : R.cdrRows.slice(0, 12));
  $("#cdrMap", b).onclick = () => drawRouteStrings(chosen().map((r) => ({ dep: r.orig, arr: r.dest, route: r.route, origin: r.code })), "CDR");
  $("#cdrAdv", b).onclick = () => {
    const rows = chosen();
    if (!rows.length) return;
    const now = Date.now();
    const num = CC.nextAdvisoryNumber(S.advisories, now);
    const name = `CDRS ${[...new Set(rows.map((r) => r.orig.replace(/^K/, "")))].join("/")} TO ${[...new Set(rows.map((r) => r.dest.replace(/^K/, "")))].slice(0, 6).join("/")}`;
    const text = CC.rerouteAdvisory({ num, now, start: now, end: now + 4 * 3600e3, name, action: "RQD", facilities: [...new Set(rows.map((r) => artccOf(r.orig)).filter(Boolean))],
      routes: rows.map((r) => ({ origin: r.orig.replace(/^K/, ""), filters: "", dest: r.dest.replace(/^K/, ""), route: `${r.code}: ${r.route}` })) }).replace("ROUTE RQD/PLAYBOOK", "ROUTE RQD/CDR");
    addAdvisory({ num, kind: "reroute", name, action: "RQD", until: now + 4 * 3600e3, title: `${name} RQD`, text });
  };
}

/* ---------------------------------------------------------------- FEA / FCA */

function feaList() {
  const fcas = S.layers.fca ? R.fcas.filter((f) => f.points && f.points.length >= 2 && (f.enabled || S.layers.fcaOff)).map((f) => ({ id: "fca:" + f.id, name: `FCA ${f.name || f.id}`, kind: "line", pts: f.points, altLo: 0, altHi: 0, rate: 0, fca: true, enabled: f.enabled })) : [];
  return [...S.feas, ...fcas];
}
function renderFea() {
  const b = body("fea");
  const now = R.lastNow;
  const start = Math.floor(now / (BIN_MIN * 60e3)) * BIN_MIN * 60e3;
  const items = feaList().map((f) => {
    const x = CC.feaCrossings(R.tracks, f);
    const bins = CC.binEvents(x, start, BIN_MIN, NB);
    return { f, x, bins };
  });
  const cur = items.find((i) => i.f.id === R.feaSel);
  R.highlight = cur ? new Set(cur.x.map((e) => e.cs)) : null;
  drawAircraft();
  const cap = (f) => (f.rate ? Math.max(1, Math.round(f.rate / 4)) : 0);
  b.innerHTML = `<div class="wmenu"><span data-d="line">Draw line</span><span data-d="polygon">Draw polygon</span><span id="feaFca">FCA Builder \u2197</span></div>
    ${cur ? feaDetail(cur) : ""}
    ${items.length ? `<table class="grid" style="margin-top:3px"><thead><tr><th>Name</th><th>Type</th><th>2 hr</th><th>Next 15-minute counts</th></tr></thead><tbody>
      ${items.map(({ f, x, bins }) => `<tr data-id="${esc(f.id)}" class="${f.id === R.feaSel ? "sel" : ""}"><td><b>${esc(f.name)}</b></td><td>${f.fca ? "FCA" : f.kind === "line" ? "LINE" : "AREA"}</td><td class="num">${x.length}</td>
        <td><div class="tl" style="margin:0">${bins.map((bn) => { const n = bn.active + bn.proposed; const c = cap(f); const lv = c ? CC.alertLevel(bn.active, bn.proposed, c) : "green"; return `<div class="c lv-${c ? lv : "green"}" style="min-width:22px;height:16px;font-size:10px;border-width:1px">${n}</div>`; }).join("")}</div></td></tr>`).join("")}
      </tbody></table>` : `<div class="hint">An FEA (flow evaluation area) is a line or area you draw to see the traffic predicted to cross it. Draw one from the FEA/FCA menu. Active VATFLOW FCAs show here too.</div>`}`;
  b.querySelectorAll("[data-d]").forEach((s) => (s.onclick = () => startDraw(s.dataset.d)));
  $("#feaFca", b).onclick = () => window.open("FCA-builderv02.html", "_blank");
  b.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => { R.feaSel = R.feaSel === tr.dataset.id ? null : tr.dataset.id; renderFea(); }));
  if (!cur) return;
  const f = cur.f;
  const fe = S.feas.find((x) => x.id === f.id);
  const on = (id, fn) => { const el = $("#" + id, b); if (el) el.onclick = fn; };
  if (fe) {
    $("#feaName", b).onchange = (e) => { fe.name = e.target.value.toUpperCase() || fe.name; save(); drawFeas(); renderFea(); };
    $("#feaLo", b).onchange = (e) => { fe.altLo = (+e.target.value || 0) * 100; save(); renderFea(); };
    $("#feaHi", b).onchange = (e) => { fe.altHi = (+e.target.value || 0) * 100; save(); renderFea(); };
    $("#feaRate", b).onchange = (e) => { fe.rate = +e.target.value || 0; save(); renderFea(); };
    on("feaDel", () => { S.feas = S.feas.filter((x) => x.id !== fe.id); R.feaSel = null; save(); drawFeas(); renderFea(); });
  }
  on("feaZoom", () => { pushView(); map.fitBounds(L.latLngBounds(f.pts).pad(0.6)); });
  on("feaFilter", () => setFilters([...new Set(cur.x.map((e) => e.arr).filter(Boolean))].slice(0, 8).map((a) => ({ arr: a, dep: "ALL" }))));
  on("feaAfp", () => {
    const rate = +$("#afpRate", b).value;
    if (!(rate > 0)) { toast("Enter an AFP rate"); return; }
    const now2 = Date.now();
    const arr = cur.x.map((e) => { const fl = R.byCs.get(e.cs); return { cs: e.cs, dep: e.dep, eta: e.t, active: e.active, etd: fl && !fl.air ? CC.departureTime(fl, now2) : null }; });
    const m = CC.modelGdp(arr, { aar: rate, start: start, end: start + HORIZON_MIN * 60e3, now: now2 });
    $("#afpOut", b).innerHTML = `<b>AFP model at ${rate}/hr:</b> controlled ${m.controlled}, exempt ${m.exempt}, max ${m.maxDelayMin}, avg ${m.avgDelayMin}, total ${m.totalDelayMin} min.<div style="max-height:120px;overflow:auto"><table class="grid"><thead><tr><th>ACID</th><th>ORIG</th><th>ENTRY</th><th>CTA</th><th>EDCT</th><th>DLA</th></tr></thead><tbody>${m.flights.map((r) => `<tr><td>${esc(r.cs)}</td><td>${esc(r.dep)}</td><td>${zTime(r.eta)}</td><td>${zTime(r.cta)}</td><td>${r.exempt ? "EXEMPT" : zTime(r.edct)}</td><td class="num">${r.delayMin}</td></tr>`).join("")}</tbody></table></div>`;
  });
  b.querySelectorAll("tr[data-cs]").forEach((tr) => (tr.onclick = () => selectFlight(tr.dataset.cs, true)));
}
function feaDetail({ f, x }) {
  const fe = !f.fca;
  return `<div style="border:1px solid #888;padding:4px;margin:4px 0">
    ${fe ? `<div class="row">Name <input class="f" id="feaName" value="${esc(f.name)}" style="width:100px"> Alt FL <input class="f" id="feaLo" value="${f.altLo ? f.altLo / 100 : ""}" style="width:40px" placeholder="000">-<input class="f" id="feaHi" value="${f.altHi ? f.altHi / 100 : ""}" style="width:40px" placeholder="600"> Rate/hr <input class="f" id="feaRate" value="${f.rate || ""}" style="width:40px" title="Alert when a 15-minute count is over rate/4"></div>` : `<div class="small">VATFLOW FCA ${f.enabled ? "(active)" : "(off)"}: edit it in the FCA Builder.</div>`}
    <div class="row"><button class="btn" id="feaZoom">Zoom to</button><button class="btn" id="feaFilter">Filter destinations</button>${fe ? '<button class="btn" id="feaDel">Delete</button>' : ""}
      AFP rate <input class="f" id="afpRate" style="width:40px" value="${f.rate || ""}"><button class="btn" id="feaAfp">Model AFP</button></div>
    <div id="afpOut" class="small"></div>
    <div class="small"><b>${x.length} flights</b> predicted to cross in the next 2 hours (highlighted on the map):</div>
    <div style="max-height:150px;overflow:auto"><table class="grid"><thead><tr><th>ACID</th><th>ORIG</th><th>DEST</th><th>ENTRY</th><th>ALT</th><th>STATUS</th></tr></thead><tbody>
    ${x.map((e) => `<tr data-cs="${esc(e.cs)}"><td>${esc(e.cs)}</td><td>${esc(e.dep)}</td><td>${esc(e.arr)}</td><td>${zTime(e.t)}</td><td>${String(Math.round(e.alt / 100)).padStart(3, "0")}</td><td>${e.active ? "ACTIVE" : "PROPOSED"}</td></tr>`).join("")}
    </tbody></table></div></div>`;
}

/* ================================================================ start */

export function startCommandCenter({ openHelp } = {}) {
  openHelpFn = openHelp || openHelpFn;
  renderMenus();
  renderZoomPanel();
  initMap();
  applyScheme();
  // Windows: restore the ones left open, else Flight Count and Times.
  const opened = Object.entries(S.wins).filter(([id, w]) => w.open && WIN[id]).map(([id]) => id);
  for (const id of opened.length ? opened : ["flightCount", "times"]) openWin(id);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { if (drawing) cancelDraw(); closeMenus(); }
    if (e.key === "Enter" && drawing) finishDraw();
  });
  document.addEventListener("mousedown", (e) => { if (!e.target.closest("#menubar")) closeMenus(); });
  loadLand();
  loadAirspace();
  if (S.layers.tracon) drawTracon();
  if (S.layers.sua) drawSua();
  drawRadar();
  loadSigmets();
  connectHub();
  window.addEventListener(FCAS_CHANGED, () => { R.fcas = getFcas() || []; drawFcas(); if (isOpen("fea")) renderFea(); if (isOpen("ois")) renderOis(); });
  initFcaStore({ canPush: () => false })
    .then(() => {
      bindAirports(getAirport, hasAirport);
      R.navReady = isNavReady();
      R.fcas = getFcas() || [];
      R.pathCache.clear();
      drawOverlays();
      recompute();
    })
    .catch((err) => console.warn("FCA store:", err));
  fetchFeed();
  setInterval(fetchFeed, VATSIM_FEED_MS);
  setInterval(() => { drawRadar(); loadSigmets(); }, 5 * 60e3);
  setInterval(() => {
    const now = Date.now();
    $("#clockTop").textContent = new Date(now).toISOString().slice(11, 19) + "Z";
    if (isOpen("times")) renderTimes();
    renderStatusBar();
  }, 1000);
}
