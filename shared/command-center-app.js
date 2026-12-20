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
import * as DF from "./demand-forecast.js";
import { init as initFcaStore, getFcas, FCAS_CHANGED } from "./fca-store.js";
import { getAirport, hasAirport, airportArtcc, airportEntries } from "./fca-metering.js";
import { buildRoutePathLLs, bindAirports, isNavReady } from "./route-engine.js";
import { artccSectors, sectorAt } from "./aoc-artcc.js";
import { normPrograms } from "./mit-monitor.js";
import { getAccessApiBase } from "./vatflow-access-api.js";
import { initVatflowAuth, getStoredToken, isSignedIn, canFullControl, canEditAirport } from "./vatflow-auth.js";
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
  hideSectors: false,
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
  fsm: { arr: true, dep: false, stackDep: true, showCnx: true, expected: true, track: true, off: -1, openSlots: true, taxi: 15, color: "fix", hide: [], bin: 60, scale: "fit", values: true },
  view: "CONUS",
  alertApts: true,
  alertGreen: { LOW: false, HIGH: true, UTA: false },
  recenter: false,
  zoomClick: false,
};
const S = loadState();
function loadState() {
  try {
    const o = JSON.parse(localStorage.getItem(LS_KEY) || "{}");
    return { ...DEFAULTS, ...o, layers: { ...DEFAULTS.layers, ...(o.layers || {}) }, fsm: { ...DEFAULTS.fsm, ...(o.fsm || {}) }, alertGreen: { ...DEFAULTS.alertGreen, ...(o.alertGreen || {}) } };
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
  // vATCSCC NTML from the Discord bot (hub GET /hub/ntml, vatflow-hub ntml-discord.js). Kept on a failed poll.
  ntml: { items: [], state: "wait", err: "", at: 0 },
  // Shared advisories (hub cc-sync). ok: the hub keeps them; until then this browser's list is used.
  cc: { ok: false, advisories: [] }, hubWs: null, hubAuth: false, ccAcks: [],
  programs: {}, fcas: [], neighbors: {},
  pathCache: new Map(), paths: new Map(), etas: new Map(), tracks: [], sectorNow: new Map(),
  loads: new Map(), aptLoads: new Map(), alerts: [],
  sectors: { LOW: [], HIGH: [], UTA: [] }, sectorById: new Map(), sectorGeo: {},
  plays: null, cdrIndex: null, cdr: {}, cdrRows: [], cdrSel: -1,
  sigmets: [], sel: null, hover: null, highlight: null,
  hist: new Map(), landed: [], cnx: [], wheelsUp: new Map(), relTab: "edct", wm: null, fsmRpt: "flights",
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
/** One switch for all sector drawing (outlines and Monitor/Alert shading); the layer picks underneath are kept. */
function toggleSectors(hide = !S.hideSectors) {
  S.hideSectors = hide; save();
  drawSectors(); drawAlertSectors();
  const c = $("#zSectors"); if (c) c.checked = hide;
  renderMenus();
}
function drawSectors() {
  const s = sch();
  for (const [key, st] of [["hi", "HIGH"], ["lo", "LOW"], ["uta", "UTA"]]) {
    L_[key].clearLayers();
    const geo = R.sectorGeo[st];
    if (!geo || !S.layers[key] || S.hideSectors) continue;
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
/* ---------------------------------------------------------------- NTML (Discord) */

const NTML_MS = 60e3;
/** The hub's NTML restrictions from Discord, every minute. A failed poll keeps the last list. */
async function loadNtml() {
  try {
    const r = await fetch(`${getAccessApiBase()}/hub/ntml`, { cache: "no-store" });
    const j = r.ok ? await r.json() : null;
    if (!j || j.ok === false) throw new Error("bad answer");
    R.ntml.items = Array.isArray(j.items) ? j.items : [];
    R.ntml.state = j.enabled === false ? "off" : j.error ? "err" : "ok";
    R.ntml.err = j.enabled === false ? "NTML BOT OFF ON THE HUB" : j.error ? String(j.error) : "";
    R.ntml.at = Date.now();
  } catch (_) {
    R.ntml.state = "bad";
    R.ntml.err = "NTML NOT REACHABLE";
  }
  if (isOpen("ois")) renderOis();
}
const normNtml = (x) => String(x || "").toUpperCase().replace(/\s+/g, " ").trim();
/**
 * Restrictions in force or planned: the Discord NTML (vATCSCC, source "NTML") and the ones entered for VATFLOW on the hub
 * (source "TMU"). The same restriction in both is listed once, as NTML. Sorted by start.
 */
function restrictions(now = Date.now()) {
  const out = [], seen = new Set();
  const key = (r) => [r.requesting, r.providing, r.restriction].map(normNtml).join("|");
  for (const r of R.ntml.items) {
    if (r.stopAt && r.stopAt <= now) continue;
    const k = key(r);
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ ...r, src: "NTML", future: !!(r.startAt && r.startAt > now) });
  }
  for (const r of Object.values(R.hub.restrictions || {})) {
    if (!r || seen.has(key(r))) continue;
    seen.add(key(r));
    out.push({ ...r, src: "TMU" });
  }
  return out.sort((a, b) => (a.startAt || 0) - (b.startAt || 0) || normNtml(a.providing).localeCompare(normNtml(b.providing)));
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
  updateAlertLegend();
  if (!S.layers.alerts || S.hideSectors) return;
  const alerted = new Set();
  const poly = (key, level, tip) => {
    const area = R.sectorById.get(key);
    if (!area) return;
    const latlngs = area.rings.map((r) => r.map(([lo, la]) => [la, lo]));
    const color = level === "red" ? "#e01010" : level === "yellow" ? "#e0c000" : "#109010";
    L.polygon(latlngs, { color, weight: R.alertSel === key ? 3 : level === "green" ? 0.9 : 1.4, fillColor: `url(#cc-hatch-${level})`, fillOpacity: 1, pane: "alertPane", renderer: renderers.alertPane })
      .bindTooltip(tip, { sticky: true })
      .on("click", () => openAlertGraph(key))
      .addTo(L_.alerts);
  };
  // Green first, so red and yellow draw on top where strata overlap.
  const reds = [];
  for (const a of R.alerts) if (a.type === "sector") { alerted.add(a.key); reds.push(a); }
  // Sectors of a green stratum with no traffic: an outline, so the stratum has no gaps on the map.
  for (const st of ["LOW", "HIGH", "UTA"]) {
    if (!S.alertGreen[st]) continue;
    for (const s of R.sectors[st]) {
      const key = `${s.id}/${st}`;
      const L0 = R.loads.get(key);
      if (alerted.has(key) || (L0 && Math.max(...L0.active.map((x, i) => x + L0.proposed[i])))) continue;
      L.polygon(s.rings.map((r) => r.map(([lo, la]) => [la, lo])), { color: "#109010", weight: 0.6, opacity: 0.7, fill: true, fillOpacity: 0, pane: "alertPane", renderer: renderers.alertPane })
        .bindTooltip(`${esc(s.id)} ${st} &middot; no traffic in the next ${HORIZON_MIN} min`, { sticky: true })
        .addTo(L_.alerts);
    }
  }
  for (const [key, L0] of R.loads) {
    if (key.startsWith("APT:") || alerted.has(key)) continue;
    const stratum = key.split("/")[1];
    if (!S.alertGreen[stratum]) continue;
    const peak = Math.max(...L0.active.map((x, i) => x + L0.proposed[i]));
    if (!peak) continue;
    poly(key, "green", `${esc(key.split("/")[0])} ${stratum} &middot; peak ${peak} / MAP ${mapFor(key)} &middot; under MAP`);
  }
  for (const a of reds) poly(a.key, a.level, `${esc(a.id)} ${a.stratum} &middot; peak ${a.peak} / MAP ${a.map} &middot; ${a.level === "red" ? "ACTIVE alert" : "PROPOSED alert"}`);
  ensureHatch();
}
let alertLegend = null;
function updateAlertLegend() {
  if (!alertLegend) {
    alertLegend = L.control({ position: "bottomright" });
    alertLegend.onAdd = () => {
      const d = L.DomUtil.create("div", "alertLegend");
      L.DomEvent.disableClickPropagation(d);
      return d;
    };
    alertLegend.addTo(map);
  }
  const d = alertLegend.getContainer();
  d.style.display = S.layers.alerts && !S.hideSectors ? "" : "none";
  const g = Object.entries(S.alertGreen).filter(([, v]) => v).map(([k]) => k).join("/") || "none";
  d.innerHTML = `<b>Monitor/Alert</b> &middot; next ${HORIZON_MIN} min
    <div><span class="sw lv-red"></span>Red: active (airborne) flights alone over the MAP</div>
    <div><span class="sw lv-yellow"></span>Yellow: active + proposed over the MAP</div>
    <div><span class="sw lv-green"></span>Green: traffic, under the MAP (${g})</div>
    <div><span class="sw" style="border:1px solid #109010;background:none"></span>Outline only: no traffic (${g})</div>
    <div class="muted">Sector MAP ${S.defMap} &middot; click a sector for its graph</div>`;
}
function ensureHatch() {
  const svg = renderers.alertPane._container;
  if (!svg || svg.querySelector("#cc-hatch-green")) return;
  svg.querySelectorAll("defs.cc-hatch").forEach((d) => d.remove());
  const NS = "http://www.w3.org/2000/svg";
  const defs = document.createElementNS(NS, "defs");
  defs.setAttribute("class", "cc-hatch");
  for (const [lv, c, w] of [["red", "#e01010", 1.4], ["yellow", "#e0c000", 1.4], ["green", "#18a018", 0.8]]) {
    const p = document.createElementNS(NS, "pattern");
    p.setAttribute("id", `cc-hatch-${lv}`);
    p.setAttribute("width", lv === "green" ? "9" : "7");
    p.setAttribute("height", lv === "green" ? "9" : "7");
    p.setAttribute("patternUnits", "userSpaceOnUse");
    p.setAttribute("patternTransform", "rotate(45)");
    p.innerHTML = `<line x1="0" y1="0" x2="0" y2="${lv === "green" ? 9 : 7}" stroke="${c}" stroke-width="${w}"/>`;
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
    const cfr = !edct && cfrFor(f.cs);
    if (cfr) lines.push(`CFR ${zTime(cfr.t)}`);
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
    for (const f of flights) f.arrived = CC.hasArrived(f, aptLL(f.dep), aptLL(f.arr));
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
  if (f.arrived) return false;
  const arr = aptLL(f.arr);
  const intoNA = !!arr && NA(arr[0], arr[1]);
  if (f.air) return NA(f.lat, f.lon) || intoNA;
  // Proposed flights (prefiles and pilots still on the ground) count when they
  // leave from North America, or fly into it from anywhere in the world, so an
  // overseas prefile into an evening event shows in the FSM before it departs.
  const d = aptLL(f.dep);
  return (!!d && NA(d[0], d[1])) || intoNA;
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
      const fa = CC.climbAdjusted(f, aptLL(f.dep), aptLL(f.arr));
      const eta = CC.etaAlong(fa, p, now);
      if (eta) etas.set(f.cs, eta);
      tracks.push({ cs: f.cs, active: f.air, dep: f.dep, arr: f.arr, pts: CC.predictTrack(fa, p, { now, horizonMin: HORIZON_MIN, stepMin: 4 }) });
      if (performance.now() - t0 > 25) { await sleep(0); t0 = performance.now(); }
    }
    R.etas = etas;
    R.tracks = tracks;
    trackFsmHistory(now);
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
  R.hubWs = ws;
  ws.onopen = () => { hubRetry = 0; hubSignIn(); };
  ws.onmessage = (ev) => {
    let m;
    try { m = JSON.parse(ev.data); } catch (_) { return; }
    if (m.type === "authok") { R.hubAuth = !!m.ok; renderOpenWins(); return; }
    if (m.type === "cc") {
      R.cc = { ok: true, advisories: Array.isArray(m.advisories) ? m.advisories : [] };
      if (S.advisories.length) { S.advisories = []; save(); } // the shared list replaces the old per-browser one
      renderOpenWins(); drawStatusDots();
      if (isOpen("adv") && !R.advMode) renderAdv();
      return;
    }
    if (m.type === "cc-ack") { const cb = R.ccAcks.shift(); if (cb) cb(m); return; }
    if (m.type !== "state") return; // the page writes only advisories (cc-*), never "push"
    R.hub = { rates: m.rates || {}, edcts: m.edcts || {}, groundStops: m.groundStops || {}, restrictions: m.restrictions || {} };
    R.programs = normPrograms(R.hub.rates);
    R.hubState = "ok";
    renderStatusBar();
    drawStatusDots();
    renderOpenWins();
  };
  ws.onclose = () => {
    if (R.hubWs === ws) R.hubWs = null;
    R.hubAuth = false;
    for (const cb of R.ccAcks.splice(0)) cb({ ok: false, error: "hub_offline" });
    R.hubState = hubRetry > 2 ? "bad" : "wait";
    renderStatusBar();
    hubRetry = Math.min(hubRetry + 1, 6);
    setTimeout(connectHub, 2000 * hubRetry);
  };
  ws.onerror = () => { try { ws.close(); } catch (_) {} };
}
/** Send our VATFLOW sign-in to the hub, so it lets us issue advisories (signed in and whitelisted). */
function hubSignIn() {
  const t = getStoredToken();
  if (t && R.hubWs && R.hubWs.readyState === 1) R.hubWs.send(JSON.stringify({ type: "auth", token: t }));
}
/** Send a cc-* operation; resolves with the hub's cc-ack. */
function ccSend(msg) {
  return new Promise((resolve) => {
    if (!R.hubWs || R.hubWs.readyState !== 1) { resolve({ ok: false, error: "hub_offline" }); return; }
    R.ccAcks.push(resolve);
    R.hubWs.send(JSON.stringify(msg));
  });
}
const CC_ERRORS = {
  denied: "The hub refused: sign in with VATSIM on a whitelisted VATFLOW account",
  not_your_airport: "That airport is outside your ARTCC scope",
  bad_advisory: "The hub refused the advisory (missing text or airport)",
  not_found: "That advisory is no longer on the hub",
  hub_offline: "The VATFLOW hub is offline: try again in a moment",
};
/** Advisories everyone sees (hub), or this browser's own while the hub doesn't keep them. */
function advisories() {
  return R.cc.ok ? R.cc.advisories : S.advisories;
}
const advRunning = (a, now = Date.now()) => !!(a.until && a.until > now && !a.ended);
/** Why this user can't issue (for this airport), or "" when they can. */
function issueBlock(apt) {
  if (!R.cc.ok) return "";
  if (!isSignedIn()) return "Sign in with VATSIM to issue advisories";
  if (!canFullControl()) return "Issuing needs a whitelisted VATFLOW account (TMU access)";
  if (apt && !canEditAirport(apt)) return `${apt.replace(/^K/, "")} is outside your ARTCC scope`;
  return "";
}

/** EDCT from a ground delay program (VATFLOW hub). FCA release times are not EDCTs: see cfrFor. */
function edctFor(cs) {
  for (const k in R.hub.edcts) {
    const e = R.hub.edcts[k];
    if (e && String(e.cs || k).toUpperCase() === cs) return +e.t || null;
  }
  return null;
}
/**
 * Call For Release time from an active FCA, issued in IDST (read only here):
 * {t: release (wheels-up) time, cta, fca}. The FCA store keeps it as edctMs.
 */
function cfrFor(cs) {
  for (const f of R.fcas) {
    if (!f.enabled) continue;
    const r = f.releases && f.releases[cs];
    if (r && isFinite(r.edctMs)) return { t: +r.edctMs, cta: isFinite(r.ctaMs) ? +r.ctaMs : null, fca: f.name || f.id };
  }
  return null;
}
function groundStops() {
  return Object.values(R.hub.groundStops || {}).filter(Boolean).map((g) => ({ ...g, airport: CC.normApt(g.airport) }));
}
function localActive(kind) {
  const now = Date.now();
  return advisories().filter((a) => a.kind === kind && advRunning(a, now));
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
    (out[apt] ||= []).push({ cs, edct: +e.t, delayMin: edctDelayMin(cs, e.t, f, Date.now()) });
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
      { label: "Hide all sector data", chk: () => S.hideSectors, act: () => toggleSectors() },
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
      { label: "Hide all sector data on map", chk: () => S.hideSectors, act: () => toggleSectors() },
      { label: "Show alerted sectors on map", chk: () => S.layers.alerts, act: () => { S.layers.alerts = !S.layers.alerts; save(); drawAlertSectors(); } },
      { label: "Include airport alerts", chk: () => S.alertApts, act: () => { S.alertApts = !S.alertApts; save(); recompute(); } },
      { hd: "Green (under MAP) sectors on the map" },
      ...["LOW", "HIGH", "UTA"].map((st) => ({ label: `${st === "UTA" ? "Ultra high" : st[0] + st.slice(1).toLowerCase()} sectors`, chk: () => S.alertGreen[st], act: () => { S.alertGreen[st] = !S.alertGreen[st]; if (S.alertGreen[st]) S.layers.alerts = true; save(); drawAlertSectors(); } })),
      { sep: true },
      { label: "Set default MAP\u2026", act: () => {
        const v = prompt("Default Monitor Alert Parameter (aircraft per 15 minutes) for sectors:", S.defMap);
        if (v != null && +v > 0) { S.defMap = Math.round(+v); save(); recompute(); }
      } },
    ] },
    { label: "Weather", items: [
      lay("radar", "NEXRAD radar mosaic", drawRadar),
      lay("sigmet", "Convective SIGMETs (forecast boxes)", loadSigmets),
      { sep: 1 },
      { label: "Aviation Weather Display (AWD) \u2197", act: () => openTbfm("awd") },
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
      { label: "CFR list (FCA release times, read only)", act: () => openRelList("cfr") },
      { sep: 1 },
      { label: "Open IDST: issue CFR times \u2197", act: () => window.open("idst.html", "_blank") },
      { label: "Open FCA Builder: define FCAs \u2197", act: () => window.open("FCA-builderv02.html", "_blank") },
    ] },
    { label: "TBFM", items: [
      { hd: `Time-based metering \u00b7 ${tbfmApt()} (simulation aid)` },
      { label: "Timeline (TGUI) \u2197", act: () => openTbfm("tgui") },
      { label: "Plan view map (PGUI) \u2197", act: () => openTbfm("pgui") },
      { label: "Timeline + plan view \u2197", act: () => { openTbfm("tgui"); openTbfm("pgui"); } },
      { label: "Weather display (AWD) \u2197", act: () => openTbfm("awd") },
      { sep: 1 },
      { label: "Metered airport\u2026", act: () => setTimeout(pickTbfmApt, 0) },
    ] },
    { label: "Tools", items: [
      { label: "Flight Schedule Monitor (FSM) \u2197", act: () => openFsm(S.fsmApt) },
      { label: "FSM Ground Delay Tools (GDT) \u2197", act: () => openFsm(S.fsmApt, { gdt: true }) },
      { label: "FSM quick view (this page)", act: () => openFsmQuick(S.fsmApt) },
      { label: "OIS (programs and ground stops)", act: () => openWin("ois") },
      { label: "EDCT list (GDP)", act: () => openRelList("edct") },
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
    <label class="zchk"><input type="checkbox" id="zZoom"${S.zoomClick ? " checked" : ""}>Zoom on Click</label>
    <label class="zchk" title="Hide sector outlines and Monitor/Alert sector shading (alerts still count)"><input type="checkbox" id="zSectors"${S.hideSectors ? " checked" : ""}>Hide Sectors</label>`;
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
  $("#zSectors").onchange = (e) => toggleSectors(e.target.checked);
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
  fsm: { title: "Flight Schedule Monitor", w: 960, h: 680, pos: [60, 20], render: () => renderFsm() },
  relList: { title: "EDCT List", w: 760, h: 420, pos: [140, 60], render: () => renderRelList() },
  fsmRpt: { title: "FSM Reports", w: 640, h: 380, pos: [200, 120], render: () => renderFsmReport() },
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
  let rows = R.alerts;
  if (R.alertAll) {
    const have = new Set(rows.map((a) => a.key));
    const greens = [];
    for (const [key, L0] of R.loads) {
      if (have.has(key)) continue;
      const tot = L0.active.map((x, i) => x + L0.proposed[i]);
      const peak = Math.max(...tot);
      if (!peak) continue;
      const apt = key.startsWith("APT:");
      const [id, stratum] = apt ? [key.slice(4), "APT"] : key.split("/");
      greens.push({ key, id, stratum, type: apt ? "airport" : "sector", level: "green", peak, map: mapFor(key), firstAlert: tot.indexOf(peak) });
    }
    greens.sort((a, c) => c.peak / c.map - a.peak / a.map || a.id.localeCompare(c.id));
    rows = [...rows, ...greens];
  }
  const lvl = { red: "ACTIVE", yellow: "PROPOSED", green: "NO ALERT" };
  b.innerHTML = `<div class="row small"><span>Next ${HORIZON_MIN} min in ${BIN_MIN}-min bins. Sector MAP ${S.defMap}; airports AAR/4.</span>
      <label><input type="checkbox" id="alAll"${R.alertAll ? " checked" : ""}> All elements (green)</label></div>
    <table class="grid"><thead><tr><th>Element</th><th>Type</th><th>${R.alertAll ? "First/Peak" : "First"}</th><th>Peak/MAP</th><th>Alert</th></tr></thead><tbody>
    ${rows.length ? rows.map((a) => `<tr data-k="${esc(a.key)}" class="${R.alertSel === a.key ? "sel" : ""}"><td><b>${esc(a.id)}</b></td><td>${a.type === "airport" ? "APT" : a.stratum}</td><td>${binLabel(a.firstAlert)}</td><td class="num">${a.peak}/${a.map}</td><td><span class="chip lv-${a.level}">${lvl[a.level]}</span></td></tr>`).join("")
      : `<tr><td colspan="5" class="muted">No sector or airport is over its MAP in the next 2 hours. Tick "All elements" to see the green ones.</td></tr>`}
    </tbody></table>
    <div class="hint">Red: active (airborne) flights alone exceed the MAP. Yellow: active plus proposed (not yet departed) flights exceed it. Green: traffic, but under the MAP. On the map, red and yellow sectors are hatched; green ones show for the strata picked in Alerts, and sectors of those strata with no traffic show as a plain outline. Click an element for its timeline and graph.</div>`;
  $("#alAll", b).onchange = (e) => { R.alertAll = e.target.checked; renderAlerts(); };
  b.querySelectorAll("tr[data-k]").forEach((tr) => (tr.onclick = () => openAlertGraph(tr.dataset.k)));
}
function openAlertGraph(key) {
  R.alertSel = key;
  openWin("alertGraph");
  if (isOpen("alerts")) renderAlerts();
  drawAlertSectors();
  if (!key.startsWith("APT:")) {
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
  const cfr = cfrFor(f.cs);
  const path = R.paths.get(f.cs);
  const ete = eta && (etd || now) ? Math.round((eta - (etd || now)) / 60e3) : null;
  const status = f.air ? "Active" : f.prefile ? "Proposed (prefile)" : "Proposed (on ground)";
  b.innerHTML = `<div style="font:12px/1.45 var(--mono)">
    <div><b>Flight Id: ${esc(f.cs)}</b> &nbsp; ${esc(f.type)}</div>
    <div>Status: ${status}${edct ? " &middot; <b>EDCT (GDP)</b>" : ""}${cfr ? " &middot; <b>CFR (FCA)</b>" : ""}</div>
    <div>Orig: ${esc(f.dep || "----")} (${esc(artccOf(f.dep) || "---")}) &nbsp; Dest: ${esc(f.arr || "----")} (${esc(artccOf(f.arr) || "---")})</div>
    <div>ETD: ${etd ? zTime(etd) : f.air ? "airborne" : "--"} &nbsp; ETE: ${ete != null ? `${Math.floor(ete / 60)}:${String(ete % 60).padStart(2, "0")}` : "--"} &nbsp; ETA: ${zTime(eta)}</div>
    <div>EDCT (GDP): ${edct ? zTime(edct) : "--"}</div>
    <div>CFR (FCA release): ${cfr ? `${zTime(cfr.t)} &middot; ${esc(cfr.fca)} &middot; issued in IDST` : "--"}</div>
    <div>Alt: ${f.air ? String(Math.round(f.alt / 100)).padStart(3, "0") : "---"} &nbsp; Filed: ${String(Math.round(f.fpAlt / 100)).padStart(3, "0")} &nbsp; GS: ${f.gs || "--"} &nbsp; TAS: ${f.tas || "--"}</div>
    <div>Arr fix: ${esc(CC.arrivalFixOf(f.route, f.arr))} &nbsp; Sector: ${esc(R.sectorNow.get(f.cs) || "--")}</div>
    <div class="sunk" style="padding:3px;margin-top:3px;max-height:90px;overflow:auto;white-space:normal">${esc(f.route || "(no route)")}</div>
    <div class="row"><button class="btn" id="fiFsm">FSM ${esc(CC.normApt(f.arr).replace(/^K/, ""))}</button>${f.lat != null ? '<button class="btn" id="fiCtr">Center</button>' : ""}${path ? "" : '<span class="muted small">route not resolved</span>'}</div>
  </div>`;
  $("#fiFsm", b).onclick = () => openFsm(CC.normApt(f.arr));
  if ($("#fiCtr", b)) $("#fiCtr", b).onclick = () => { pushView(); map.setView([f.lat, wrapLon(f.lon)], Math.max(map.getZoom(), 6)); };
}

/* ---------------------------------------------------------------- FSM */

const FSM_COLOR_MODES = [
  ["fix", "Arrival / Departure Fix"],
  ["center", "Departure Center"],
  ["carrier", "Major Carrier"],
  ["type", "Aircraft Type"],
  ["status", "Flight Status"],
];
const FSM_STATUS_COLORS = { CFR: "#00c8c8", ACTIVE: "#e00000", PROPOSED: "#0018e0", CONTROLLED: "#00b000", EXEMPT: "#d8d800", ARRIVED: "#708090", DEPARTURE: "#e07000" };
const TAXI_DEF = 15;

/**
 * The Flight Schedule Monitor runs in its own tab (fsm.html). A tab already open is reused: it gets
 * {t:'open', apt} on the "vatflow-fsm" BroadcastChannel and opens that airport's data set. Programs
 * issued there go through the hub (or, offline, back to this tab as {t:'adv-local'}), so the OIS,
 * EDCT list, ground stops and advisories here update with them.
 */
function openFsm(icao, opts = {}) {
  const apt = CC.normApt(icao || S.fsmApt);
  S.fsmApt = apt;
  save();
  const url = `fsm.html?apt=${encodeURIComponent(apt)}${opts.gdt ? "&gdt=1" : ""}`;
  let w = null;
  try { w = window.open("", "vatflow-fsm"); } catch (_) { w = null; }
  let fresh = true;
  try { fresh = !w || w.location.href === "about:blank"; } catch (_) { fresh = true; }
  if (!w) { window.open(url, "_blank"); return; }
  if (fresh) { w.location.href = url; return; }
  w.focus();
  fsmChannel()?.postMessage({ t: "open", apt, gdt: !!opts.gdt });
}
/**
 * TBFM (time-based metering) pages, each in its own named tab so a second click brings the open one
 * back: tbfm-tgui.html (timelines), tbfm-pgui.html (map, follows the TGUI on the "vatflow-tbfm"
 * BroadcastChannel) and awd.html (weather). Airports with an adaptation are listed in data/tbfm/index.json.
 */
let tbfmList = ["KATL"];
fetch("data/tbfm/index.json").then((r) => (r.ok ? r.json() : null)).then((l) => { if (Array.isArray(l) && l.length) tbfmList = l; }).catch(() => {});
function tbfmApt() {
  let a = "";
  try { a = localStorage.getItem("vatflow.tbfm.apt") || ""; } catch (_) {}
  return tbfmList.includes(a) ? a : tbfmList[0];
}
function openTbfm(kind) {
  const apt = tbfmApt();
  const page = { tgui: "tbfm-tgui.html", pgui: "tbfm-pgui.html", awd: "awd.html" }[kind];
  const name = kind === "awd" ? "vatflow-awd" : `vatflow-${kind}-${apt}`;
  const w = window.open(`${page}?apt=${encodeURIComponent(apt)}`, name);
  if (!w) toast("The browser blocked the new tab: allow pop-ups for VATFLOW");
}
function pickTbfmApt() {
  const v = prompt(`Metered airport (adapted: ${tbfmList.join(", ")}):`, tbfmApt());
  if (!v) return;
  const apt = CC.normApt(v);
  if (!tbfmList.includes(apt)) { toast(`${apt} has no TBFM adaptation yet (data/tbfm/${apt}.json)`); return; }
  try { localStorage.setItem("vatflow.tbfm.apt", apt); } catch (_) {}
  renderMenus();
}
/** The in-page quick view (the Command Center's own small FSM window and GDP model). */
function openFsmQuick(icao) {
  const apt = CC.normApt(icao || S.fsmApt);
  if (apt !== S.fsmApt) { S.fsm.hide = []; R.fsmSel = null; }
  S.fsmApt = apt;
  R.fsmModel = null;
  save();
  openWin("fsm");
}
let fsmCh = null;
/** BroadcastChannel to the FSM tab: advisories when the hub is offline. */
function fsmChannel() {
  if (fsmCh || typeof BroadcastChannel === "undefined") return fsmCh;
  fsmCh = new BroadcastChannel("vatflow-fsm");
  fsmCh.onmessage = (ev) => {
    const m = ev.data || {};
    if (m.t === "advs?" || m.t === "fsm-up") { if (!R.cc.ok) fsmCh.postMessage({ t: "advs", list: S.advisories }); }
    else if (m.t === "adv-local" && m.advisory && !R.cc.ok) {
      if (!S.advisories.some((a) => a.id === m.advisory.id)) { S.advisories.unshift(m.advisory); S.advisories = S.advisories.slice(0, 200); save(); }
      if (isOpen("adv")) renderAdv();
      renderOpenWins();
      drawStatusDots();
      toast(`FSM: ${m.advisory.title || "advisory"} issued (this browser only: the VATFLOW hub is offline)`);
    } else if (m.t === "adv-end" && m.id && !R.cc.ok) {
      const a = S.advisories.find((x) => x.id === m.id);
      if (a) { a.ended = Date.now(); a.until = Date.now(); save(); renderOpenWins(); drawStatusDots(); if (isOpen("adv")) renderAdv(); }
    } else if (m.t === "program") { renderOpenWins(); drawStatusDots(); }
  };
  return fsmCh;
}

/** Remember arrivals that land and flights that vanish or divert while the page is open (actuals and CNX). */
function trackFsmHistory(now) {
  const seen = new Set();
  for (const f of R.flights) {
    seen.add(f.cs);
    const arr = CC.normApt(f.arr);
    const prev = R.hist.get(f.cs);
    if (prev && prev.arr && prev.arr !== arr && !prev.done) R.cnx.push({ cs: f.cs, apt: prev.arr, t: prev.eta || now, at: now, code: "DV", f: prev.f });
    if (prev && !prev.air && f.air) R.wheelsUp.set(f.cs, now);
    if (prev && prev.air && f.arrived && !prev.done) R.landed.push({ cs: f.cs, apt: arr, t: now, f: prev.f });
    R.hist.set(f.cs, { arr, air: f.air, eta: R.etas.get(f.cs) || null, f, done: f.arrived || (prev && prev.done && prev.arr === arr), at: now });
  }
  for (const [cs, h] of R.hist) {
    if (seen.has(cs)) continue;
    R.hist.delete(cs);
    if (h.done || !h.arr) continue;
    // Gone while airborne close to landing: count it as landed; otherwise timed out (disconnected / prefile removed).
    const a = aptLL(h.arr);
    const near = h.air && a && h.f.lat != null && CC.distNm(h.f.lat, h.f.lon, a[0], a[1]) < 40;
    if (near) R.landed.push({ cs, apt: h.arr, t: h.at, f: h.f });
    else R.cnx.push({ cs, apt: h.arr, t: h.eta || h.at, at: now, code: "TO", f: h.f });
  }
  const keep = now - 6 * 3600e3;
  R.landed = R.landed.filter((x) => x.t > keep);
  R.cnx = R.cnx.filter((x) => x.at > keep);
  for (const [cs, t] of R.wheelsUp) if (t < keep) R.wheelsUp.delete(cs);
}

/** Arrivals and departures for the FSM airport: [{cs, f, kind, t, eta, etd, active, ...}] */
function fsmItems(apt) {
  const F = S.fsm, now = Date.now();
  const out = [];
  const arrLL = aptLL(apt);
  for (const f of R.flights) {
    if (f.arrived) continue;
    const isArr = CC.normApt(f.arr) === apt;
    const isDep = !f.air && CC.normApt(f.dep) === apt;
    if (!isArr && !isDep) continue;
    const etd = f.air ? null : CC.departureTime(f, now, F.taxi);
    const base = { cs: f.cs, f, active: f.air, etd, dep: f.dep, arr: f.arr, edct: edctFor(f.cs), cfr: cfrFor(f.cs) };
    if (isArr) {
      const eta0 = R.etas.get(f.cs);
      if (eta0) {
        const eta = f.air ? eta0 : eta0 + (etd - CC.departureTime(f, now, TAXI_DEF));
        const dep = aptLL(f.dep);
        out.push({ ...base, kind: "arr", t: eta, eta, depCenter: artccOf(f.dep), depDistNm: dep && arrLL ? CC.distNm(dep[0], dep[1], arrLL[0], arrLL[1]) : null });
      }
    }
    if (isDep && !isArr) out.push({ ...base, kind: "dep", t: etd, eta: R.etas.get(f.cs) || null, depCenter: artccOf(f.dep) });
  }
  return out.sort((a, b) => a.t - b.t);
}
function fsmArrivals(apt) {
  return fsmItems(apt).filter((x) => x.kind === "arr");
}
function fsmStatusOf(it, ctaBy) {
  if (it.kind === "done") return "ARRIVED";
  if (it.kind === "dep") return "DEPARTURE";
  const r = ctaBy.get(it.cs);
  if ((r && !r.exempt && r.delayMin > 0) || it.edct) return "CONTROLLED";
  if (r && r.exempt) return "EXEMPT";
  if (it.cfr && !it.active) return "CFR";
  return it.active ? "ACTIVE" : "PROPOSED";
}
function fsmKeyOf(it, ctaBy) {
  const f = it.f, mode = S.fsm.color;
  if (mode === "center") return (it.kind === "dep" ? artccOf(f.arr) : artccOf(f.dep)) || "---";
  if (mode === "carrier") return CC.carrierOf(f.cs);
  if (mode === "type") return f.type || "----";
  if (mode === "status") return fsmStatusOf(it, ctaBy);
  return it.kind === "dep" ? CC.departureFixOf(f.route, CC.normApt(f.dep)) : CC.arrivalFixOf(f.route, CC.normApt(f.arr));
}

/* Small drop-down menus inside a window (File, Color, Graph, ...). */
function winMenuHtml(win, defs) {
  const open = R.wm && R.wm.win === win ? R.wm.i : -1;
  return `<div class="wmenu wmb" data-win="${win}">${defs.map((m, i) => `<div class="mb${open === i ? " open" : ""}" data-m="${i}"><u>${m.label[0]}</u>${m.label.slice(1)}
    <div class="menu">${m.items.map((it, j) => it.sep ? '<div class="msep"></div>' : it.hd ? `<div class="mhd">${esc(it.hd)}</div>`
      : `<div class="mi${it.chk && it.chk() ? " chk" : ""}${it.off ? " off" : ""}" data-i="${j}">${esc(it.label)}</div>`).join("")}</div></div>`).join("")}</div>`;
}
function bindWinMenu(b, win, defs, rerender) {
  const bar = b.querySelector(`.wmb[data-win="${win}"]`);
  if (!bar) return;
  bar.onclick = (e) => {
    const top = e.target.closest(".mb");
    const mi = e.target.closest(".mi");
    if (mi && top) {
      const it = defs[+top.dataset.m].items[+mi.dataset.i];
      R.wm = null;
      if (it.off) { rerender(); return; }
      it.act && it.act();
      rerender();
      return;
    }
    if (top && !e.target.closest(".menu")) {
      R.wm = R.wm && R.wm.win === win && R.wm.i === +top.dataset.m ? null : { win, i: +top.dataset.m };
      rerender();
    }
  };
  bar.onmouseover = (e) => {
    const top = e.target.closest(".mb");
    if (top && R.wm && R.wm.win === win && R.wm.i !== +top.dataset.m) { R.wm = { win, i: +top.dataset.m }; rerender(); }
  };
}

function fsmMenus(apt) {
  const F = S.fsm;
  const tog = (k, after) => ({ chk: () => F[k], act: () => { F[k] = !F[k]; save(); after && after(); } });
  const askTaxi = () => {
    const v = prompt("Taxi time (minutes) added between gate departure and wheels-up for flights still on the ground:", F.taxi);
    if (v != null && +v >= 0 && +v <= 90) { F.taxi = Math.round(+v); save(); }
  };
  return [
    { label: "File", items: [
      { label: "Open airport\u2026", act: () => { const v = prompt("Airport (e.g. LGA or KLGA):", apt.replace(/^K/, "")); if (v) setTimeout(() => openFsmQuick(v), 0); } },
      { label: "Open full FSM \u2197", act: () => setTimeout(() => openFsm(apt), 0) },
      { label: "Refresh now", act: () => recompute() },
      { sep: true },
      { label: "VATSMART for this airport \u2197", act: () => window.open(`vatsmart.html?apt=${apt}`, "_blank") },
      { label: "Close", act: () => setTimeout(() => closeWin("fsm"), 0) },
    ] },
    { label: "Color", items: [
      { hd: "Color by" },
      ...FSM_COLOR_MODES.map(([v, l]) => ({ label: l, chk: () => F.color === v, act: () => { F.color = v; F.hide = []; save(); } })),
      { sep: true },
      { label: "Open slots in carrier color", ...tog("openSlots") },
      { label: "Show all keys", act: () => { F.hide = []; save(); } },
    ] },
    { label: "Graph", items: [
      { label: "Arrivals", ...tog("arr") },
      { label: "Departures", ...tog("dep") },
      { label: "Stack departures on arrivals", ...tog("stackDep") },
      { label: "Show CNX", ...tog("showCnx") },
      { label: "Show expected (not connected yet)", ...tog("expected") },
      { label: "Track time", ...tog("track") },
      { label: "Show bar values", ...tog("values") },
      { sep: true },
      { label: "60-minute increments", chk: () => F.bin === 60, act: () => { F.bin = 60; save(); } },
      { label: "15-minute increments", chk: () => F.bin === 15, act: () => { F.bin = 15; save(); } },
      { sep: true },
      { label: "Scale to demand", chk: () => F.scale === "fit", act: () => { F.scale = "fit"; save(); } },
      { label: "Scale to AAR", chk: () => F.scale === "aar", act: () => { F.scale = "aar"; save(); } },
    ] },
    { label: "Reports", items: [
      { label: "Flight List", act: () => openFsmReport("flights") },
      { label: "Count by Color Key", act: () => openFsmReport("keys") },
      { label: "Carrier Statistics", act: () => openFsmReport("carrier") },
      { label: "Cancelled / Timed-out (CNX)", act: () => openFsmReport("cnx") },
      { label: "GDP Delay Report", off: !R.fsmModel, act: () => openFsmReport("gdp") },
    ] },
    { label: "Util", items: [
      { label: `Taxi time (${F.taxi} min)\u2026`, act: askTaxi },
      { label: "Time line: back one hour", act: () => { F.track = false; F.off--; save(); } },
      { label: "Time line: forward one hour", act: () => { F.track = false; F.off++; save(); } },
      { label: "Time line: current time", act: () => { F.track = true; F.off = -1; save(); } },
    ] },
    { label: "**Alert**", items: [
      { label: "Monitor/Alert for this airport", act: () => { if (R.loads.has("APT:" + apt)) setTimeout(() => openAlertGraph("APT:" + apt), 0); else toast(`${apt} is not monitored: set its AAR in the FSM to add it`); } },
      { label: "Monitor/Alert list", act: () => setTimeout(() => openWin("alerts"), 0) },
    ] },
    { label: "To ETMS", items: [
      { label: "Show arrivals on the TSD", act: () => setFilters([...S.filters, ...CC.parseFilterSpec("ARR " + apt.replace(/^K/, ""))]) },
      { label: "Show departures on the TSD", act: () => setFilters([...S.filters, ...CC.parseFilterSpec("DEP " + apt.replace(/^K/, ""))]) },
      { label: "Center the TSD on the airport", act: () => { const ll = aptLL(apt); if (ll) { pushView(); map.setView(ll, Math.max(map.getZoom(), 7)); } } },
    ] },
    { label: "Help", items: [{ label: "FSM help", act: () => openHelpFn() }] },
  ];
}

function renderFsm() {
  const b = body("fsm");
  const F = S.fsm;
  const apt = S.fsmApt;
  const now = Date.now();
  const all = fsmItems(apt);
  const arrs = all.filter((x) => x.kind === "arr");
  const model = R.fsmModel && R.fsmModel.apt === apt ? R.fsmModel : null;
  const ctaBy = new Map((model ? model.m.flights : []).map((r) => [r.cs, r]));
  const landed = R.landed.filter((x) => x.apt === apt).map((x) => ({ cs: x.cs, f: x.f, kind: "done", t: x.t, eta: x.t, active: true, dep: x.f.dep }));
  const cnx = R.cnx.filter((x) => x.apt === apt).map((x) => ({ cs: x.cs, f: x.f, kind: "cnx", t: x.t, eta: x.t, code: x.code, dep: x.f.dep }));
  // Colour keys over everything the window can show.
  const pool = [...all, ...landed];
  for (const it of [...pool, ...cnx]) it.key = fsmKeyOf(it.kind === "cnx" ? { ...it, kind: "arr" } : it, ctaBy);
  const counts = {};
  pool.filter((x) => (x.kind === "dep" ? F.dep : F.arr)).forEach((x) => (counts[x.key] = (counts[x.key] || 0) + 1));
  const keys = Object.keys(counts).sort((a, c) => counts[c] - counts[a] || a.localeCompare(c));
  const top = F.color === "status" ? keys : keys.slice(0, FIX_COLORS.length - 1);
  const colorOf = (k) => (F.color === "status" ? FSM_STATUS_COLORS[k] || "#888" : top.includes(k) ? FIX_COLORS[top.indexOf(k)] : FIX_COLORS[FIX_COLORS.length - 1]);
  const cnxBy = new Map(cnx.map((x) => [x.cs, x]));
  const keyShown = (k) => !F.hide.includes(top.includes(k) ? k : "\u0000OTHER");
  const shown = (x) => (x.kind === "dep" ? F.dep : F.arr) && keyShown(x.key);
  const timeOf = (a) => (a.kind === "arr" ? ctaBy.get(a.cs)?.cta ?? a.t : a.t);
  const aar = aarFor(apt);
  const hour0 = Math.floor(now / 3600e3) * 3600e3;
  if (F.track) F.off = -1;
  const T0 = hour0 + F.off * 3600e3;
  const PX = 7;
  const vis = [...pool.filter(shown)];
  // ----- Time line: 4 hour columns + CNX.
  const cols = [0, 1, 2, 3].map((h) => {
    const t0 = T0 + h * 3600e3;
    const inCol = vis.filter((a) => timeOf(a) >= t0 && timeOf(a) < t0 + 3600e3);
    const byMin = {};
    const place = (m) => (byMin[m] = (byMin[m] || 0) + 1) - 1;
    const marks = inCol.map((a) => {
      const m = Math.floor((timeOf(a) - t0) / 60e3);
      const k = place(m);
      const r = ctaBy.get(a.cs);
      const st = fsmStatusOf(a, ctaBy);
      const cls = a.kind === "done" ? "done" : a.kind === "dep" ? "dep" : st === "CONTROLLED" ? "ctl" : a.active ? "" : "prop";
      const tip = `${a.cs} ${a.f.type || ""} ${a.kind === "dep" ? `DEP to ${a.f.arr} ETD ${zTime(a.t)}` : `${a.dep} \u2192 ${apt} ${a.kind === "done" ? "ARRIVED " + zTime(a.t) : "ETA " + zTime(a.eta)}`} ${a.key}${r && r.delayMin ? ` CTA ${zTime(r.cta)} +${r.delayMin}` : ""}`;
      return `<div class="fsmMark ${cls}${R.fsmSel === a.cs ? " sel" : ""}" data-cs="${esc(a.cs)}" title="${esc(tip)}" style="top:${m * PX + 1}px;left:${24 + (k % 6) * 11}px;--c:${colorOf(a.key)}"></div>`;
    });
    if (model && F.openSlots && F.arr) {
      // Slots left open by controlled flights that have since cancelled (timed out or diverted), in that flight's colour.
      for (const r of model.m.flights) {
        const gone = !r.exempt && cnxBy.get(r.cs);
        if (!gone || r.cta < t0 || r.cta >= t0 + 3600e3) continue;
        const m = Math.floor((r.cta - t0) / 60e3);
        const k = place(m);
        marks.push(`<div class="fsmMark slot" title="Open slot ${zTime(r.cta)} (was ${esc(r.cs)}, ${gone.code})" style="top:${m * PX + 1}px;left:${24 + (k % 6) * 11}px;--c:${colorOf(gone.key)}"></div>`);
      }
    }
    if (now >= t0 && now < t0 + 3600e3) marks.push(`<div class="fsmNow" style="top:${((now - t0) / 60e3) * PX - 6}px" title="Current time ${CC.fmtZ(now)}">&#10148;</div>`);
    const ticks = Array.from({ length: 12 }, (_, i) => `<div class="fsmTick" style="top:${i * 5 * PX - 4}px">${String(i * 5).padStart(2, "0")} -</div>`).join("");
    const nArr = inCol.filter((x) => x.kind !== "dep").length;
    return {
      head: `${String(new Date(t0).getUTCDate()).padStart(2, "0")}/${CC.fmtZ(t0).slice(0, 4)}`,
      sub: `${nArr}/${aar || "--"}${F.dep ? ` <span title="departures">+${inCol.filter((x) => x.kind === "dep").length}d</span>` : ""}`,
      over: aar && nArr > aar,
      html: `<div class="fsmCol" style="height:${60 * PX + 4}px">${ticks}${marks.join("")}</div>`,
    };
  });
  const cnxVis = cnx.filter((x) => keyShown(x.key));
  const cnxCol = F.showCnx
    ? `<div class="fsmCol fsmCnx" style="height:${60 * PX + 4}px">${cnxVis.slice(0, 40).map((x, i) => `<div class="fsmMark cnx${R.fsmSel === x.cs ? " sel" : ""}" data-cs="${esc(x.cs)}" title="${esc(`${x.cs} ${x.dep} \u2192 ${apt} ${x.code === "DV" ? "destination changed (DV)" : "left the network or prefile removed (TO)"} ETA was ${zTime(x.t)}`)}" style="top:${4 + i * 10}px;left:15px;--c:${colorOf(x.key)}"></div>`).join("")}</div>`
    : `<div class="fsmCol fsmCnx" style="height:${60 * PX + 4}px"></div>`;
  // ----- Demand graph.
  const binMin = F.bin;
  const gStart = F.track ? hour0 - (binMin === 60 ? 3600e3 : 0) : T0;
  const nBins = binMin === 60 ? 10 : 16;
  const binOf = (t) => Math.floor((t - gStart) / (binMin * 60e3));
  const bins = Array.from({ length: nBins }, (_, i) => ({ t: gStart + i * binMin * 60e3, arr: {}, dep: {}, na: 0, nd: 0, cnx: 0 }));
  for (const x of vis) {
    const i = binOf(timeOf(x));
    if (i < 0 || i >= nBins) continue;
    const side = x.kind === "dep" ? "dep" : "arr";
    bins[i][side][x.key] = (bins[i][side][x.key] || 0) + 1;
    bins[i][side === "dep" ? "nd" : "na"]++;
  }
  if (F.showCnx) for (const x of cnxVis) { const i = binOf(x.t); if (i >= 0 && i < nBins) bins[i].cnx++; }
  // Arrivals the feed doesn't show yet (pilots not connected), from past events: an outlined part on top of each bar.
  const exp = F.arr && F.expected
    ? DF.expectedUnseen(arrs.map((a) => ({ t: timeOf(a), connected: !a.f.prefile })), { now, start: gStart, binMin, nBins })
    : { expected: new Array(nBins).fill(0), floorFrom: -1 };
  const rate = aar ? (aar * binMin) / 60 : 0;
  const stack = F.stackDep || !F.arr;
  const peak = Math.max(...bins.map((bn, i) => (stack ? bn.na + bn.nd : Math.max(bn.na, bn.nd)) + bn.cnx + exp.expected[i]), 1);
  const maxY = F.scale === "aar" ? Math.max(10, Math.ceil((rate + 4) / 5) * 5, peak) : Math.max(5, Math.ceil((peak * 1.25) / 5) * 5);
  const W = 470, H = 222, x0 = 30, y0 = 10, gw = W - x0 - 30, gh = H - y0 - 46;
  const yy = (v) => y0 + gh - (Math.min(v, maxY) / maxY) * gh;
  const bw = gw / nBins;
  let svg = `<svg width="${W}" height="${H}" style="background:#fff;display:block">`;
  svg += `<rect x="${x0}" y="${y0}" width="${gw}" height="${gh}" fill="#d8d8d8"/>`;
  const stepY = maxY > 100 ? 25 : maxY > 50 ? 10 : maxY > 20 ? 5 : maxY > 10 ? 2 : 1;
  for (let v = 0; v <= maxY; v += stepY) svg += `<line x1="${x0}" x2="${x0 + gw}" y1="${yy(v)}" y2="${yy(v)}" stroke="#bbb"/><text x="${x0 - 3}" y="${yy(v) + 3}" font-size="9" text-anchor="end">${v}</text><text x="${x0 + gw + 3}" y="${yy(v) + 3}" font-size="9">${v}</text>`;
  const stackRects = (x, w, parts, acc0, dim) => {
    let acc = acc0;
    for (const k of keys) {
      const n = parts[k];
      if (!n) continue;
      svg += `<rect x="${x}" y="${yy(acc + n)}" width="${w}" height="${Math.max(0, yy(acc) - yy(acc + n))}" fill="${colorOf(k)}" stroke="#000" stroke-width=".5"${dim ? ' fill-opacity=".55"' : ""}><title>${esc(k)}: ${n}</title></rect>`;
      acc += n;
    }
    return acc;
  };
  bins.forEach((bn, i) => {
    const x = x0 + i * bw + 3, w = bw - 6;
    let topV;
    if (stack) {
      const a = stackRects(x, w, bn.arr, 0, false);
      if (F.dep && bn.nd) svg += `<rect x="${x}" y="${yy(a + bn.nd)}" width="${w}" height="${yy(a) - yy(a + bn.nd)}" fill="url(#fsm-dep)" stroke="#000" stroke-width=".5"><title>Departures: ${bn.nd}</title></rect>`;
      topV = a + (F.dep ? bn.nd : 0);
    } else {
      const a = stackRects(x, w / 2, bn.arr, 0, false);
      const d = stackRects(x + w / 2, w / 2, bn.dep, 0, true);
      topV = Math.max(a, d);
    }
    if (bn.cnx) { svg += `<rect x="${x}" y="${yy(topV + bn.cnx)}" width="${w}" height="${yy(topV) - yy(topV + bn.cnx)}" fill="#fff" stroke="#000" stroke-dasharray="2 2"><title>CNX: ${bn.cnx}</title></rect>`; topV += bn.cnx; }
    const ex = exp.expected[i];
    if (ex >= 0.5) {
      const ew = stack ? w : w / 2, fl = exp.floorFrom >= 0 && i >= exp.floorFrom;
      const base = stack ? topV : bn.na;
      svg += `<rect x="${x}" y="${yy(base + ex)}" width="${ew}" height="${yy(base) - yy(base + ex)}" fill="none" stroke="#1a4fd6" stroke-width="1.2" stroke-dasharray="${fl ? "1 2" : "4 2"}"><title>${esc(DF.expectedTip(ex, fl))}</title></rect>`;
      if (stack) topV += ex;
    }
    if (F.values && topV) svg += `<text x="${x + w / 2}" y="${yy(topV) - 2}" font-size="9" text-anchor="middle">${stack ? bn.na + bn.nd : `${bn.na}/${bn.nd}`}</text>`;
    const lbl = CC.fmtZ(bn.t).slice(0, 4);
    if (binMin === 60 || i % 2 === 0) svg += `<text transform="translate(${x + w / 2 + 3},${y0 + gh + 26}) rotate(-90)" font-size="9" font-weight="bold">${lbl}</text>`;
  });
  svg += `<defs><pattern id="fsm-dep" width="5" height="5" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="5" height="5" fill="#9a9a9a"/><line x1="0" y1="0" x2="0" y2="5" stroke="#555" stroke-width="1.5"/></pattern></defs>`;
  if (F.track) {
    const nowX = x0 + ((now - gStart) / (binMin * 60e3)) * bw;
    if (nowX >= x0 && nowX <= x0 + gw) svg += `<line x1="${nowX}" x2="${nowX}" y1="${y0}" y2="${y0 + gh}" stroke="#e07000" stroke-width="2.5"><title>Current time ${CC.fmtZ(now)}</title></line>`;
  }
  if (rate) {
    if (rate <= maxY) svg += `<line x1="${x0}" x2="${x0 + gw}" y1="${yy(rate)}" y2="${yy(rate)}" stroke="#fff" stroke-width="2.5"/><line x1="${x0}" x2="${x0 + gw}" y1="${yy(rate)}" y2="${yy(rate)}" stroke="#000" stroke-width=".6"/>`;
    svg += `<text x="${x0 + gw - 2}" y="${rate <= maxY ? yy(rate) - 3 : y0 + 10}" font-size="9" text-anchor="end" font-weight="bold">${rate <= maxY ? "" : "\u2191 "}AAR ${aar}${binMin === 15 ? ` (${Math.round(rate * 10) / 10}/15 min)` : ""}</text>`;
  }
  svg += `<text x="${x0 + gw / 2}" y="${H - 1}" font-size="10" text-anchor="middle" font-weight="bold">Time in ${binMin}-Minute Increments</text>`;
  svg += `<text transform="translate(10,${y0 + gh / 2}) rotate(-90)" font-size="10" text-anchor="middle" font-weight="bold">Demand</text>`;
  svg += `</svg>`;
  // ----- Flight information.
  const sel = R.fsmSel && ([...all, ...landed, ...cnx].find((a) => a.cs === R.fsmSel));
  const selR = sel && ctaBy.get(sel.cs);
  const gsSet = new Set(groundStops().map((g) => g.airport));
  localActive("gs").forEach((a) => gsSet.add(a.apt));
  const code = (c, on, tip) => `<span class="fcode${on ? " on" : ""}" title="${esc(tip)}">${c}</span>`;
  let info;
  if (sel) {
    const f = sel.f;
    const status = sel.kind === "done" ? "Arrived" : sel.kind === "cnx" ? (sel.code === "DV" ? "Diverted / amended" : "Timed out") : sel.kind === "dep" ? (sel.edct ? "Controlled (EDCT)" : sel.cfr ? "Call for release (FCA)" : "Scheduled departure") : fsmStatusOf(sel, ctaBy) === "CONTROLLED" ? "Controlled" : selR?.exempt ? "Exempt" : sel.active ? "Active" : "Proposed";
    const ete = sel.eta && (sel.etd || sel.active) ? Math.round((sel.eta - (sel.etd || now)) / 60e3) : null;
    const isGdp = !!(selR && !selR.exempt && selR.delayMin > 0) || !!sel.edct;
    info = `<div class="fiRow"><b>Flight Id: ${esc(sel.cs)}</b><span>${esc(f.type || "")}</span><button class="btn" id="fsmDet">Flt Details</button></div>
      <div>Status: <b>${status}</b></div>
      <div class="fiGrid"><span>Orig: ${esc(f.dep || "----")}(${esc(artccOf(f.dep) || "---")})</span><span>Dest: ${esc(f.arr || "----")}(${esc(artccOf(f.arr) || "---")})</span>
      <span>ETD: ${zTime(sel.etd)}</span><span>ETA: ${zTime(sel.eta)}</span>
      <span>ETE: ${ete != null ? `${Math.floor(ete / 60)}:${String(ete % 60).padStart(2, "0")}` : "---"}</span><span>Fix: ${esc(sel.kind === "dep" ? CC.departureFixOf(f.route, CC.normApt(f.dep)) : CC.arrivalFixOf(f.route, CC.normApt(f.arr)))}</span>
      <span>CTD: ${zTime(selR && !selR.exempt ? selR.edct : sel.edct)}</span><span>CTA: ${zTime(selR && !selR.exempt ? selR.cta : null)}</span></div>
      ${sel.cfr ? `<div>CFR: <b>${zTime(sel.cfr.t)}</b> (${esc(sel.cfr.fca)}, issued in IDST; not an EDCT)</div>` : ""}
      <div>Delay: ${selR ? `<b>${selR.delayMin}</b> min ` : ""}${code("AL", false, "Airline delay (not available on VATSIM)")}${code("GDP", isGdp, "Ground delay program: an EDCT, or controlled in the model here")}${code("FA", false, "Flow action (not used)")}${code("GS", gsSet.has(apt), "Ground stop at this airport")}${code("TO", false, "Timed out")}</div>
      <div>Cancel: ${code("SI", false, "Substitution (not used)")}${code("FX", false, "Cancelled by the operator (not available)")}${code("RZ", false, "Flight plan removed (not available)")}${code("RS", false, "Rescheduled (not used)")}${code("TO", sel.code === "TO", "Timed out: left the network or prefile removed")}${code("DV", sel.code === "DV", "Diverted: destination changed")}${code("ID", false, "Callsign changed (not detectable)")}</div>`;
  } else {
    info = `<div class="fiRow"><b>Flight Id: NONE</b><span>--/--/--</span><span>--:--Z</span><button class="btn" disabled>Flt Details</button></div>
      <div>Status: Normal</div>
      <div class="fiGrid"><span>Orig: ---(---)/-----</span><span>Dest: ${esc(apt.replace(/^K/, ""))}(${esc(artccOf(apt) || "---")})</span><span>ETD: ---/----</span><span>ETA: ---/----</span><span>CTD: --/----</span><span>CTA: --/----</span></div>
      <div>Delay: ${["AL", "GDP", "FA", "GS", "TO"].map((c) => code(c, c === "GS" && gsSet.has(apt), "")).join("")}</div>
      <div>Cancel: ${["SI", "FX", "RZ", "RS", "TO", "DV", "ID"].map((c) => code(c, false, "")).join("")}</div>`;
  }
  const defStart = model ? model.o.start : hour0 + 3600e3;
  const defEnd = model ? model.o.end : hour0 + 4 * 3600e3;
  const otherShown = !F.hide.includes("\u0000OTHER");
  const menus = fsmMenus(apt);
  const keyBoxes = top.map((k) => `<label style="color:${colorOf(k)}" title="${counts[k]} flights"><input type="checkbox" data-k="${esc(k)}"${keyShown(k) ? " checked" : ""}><span class="sw" style="background:${colorOf(k)}"></span>${esc(k)}</label>`).join("")
    + (keys.length > top.length ? `<label><input type="checkbox" data-k="\u0000OTHER"${otherShown ? " checked" : ""}><span class="sw" style="background:${FIX_COLORS[FIX_COLORS.length - 1]}"></span>Other (${keys.length - top.length})</label>` : "");
  const modeLabel = FSM_COLOR_MODES.find(([v]) => v === F.color)?.[1] || "";
  b.innerHTML = `${winMenuHtml("fsm", menus)}
    <div class="fsmTop">
      <div class="fsmApt"><input class="f y" id="fsmApt" value="${esc(apt.replace(/^K/, ""))}"><span>${CC.mmddyyyy(now)}</span><span class="fsmClock">${CC.fmtZ(now)}</span></div>
      <div class="fsmOpts">
        <label><input type="checkbox" id="fsmArr"${F.arr ? " checked" : ""}> Arrivals</label>
        <label><input type="checkbox" id="fsmSlots"${F.openSlots ? " checked" : ""}> Open Slots In Carrier Color</label>
        <label><input type="checkbox" id="fsmDep"${F.dep ? " checked" : ""}> Departures</label>
        <span title="Slot substitution between flights of the same carrier is not modelled">Subs: <b>OFF</b></span>
        <span>Taxi (min): <input class="f" id="fsmTaxi" value="${F.taxi}" style="width:32px"></span>
        <span>AAR: <input class="f" id="fsmAar" value="${aar || ""}" style="width:40px" title="Arrival rate used by FSM, Monitor/Alert and Airport Status (blank: program or default)"></span>
        <span>GMT Time: <b>${CC.mmddyyyy(now)} ${CC.fmtZ(now).slice(0, 2)}:${CC.fmtZ(now).slice(2, 4)}Z</b></span>
      </div>
    </div>
    <div class="fsmKeys"><b>Color by ${esc(modeLabel)}</b> <label><input type="checkbox" id="fsmAll"${!F.hide.length ? " checked" : ""}> All</label> ${keyBoxes || '<span class="muted">no flights</span>'}
      <span class="muted fsmSym">&#9670; active &#9632; proposed &#9679; controlled &#9650; departure &#9671; arrived &#9633; open slot (cancelled)</span></div>
    <div class="fsm">
      <div class="fsmTL">
        <div class="fsmTLbar"><label><input type="checkbox" id="fsmTrack"${F.track ? " checked" : ""}> Track Time</label><span><button class="wbtn" id="fsmPrev" title="Back one hour">&#9664;</button><button class="wbtn" id="fsmNext" title="Forward one hour">&#9654;</button></span><label>CNX <input type="checkbox" id="fsmCnx"${F.showCnx ? " checked" : ""}> Show</label></div>
        <div class="fsmHead">${cols.map((c) => `<div>${c.head}<br><span class="${c.over ? "over" : ""}" style="font-weight:normal">${c.sub}</span></div>`).join("")}<div>CNX<br><span style="font-weight:normal">${cnxVis.length}</span></div></div>
        <div class="fsmCols">${cols.map((c) => c.html).join("")}${cnxCol}</div></div>
      <div>
        <div class="sunk" style="padding:2px"><div class="small fsmGh"><b>${esc(apt.replace(/^K/, ""))} ${CC.mmddyyyy(now)} ${CC.fmtZ(now)}</b> &middot; Current demand (${stack ? "stacked" : "side by side"} by ${esc(modeLabel.toLowerCase())}${F.dep ? (stack ? ", departures hatched on top" : ", departures right") : ""})${model ? " &middot; <b>with modelled GDP</b>" : ""}</div>${svg}</div>
        <div class="sunk fsmInfo">${info}</div>
        <div style="margin-top:4px;border:1px solid #888;padding:4px">
          <b>GDP modelling (ration by schedule)</b>
          <div class="row small">Rate <input class="f" id="gRate" value="${model ? model.o.aar : Math.max(1, Math.round((aar || 30) * 0.75))}" style="width:40px">
            Start <input class="f" id="gStart" value="${hhmmInput(defStart)}" style="width:46px" title="HHMM UTC">
            End <input class="f" id="gEnd" value="${hhmmInput(defEnd)}" style="width:46px" title="HHMM UTC">
            Scope <select class="f" id="gScope">${[["all", "All"], ["tier1", "Tier 1"], ["dist", "Distance"]].map(([v, l]) => `<option value="${v}"${model?.o.scopeMode === v ? " selected" : ""}>${l}</option>`).join("")}</select>
            <input class="f" id="gDist" value="${model?.o.dist || 1000}" style="width:46px" title="Distance (nm) for a distance scope">nm</div>
          <div class="row small">Reason <select class="f" id="gReason">${REASONS.map((r) => `<option${model?.o.reason === r ? " selected" : ""}>${r}</option>`).join("")}</select>
            ${runningGdp(apt) ? `<label class="small" title="Flights that already have an EDCT keep it; only a flight that missed its window is re-rationed. Untick to re-ration everyone (changed EDCTs show red in the EDCT list)."><input type="checkbox" id="gKeep"${model?.o.keep === false ? "" : " checked"}>Keep issued EDCTs</label>` : ""}
            <button class="btn" id="gRun">Model</button>${model ? '<button class="btn" id="gClear">Clear</button>' : ""}</div>
          ${model ? `<div class="small" style="margin:3px 0"><b>Controlled ${model.m.controlled}</b> &middot; Exempt ${model.m.exempt} &middot; <b>Max ${model.m.maxDelayMin}</b> &middot; Avg ${model.m.avgDelayMin} &middot; Total ${model.m.totalDelayMin} min &middot; Unused slots ${model.m.openSlots.length} &middot; Scope: ${esc(model.o.scopeText)}</div>
            <div style="max-height:150px;overflow:auto"><table class="grid"><thead><tr><th>ACID</th><th>ORIG</th><th>ETD</th><th>EDCT</th><th>ETA</th><th>CTA</th><th>DLA</th></tr></thead><tbody>
            ${model.m.flights.map((r) => `<tr data-cs="${esc(r.cs)}"><td>${esc(r.cs)}</td><td>${esc(r.dep)}</td><td>${zTime(r.etd)}</td><td>${r.exempt ? (r.active ? "AIR" : "EXEMPT") : zTime(r.edct) + (r.locked ? " \u{1F512}" : "")}</td><td>${zTime(r.eta)}</td><td>${zTime(r.cta)}</td><td class="num">${r.delayMin}</td></tr>`).join("")}</tbody></table></div>
            ${model.lk?.prev ? `<div class="small">${Object.keys(model.lk.locked).length} issued EDCT(s) locked (\u{1F512})${model.lk.missed.length ? ` &middot; <b style="color:#c00000">${model.lk.missed.length} missed their window and are re-rationed: ${esc(model.lk.missed.join(", "))}</b>` : ""}</div>` : ""}
            <div class="row"><button class="btn" id="gProp">Proposed GDP advisory</button><button class="btn" id="gAct">Actual GDP advisory</button><span class="small ${issueBlock(apt) ? "" : "muted"}">${R.cc.ok ? (issueBlock(apt) ? esc(issueBlock(apt)) : "Proposed: advisory only. Actual: publishes the EDCTs to all of VATFLOW.") : "Model only: nothing is sent (the hub doesn't hold advisories yet)."}</span></div>` : `<div class="hint">Model a program rate over a window: proposed flights get the first free arrival slot at or after their ETA, and their departure moves by the same delay. Airborne flights and flights outside the scope are exempt. Modelling sends nothing; an actual GDP advisory publishes the EDCTs. FCA call-for-release (CFR) times are a separate system, issued in IDST.</div>`}
        </div>
      </div>
    </div>`;
  setTitle("fsm", `${CC.fmtZ(now).slice(0, 2)}:${CC.fmtZ(now).slice(2, 4)} ${apt.replace(/^K/, "")} (Live Monitor Mode) \u2014 Flight Schedule Monitor`);
  bindWinMenu(b, "fsm", menus, renderFsm);
  const rer = () => { save(); renderFsm(); if (isOpen("fsmRpt")) renderFsmReport(); };
  const go = () => openFsmQuick($("#fsmApt", b).value);
  $("#fsmApt", b).onkeydown = (e) => { if (e.key === "Enter") go(); };
  $("#fsmApt", b).onchange = go;
  $("#fsmArr", b).onchange = (e) => { F.arr = e.target.checked; rer(); };
  $("#fsmDep", b).onchange = (e) => { F.dep = e.target.checked; rer(); };
  $("#fsmSlots", b).onchange = (e) => { F.openSlots = e.target.checked; rer(); };
  $("#fsmCnx", b).onchange = (e) => { F.showCnx = e.target.checked; rer(); };
  $("#fsmTrack", b).onchange = (e) => { F.track = e.target.checked; F.off = -1; rer(); };
  $("#fsmPrev", b).onclick = () => { F.track = false; F.off--; rer(); };
  $("#fsmNext", b).onclick = () => { F.track = false; F.off++; rer(); };
  $("#fsmTaxi", b).onchange = (e) => { const v = +e.target.value; if (v >= 0 && v <= 90) F.taxi = Math.round(v); rer(); };
  $("#fsmAll", b).onchange = (e) => { F.hide = e.target.checked ? [] : [...top, ...(keys.length > top.length ? ["\u0000OTHER"] : [])]; rer(); };
  b.querySelectorAll(".fsmKeys input[data-k]").forEach((cb) => (cb.onchange = () => {
    const k = cb.dataset.k;
    F.hide = cb.checked ? F.hide.filter((x) => x !== k) : [...F.hide, k];
    rer();
  }));
  $("#fsmAar", b).onchange = (e) => {
    const v = +e.target.value;
    if (v > 0) S.aars[apt] = Math.round(v); else delete S.aars[apt];
    save();
    computeAlerts(R.lastNow);
    renderOpenWins();
    drawStatusDots();
  };
  if ($("#fsmDet", b)) $("#fsmDet", b).onclick = () => { const f = R.byCs.get(R.fsmSel); if (f) selectFlight(f.cs, f.lat != null); else toast("That flight is no longer in the feed"); };
  b.querySelectorAll(".fsmMark[data-cs], tr[data-cs]").forEach((m) => (m.onclick = () => {
    R.fsmSel = m.dataset.cs;
    renderFsm();
    const f = R.byCs.get(m.dataset.cs);
    if (f && f.lat != null) { R.sel = f.cs; drawSelRoute(); drawAircraft(); }
  }));
  $("#gRun", b).onclick = () => runGdpModel(apt, arrs);
  if ($("#gClear", b)) $("#gClear", b).onclick = () => { R.fsmModel = null; renderFsm(); };
  // Model again from the current feed first, so the EDCTs are fresh when they are issued.
  if ($("#gProp", b)) $("#gProp", b).onclick = () => { runGdpModel(apt, arrs); issueGdpAdvisory(true); };
  if ($("#gAct", b)) $("#gAct", b).onclick = () => { runGdpModel(apt, arrs); issueGdpAdvisory(false); };
}

