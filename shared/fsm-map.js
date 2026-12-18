/**
 * FSM Map and GDT Map (FSM User's Guide v13.0, Section 3.3, Figures 3-20 .. 3-23 and 3-51):
 * dark navy ocean, black land, bright blue ARTCC/FIR boundaries, grey state outlines, centre
 * labels in grey italics, monitored airports as dots coloured by status (green no TMI, red actual
 * GDP/GS, yellow proposed). Selecting an airport with a program shows its scope: the included
 * centres in a maroon overlay, a distance ring, included airports red, the airport white and a
 * white data block. Zoom keys M (move), Z (zoom in), U (zoom out), X (undo).
 */
import { esc } from "./fsm-ui.js";

const PROJ = { CONUS: [[38.5, -96], 4], Alaskan: [[61, -152], 4], Atlantic: [[40, -60], 4], Canada: [[56, -96], 3], London: [[51.5, -10], 5] };
let geo = null, land = null;
async function loadGeo() {
  if (geo) return geo;
  const get = (u) => fetch(u).then((r) => (r.ok ? r.json() : null)).catch(() => null);
  const [bnd, us, world] = await Promise.all([
    get("data/artcc-boundaries-high.geojson"),
    get("https://cdn.jsdelivr.net/npm/us-atlas@3/states-10m.json"),
    get("https://cdn.jsdelivr.net/npm/world-atlas@2/countries-50m.json"),
  ]);
  const tj = window.topojson;
  land = tj && world ? { countries: tj.feature(world, world.objects.countries), states: us ? tj.mesh(us, us.objects.states, (a, b) => a !== b) : null } : null;
  geo = bnd;
  return geo;
}

/** Centre of each ARTCC polygon (label position). */
function centroid(feature) {
  const ring = feature.geometry.type === "Polygon" ? feature.geometry.coordinates[0] : feature.geometry.coordinates.map((p) => p[0]).sort((a, b) => b.length - a.length)[0];
  let x = 0, y = 0;
  for (const [lon, lat] of ring) { x += lon; y += lat; }
  return [y / ring.length, x / ring.length];
}

/**
 * createMap(container, {onPick(apt), onMenu(apt, ev), title}) → {
 *   setAirports([{apt, ll:[lat,lon], status: "none"|"actual"|"proposed", label}]), select(apt),
 *   setScope({apt, ll, centers[], airports[{apt, ll}], distanceNm, block}) | null, projection(name), resize(), zoom(d), defaultZoom(), undo(), save()
 * }
 */
