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
  const layers = { land: L.layerGroup().addTo(map), scope: L.layerGroup().addTo(map), bnd: L.layerGroup().addTo(map), lbl: L.layerGroup().addTo(map), apt: L.layerGroup().addTo(map), route: L.layerGroup().addTo(map) };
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
    /**
     * A flight's route (Flight Detail "Show on Map"): r = {path: [[lat, lon]…] whole route, ahead: [[lat, lon]…]
     * still to fly, pos: [lat, lon], hdg, cs, points: [{ll, name}], fit} or null to clear.
     */
    setRoute(r) {
      layers.route.clearLayers();
      if (!r) return;
      const unwrap = (pts) => { const out = []; let prev = null; for (const [la, lo0] of pts) { let lo = lo0; if (prev != null) { while (lo - prev > 180) lo -= 360; while (lo - prev < -180) lo += 360; } out.push([la, lo]); prev = lo; } return out; };
      // Long legs (oceanic, or a route that fell back to origin-destination) follow the great circle, not a straight Mercator line.
      const gc = (pts) => { const R = Math.PI / 180, out = []; for (let i = 0; i < pts.length; i++) { if (i) { const [a1, o1] = pts[i - 1], [a2, o2] = pts[i];
        const p1 = [a1 * R, o1 * R], p2 = [a2 * R, o2 * R], d = 2 * Math.asin(Math.sqrt(Math.sin((p2[0] - p1[0]) / 2) ** 2 + Math.cos(p1[0]) * Math.cos(p2[0]) * Math.sin((p2[1] - p1[1]) / 2) ** 2));
        const n = Math.floor((d * 3440) / 150); for (let k = 1; k < n; k++) { const f = k / n, A = Math.sin((1 - f) * d) / Math.sin(d), B = Math.sin(f * d) / Math.sin(d);
          const x = A * Math.cos(p1[0]) * Math.cos(p1[1]) + B * Math.cos(p2[0]) * Math.cos(p2[1]), y = A * Math.cos(p1[0]) * Math.sin(p1[1]) + B * Math.cos(p2[0]) * Math.sin(p2[1]), z = A * Math.sin(p1[0]) + B * Math.sin(p2[0]);
          out.push([Math.atan2(z, Math.hypot(x, y)) / R, Math.atan2(y, x) / R]); } } out.push(pts[i]); } return out; };
      const path = r.path && r.path.length > 1 ? unwrap(gc(r.path)) : null;
      if (path) L.polyline(path, { color: "#ffff00", weight: 2, opacity: r.ahead ? 0.45 : 1, dashArray: r.ahead ? "4 4" : null, interactive: false }).addTo(layers.route);
      if (r.ahead && r.ahead.length > 1) L.polyline(unwrap(gc(r.ahead)), { color: "#ffff00", weight: 2.5, interactive: false }).addTo(layers.route);
      for (const p of r.points || []) {
        if (!p.ll) continue;
        L.circleMarker(p.ll, { radius: 2.5, color: "#ffff00", weight: 1, fillColor: "#000", fillOpacity: 1, interactive: false }).addTo(layers.route);
        if (p.name) L.marker(p.ll, { icon: L.divIcon({ className: "plain", html: `<span class="aptLbl" style="color:#ffff80">${esc(p.name)}</span>`, iconSize: [60, 12], iconAnchor: [-4, 6] }), interactive: false }).addTo(layers.route);
      }
      if (r.pos) {
        const icon = L.divIcon({ className: "plain", iconSize: [22, 22], iconAnchor: [11, 11],
          html: `<svg width="22" height="22" viewBox="-11 -11 22 22" style="transform:rotate(${+r.hdg || 0}deg)"><path d="M0,-9 L2,-2 L9,2 L9,4 L2,2 L1,7 L4,9 L4,10 L0,9 L-4,10 L-4,9 L-1,7 L-2,2 L-9,4 L-9,2 L-2,-2 Z" fill="#fff" stroke="#000" stroke-width=".8"/></svg>` });
        L.marker(r.pos, { icon, interactive: false, zIndexOffset: 2000 }).addTo(layers.route);
        if (r.cs) L.marker(r.pos, { icon: L.divIcon({ className: "plain", html: `<span class="aptLbl" style="color:#fff;font-weight:bold">${esc(r.cs)}</span>`, iconSize: [70, 12], iconAnchor: [-10, -6] }), interactive: false, zIndexOffset: 2000 }).addTo(layers.route);
      }
      if (r.fit !== false) {
        const all = [...(path || []), ...(r.pos ? [r.pos] : [])];
        if (all.length) { push(); map.fitBounds(L.latLngBounds(all), { padding: [30, 30], maxZoom: 7 }); }
      }
    },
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