/* FSM reports */
function openFsmReport(kind) {
  R.fsmRpt = kind;
  setTimeout(() => openWin("fsmRpt"), 0);
}
function renderFsmReport() {
  const b = body("fsmRpt");
  const apt = S.fsmApt;
  const kind = R.fsmRpt || "flights";
  const model = R.fsmModel && R.fsmModel.apt === apt ? R.fsmModel : null;
  const ctaBy = new Map((model ? model.m.flights : []).map((r) => [r.cs, r]));
  const items = fsmItems(apt).filter((x) => (x.kind === "dep" ? S.fsm.dep : S.fsm.arr));
  items.forEach((x) => (x.key = fsmKeyOf(x, ctaBy)));
  const tabs = [["flights", "Flight List"], ["keys", "Count by Key"], ["carrier", "Carriers"], ["cnx", "CNX"], ["gdp", "GDP Delays"]];
  let html;
  if (kind === "flights") {
    html = `<table class="grid"><thead><tr><th>ACID</th><th>TYPE</th><th>A/D</th><th>ORIG</th><th>DEST</th><th>ETD</th><th>ETA</th><th>KEY</th><th>STATUS</th><th>CTD</th><th>CTA</th><th>DLA</th><th>CFR</th></tr></thead><tbody>
      ${items.map((x) => { const r = ctaBy.get(x.cs); const ctl = r && !r.exempt; return `<tr data-cs="${esc(x.cs)}"><td><b>${esc(x.cs)}</b></td><td>${esc(x.f.type)}</td><td>${x.kind === "dep" ? "D" : "A"}</td><td>${esc(x.f.dep)}</td><td>${esc(x.f.arr)}</td><td>${zTime(x.etd)}</td><td>${zTime(x.eta)}</td><td>${esc(x.key)}</td><td>${fsmStatusOf(x, ctaBy)}</td><td>${zTime(ctl ? r.edct : x.edct)}</td><td>${zTime(ctl ? r.cta : null)}</td><td class="num">${ctl ? r.delayMin : ""}</td><td>${x.cfr ? zTime(x.cfr.t) : ""}</td></tr>`; }).join("") || '<tr><td colspan="13" class="muted">No flights</td></tr>'}</tbody></table>`;
  } else if (kind === "keys" || kind === "carrier") {
    const keyOf = kind === "carrier" ? (x) => CC.carrierOf(x.cs) : (x) => x.key;
    const hour0 = Math.floor(Date.now() / 3600e3) * 3600e3;
    const hrs = [0, 1, 2, 3, 4, 5].map((h) => hour0 + h * 3600e3);
    const tab = {};
    for (const x of items) {
      const k = keyOf(x);
      const i = Math.floor((x.t - hour0) / 3600e3);
      const row = (tab[k] ||= { n: 0, h: new Array(6).fill(0), air: 0 });
      row.n++;
      if (x.active) row.air++;
      if (i >= 0 && i < 6) row.h[i]++;
    }
    const rows = Object.entries(tab).sort((a, c) => c[1].n - a[1].n);
    html = `<table class="grid"><thead><tr><th>${kind === "carrier" ? "CARRIER" : "KEY"}</th><th>TOTAL</th><th>ACTIVE</th>${hrs.map((t) => `<th>${CC.fmtZ(t).slice(0, 4)}</th>`).join("")}</tr></thead><tbody>
      ${rows.map(([k, r]) => `<tr><td><b>${esc(k)}</b></td><td class="num">${r.n}</td><td class="num">${r.air}</td>${r.h.map((n) => `<td class="num">${n || ""}</td>`).join("")}</tr>`).join("") || '<tr><td colspan="9" class="muted">No flights</td></tr>'}</tbody></table>`;
  } else if (kind === "cnx") {
    const list = R.cnx.filter((x) => x.apt === apt);
    html = `<table class="grid"><thead><tr><th>ACID</th><th>ORIG</th><th>CODE</th><th>ETA WAS</th><th>NOTED</th></tr></thead><tbody>
      ${list.map((x) => `<tr><td><b>${esc(x.cs)}</b></td><td>${esc(x.f.dep)}</td><td>${x.code}</td><td>${zTime(x.t)}</td><td>${zTime(x.at)}</td></tr>`).join("") || '<tr><td colspan="5" class="muted">None since this page was opened</td></tr>'}</tbody></table>
      <div class="hint">TO: the flight left the network or its prefile was removed before it landed. DV: its destination changed away from ${esc(apt)}. Kept for 6 hours while this page stays open.</div>`;
  } else {
    html = model
      ? `<div class="small"><b>${esc(apt)}</b> rate ${model.o.aar} ${zTime(model.o.start)}\u2013${zTime(model.o.end)} &middot; scope ${esc(model.o.scopeText)}</div>
        <table class="grid"><thead><tr><th>ACID</th><th>ORIG</th><th>CENTER</th><th>ETD</th><th>EDCT</th><th>ETA</th><th>CTA</th><th>DLA</th></tr></thead><tbody>
        ${model.m.flights.filter((r) => !r.exempt).map((r) => `<tr data-cs="${esc(r.cs)}"><td><b>${esc(r.cs)}</b></td><td>${esc(r.dep)}</td><td>${esc(r.depCenter || "")}</td><td>${zTime(r.etd)}</td><td>${zTime(r.edct)}</td><td>${zTime(r.eta)}</td><td>${zTime(r.cta)}</td><td class="num">${r.delayMin}</td></tr>`).join("") || '<tr><td colspan="8" class="muted">No controlled flights</td></tr>'}</tbody></table>`
      : `<div class="hint">Run a GDP model in the FSM first.</div>`;
  }
  b.innerHTML = `<div class="row">${tabs.map(([k, l]) => `<button class="btn${k === kind ? " on" : ""}" data-t="${k}">${l}</button>`).join("")}</div>${html}`;
  setTitle("fsmRpt", `FSM Reports \u2014 ${apt.replace(/^K/, "")} \u2014 ${tabs.find(([k]) => k === kind)[1]}`);
  b.querySelectorAll("button[data-t]").forEach((x) => (x.onclick = () => { R.fsmRpt = x.dataset.t; renderFsmReport(); }));
  b.querySelectorAll("tr[data-cs]").forEach((tr) => (tr.onclick = () => { R.fsmSel = tr.dataset.cs; if (isOpen("fsm")) renderFsm(); }));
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
  // The GDP's departure estimate has no taxi time (gdpDepartureTime); the ETA moves with it.
  const gArrs = arrs.map((x) => {
    if (x.active || !x.f) return x;
    const etd = CC.gdpDepartureTime(x.f, now);
    return { ...x, etd, eta: x.eta + (etd - (x.etd ?? etd)) };
  });
  const keep = $("#gKeep", b) ? $("#gKeep", b).checked : true;
  const lk = gdpLocks(apt, now, keep);
  const m = CC.modelGdp(gArrs, { aar, start, end, now, scope, minDelayMin: GDP_MIN_DELAY_MIN, locked: lk.locked });
  R.fsmModel = { apt, m, lk, o: { aar, start, end, scopeMode, dist, scopeText, reason: $("#gReason", b).value, artcc: center, keep } };
  renderFsm();
}
/** The actual GDP running for an airport (shared list), or null. */
function runningGdp(apt, now = Date.now()) {
  return advisories().find((a) => a.kind === "gdp" && !a.proposed && a.apt === apt && advRunning(a, now)) || null;
}
/**
 * EDCTs of the running GDP that a revision keeps (locked): all of them, except a flight
 * still on the ground after its EDCT window closed (it has to be re-rationed).
 * keep=false re-rations everyone. Returns {prev, locked: {cs: ms}, missed: [cs]}.
 */