export function createMap(container, opts = {}) {
  const el = document.createElement("div");
  el.className = "fsmMap";
  container.appendChild(el);
  const map = L.map(el, { zoomControl: false, attributionControl: false, worldCopyJump: true, zoomSnap: 0.25, keyboard: false, preferCanvas: true }).setView(PROJ.CONUS[0], PROJ.CONUS[1]);
  map.createPane("land").style.zIndex = 200;
  map.createPane("scope").style.zIndex = 300;
  map.createPane("bnd").style.zIndex = 350;
  const layers = { land: L.layerGroup().addTo(map), scope: L.layerGroup().addTo(map), bnd: L.layerGroup().addTo(map), lbl: L.layerGroup().addTo(map), apt: L.layerGroup().addTo(map) };
  const history = [];
  let airports = [], selected = null, scope = null, artccFeat = new Map();
  const push = () => { history.push([map.getCenter(), map.getZoom()]); if (history.length > 25) history.shift(); };

  loadGeo().then((g) => {
    if (land) {
      L.geoJSON(land.countries, { pane: "land", style: { color: "#000", weight: 0.4, fillColor: "#000", fillOpacity: 1 }, interactive: false }).addTo(layers.land);
      if (land.states) L.geoJSON(land.states, { pane: "land", style: { color: "#808080", weight: 0.6, fill: false }, interactive: false }).addTo(layers.land);
    }
    if (g) {
      for (const f of g.features) {
        const id = f.properties.id;
        if (!artccFeat.has(id)) artccFeat.set(id, []);
        artccFeat.get(id).push(f);
      }
      L.geoJSON(g, { pane: "bnd", style: { color: "#2020ff", weight: 1.5, fill: false }, interactive: false }).addTo(layers.bnd);
      // GDT Map: clicking a centre cycles it included / exempt / default (Table 3-9).
      if (opts.onCenter) {
        L.geoJSON(g, { pane: "scope", style: { stroke: false, fill: true, fillOpacity: 0 },
          onEachFeature: (f, lyr) => lyr.on("click", (e) => { L.DomEvent.stopPropagation(e); opts.onCenter(f.properties.id); }) }).addTo(layers.land);
      }
      for (const [id, fs] of artccFeat) {
        const big = fs.slice().sort((a, b) => JSON.stringify(b.geometry).length - JSON.stringify(a.geometry).length)[0];
        L.marker(centroid(big), { icon: L.divIcon({ className: "plain", html: `<span class="ctrLbl">${esc(id)}</span>`, iconSize: [30, 12], iconAnchor: [15, 6] }), interactive: false }).addTo(layers.lbl);
      }
    }
    drawScope();
  });

  const COLOR = { none: "#00ff00", actual: "#ff0000", proposed: "#ffff00" };
  function drawAirports() {
    layers.apt.clearLayers();
    const inScope = new Set((scope?.airports || []).map((a) => a.apt));
    for (const a of airports) {
      if (!a.ll) continue;
      const isSel = selected === a.apt;
      const color = isSel ? "#ffffff" : inScope.has(a.apt) ? "#ff0000" : COLOR[a.status] || COLOR.none;
      const m = L.circleMarker(a.ll, { radius: 5, color: "#000", weight: 1, fillColor: color, fillOpacity: 1 }).addTo(layers.apt);
      m.on("click", (e) => { L.DomEvent.stopPropagation(e); selected = selected === a.apt ? null : a.apt; drawAirports(); opts.onPick && opts.onPick(selected, a); });
      m.on("contextmenu", (e) => { L.DomEvent.stopPropagation(e); L.DomEvent.preventDefault(e); selected = a.apt; drawAirports(); opts.onMenu && opts.onMenu(a.apt, e.originalEvent); });
      if (a.tip) m.bindTooltip(a.tip, { direction: "top", offset: [0, -4] });
      L.marker(a.ll, { icon: L.divIcon({ className: "plain", html: `<span class="aptLbl">${esc(a.label || a.apt)}</span>`, iconSize: [40, 12], iconAnchor: [20, -5] }), interactive: false }).addTo(layers.apt);
    }
    for (const a of scope?.airports || []) {
      if (!a.ll || airports.some((x) => x.apt === a.apt)) continue;
      L.circleMarker(a.ll, { radius: 3.5, color: "#000", weight: 1, fillColor: "#ff0000", fillOpacity: 1, interactive: false }).addTo(layers.apt);
    }
  }
  function drawScope() {
    layers.scope.clearLayers();
    if (!scope) { drawAirports(); return; }
    for (const c of scope.centers || []) {
      for (const f of artccFeat.get(c) || []) L.geoJSON(f, { pane: "scope", style: { color: "#a00028", weight: 0, fillColor: "#a00028", fillOpacity: 0.6 }, interactive: false }).addTo(layers.scope);
    }
    if (scope.distanceNm && scope.ll) {
      L.circle(scope.ll, { radius: scope.distanceNm * 1852, color: "#c0c0c0", weight: 1, fill: false, pane: "scope", interactive: false }).addTo(layers.scope);
      const north = [scope.ll[0] + scope.distanceNm / 60, scope.ll[1]];
      L.marker(north, { icon: L.divIcon({ className: "plain", html: `<span class="aptLbl">${scope.distanceNm} NM</span>`, iconSize: [60, 12], iconAnchor: [30, 14] }), interactive: false }).addTo(layers.scope);
    }
    if (scope.block && scope.ll) {
      L.marker(scope.ll, { icon: L.divIcon({ className: "plain", html: `<div class="mapBlock">${esc(scope.block).replace(/\n/g, "<br>")}</div>`, iconSize: null, iconAnchor: [-12, 28] }), interactive: false, zIndexOffset: 1000 }).addTo(layers.scope);
    }
    drawAirports();
  }

  // Zoom keys (Table 3-3) while the pointer is over the map.
  let mouse = null;
  map.on("mousemove", (e) => { mouse = e.latlng; });
  map.on("mouseout", () => { mouse = null; });
  const key = (e) => {
    if (!mouse || !document.body.contains(el) || e.target.closest("input,textarea,select")) return;
    const k = e.key.toUpperCase();
    if (k === "M") { push(); map.panTo(mouse); }
    else if (k === "Z") { push(); map.zoomIn(0.75); }
    else if (k === "U") { push(); map.zoomOut(0.75); }
    else if (k === "X") api.undo();
  };
  document.addEventListener("keydown", key);
  map.on("contextmenu", (e) => { opts.onMenu && opts.onMenu(selected, e.originalEvent); });
  map.on("click", () => { if (selected) { selected = null; drawAirports(); opts.onPick && opts.onPick(null); } });

  const api = {
    map,
    setAirports(list) { airports = list || []; drawAirports(); },
    select(apt) { selected = apt; drawAirports(); },
    get selected() { return selected; },
    setScope(s) { scope = s; drawScope(); },
    projection(name) { push(); const p = PROJ[name] || PROJ.CONUS; map.setView(p[0], p[1]); },
    resize() { map.invalidateSize(false); },
    zoom(d) { push(); d > 0 ? map.zoomIn(0.75) : map.zoomOut(0.75); },
    defaultZoom() { push(); map.setView(PROJ.CONUS[0], PROJ.CONUS[1]); },
    canUndo: () => history.length > 0,
    undo() { const h = history.pop(); if (h) map.setView(h[0], h[1]); },
    destroy() { document.removeEventListener("keydown", key); map.remove(); el.remove(); },
  };
  return api;
}