function gdpLocks(apt, now, keep = true) {
  const prev = runningGdp(apt, now);
  const locked = {}, missed = [];
  if (!prev || !prev.edcts) return { prev, locked, missed };
  for (const [cs, t] of Object.entries(prev.edcts)) {
    const f = R.byCs.get(cs);
    if (f && !f.air && +t + 5 * 60e3 < now) { missed.push(cs); continue; }
    if (keep) locked[cs] = +t;
  }
  return { prev, locked, missed };
}
/** GDP delays under this are not assigned: they are inside the EDCT compliance window (±5 min) anyway. */
const GDP_MIN_DELAY_MIN = 5;
function issueGdpAdvisory(proposed) {
  const md = R.fsmModel;
  if (!md) return;
  const block = issueBlock(md.apt);
  if (block) { toast(block); return; }
  const now = Date.now();
  // Controlled flights not yet airborne get their EDCT; an actual GDP publishes them to all of VATFLOW.
  const edcts = {}, dla = {}, revised = {};
  const prev = proposed ? null : md.lk?.prev || null;
  // Locked EDCTs stay exactly as issued, also for flights outside this model's window.
  for (const [cs, t] of Object.entries(md.lk?.locked || {})) {
    if (proposed) break;
    edcts[cs] = t;
    dla[cs] = prev?.dla?.[cs] ?? md.m.flights.find((r) => r.cs === cs)?.delayMin ?? 0;
  }
  // A flight the program doesn't delay keeps its own departure time: no EDCT for it.
  for (const r of md.m.flights) {
    if (r.locked || r.exempt || r.active || r.edct == null || r.delayMin < 1) continue;
    edcts[r.cs] = Math.round(r.edct / 60e3) * 60e3;
    dla[r.cs] = r.delayMin;
  }
  // An EDCT that changes is flagged (kept through later revisions while it stays the same).
  for (const [cs, t] of Object.entries(prev?.edcts || {})) {
    if (edcts[cs] == null) continue;
    if (edcts[cs] !== +t) revised[cs] = +t;
    else if (prev.revised?.[cs] != null) revised[cs] = +prev.revised[cs];
  }
  const nRev = Object.keys(revised).filter((cs) => edcts[cs] !== prev?.edcts?.[cs]).length;
  const n = Object.keys(edcts).length;
  if (!proposed && R.cc.ok && !confirm(`Issue the ${md.apt.replace(/^K/, "")} GDP to all of VATFLOW?\n\n${n ? "" : "Demand is under this rate: no flight is delayed, so the GDP will show in the OIS but publish NO EDCTs. Lower the rate to meter traffic.\n\n"}${n} EDCT${n === 1 ? "" : "s"} will be published (controlled flights with a delay; the rest keep their own departure times).${prev ? `\n${Object.keys(md.lk.locked).length} EDCT(s) already issued are kept unchanged.` : ""}${nRev ? `\n${nRev} issued EDCT(s) CHANGE (shown red in the EDCT list)${md.lk.missed.length ? `: ${md.lk.missed.join(", ")} missed their window` : ""}.` : ""}\n\nEveryone (Command Center, Airport TMU, pilot pages) will see them.${advisories().some((a) => a.kind === "gdp" && !a.proposed && a.apt === md.apt && advRunning(a, now)) ? "\n\nThis replaces the GDP running now." : ""}`)) return;
  const num = CC.nextAdvisoryNumber(advisories(), now);
  const text = CC.gdpAdvisory(md.m, { num, airport: md.apt, artcc: md.o.artcc, now, aar: md.o.aar, start: md.o.start, end: md.o.end, scopeText: md.o.scopeText, reason: md.o.reason, proposed, remarks: proposed ? "MODELLED IN VATFLOW COMMAND CENTER" : "" });
  addAdvisory({ num, kind: "gdp", proposed, apt: md.apt, until: md.o.end, title: `${md.apt.replace(/^K/, "")} ${proposed ? "PROPOSED " : ""}GDP`, text,
    gdp: { aar: md.o.aar, start: md.o.start, end: md.o.end, max: md.m.maxDelayMin, avg: md.m.avgDelayMin, scope: md.o.scopeText, reason: md.o.reason },
    ...(proposed ? {} : { edcts, dla, revised }) });
}

/* ---------------------------------------------------------------- EDCT / CFR lists */

/*
 * Two different systems, kept apart:
 *  - EDCT: Expect Departure Clearance Time from a ground delay program (GDP), read from the VATFLOW hub.
 *  - CFR: Call For Release time from an FCA, issued in IDST. The Command Center only shows it.
 */
function openRelList(tab) {
  R.relTab = tab;
  openWin("relList");
}
/**
 * An EDCT's delay in minutes: what the GDP assigned (kept with the advisory), else the EDCT
 * against the flight's departure estimate when the GDP was issued. Not against the P-time:
 * a pilot already late on their P-time is not delayed by the program.
 */
function edctDelayMin(cs, t, f, now) {
  const a = advisories().find((x) => x.kind === "gdp" && !x.proposed && x.edcts && +x.edcts[cs] === +t);
  if (a && a.dla && a.dla[cs] != null) return +a.dla[cs];
  if (!f) return null;
  const at = a ? a.at : now;
  const filed = CC.hhmmToMs(f.deptime, at);
  const base = Math.max(filed ?? at, at);
  return Math.max(0, Math.round((+t - base) / 60e3));
}
/** The EDCT list's empty line: say so when GDPs are running but delay nobody. */
function edctEmptyText() {
  const g = localActive("gdp").filter((a) => !a.proposed);
  if (!g.length) return "No EDCTs: no ground delay program is running.";
  return `No EDCTs: ${g.map((a) => `${esc(a.apt.replace(/^K/, ""))} GDP (${zTime(a.gdp?.start)}–${zTime(a.until)})`).join(", ")} ${g.length > 1 ? "are" : "is"} running, but demand is under the program rate, so no flight is delayed and no EDCTs were issued.`;
}
function edctRows(now) {
  const rows = [];
  for (const k in R.hub.edcts) {
    const e = R.hub.edcts[k];
    if (!e || !e.t) continue;
    const cs = String(e.cs || k).toUpperCase();
    const f = R.byCs.get(cs);
    const etd = f ? CC.hhmmToMs(f.deptime, now) : null;
    const apt = e.gdp || advisories().find((a) => a.kind === "gdp" && !a.proposed && advRunning(a, now) && a.edcts && +a.edcts[cs] === +e.t)?.apt;
    const adv = advisories().find((a) => a.kind === "gdp" && !a.proposed && a.edcts && +a.edcts[cs] === +e.t);
    rows.push({ cs, f, t: +e.t, etd, revisedFrom: adv?.revised?.[cs] ?? null, delayMin: edctDelayMin(cs, e.t, f, now), src: apt ? `GDP ${apt.replace(/^K/, "")}` : "GDP", win: [5, 5] });
  }
  return rows;
}
function cfrRows() {
  const rows = [];
  for (const fca of R.fcas) {
    if (!fca.enabled) continue;
    for (const [cs0, r] of Object.entries(fca.releases || {})) {
      if (!r || !isFinite(r.edctMs)) continue;
      const cs = cs0.toUpperCase();
      rows.push({ cs, f: R.byCs.get(cs), t: +r.edctMs, cta: isFinite(r.ctaMs) ? +r.ctaMs : null, src: fca.name || fca.id, win: [CFR_EARLY_MIN, CFR_LATE_MIN] });
    }
  }
  return rows;
}
const CFR_EARLY_MIN = 2, CFR_LATE_MIN = 1; // VATFLOW FCA compliance window (fca-metering COMPLIANCE_EARLY_MS / LATE_MS)
function renderRelList() {
  const b = body("relList");
  const now = Date.now();
  const tab = R.relTab === "cfr" ? "cfr" : "edct";
  const q = (R.relQ || "").trim().toUpperCase();
  const match = (x) => {
    if (!q) return true;
    const f = x.f;
    const hay = [x.cs, x.src, f?.dep, f?.arr, CC.normApt(f?.dep), CC.normApt(f?.arr), artccOf(f?.dep), artccOf(f?.arr)].filter(Boolean).map((v) => String(v).toUpperCase());
    return q.split(/[\s,]+/).filter(Boolean).every((w) => hay.some((h) => h === w || h === "K" + w || h.startsWith(w)));
  };
  const all = tab === "edct" ? edctRows(now) : cfrRows();
  const rows = all.filter(match).sort((a, c) => a.t - c.t);
  const comp = (x) => {
    if (!x.f) return { code: "GONE", text: "not in the VATSIM feed" };
    return CC.releaseCompliance({ t: x.t, now, air: x.f.air, wheelsUp: R.wheelsUp.get(x.cs) ?? null, earlyMin: x.win[0], lateMin: x.win[1] });
  };
  const cls = { WAITING: "", DUE: "lv-yellow", PAST: "lv-red", COMPLIANT: "lv-green", EARLY: "lv-red", LATE: "lv-red", AIRBORNE: "", GONE: "" };
  const count = (code) => rows.filter((x) => comp(x).code === code).length;
  const head = tab === "edct"
    ? ["ACID", "TYPE", "ORIG", "DEST", "P-TIME", "EDCT", "DLA", "STATUS"]
    : ["ACID", "TYPE", "ORIG", "DEST", "FCA", "CFR", "CTA", "STATUS"];
  const body_ = rows.map((x) => {
    const c = comp(x), f = x.f;
    const mid = tab === "edct"
      ? `<td>${zTime(x.etd)}</td><td><b>${zTime(x.t)}</b>${x.revisedFrom ? ` <span class="small">was ${zTime(x.revisedFrom)}</span>` : ""}</td><td class="num">${x.delayMin ?? ""}</td>`
      : `<td>${esc(x.src)}</td><td><b>${zTime(x.t)}</b></td><td>${zTime(x.cta)}</td>`;
    return `<tr data-cs="${esc(x.cs)}"${x.revisedFrom ? ' class="edctRev" title="EDCT changed after it was issued: tell the pilot"' : ""}><td><b>${esc(x.cs)}</b></td><td>${esc(f?.type || "")}</td><td>${esc(f?.dep || "----")}</td><td>${esc(f?.arr || "----")}</td>${mid}<td><span class="chip ${cls[c.code]}">${c.code}</span> <span class="small">${esc(c.text)}</span></td></tr>`;
  }).join("");
  b.innerHTML = `<div class="row">
      <button class="btn${tab === "edct" ? " on" : ""}" data-t="edct">EDCT (GDP)</button>
      <button class="btn${tab === "cfr" ? " on" : ""}" data-t="cfr">CFR (FCA releases)</button>
      <input class="f" id="relQ" placeholder="Filter: airport, center, callsign${tab === "cfr" ? ", FCA" : ""}" value="${esc(R.relQ || "")}" style="flex:1;min-width:120px">
      <span class="small"><b>${rows.length}</b> flights &middot; ${count("DUE")} due &middot; ${count("PAST")} past window &middot; ${count("COMPLIANT")} compliant${count("EARLY") + count("LATE") ? ` &middot; <b>${count("EARLY") + count("LATE")} non-compliant</b>` : ""}</span></div>
    <table class="grid"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>
    ${body_ || `<tr><td colspan="8" class="muted">${tab === "edct" ? edctEmptyText() : "No CFR times in any active FCA."}</td></tr>`}</tbody></table>
    <div class="hint">${tab === "edct"
      ? "<b>EDCT</b>: Expect Departure Clearance Time from a ground delay program (GDP), read from the VATFLOW hub. Window: 5 minutes before to 5 minutes after. DLA is the delay the GDP assigned: the EDCT against the P-time, or the time the GDP was issued if the P-time had passed (no taxi time: the EDCT applies from clearance). Delays under 5 minutes aren't issued. An issued EDCT is locked: a revised GDP keeps it, and one that has to change (missed window, or a full re-ration) shows <b style=\"color:#c00000\">red</b> with its old time. FCA release times are not EDCTs: see the CFR tab."
      : "<b>CFR</b>: Call For Release times from VATFLOW FCAs. They are issued in <a href=\"idst.html\" target=\"_blank\">IDST</a>; this list only shows them. Window: 2 minutes before to 1 minute after. CFR is not a ground delay program and these are not EDCTs."}
      Compliance is judged when the aircraft is first seen airborne while this page is open.</div>`;
  setTitle("relList", tab === "edct" ? "EDCT List \u2014 Ground Delay Programs" : "CFR List \u2014 FCA Call For Release (issued in IDST)");
  b.querySelectorAll("button[data-t]").forEach((x) => (x.onclick = () => { R.relTab = x.dataset.t; renderRelList(); }));
  const qi = $("#relQ", b);
  qi.oninput = () => { R.relQ = qi.value; const pos = qi.selectionStart; renderRelList(); const n = $("#relQ", b); n.focus(); n.setSelectionRange(pos, pos); };
  b.querySelectorAll("tr[data-cs]").forEach((tr) => (tr.onclick = () => { const f = R.byCs.get(tr.dataset.cs); if (f) selectFlight(f.cs, f.lat != null); else toast("Not in the VATSIM feed"); }));
}

/* ---------------------------------------------------------------- OIS */

function renderOis() {
  const b = body("ois");
  const now = Date.now();
  const ed = edctsByAirport();
  const advGdp = new Set(localActive("gdp").filter((a) => !a.proposed).map((a) => a.apt));
  const gdpRows = Object.entries(ed).filter(([apt]) => !advGdp.has(apt)).map(([apt, list]) => {
    const t = list.map((x) => x.edct).sort((a, c) => a - c);
    const d = list.map((x) => x.delayMin).filter((x) => x != null);
    return { apt, start: zTime(t[0]), end: zTime(t[t.length - 1]), fac: "VATFLOW", reason: "EDCTS ISSUED", n: list.length, max: d.length ? Math.max(...d) : "--", avg: d.length ? Math.round(d.reduce((s, x) => s + x, 0) / d.length) : "--", aar: aarFor(apt) || "--" };
  });
  for (const a of localActive("gdp")) {
    gdpRows.push({ apt: a.apt, start: zTime(a.gdp.start), end: zTime(a.gdp.end), fac: a.gdp.scope, reason: a.gdp.reason + (a.proposed ? " (PROPOSED)" : ""), n: a.proposed ? "--" : Object.keys(a.edcts || {}).length, max: a.gdp.max, avg: a.gdp.avg, aar: a.gdp.aar });
  }
  const gsRows = groundStops().map((g) => ({ apt: g.airport, time: g.until ? zTime(+g.until || Date.parse(g.until)) : "--", fac: g.scope || "ALL", reason: "VATFLOW" }));
  for (const a of localActive("gs")) gsRows.push({ apt: a.apt, time: zTime(a.until), fac: (a.facilities || []).join("/"), reason: a.reason || "" });
  const delays = airportStatuses().filter((s) => s.delay.maxMin > 15 || s.color === "orange");
  const restr = restrictions(now);
  const ntmlNote = R.ntml.state === "ok" ? ` \u00b7 DISCORD NTML ${restr.filter((r) => r.src === "NTML").length}` : R.ntml.state === "wait" ? " \u00b7 DISCORD NTML LOADING" : ` \u00b7 ${esc(R.ntml.err || "DISCORD NTML OFFLINE")}${R.ntml.at ? " (LAST LIST " + CC.fmtZ(R.ntml.at) + ")" : ""}`;
  // Only FCAs in force: the inactive ones are just a count in the header.
  const activeFcaList = R.fcas.filter((f) => f.enabled);
  const offFcas = R.fcas.length - activeFcaList.length;
  const table = (title, head, rows) => `<div style="margin-bottom:6px"><div class="oishd">${title}</div><table class="grid ois"><thead><tr>${head.map((h) => `<th>${h}</th>`).join("")}</tr></thead><tbody>${rows.length ? rows.join("") : `<tr><td colspan="${head.length}" class="muted">NONE</td></tr>`}</tbody></table></div>`;
  b.innerHTML = `<div style="display:grid;grid-template-columns:120px 1fr;gap:6px">
    <div style="text-align:center;font:bold 11px var(--ui)">VATFLOW<br>OIS<br>SYSTEM<div style="font:bold 13px var(--mono);margin-top:10px">${CC.mmddyyyy(now)}</div><div style="font:bold 22px var(--mono);margin-top:6px">${new Date(now).toISOString().slice(11, 19)}</div><div class="small muted" style="margin-top:8px">Hub ${R.hubState === "ok" ? "connected" : "offline"}<br>Refreshes with the feed</div><div style="margin-top:10px;display:flex;flex-direction:column;gap:4px"><button class="btn" id="oisEdct">EDCT list (GDP)</button><button class="btn" id="oisCfr">CFR list (FCA)</button></div></div>
    <div>
    ${table("GROUND DELAY PROGRAMS", ["ARPT", "START", "END", "FACILITIES", "REASON", "EDCTS", "MAX", "AVG", "AAR"], gdpRows.map((r) => `<tr><td><b>${esc(r.apt.replace(/^K/, ""))}</b></td><td>${r.start}</td><td>${r.end}</td><td>${esc(r.fac)}</td><td>${esc(r.reason)}</td><td class="num">${r.n}</td><td class="num">${r.max}</td><td class="num">${r.avg}</td><td class="num">${r.aar}</td></tr>`))}
    ${table("GROUND STOPS", ["ARPT", "TIME", "FACILITIES", "REASON"], gsRows.map((r) => `<tr><td><b>${esc(r.apt.replace(/^K/, ""))}</b></td><td>${r.time}</td><td>${esc(r.fac)}</td><td>${esc(r.reason)}</td></tr>`))}
    ${table("DELAY INFO", ["ARPT", "A/D", "DD", "TIME", "REASON"], delays.map((s) => `<tr><td><b>${esc(s.icao.replace(/^K/, ""))}</b></td><td>A</td><td class="num">+${s.delay.maxMin}</td><td>${CC.fmtZ(now)}</td><td>${esc(s.reason)}</td></tr>`))}
    ${table(`RESTRICTIONS (NTML)${ntmlNote}`, ["REQ", "PROV", "RESTRICTION", "START", "STOP", "SRC"], restr.map((r) => `<tr${r.future ? ' class="muted"' : ""} title="${esc(r.raw || "")}"><td>${esc(r.requesting)}</td><td>${esc(r.providing)}</td><td>${esc(r.restriction)}</td><td>${esc(r.start || "")}${r.future ? " (PLANNED)" : ""}</td><td>${esc(r.stop || "")}</td><td>${r.src === "NTML" ? "DISCORD" : "TMU"}</td></tr>`))}
    ${table(`FLOW CONSTRAINED AREAS (CFR TIMES ISSUED IN IDST)${offFcas ? ` \u00b7 ${offFcas} OFF NOT SHOWN` : ""}`, ["FCA", "STATUS", "CFR RELEASES"], activeFcaList.map((f) => `<tr><td>${esc(f.name || f.id)}</td><td>ACTIVE</td><td class="num">${Object.keys(f.releases || {}).length || 0}</td></tr>`))}
    </div></div>`;
  $("#oisEdct", b).onclick = () => openRelList("edct");
  $("#oisCfr", b).onclick = () => openRelList("cfr");
}

/* ---------------------------------------------------------------- Airport status */

function renderStatus() {
  const b = body("status");
  const list = airportStatuses().sort((a, c) => ["red", "orange", "yellow", "blue", "green"].indexOf(a.color) - ["red", "orange", "yellow", "blue", "green"].indexOf(c.color) || a.icao.localeCompare(c.icao));
  b.innerHTML = `<div class="row"><label><input type="checkbox" id="stMap"${S.layers.status ? " checked" : ""}> Show on map</label></div>
    <table class="grid"><thead><tr><th></th><th>ARPT</th><th>STATUS</th><th>ARR 1HR</th><th>AAR</th><th>DLA</th></tr></thead><tbody>
    ${list.map((s) => `<tr data-a="${esc(s.icao)}"><td><span class="dot st-${s.color}"></span></td><td><b>${esc(s.icao.replace(/^K/, ""))}</b></td><td>${esc(s.reason)}</td><td class="num">${s.nextHr}</td><td class="num">${s.aar || "--"}</td><td class="num">${s.delay.maxMin}</td></tr>`).join("")}</tbody></table>
    <div style="margin-top:6px;font-size:11px"><b>Legend</b>${CC.STATUS_LEGEND.map((l) => `<div class="row" style="flex-wrap:nowrap;align-items:flex-start"><span class="dot st-${l.color}" style="flex:0 0 auto;margin-top:2px"></span><span>${esc(l.text)}</span></div>`).join("")}
    <div class="muted">Delays are estimated from arrival demand against the rate (program, FSM or default AAR). Ground stops and GDP EDCTs come from the VATFLOW hub. FCA call-for-release (CFR) times are not a GDP and don't turn an airport orange.</div></div>`;
  $("#stMap", b).onchange = (e) => { S.layers.status = e.target.checked; save(); drawStatusDots(); };
  b.querySelectorAll("tr[data-a]").forEach((tr) => (tr.onclick = () => openFsm(tr.dataset.a)));
}

/* ---------------------------------------------------------------- Advisories */

async function addAdvisory(a) {
  if (R.cc.ok) {
    const block = issueBlock(a.apt);
    if (block) { toast(block); return; }
    const ack = await ccSend({ type: "cc-add", advisory: a });
    if (!ack.ok) { toast(CC_ERRORS[ack.error] || `The hub refused the advisory (${ack.error || "error"})`); return; }
    R.advSel = ack.id;
    R.advMode = null;
    openWin("adv");
    renderAdv();
    toast(a.kind === "gdp" && !a.proposed ? `Advisory ${String(ack.num).padStart(3, "0")} issued: EDCTs published to VATFLOW` : `Advisory ${String(ack.num).padStart(3, "0")} issued to everyone`);
    return;
  }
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
  const list = advisories();
  const sel = list.find((a) => a.id === R.advSel) || list[0];
  const canAct = sel && !issueBlock(sel.apt);
  let right;
  if (R.advMode === "gs") right = gsForm();
  else if (R.advMode === "ops") right = `<div class="advsub">NEW OPERATIONS PLAN (edit before issuing)</div><textarea class="f" id="advText" style="width:100%;height:360px">${esc(buildOpsPlan())}</textarea><div class="row"><button class="btn" id="advIssue">Issue</button><button class="btn" id="advCancel">Cancel</button></div>`;
  else if (R.advMode === "free") right = `<div class="advsub">NEW ADVISORY</div><div class="row">Title <input class="f" id="advTitle" value="INFORMATIONAL" style="flex:1"></div><textarea class="f" id="advText" style="width:100%;height:280px" placeholder="Advisory text"></textarea><div class="row"><button class="btn" id="advIssue">Issue</button><button class="btn" id="advCancel">Cancel</button></div>`;
  else if (sel) right = `<div class="advhd">ATCSCC Advisory</div><div class="advsub">${esc(sel.text.split("\n")[0])}</div><div class="advtxt sunk">${esc(sel.text.split("\n").slice(1).join("\n"))}</div>
      <div class="row"><button class="btn" id="advCopy">Copy</button>${canAct ? '<button class="btn" id="advDel">Delete</button>' : ""}${sel.until ? `<span class="small">${advRunning(sel) ? "Active until" : sel.ended ? "Cancelled" : "Ended"} ${zTime(sel.until)}</span>` : ""}${canAct && advRunning(sel) ? '<button class="btn" id="advEnd">Cancel program</button>' : ""}</div>
      <div class="small muted">${sel.by ? `Issued by ${esc(sel.by.name || sel.by.cid)} (${esc(sel.by.cid)})` : R.cc.ok ? "" : "Kept in this browser only: the VATFLOW hub doesn't hold advisories yet."}${sel.kind === "gdp" && !sel.proposed && sel.edcts ? ` &middot; ${Object.keys(sel.edcts).length} EDCTs ${advRunning(sel) ? "published to VATFLOW" : "withdrawn"}` : ""}${sel.kind === "gs" && !sel.proposed && R.cc.ok ? ` &middot; ${advRunning(sel) ? "ground stop shown across VATFLOW" : "ground stop lifted"}` : ""}</div>`;
  else right = `<div class="hint">No advisories yet. Issue one from Tools (operations plan, ground stop, free text), from the FSM (GDP) or from the Playbook and CDR tool (reroutes). ${R.cc.ok ? "Advisories are shared: everyone on the Command Center sees them. Issuing needs a signed-in, whitelisted VATFLOW account." : "Advisories are kept in this browser until the VATFLOW hub holds them."} Copy one to post it on Discord or in the event channel.</div>`;
  const block = issueBlock();
  const note = R.cc.ok ? `<div class="small ${block ? "" : "muted"}" style="margin-top:2px">${block ? esc(block) + " (you can still read every advisory)." : "Shared advisories: what you issue here everyone sees."}</div>` : "";
  b.innerHTML = `<div class="wmenu"><span data-n="ops">New Ops Plan</span><span data-n="gs">New Ground Stop</span><span data-n="free">New Free Text</span></div>${note}
    <div style="display:grid;grid-template-columns:250px 1fr;gap:6px;margin-top:4px">
      <div style="max-height:440px;overflow:auto"><table class="grid"><thead><tr><th>No.</th><th>Time</th><th>Advisory</th></tr></thead><tbody>
      ${list.map((a) => `<tr data-id="${a.id}" class="${sel && a.id === sel.id && !R.advMode ? "sel" : ""}"><td>${String(a.num).padStart(3, "0")}</td><td>${zTime(a.at)}</td><td>${esc(a.title)}${a.ended ? ' <span class="muted">(CNX)</span>' : ""}</td></tr>`).join("") || '<tr><td colspan="3" class="muted">NONE</td></tr>'}
      </tbody></table></div>
      <div>${right}</div>
    </div>`;
  b.querySelectorAll("[data-n]").forEach((s) => (s.onclick = () => composeAdv(s.dataset.n)));
  b.querySelectorAll("tr[data-id]").forEach((tr) => (tr.onclick = () => { R.advSel = tr.dataset.id; R.advMode = null; renderAdv(); }));
  const on = (id, fn) => { const el = $("#" + id, b); if (el) el.onclick = fn; };
  on("advCancel", () => { R.advMode = null; renderAdv(); });
  on("advCopy", () => { navigator.clipboard?.writeText(sel.text); toast("Advisory copied"); });
  const ccOp = async (type, what) => {
    if (!confirm(`${what}?${sel.kind === "gdp" && !sel.proposed ? "\n\nIts EDCTs are taken off VATFLOW." : sel.kind === "gs" && !sel.proposed ? "\n\nThe ground stop is lifted across VATFLOW." : ""}`)) return;
    const ack = await ccSend({ type, id: sel.id });
    if (!ack.ok) toast(CC_ERRORS[ack.error] || ack.error);
    else if (type === "cc-del") R.advSel = null;
  };
  on("advDel", () => {
    if (R.cc.ok) { ccOp("cc-del", `Delete advisory ${String(sel.num).padStart(3, "0")} for everyone`); return; }
    S.advisories = S.advisories.filter((a) => a.id !== sel.id); save(); R.advSel = null; renderAdv(); renderOpenWins(); drawStatusDots();
  });
  on("advEnd", () => {
    if (R.cc.ok) { ccOp("cc-end", `Cancel ${sel.title}`); return; }
    sel.until = Date.now(); save(); renderAdv(); renderOpenWins(); drawStatusDots();
  });
  on("advIssue", () => {
    const now = Date.now();
    const num = CC.nextAdvisoryNumber(advisories(), now);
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
  const rr = advisories().filter((a) => a.kind === "reroute" && advRunning(a, now));
  sections.push({ title: "ROUTES", items: rr.length ? rr.map((a) => ({ when: until(a.until), text: `${a.name} ${a.action || "RQD"}` })) : [{ when: "", text: "NONE" }] });
  const restr = restrictions(now);
  const byProv = {};
  for (const r of restr) (byProv[String(r.providing || "OTHER").toUpperCase()] ||= []).push({ when: r.stop ? `UNTIL ${String(r.stop).replace(/\D/g, "").slice(-4)}` : "", text: String(r.restriction || "").toUpperCase() });
  for (const g of gs) { const c = artccOf(g.apt) || "OTHER"; (byProv[c] ||= []).push({ when: until(g.until), text: `${g.apt.replace(/^K/, "")} GROUND STOP` }); }
  for (const g of gdps) { const c = artccOf(g.apt) || "OTHER"; (byProv[c] ||= []).push({ when: until(g.until), text: `${g.apt.replace(/^K/, "")} ${g.proposed ? "GROUND DELAY PROGRAM PSBL" : "GROUND DELAY PROGRAM"}` }); }
  for (const [c, items] of Object.entries(byProv).sort()) sections.push({ title: c, items });
  const parts = new Set(Object.keys(byProv).filter((c) => /^Z/.test(c)));
  return CC.opsPlanAdvisory({ num: CC.nextAdvisoryNumber(advisories(), now), now, validFrom, validTo, terminal, enroute, sections, telcon: CC.nextTelcon(now), participation: parts.size ? [...parts].sort().join("/") : "ALL CENTERS" });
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
    const num = CC.nextAdvisoryNumber(advisories(), now);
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
    const num = CC.nextAdvisoryNumber(advisories(), now);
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
  document.addEventListener("mousedown", (e) => { if (R.wm && !e.target.closest(".wmb")) { const w = R.wm.win; R.wm = null; if (isOpen(w)) WIN[w].render(); } });
  loadLand();
  loadAirspace();
  if (S.layers.tracon) drawTracon();
  if (S.layers.sua) drawSua();
  drawRadar();
  loadSigmets();
  connectHub();
  fsmChannel(); // the FSM tab (fsm.html): advisories it issues while the hub is offline
  // Signing in (or out) changes who may issue advisories: tell the hub and redraw.
  initVatflowAuth().then(() => { hubSignIn(); if (isOpen("adv") && !R.advMode) renderAdv(); renderOpenWins(); }).catch(() => {});
  window.addEventListener("vatflow-auth-changed", () => { hubSignIn(); if (isOpen("adv") && !R.advMode) renderAdv(); renderOpenWins(); });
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
  loadNtml();
  setInterval(loadNtml, NTML_MS);
  setInterval(() => {
    const now = Date.now();
    $("#clockTop").textContent = new Date(now).toISOString().slice(11, 19) + "Z";
    if (isOpen("times")) renderTimes();
    renderStatusBar();
  }, 1000);
}
