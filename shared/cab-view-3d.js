/*
 * Cab View: the out-the-window view from an airport's control tower, in WebGL (three.js).
 *
 * The airport is the VATFLOW Tower Cab's own data (cab/: bundled airports, else built from
 * OpenStreetMap by cab/osm-airport.js): land, aprons, taxiways, runways and terminals, in metres
 * east / north of the airport reference point, flat at the field elevation. Runway markings and
 * thresholds come from the runway list (OurAirports). The eye is in the tower cab (towerEye).
 *
 * Traffic is the public VATSIM feed (positions about every 15 s), moved between updates by
 * createTrack in cab-view-core.js; taxiing aircraft are kept on the taxiway centrelines.
 * Sky, sun and lights follow the real time at the airport; visibility and the lowest cloud layer
 * come from the METAR.
 *
 * The aircraft picked here is picked on the cab's other screens too (VatflowStore "SELECT", the
 * same key twr-ops.js uses), and the reverse.
 *
 * Display only: nothing is sent anywhere.
 */
import * as THREE from "three";
import { Sky } from "three/addons/objects/Sky.js";
import { CSS2DRenderer, CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { DRACOLoader } from "three/addons/loaders/DRACOLoader.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { DecalGeometry } from "three/addons/geometries/DecalGeometry.js";
import {
  localXY, createTrack, createSnapper, parseMetar, sunPosition, aircraftClass, tailColor, tailLogo, finLogoPlace, towerEye,
  nearbyPilots, angDiff, FT, typeModelCode, nearDetail
} from "./cab-view-core.js";

const FEED_URL = "https://data.vatsim.net/v3/vatsim-data.json";
const METAR_URL = "https://metar.vatsim.net/metar.php?id=";
const FEED_MS = 15000, METAR_MS = 300000;
// the Draco decoder for the type models: same three.js version as the import map in cab-view.html
const DRACO_PATH = "https://cdn.jsdelivr.net/npm/three@0.170.0/examples/jsm/libs/draco/gltf/";
const D2R = Math.PI / 180;

// layers drawn flat on the ground, in this order, before everything else (no depth: no z-fighting)
const ORDER = { sky: -100, grass: -60, land: -59, apron: -58, taxiway: -57, runway: -56, stopway: -55, marking: -54, taxiline: -53 };

const COLORS = {
  grass: 0x4b5b34, land: 0x5a6a3c, apron: 0x7e7e7a, taxiway: 0x3b3d3f, runway: 0x2b2d30, stopway: 0x34362f,
  marking: 0xe6e6e2, taxiline: 0xd4a72c, building: 0xb7b3a9, roof: 0x8d8a83, body: 0xeceff2, engine: 0x7f868d, frame: 0x0b0d10
};

const smooth = (a, b, x) => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// ---------------------------------------------------------------------------- airport loading

function loadAirport() {
  return new Promise((resolve, reject) => {
    if (typeof VatflowSite === "undefined") { reject(new Error("cab/site.js not loaded")); return; }
    VatflowSite.resolve((s) => {
      if (s.data && s.data.maps) { resolve({ site: s, data: s.data }); return; }
      VatflowSite.loadData((d, err) => {
        if (!d) reject(err || new Error("no airport data for " + s.icao));
        else resolve({ site: s, data: d });
      });
    });
  });
}

// ---------------------------------------------------------------------------- geometry helpers

/** Flat polygon [e0, n0, e1, n1, ...] -> a ShapeGeometry lying on the ground (y = 0). */
function flatPoly(flat) {
  const pts = [];
  for (let i = 0; i + 1 < flat.length; i += 2) pts.push(new THREE.Vector2(flat[i], flat[i + 1]));
  const g = new THREE.ShapeGeometry(new THREE.Shape(pts));
  g.rotateX(-Math.PI / 2);              // shape (e, n) -> world (x = e, z = -n)
  return g;
}

/** Collects triangles of ribbons (lines with a width) and quads into one geometry. */
function makeBuilder() {
  const pos = [], idx = [];
  function quad(a, b, c, d) {            // four [x, z] corners, in order round the quad
    const i = pos.length / 3;
    for (const p of [a, b, c, d]) pos.push(p[0], 0, p[1]);
    idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
  }
  /** A line [e0, n0, ...] of width w, joints mitred (limited so sharp turns don't spike). */
  function ribbon(p, w) {
    const n = p.length / 2;
    if (n < 2) return;
    const base = pos.length / 3;
    for (let k = 0; k < n; k++) {
      const x = p[2 * k], y = p[2 * k + 1];
      const px = k > 0 ? p[2 * k - 2] : x, py = k > 0 ? p[2 * k - 1] : y;
      const nx = k < n - 1 ? p[2 * k + 2] : x, ny = k < n - 1 ? p[2 * k + 3] : y;
      let d1x = x - px, d1y = y - py, d2x = nx - x, d2y = ny - y;
      const l1 = Math.hypot(d1x, d1y) || 1, l2 = Math.hypot(d2x, d2y) || 1;
      d1x /= l1; d1y /= l1; d2x /= l2; d2y /= l2;
      if (k === 0) { d1x = d2x; d1y = d2y; }
      if (k === n - 1) { d2x = d1x; d2y = d1y; }
      let tx = d1x + d2x, ty = d1y + d2y;
      const tl = Math.hypot(tx, ty) || 1; tx /= tl; ty /= tl;
      const cos = Math.max(0.35, tx * d2x + ty * d2y);
      const ox = -ty * (w / 2) / cos, oy = tx * (w / 2) / cos;   // left normal, mitred
      pos.push(x + ox, 0, -(y + oy), x - ox, 0, -(y - oy));
    }
    for (let k = 0; k < n - 1; k++) {
      const a = base + 2 * k;
      idx.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
    }
  }
  function geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }
  return { quad, ribbon, geometry, get empty() { return idx.length === 0; } };
}

function groundMat(color, order) {
  const m = new THREE.MeshLambertMaterial({ color });
  m.depthWrite = false; m.depthTest = false;
  m.userData.order = order;
  return m;
}

function groundMesh(geom, mat) {
  // every triangle faces up (seen from above it is counter-clockwise), whatever way the source
  // polygon or line was wound, and every normal points up: lit the same from any side
  const pos = geom.getAttribute("position");
  if (!geom.index) geom.setIndex([...Array(pos.count).keys()]);
  const ix = geom.index.array;
  for (let t = 0; t + 2 < ix.length; t += 3) {
    const a = ix[t], b = ix[t + 1], c = ix[t + 2];
    const ux = pos.getX(b) - pos.getX(a), uz = pos.getZ(b) - pos.getZ(a);
    const vx = pos.getX(c) - pos.getX(a), vz = pos.getZ(c) - pos.getZ(a);
    if (uz * vx - ux * vz < 0) { ix[t + 1] = c; ix[t + 2] = b; }   // normal (u x v).y < 0: flip
  }
  geom.index.needsUpdate = true;
  const nrm = new Float32Array(pos.count * 3);
  for (let i = 0; i < pos.count; i++) nrm[i * 3 + 1] = 1;
  geom.setAttribute("normal", new THREE.BufferAttribute(nrm, 3));
  const mesh = new THREE.Mesh(geom, mat);
  mesh.renderOrder = mat.userData.order;
  return mesh;
}

function glowTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d"), r = g.createRadialGradient(32, 32, 0, 32, 32, 32);
  r.addColorStop(0, "rgba(255,255,255,1)"); r.addColorStop(0.25, "rgba(255,255,255,0.8)"); r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r; g.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

function designatorTexture(text) {
  const num = text.replace(/[LRC]$/, ""), side = text.slice(num.length);
  const c = document.createElement("canvas");
  c.width = 256; c.height = side ? 512 : 256;
  const g = c.getContext("2d");
  g.fillStyle = "#fff"; g.textAlign = "center"; g.textBaseline = "middle";
  g.font = "bold 200px Arial, Helvetica, sans-serif";
  // drawn the way a pilot on final reads it: the number, then the letter nearer the threshold
  g.save(); g.scale(0.72, 1); g.fillText(num, 128 / 0.72, 128); g.restore();
  if (side) { g.save(); g.scale(0.72, 1); g.fillText(side, 128 / 0.72, 384); g.restore(); }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
  return t;
}

function cloudTexture() {
  const S = 256, c = document.createElement("canvas");
  c.width = c.height = S;
  const g = c.getContext("2d");
  g.fillStyle = "rgba(255,255,255,0)"; g.fillRect(0, 0, S, S);
  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 260; i++) {
    const x = rnd() * S, y = rnd() * S, r = 12 + rnd() * 40, a = 0.05 + rnd() * 0.12;
    for (const [ox, oy] of [[0, 0], [S, 0], [-S, 0], [0, S], [0, -S]]) {   // tiles without seams
      const gr = g.createRadialGradient(x + ox, y + oy, 0, x + ox, y + oy, r);
      gr.addColorStop(0, "rgba(255,255,255," + a + ")"); gr.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = gr; g.fillRect(x + ox - r, y + oy - r, 2 * r, 2 * r);
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// ---------------------------------------------------------------------------- the airport scene

function runwayEnds(data, asdexRunways) {
  const xy = localXY(data.arp);
  const out = [];
  for (const r of data.runways || []) {
    const a = xy.toLocal(r.a[0], r.a[1]), b = xy.toLocal(r.b[0], r.b[1]);
    const len = Math.hypot(b.e - a.e, b.n - a.n);
    if (len < 200) continue;
    // width: the OSM runway with this name; a width over 61 m was given in feet
    const want = r.ids.map((s) => s.replace(/^0/, "")).sort().join("/");
    let w = 45;
    for (const ar of asdexRunways || []) {
      const ref = String(ar.ref || "").split("/").map((s) => s.replace(/^0/, "")).sort().join("/");
      const L = Math.hypot(ar.p[2] - ar.p[0], ar.p[3] - ar.p[1]);
      if (ref === want && L > 400 && ar.w) { w = ar.w > 61 ? ar.w * FT : ar.w; break; }
    }
    w = Math.max(18, Math.min(61, w));
    const hdgAB = (Math.atan2(b.e - a.e, b.n - a.n) / D2R + 360) % 360;
    // which name goes with which end: the one whose number is nearer the direction of landing
    const n0 = parseInt(r.ids[0], 10) * 10 || 0;
    const aFirst = Math.abs(angDiff(n0, hdgAB)) < 90;
    out.push({ ids: r.ids, a, b, w, len, ends: [
      { id: aFirst ? r.ids[0] : r.ids[1], thr: a, dir: hdgAB },
      { id: aFirst ? r.ids[1] : r.ids[0], thr: b, dir: (hdgAB + 180) % 360 }
    ] });
  }
  return out;
}

function buildAirport(scene, data, lights) {
  const A = data.maps && data.maps.asdex ? data.maps.asdex : { land: [], aprons: [], buildings: [], taxiways: [], runways: [] };
  const group = new THREE.Group();
  scene.add(group);

  // grass to the horizon
  const grass = groundMesh(new THREE.CircleGeometry(90000, 64).rotateX(-Math.PI / 2), groundMat(COLORS.grass, ORDER.grass));
  group.add(grass);

  const addPolys = (list, color, order) => {
    const geoms = (list || []).filter((p) => p.length >= 6).map(flatPoly);
    if (!geoms.length) return;
    for (const g of geoms) group.add(groundMesh(g, groundMat(color, order)));
  };
  addPolys(A.land, COLORS.land, ORDER.land);
  addPolys(A.aprons, COLORS.apron, ORDER.apron);

  const tw = makeBuilder(), tl = makeBuilder();
  for (const t of A.taxiways || []) { tw.ribbon(t.p, t.w || 23); tl.ribbon(t.p, 0.6); }
  if (!tw.empty) group.add(groundMesh(tw.geometry(), groundMat(COLORS.taxiway, ORDER.taxiway)));

  // stopways / blast pads and anything OSM has as runway pavement
  const sw = makeBuilder();
  for (const r of A.runways || []) sw.ribbon(r.p, Math.max(18, Math.min(61, r.w > 61 ? r.w * FT : r.w || 45)));
  if (!sw.empty) group.add(groundMesh(sw.geometry(), groundMat(COLORS.stopway, ORDER.runway)));

  const rwys = runwayEnds(data, A.runways);
  const rw = makeBuilder(), mk = makeBuilder();
  const at = (p, dir, along, across) => {      // a point on the runway: along from p in dir, across to the right
    const h = dir * D2R;
    return [p.e + Math.sin(h) * along + Math.cos(h) * across, -(p.n + Math.cos(h) * along - Math.sin(h) * across)];
  };
  const rect = (p, dir, a0, a1, c0, c1) => mk.quad(at(p, dir, a0, c0), at(p, dir, a1, c0), at(p, dir, a1, c1), at(p, dir, a0, c1));
  for (const r of rwys) {
    const e0 = r.ends[0];
    rw.quad(at(e0.thr, e0.dir, 0, -r.w / 2), at(e0.thr, e0.dir, r.len, -r.w / 2), at(e0.thr, e0.dir, r.len, r.w / 2), at(e0.thr, e0.dir, 0, r.w / 2));
    // centreline: 36 m dashes, 24 m gaps, between the designators
    for (let s = 120; s + 36 < r.len - 120; s += 60) rect(e0.thr, e0.dir, s, s + 36, -0.45, 0.45);
    // side stripes
    rect(e0.thr, e0.dir, 0, r.len, -r.w / 2 + 1, -r.w / 2 + 1.9);
    rect(e0.thr, e0.dir, 0, r.len, r.w / 2 - 1.9, r.w / 2 - 1);
    for (const e of r.ends) {
      // threshold bars
      const nBars = r.w >= 45 ? 12 : r.w >= 30 ? 8 : 6, half = nBars / 2, gap = (r.w / 2 - 3) / half;
      for (let i = 0; i < half; i++) {
        const c = 1.5 + i * gap;
        rect(e.thr, e.dir, 6, 51, c, c + 1.8); rect(e.thr, e.dir, 6, 51, -c - 1.8, -c);
      }
      // aiming point markers
      if (r.len > 1500) { rect(e.thr, e.dir, 305, 350, 5, 15); rect(e.thr, e.dir, 305, 350, -15, -5); }
      // designator
      const tex = designatorTexture(e.id);
      const lenM = e.id.match(/[LRC]$/) ? 36 : 18;
      const plane = new THREE.PlaneGeometry(12, lenM);
      plane.rotateX(-Math.PI / 2);                                  // lies flat, top of the texture toward -z (north)
      plane.rotateY(-(e.dir + 180) * D2R + Math.PI);                // top of the text away from the threshold
      const c = at(e.thr, e.dir, 60 + lenM / 2, 0);
      plane.translate(c[0], 0, c[1]);
      const m = groundMat(COLORS.marking, ORDER.taxiline);
      m.map = tex; m.transparent = true; m.alphaTest = 0.2;
      group.add(groundMesh(plane, m));
    }
    // lights: edges every 60 m (white, the last 600 m yellow), thresholds green, ends red
    for (let s = 0; s <= r.len; s += 60) {
      for (const side of [-1, 1]) {
        const p = at(e0.thr, e0.dir, s, side * (r.w / 2 + 1));
        lights.add(p[0], 0.4, p[1], 0xfff4d6, "rwy");
      }
    }
    for (const e of r.ends) {
      for (let c = -r.w / 2; c <= r.w / 2; c += 3) {
        const g = at(e.thr, e.dir, -1, c); lights.add(g[0], 0.4, g[1], 0x4dff7a, "rwy");
        const red = at(e.thr, e.dir, r.len + 1, c); lights.add(red[0], 0.4, red[1], 0xff3b30, "rwy");
      }
      // approach lights: 900 m of bars, with the sequenced flashers ("the rabbit")
      for (let d = 60, k = 0; d <= 900; d += 30, k++) {
        for (let c = -6; c <= 6; c += 3) { const p = at(e.thr, e.dir, -d, c); lights.add(p[0], 1, p[1], 0xffffff, "als"); }
        if (d >= 300) { const p = at(e.thr, e.dir, -d, 0); lights.add(p[0], 1.5, p[1], 0xffffff, "rabbit", { k: 20 - k, end: e.id }); }
      }
    }
  }
  if (!rw.empty) group.add(groundMesh(rw.geometry(), groundMat(COLORS.runway, ORDER.runway)));
  if (!mk.empty) group.add(groundMesh(mk.geometry(), groundMat(COLORS.marking, ORDER.marking)));
  if (!tl.empty) group.add(groundMesh(tl.geometry(), groundMat(COLORS.taxiline, ORDER.taxiline)));

  // taxiway edge lights (blue), every 30 m both sides
  for (const t of A.taxiways || []) {
    const p = t.p, half = (t.w || 23) / 2 + 0.5;
    let carry = 0;
    for (let k = 0; k + 3 < p.length; k += 2) {
      const dx = p[k + 2] - p[k], dy = p[k + 3] - p[k + 1], L = Math.hypot(dx, dy);
      if (!L) continue;
      const ux = dx / L, uy = dy / L;
      for (let s = carry; s < L; s += 30) {
        const x = p[k] + ux * s, y = p[k + 1] + uy * s;
        lights.add(x - uy * half, 0.3, -(y + ux * half), 0x3d6bff, "twy");
        lights.add(x + uy * half, 0.3, -(y - ux * half), 0x3d6bff, "twy");
      }
      carry = (carry - L) % 30; if (carry < 0) carry += 30;
    }
  }

  // terminals and hangars
  const bMat = new THREE.MeshLambertMaterial({ color: COLORS.building });
  bMat.emissive = new THREE.Color(0x000000);
  for (const b of A.buildings || []) {
    if (b.length < 6) continue;
    const pts = [];
    for (let i = 0; i + 1 < b.length; i += 2) pts.push(new THREE.Vector2(b[i], b[i + 1]));
    let area = 0;
    for (let i = 0; i < pts.length; i++) { const p = pts[i], q = pts[(i + 1) % pts.length]; area += p.x * q.y - q.x * p.y; }
    area = Math.abs(area / 2);
    const h = area > 40000 ? 22 : area > 8000 ? 16 : 10;
    const g = new THREE.ExtrudeGeometry(new THREE.Shape(pts), { depth: h, bevelEnabled: false });
    g.rotateX(-Math.PI / 2);
    group.add(new THREE.Mesh(g, bMat));
  }

  const lines = (A.taxiways || []).map((t) => ({ p: t.p, w: t.w || 23 }))
    .concat(rwys.map((r) => ({ p: [r.a.e, r.a.n, r.b.e, r.b.n], w: r.w })));
  return { group, rwys, snapper: createSnapper(lines), buildingMat: bMat };
}

/** All the small lights on the field, as point sprites that keep their size on screen. */
function makeLights(glow) {
  const groups = {};
  function add(x, y, z, color, kind, extra) {
    const g = groups[kind] || (groups[kind] = { pos: [], col: [], extra: [] });
    const c = new THREE.Color(color);
    g.pos.push(x, y, z); g.col.push(c.r, c.g, c.b); g.extra.push(extra || null);
  }
  const objs = {};
  function build(scene) {
    for (const kind of Object.keys(groups)) {
      const g = groups[kind];
      const geom = new THREE.BufferGeometry();
      geom.setAttribute("position", new THREE.Float32BufferAttribute(g.pos, 3));
      geom.setAttribute("color", new THREE.Float32BufferAttribute(g.col, 3));
      const mat = new THREE.PointsMaterial({
        size: kind === "rabbit" ? 9 : kind === "als" ? 4 : 3.5, sizeAttenuation: false, vertexColors: true, map: glow,
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending
      });
      const pts = new THREE.Points(geom, mat);
      pts.renderOrder = 5;
      scene.add(pts);
      objs[kind] = { pts, mat, extra: g.extra, geom };
    }
  }
  /** night: 0 day .. 1 night; lowVis: approach lights on in the day too. */
  function update(nowMs, night, lowVis) {
    const on = Math.max(night, lowVis ? 0.8 : 0);
    for (const kind of Object.keys(objs)) {
      const o = objs[kind];
      if (kind === "rabbit") {
        // two flashes a second running toward the threshold
        const step = Math.floor(nowMs / 25) % 40;
        const col = o.geom.getAttribute("color");
        for (let i = 0; i < o.extra.length; i++) {
          const v = o.extra[i] && o.extra[i].k === step % 20 ? 1 : 0;
          col.setXYZ(i, v, v, v);
        }
        col.needsUpdate = true;
        o.mat.opacity = on;
      } else {
        o.mat.opacity = kind === "als" ? on : night;
      }
      o.pts.visible = o.mat.opacity > 0.02;
    }
  }
  return { add, build, update };
}

// ---------------------------------------------------------------------------- aircraft models

const modelCache = new Map();
const std = (color, roughness, metalness, extra) => new THREE.MeshStandardMaterial({ color, roughness, metalness, ...(extra || {}) });
const mats = {
  body: std(COLORS.body, 0.42, 0.05), engine: std(0xc9ccd0, 0.38, 0.25), metal: std(0xb4b8bd, 0.28, 0.85),
  dark: std(0x141518, 0.7, 0.1), window: std(0x10161d, 0.12, 0.4), seam: std(0x9aa0a6, 0.55, 0.1),
  gear: std(0x7a7e83, 0.5, 0.5), prop: std(0x1a1b1d, 0.6, 0.1),
  rotor: new THREE.MeshBasicMaterial({ color: 0x222222, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide })
};
const ROLES = ["body", "tail", "engine", "metal", "dark", "window", "seam", "gear", "prop", "rotor"];

// The Blender-built models (data/models/aircraft-<class>.glb, scripts/blender/build-aircraft-models.py): one per class,
// parts named by material (body, tail, engine, gear, window, rotor), lights as empties named light_*. A class whose file
// didn't load keeps the simple shapes below.
const MODEL_CLASSES = ["heavy", "quad", "narrow", "regional", "rearjet", "turboprop", "bizjet", "ga", "heli"];
const glbModels = new Map();

/** A loaded glTF -> {parts: {role: geometry}, lights, height, len}, in the page's axes (nose -z, wheels on y = 0).
 *  Parts are named by material (ROLES); an unknown material is drawn as body. */
export function modelFromGltf(root) {
  root.updateMatrixWorld(true);
  const parts = {};
  root.traverse((o) => {
    if (!o.isMesh) return;
    const name = (o.material && o.material.name) || "";
    const role = ROLES.includes(name) ? name : "body";
    const g = o.geometry.clone().applyMatrix4(o.matrixWorld);
    for (const a of Object.keys(g.attributes)) if (a !== "position" && a !== "normal") g.deleteAttribute(a);
    (parts[role] = parts[role] || []).push(g);
  });
  const out = { parts: {}, lights: {} };
  for (const role of ROLES) {
    const list = parts[role];
    if (!list || !list.length) continue;
    const same = list.every((g) => !!g.index === !!list[0].index);
    const m = list.length === 1 ? list[0] : mergeGeometries(same ? list : list.map((g) => g.index ? g.toNonIndexed() : g));
    m.computeBoundingSphere();
    out.parts[role] = m;
  }
  const v = new THREE.Vector3();
  for (const [name, key] of [["light_left", "left"], ["light_right", "right"], ["light_tail", "tail"], ["light_beacon", "beacon"], ["light_landing", "landing"]]) {
    const e = root.getObjectByName(name);
    if (e) { e.getWorldPosition(v); out.lights[key] = [v.x, v.y, v.z]; }
  }
  const box = new THREE.Box3().setFromObject(root);
  out.height = box.max.y;
  out.len = box.max.z - box.min.z;
  return out;
}

/** Loads the class models; resolves when all have loaded or failed (each failure leaves that class on simple shapes). */
export function loadAircraftModels(base = "data/models/") {
  const loader = new GLTFLoader();
  return Promise.all(MODEL_CLASSES.map((cls) => loader.loadAsync(base + "aircraft-" + cls + ".glb").then((gltf) => {
    const m = modelFromGltf(gltf.scene);
    if (m.parts.body && ["left", "right", "tail", "beacon", "landing"].every((k) => m.lights[k])) glbModels.set(cls, m);
  }).catch((e) => console.warn("Cab View: no model for " + cls + " (" + (e && e.message || e) + "), simple shapes instead"))));
}

// The detailed models by type (data/models/types/<TYPE>.glb, scripts/blender/build-type-models.py), Draco compressed.
// Loaded only for types in the traffic, once each; drawn when the aircraft is big enough on screen (nearDetail), so
// the binoculars bring them in too. Far away the class model above is drawn.
let typeIndex = null, typeBase = "data/models/types/", typeLoader = null;
const typeModels = new Map();       // code -> Promise<model | null>
export function loadTypeIndex(base = "data/models/") {
  typeBase = base + "types/";
  return fetch(typeBase + "index.json").then((r) => r.ok ? r.json() : null).then((j) => { typeIndex = j; return j; })
    .catch(() => null);
}
function loadTypeModel(code) {
  if (typeModels.has(code)) return typeModels.get(code);
  if (!typeLoader) {
    typeLoader = new GLTFLoader();
    const draco = new DRACOLoader();
    draco.setDecoderPath(DRACO_PATH);
    typeLoader.setDRACOLoader(draco);
  }
  const p = typeLoader.loadAsync(typeBase + code + ".glb").then((gltf) => {
    const m = modelFromGltf(gltf.scene);
    return m.parts.body && ["left", "right", "tail", "beacon", "landing"].every((k) => m.lights[k]) ? m : null;
  }).catch((e) => { console.warn("Cab View: no detailed model for " + code + " (" + (e && e.message || e) + ")"); return null; });
  typeModels.set(code, p);
  return p;
}
// ---------------------------------------------------------------------------- airline logos on the fin
let logoIndex = null, logoBase = "data/logos/";
export function loadLogoIndex(base = "data/") {
  logoBase = base + "logos/";
  return fetch(logoBase + "index.json").then((r) => r.ok ? r.json() : null).then((j) => { logoIndex = j; return j; })
    .catch(() => null);
}
const logoMats = new Map();
function logoMat(url) {
  if (!logoMats.has(url)) {
    const tex = new THREE.TextureLoader().load(url);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    const m = new THREE.MeshStandardMaterial({ map: tex, transparent: true, depthWrite: false, roughness: 0.4, metalness: 0.05,
      polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    logoMats.set(url, m);
  }
  return logoMats.get(url);
}
// the two sides of a fin (triangles facing +x / -x), kept per tail geometry
const finSides = new WeakMap();
function finSide(geom) {
  if (finSides.has(geom)) return finSides.get(geom);
  const g = geom.index ? geom.toNonIndexed() : geom;
  const p = g.getAttribute("position").array;
  const side = { L: [], R: [] };
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i < p.length; i += 9) {
    a.fromArray(p, i); b.fromArray(p, i + 3); c.fromArray(p, i + 6);
    n.subVectors(c, b).cross(a.clone().sub(b)).normalize();
    if (n.x > 0.35) side.R.push(...p.subarray(i, i + 9));
    else if (n.x < -0.35) side.L.push(...p.subarray(i, i + 9));
  }
  const mk = (arr) => {
    const bg = new THREE.BufferGeometry();
    bg.setAttribute("position", new THREE.Float32BufferAttribute(arr, 3));
    bg.computeVertexNormals();
    const m = new THREE.Mesh(bg);
    m.updateMatrixWorld();
    return m;
  };
  const out = { L: mk(side.L), R: mk(side.R), pos: p };
  finSides.set(geom, out);
  return out;
}
const logoGeoms = new Map();
/** Decals of the airline's logo on both sides of the fin: meshes to add next to the tail, or []. */
function finLogos(geom, logo) {
  const key = geom.uuid + "|" + logo.aspect.toFixed(3);
  if (!logoGeoms.has(key)) {
    let geoms = null;
    try {
      const f = finSide(geom);
      const at = finLogoPlace(f.pos, logo.aspect);
      if (at) {
        geoms = [];
        for (const [mesh, sgn] of [[f.R, 1], [f.L, -1]]) {
          if (!mesh.geometry.getAttribute("position").count) continue;
          const size = new THREE.Vector3(at.w, at.h, 6);
          geoms.push(new DecalGeometry(mesh, new THREE.Vector3(0, at.y, at.z), new THREE.Euler(0, sgn * Math.PI / 2, 0), size));
        }
      }
    } catch (e) { console.warn("Cab View: no logo decal (" + (e && e.message || e) + ")"); }
    logoGeoms.set(key, geoms);
  }
  const geoms = logoGeoms.get(key);
  if (!geoms) return [];
  return geoms.map((g) => { const m = new THREE.Mesh(g, logoMat(logo.url)); m.renderOrder = 2; return m; });
}

const tailMats = new Map();
function tailMat(color) {
  if (!tailMats.has(color)) tailMats.set(color, std(new THREE.Color(color), 0.4, 0.05));
  return tailMats.get(color);
}

/** Geometry for one class: nose toward -z, wheels on y = 0. -> {body, tail, engine, rotor, lights: {...}} */
function classGeometry(k) {
  if (glbModels.has(k.cls)) return glbModels.get(k.cls);
  if (modelCache.has(k.cls)) return modelCache.get(k.cls);
  const L = k.len, r = k.fusD / 2, S = k.span;
  const gear = k.cls === "ga" || k.cls === "heli" ? r * 1.1 : r * 1.25;
  const body = [], tail = [], engine = [], rotor = [];
  const put = (list, g, x, y, z) => { g.translate(x, y + gear, z); list.push(g); };
  if (k.cls === "heli") {
    put(body, new THREE.SphereGeometry(r * 1.1, 14, 10).scale(1, 0.9, 1.5), 0, 0, -L * 0.12);
    put(body, new THREE.CylinderGeometry(r * 0.25, r * 0.12, L * 0.55, 8).rotateX(Math.PI / 2), 0, r * 0.2, L * 0.25);
    put(tail, new THREE.BoxGeometry(0.15, r * 1.4, L * 0.08), 0, r * 0.7, L * 0.5);
    put(rotor, new THREE.CylinderGeometry(S / 2, S / 2, 0.05, 28), 0, r * 1.25, -L * 0.1);
  } else {
    const cyl = L * 0.72;
    put(body, new THREE.CylinderGeometry(r, r, cyl, 16).rotateX(Math.PI / 2), 0, 0, 0);
    put(body, new THREE.SphereGeometry(r, 16, 10, 0, Math.PI * 2, 0, Math.PI / 2).rotateX(-Math.PI / 2).scale(1, 1, 1.9), 0, 0, -cyl / 2);
    put(body, new THREE.CylinderGeometry(r * 0.25, r, L * 0.22, 16).rotateX(Math.PI / 2).rotateX(Math.PI), 0, r * 0.35, cyl / 2 + L * 0.11);
    // wings: two swept slabs
    const chord = Math.max(1.2, L * (k.prop ? 0.09 : 0.16)), sweep = k.prop ? 0 : 0.5;
    const wy = k.wing === "high" ? r * 0.85 : -r * 0.45;
    for (const s of [-1, 1]) {
      const g = new THREE.BoxGeometry(S / 2, Math.max(0.12, r * 0.12), chord);
      g.translate(s * S / 4, 0, 0);
      g.rotateY(-s * sweep * 0.55);
      put(body, g, 0, wy, k.rear ? L * 0.05 : -L * 0.02);
    }
    // fin and tailplane
    const finH = k.fusD * (k.prop && k.cls === "ga" ? 1.2 : 1.6);
    const fin = new THREE.BoxGeometry(Math.max(0.1, r * 0.12), finH, L * 0.14);
    fin.rotateX(-0.35);
    put(tail, fin, 0, r + finH / 2 - 0.2, L * 0.4);
    const tpY = k.tail === "t" ? r + finH * 0.95 : r * 0.3;
    put(body, new THREE.BoxGeometry(S * 0.34, Math.max(0.08, r * 0.08), L * 0.08), 0, tpY, L * 0.45);
    // engines
    const eR = k.prop ? r * 0.35 : r * (k.cls === "heavy" || k.cls === "quad" ? 0.55 : 0.45);
    const eL = k.prop ? L * 0.12 : L * 0.12;
    if (k.cls === "ga") {
      put(rotor, new THREE.CylinderGeometry(1, 1, 0.04, 20).rotateX(Math.PI / 2), 0, 0, -L * 0.5);
    } else if (k.rear) {
      for (const s of [-1, 1]) put(engine, new THREE.CylinderGeometry(eR, eR * 0.9, eL, 12).rotateX(Math.PI / 2), s * (r + eR * 0.9), r * 0.3, L * 0.28);
    } else {
      const xs = k.engines === 4 ? [0.18, 0.34] : [k.prop ? 0.2 : 0.17];
      for (const fx of xs) for (const s of [-1, 1]) {
        put(engine, new THREE.CylinderGeometry(eR, eR * 0.9, eL, 12).rotateX(Math.PI / 2), s * S * fx, wy - (k.wing === "high" ? -eR * 0.2 : eR * 1.1), -L * 0.08);
        if (k.prop) put(rotor, new THREE.CylinderGeometry(S * 0.07, S * 0.07, 0.04, 20).rotateX(Math.PI / 2), s * S * fx, wy, -L * 0.08 - eL / 2 - 0.2);
      }
    }
  }
  const merge = (list) => {
    if (!list.length) return null;
    // a single geometry from several (all non-indexed, so they concatenate simply)
    const parts = list.map((g) => g.index ? g.toNonIndexed() : g);
    const n = parts.reduce((s, g) => s + g.getAttribute("position").count, 0);
    const pos = new Float32Array(n * 3), nor = new Float32Array(n * 3);
    let o = 0;
    for (const g of parts) { pos.set(g.getAttribute("position").array, o * 3); nor.set(g.getAttribute("normal").array, o * 3); o += g.getAttribute("position").count; }
    const m = new THREE.BufferGeometry();
    m.setAttribute("position", new THREE.BufferAttribute(pos, 3));
    m.setAttribute("normal", new THREE.BufferAttribute(nor, 3));
    m.computeBoundingSphere();
    return m;
  };
  const out = {
    parts: { body: merge(body), tail: merge(tail), engine: merge(engine), rotor: merge(rotor) },
    lights: {
      left: [-S / 2, gear + (k.wing === "high" ? r * 0.85 : -r * 0.4), 0], right: [S / 2, gear + (k.wing === "high" ? r * 0.85 : -r * 0.4), 0],
      tail: [0, gear + r * 0.4, L * 0.5], beacon: [0, gear + r * 1.05, 0], landing: [0, gear - r * 0.6, -L * 0.35]
    },
    height: gear + r * 2 + k.fusD * 1.6
  };
  modelCache.set(k.cls, out);
  return out;
}

function lightSprite(glow, color, size) {
  const m = new THREE.SpriteMaterial({ map: glow, color, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, sizeAttenuation: false });
  const s = new THREE.Sprite(m);
  s.scale.setScalar(size);
  s.renderOrder = 6;
  return s;
}

function meshes(g, cs) {
  const grp = new THREE.Group();
  for (const role of ROLES) {
    const geom = g.parts[role];
    if (geom) grp.add(new THREE.Mesh(geom, role === "tail" ? tailMat(tailColor(cs, logoIndex)) : mats[role]));
  }
  const logo = g.parts.tail && tailLogo(cs, logoIndex, logoBase);
  if (logo) for (const m of finLogos(g.parts.tail, logo)) grp.add(m);
  return grp;
}

function makeAircraft(glow, cs, type) {
  const k = aircraftClass(type, cs);
  const g = classGeometry(k);
  const root = new THREE.Group(), model = new THREE.Group();
  model.rotation.order = "YXZ";
  root.add(model);
  const far = meshes(g, cs);
  model.add(far);
  const L = {};
  const add = (name, pos, color, size) => { const s = lightSprite(glow, color, size); s.position.set(...pos); model.add(s); L[name] = s; };
  add("left", g.lights.left, 0xff2a1a, 0.012);
  add("right", g.lights.right, 0x2aff5a, 0.012);
  add("tail", g.lights.tail, 0xffffff, 0.01);
  add("beacon", g.lights.beacon, 0xff2010, 0.016);
  add("strobeL", g.lights.left, 0xffffff, 0.022);
  add("strobeR", g.lights.right, 0xffffff, 0.022);
  add("landing", g.lights.landing, 0xfff6e0, 0.022);
  model.traverse((o) => { o.userData.cs = cs; });
  const obj = { root, model, far, near: null, lights: L, cls: k, height: g.height, len: k.len, code: typeModelCode(type, typeIndex) };
  if (obj.code) loadTypeModel(obj.code).then((m) => {
    if (!m || obj.gone) return;
    const near = meshes(m, cs);
    near.traverse((o) => { o.userData.cs = cs; });
    near.visible = false;
    model.add(near);
    obj.near = near;
    obj.len = m.len;
    obj.nearLights = m.lights;
    obj.farLights = g.lights;
  });
  return obj;
}

/** Near: the detailed model and its light positions; far: the class model. */
function setDetail(obj, near) {
  if (!obj.near || obj.near.visible === near) return;
  obj.near.visible = near;
  obj.far.visible = !near;
  const pos = near ? obj.nearLights : obj.farLights;
  const L = obj.lights;
  for (const [name, key] of [["left", "left"], ["right", "right"], ["tail", "tail"], ["beacon", "beacon"], ["strobeL", "left"], ["strobeR", "right"], ["landing", "landing"]]) {
    if (L[name] && pos[key]) L[name].position.set(...pos[key]);
  }
}

// ---------------------------------------------------------------------------- the cab

function buildFrame(eyeM, headingTrue) {
  // the cab's eight window posts, sill and header round the eye, the front window centred on the cab's heading
  const g = new THREE.Group(), m = new THREE.MeshBasicMaterial({ color: COLORS.frame });
  const R = 2.9;
  for (let i = 0; i < 8; i++) {
    const a = (headingTrue + 22.5 + i * 45) * D2R;
    const post = new THREE.Mesh(new THREE.BoxGeometry(0.07, 2.6, 0.07), m);
    post.position.set(Math.sin(a) * R, 0.15, -Math.cos(a) * R);
    post.rotation.y = -a;
    post.rotateX(-0.2);                    // outward-leaning glass
    g.add(post);
  }
  const sill = new THREE.Mesh(new THREE.CylinderGeometry(R - 0.15, R - 0.15, 0.25, 8, 1, true), m);
  sill.position.y = -1.25; sill.rotation.y = -(headingTrue + 22.5) * D2R; g.add(sill);
  const console = new THREE.Mesh(new THREE.CircleGeometry(R - 0.2, 8).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: 0x15181c, side: THREE.DoubleSide }));
  console.position.y = -1.32; console.rotation.y = -(headingTrue + 22.5) * D2R; g.add(console);
  const header = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.35, R + 0.35, 0.35, 8, 1, true), m);
  header.position.y = 1.45; header.rotation.y = -(headingTrue + 22.5) * D2R; g.add(header);
  const roof = new THREE.Mesh(new THREE.CircleGeometry(R + 0.4, 8).rotateX(Math.PI / 2), m);
  roof.position.y = 1.62; roof.rotation.y = -(headingTrue + 22.5) * D2R; g.add(roof);
  for (const o of g.children) { o.material.side = THREE.DoubleSide; o.renderOrder = 10; }
  g.position.y = eyeM;
  return g;
}

// ---------------------------------------------------------------------------- selection (shared with the cab's screens)

function storeGet(key, dflt) {
  try { const s = localStorage.getItem("VATFLOW_" + key); return s ? JSON.parse(s) : dflt; } catch (e) { return dflt; }
}
function storeSet(key, v) {
  try { localStorage.setItem("VATFLOW_" + key, v === null || v === undefined ? "" : JSON.stringify(v)); } catch (e) { /* private mode */ }
}
function pick(cs) {
  storeSet("SELECT", cs ? { cs, t: Date.now() } : null);
  storeSet("SELECT_REV", (storeGet("SELECT_REV", 0) + 1) % 1000000);
}
function picked() {
  const s = storeGet("SELECT", null);
  return s && s.cs && Date.now() - s.t < 300000 ? s.cs : null;     // twr-ops.js SELECT_MS: 5 minutes
}

// ---------------------------------------------------------------------------- start

/**
 * start({container, onStatus, onInfo, timeOverride}) -> controller.
 * onStatus(text, isError): loading and feed state. onInfo({...}): airport, METAR, heading, counts.
 */
export async function start(opts) {
  const { container } = opts;
  const status = opts.onStatus || (() => {});
  const info = opts.onInfo || (() => {});

  // aircraft models load while the airport does; traffic waits for them (at most 8 s, then simple shapes)
  const modelsReady = Promise.race([Promise.all([loadAircraftModels(opts.modelBase), loadTypeIndex(opts.modelBase), loadLogoIndex(opts.dataBase)]),
    new Promise((r) => setTimeout(r, 8000))]);
  status("LOADING AIRPORT…");
  const { site, data } = await loadAirport();
  const elevFt = isFinite(data.elevFt) && data.elevFt ? data.elevFt : (VatflowSite.faaElevFt(data.arp || site.arp) || site.elevFt || 0);
  data.elevFt = elevFt;
  data.arp = data.arp || site.arp;
  const xy = localXY(data.arp);
  const eye = towerEye(site.icao, data, typeof VATFLOW_FAA_TOWERS !== "undefined" ? VATFLOW_FAA_TOWERS : null,
    typeof VATFLOW_TOWERS !== "undefined" ? VATFLOW_TOWERS : null);
  const eyeLocal = xy.toLocal(eye.lat, eye.lon);

  // renderer and scene
  const renderer = new THREE.WebGLRenderer({ antialias: true, logarithmicDepthBuffer: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5));
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  container.appendChild(renderer.domElement);
  const labels = new CSS2DRenderer();
  labels.domElement.className = "cv-labels";
  container.appendChild(labels.domElement);

  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(60, 1, 0.3, 250000);
  camera.rotation.order = "YXZ";
  camera.position.set(eyeLocal.e, eye.eyeM, -eyeLocal.n);

  const sky = new Sky();
  sky.scale.setScalar(240000);
  sky.renderOrder = ORDER.sky;
  sky.material.depthWrite = false;
  sky.position.copy(camera.position);
  const su = sky.material.uniforms;
  su.turbidity.value = 6; su.rayleigh.value = 1.6; su.mieCoefficient.value = 0.005; su.mieDirectionalG.value = 0.8;
  scene.add(sky);

  const sun = new THREE.DirectionalLight(0xffffff, 2);
  const hemi = new THREE.HemisphereLight(0xcfe3ff, 0x4b5b34, 1);
  scene.add(sun, sun.target, hemi);
  // soft reflections on the aircraft (standard materials only; the ground and buildings don't use them)
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  pmrem.dispose();
  scene.fog = new THREE.Fog(0xb8c4d0, 2000, 40000);

  const glow = glowTexture();
  const lights = makeLights(glow);
  status("BUILDING " + site.icao + "…");
  const apt = buildAirport(scene, data, lights);
  lights.build(scene);

  const frame = buildFrame(eye.eyeM, eye.headingTrue);
  frame.position.x = eyeLocal.e; frame.position.z = -eyeLocal.n;
  scene.add(frame);

  // clouds: the lowest layer of SCT or more below 15,000 ft
  const cloudMat = new THREE.MeshLambertMaterial({ map: cloudTexture(), transparent: true, depthWrite: false, side: THREE.DoubleSide, color: 0xffffff });
  cloudMat.map.repeat.set(60, 60);
  const cloud = new THREE.Mesh(new THREE.PlaneGeometry(160000, 160000).rotateX(-Math.PI / 2), cloudMat);
  cloud.visible = false;
  cloud.renderOrder = 20;
  scene.add(cloud);

  // view
  const view = { yaw: eye.headingTrue, pitch: -6, fov: 60, follow: false };
  let tags = true, frameOn = true, timeOverride = opts.timeOverride || null;
  let metar = parseMetar(""), metarAt = 0;

  // traffic
  const traffic = new Map();      // cs -> {track, obj, label, type, seen, disp}
  let feedAt = 0, feedOk = true, feedErr = "";
  function labelFor(cs) {
    const div = document.createElement("div");
    div.className = "cv-tag";
    div.addEventListener("pointerdown", (ev) => { ev.stopPropagation(); pick(picked() === cs ? null : cs); });
    const o = new CSS2DObject(div);
    o.center.set(0, 1);
    return { o, div };
  }
  async function pollFeed() {
    await modelsReady;
    try {
      const r = await fetch(FEED_URL, { cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      const feed = await r.json();
      const now = Date.now();
      const pilots = nearbyPilots(feed, data.arp, elevFt);
      const seen = new Set();
      for (const p of pilots) {
        const cs = p.callsign, fp = p.flight_plan || {};
        const type = fp.aircraft_short || fp.aircraft_faa || "";
        seen.add(cs);
        let t = traffic.get(cs);
        if (!t || t.type !== type) {
          if (t) { scene.remove(t.obj.root); t.obj.gone = true; }
          const obj = makeAircraft(glow, cs, type);
          const label = labelFor(cs);
          label.o.position.set(0, obj.height + 4, 0);
          obj.root.add(label.o);
          scene.add(obj.root);
          t = { track: t ? t.track : createTrack(elevFt), obj, label, type, disp: null };
          traffic.set(cs, t);
        }
        t.miss = 0;
        t.fp = { dep: fp.departure || "", arr: fp.arrival || "", rules: fp.flight_rules || "" };
        t.squawk = p.transponder;
        const loc = xy.toLocal(p.latitude, p.longitude);
        let ft = Date.parse(p.last_updated);
        if (!isFinite(ft) || ft > now) ft = now;
        t.track.update({ e: loc.e, n: loc.n, altFt: p.altitude, gs: p.groundspeed, hdg: p.heading, t: ft }, now);
      }
      for (const [cs, t] of traffic) {
        if (seen.has(cs)) continue;
        if (++t.miss >= 2) { scene.remove(t.obj.root); t.obj.gone = true; t.label.o.removeFromParent(); t.label.div.remove(); traffic.delete(cs); }
      }
      feedAt = now; feedOk = true; feedErr = "";
    } catch (e) {
      feedOk = false; feedErr = e.message || String(e);
    }
  }
  async function pollMetar() {
    try {
      const r = await fetch(METAR_URL + site.icao, { cache: "no-store" });
      if (r.ok) { metar = parseMetar(await r.text()); metarAt = Date.now(); }
    } catch (e) { /* keep the last one */ }
  }
  pollFeed(); pollMetar();
  const feedTimer = setInterval(pollFeed, FEED_MS), metarTimer = setInterval(pollMetar, METAR_MS);

  // input: drag to look round, wheel to zoom (binoculars), click an aircraft to pick it
  const el = renderer.domElement;
  let drag = null;
  el.addEventListener("pointerdown", (ev) => { drag = { x: ev.clientX, y: ev.clientY, yaw: view.yaw, pitch: view.pitch, moved: false }; el.setPointerCapture(ev.pointerId); });
  el.addEventListener("pointermove", (ev) => {
    if (!drag) return;
    const dx = ev.clientX - drag.x, dy = ev.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    const k = view.fov / el.clientHeight;                     // degrees per pixel
    view.yaw = (drag.yaw - dx * k + 360) % 360;
    view.pitch = Math.max(-80, Math.min(60, drag.pitch + dy * k));
    if (drag.moved) view.follow = false;
  });
  el.addEventListener("pointerup", (ev) => {
    const d = drag; drag = null;
    if (d && !d.moved) clickPick(ev);
  });
  el.addEventListener("wheel", (ev) => { ev.preventDefault(); zoom(ev.deltaY > 0 ? 1.12 : 1 / 1.12); }, { passive: false });
  const ray = new THREE.Raycaster();
  function clickPick(ev) {
    const r = el.getBoundingClientRect();
    ray.setFromCamera(new THREE.Vector2(((ev.clientX - r.left) / r.width) * 2 - 1, -((ev.clientY - r.top) / r.height) * 2 + 1), camera);
    // aircraft are small from the tower: take the one nearest the click within a few pixels
    let best = null, bestPx = 18;
    for (const [cs, t] of traffic) {
      const p = new THREE.Vector3(); t.obj.model.getWorldPosition(p);
      const s = p.clone().project(camera);
      if (s.z > 1) continue;
      const px = Math.hypot((s.x + 1) / 2 * r.width - (ev.clientX - r.left), (1 - s.y) / 2 * r.height - (ev.clientY - r.top));
      if (px < bestPx) { bestPx = px; best = cs; }
    }
    const hits = ray.intersectObjects([...traffic.values()].map((t) => t.obj.model), true);
    const cs = hits.length ? hits[0].object.userData.cs : best;
    pick(cs && cs !== picked() ? cs : null);
  }
  function zoom(f) { view.fov = Math.max(3, Math.min(75, view.fov * f)); }

  function resize() {
    const w = container.clientWidth, h = container.clientHeight;
    renderer.setSize(w, h, false);
    renderer.domElement.style.width = w + "px"; renderer.domElement.style.height = h + "px";
    labels.setSize(w, h);
    camera.aspect = w / h; camera.updateProjectionMatrix();
  }
  const ro = new ResizeObserver(resize); ro.observe(container); resize();

  function lookAt(e, n, up) {
    const dx = e - eyeLocal.e, dn = n - eyeLocal.n;
    view.yaw = (Math.atan2(dx, dn) / D2R + 360) % 360;
    view.pitch = Math.atan2((up || 0) - eye.eyeM, Math.hypot(dx, dn)) / D2R;
  }

  // ------------------------------------------------------------------ per frame
  const clock = { last: performance.now() };
  let selCs = null, selAt = 0, running = true, raf = 0;
  let duskCache = { day: -1, t: 0 };
  function simTime() {
    if (!timeOverride) return Date.now();
    if (timeOverride === "dusk") {
      // today's evening twilight: the sun 3 degrees below the horizon, whatever the season
      const day = Math.floor(Date.now() / 86400000);
      if (duskCache.day !== day) {
        const noon = day * 86400000 + ((12 - data.arp.lon / 15 + 24) % 24) * 3600000;
        let t = noon;
        while (t < noon + 12 * 3600000 && sunPosition(t, data.arp.lat, data.arp.lon).elevation > -3) t += 60000;
        duskCache = { day, t };
      }
      return duskCache.t;
    }
    // a fixed local solar hour today, for previews: day 13, dusk 18.5, night 23 (solar time at the field)
    const d = new Date(); d.setUTCHours(0, 0, 0, 0);
    return d.getTime() + ((timeOverride - data.arp.lon / 15 + 24) % 24) * 3600000;
  }
  function frameTick() {
    if (!running) return;
    raf = requestAnimationFrame(frameTick);
    const tNow = performance.now(), dt = Math.min(0.1, (tNow - clock.last) / 1000);
    clock.last = tNow;
    const now = Date.now();
    if (now - selAt > 400) { selCs = picked(); selAt = now; }

    // sun, sky, light, fog
    const sp = sunPosition(simTime(), data.arp.lat, data.arp.lon);
    const sunDir = new THREE.Vector3().setFromSphericalCoords(1, (90 - sp.elevation) * D2R, Math.PI - sp.azimuth * D2R);
    su.sunPosition.value.copy(sunDir);
    const day = smooth(-8, 8, sp.elevation), night = 1 - smooth(-6, 3, sp.elevation);
    const overcast = metar.ceilingFt !== null && metar.ceilingFt < 12000 ? (metar.layers.some((l) => l.cover === "OVC" || l.cover === "VV") ? 0.6 : 0.3) : 0;
    sun.position.copy(camera.position).addScaledVector(sunDir, 5000);
    sun.target.position.copy(camera.position);
    sun.intensity = Math.max(0, Math.sin(Math.max(0, sp.elevation) * D2R)) * 2.6 * (1 - overcast);
    hemi.intensity = 0.12 + 1.9 * day;
    scene.environmentIntensity = 0.08 + 0.6 * day;
    renderer.toneMappingExposure = 0.45 + 0.45 * day;
    const visM = Math.max(200, metar.visSm * 1609.34);
    const fogDay = new THREE.Color(0xb9c5d2).lerp(new THREE.Color(0x9aa1a8), overcast);
    const fogCol = new THREE.Color(0x070a10).lerp(fogDay, day);
    scene.fog.color.copy(fogCol);
    scene.fog.near = Math.min(800, visM * 0.15);
    scene.fog.far = Math.max(1500, Math.min(60000, visM * 1.7));
    if (metar.visSm < 3) scene.background = fogCol; else scene.background = null;
    sky.visible = metar.visSm >= 3;
    const layer = metar.layers.find((l) => l.cover !== "FEW" && l.ftAgl < 15000);
    cloud.visible = !!layer && metar.visSm >= 1;
    if (layer) {
      cloud.position.set(camera.position.x, layer.ftAgl * FT, camera.position.z);
      cloudMat.opacity = layer.cover === "SCT" ? 0.55 : layer.cover === "BKN" ? 0.85 : 0.97;
      cloudMat.color.copy(new THREE.Color(0x2a2d33).lerp(new THREE.Color(0xe8eaee), day));
      cloudMat.map.offset.x = (now / 1000 * (metar.windKt || 5) / 2000) % 1;
    }
    apt.buildingMat.emissive.setRGB(0.12 * night, 0.1 * night, 0.06 * night);
    lights.update(now, night, metar.visSm < 3 || (metar.ceilingFt !== null && metar.ceilingFt < 1000));

    // aircraft
    let counts = { ground: 0, air: 0 };
    const blink = (period, on, phase = 0) => ((now + phase) % period) < on;
    for (const [cs, t] of traffic) {
      const p = t.track.pose(now);
      if (!p) continue;
      let e = p.e, n = p.n, hdg = p.hdg;
      if (p.onGround && t.track.fix.gs >= 3) {
        const s = apt.snapper.snap(e, n, hdg);
        if (s) { e = s.e; n = s.n; hdg = s.hdg; }
      }
      // smooth what's drawn on the ground (snapping can step at a junction)
      if (!t.disp || !p.onGround) t.disp = { e, n, hdg };
      else {
        const k = Math.min(1, dt * 4);
        t.disp.e += (e - t.disp.e) * k; t.disp.n += (n - t.disp.n) * k;
        t.disp.hdg = (t.disp.hdg + angDiff(t.disp.hdg, hdg) * Math.min(1, dt * 3) + 360) % 360;
      }
      const root = t.obj.root;
      root.position.set(t.disp.e, p.onGround ? 0 : p.agl, -t.disp.n);
      t.obj.model.rotation.set(p.pitch * D2R, -t.disp.hdg * D2R, -p.bank * D2R);
      if (t.obj.near) setDetail(t.obj, nearDetail(camera.position.distanceTo(root.position), view.fov, t.obj.len, 45, container.clientHeight || 900));
      p.onGround ? counts.ground++ : counts.air++;
      // lights: nav always, beacon when moving or engines on (we can't tell: moving), strobes on the runway / airborne
      const moving = t.track.fix.gs >= 2, fast = t.track.fix.gs >= 40 || !p.onGround;
      const L = t.obj.lights, lightK = 0.06 + 0.94 * night;
      for (const s of [L.left, L.right, L.tail]) { s.material.opacity = lightK; }
      L.beacon.visible = moving && blink(1100, 120, cs.length * 97);
      L.beacon.material.opacity = 0.5 + 0.5 * night;
      L.strobeL.visible = L.strobeR.visible = fast && (blink(1300, 60) || blink(1300, 60, -180));
      L.landing.visible = fast && p.agl < 3000;
      L.landing.material.opacity = 0.12 + 0.88 * night;
      // tag
      const sel = cs === selCs;
      t.label.o.visible = tags || sel;
      if (t.label.o.visible) {
        const alt = p.onGround ? (t.track.fix.gs >= 3 ? "TAXI " + t.track.fix.gs : "") : String(Math.round(p.altFt / 100)).padStart(3, "0") + " " + t.track.fix.gs;
        const html = "<b>" + esc(cs) + "</b><span>" + esc(t.type || "") + " " + alt + "</span>";
        if (t.label.html !== html) { t.label.div.innerHTML = html; t.label.html = html; }
        t.label.div.classList.toggle("sel", sel);
      }
    }
    if (view.follow && selCs && traffic.has(selCs)) {
      const t = traffic.get(selCs), p = t.obj.root.position;
      const dx = p.x - camera.position.x, dz = p.z - camera.position.z;
      const wantYaw = (Math.atan2(dx, -dz) / D2R + 360) % 360;
      const wantPitch = Math.atan2(p.y + 3 - camera.position.y, Math.hypot(dx, dz)) / D2R;
      view.yaw = (view.yaw + angDiff(view.yaw, wantYaw) * Math.min(1, dt * 3) + 360) % 360;
      view.pitch += (wantPitch - view.pitch) * Math.min(1, dt * 3);
    }

    camera.fov = view.fov; camera.updateProjectionMatrix();
    camera.rotation.set(view.pitch * D2R, -view.yaw * D2R, 0);
    frame.visible = frameOn && view.fov >= 20;     // binoculars: up against the glass
    sky.position.copy(camera.position);
    renderer.render(scene, camera);
    labels.render(scene, camera);

    info({
      icao: site.icao, name: site.name || data.name || site.icao, metar: metar.raw, metarAt,
      heading: view.yaw, fov: view.fov, zoom: 60 / view.fov, ground: counts.ground, air: counts.air,
      feedAge: feedAt ? Math.round((now - feedAt) / 1000) : null, feedOk, feedErr,
      sunElev: sp.elevation, eye, selected: selCs, follow: view.follow, tags, frame: frameOn
    });
  }
  status("");
  frameTick();
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) { running = false; cancelAnimationFrame(raf); }
    else if (!running) { running = true; clock.last = performance.now(); frameTick(); }
  });

  return {
    site, data, eye, runways: apt.rwys,
    setTags(v) { tags = v; }, setFrame(v) { frameOn = v; },
    setTime(h) { timeOverride = h; },
    zoom, setFov(f) { view.fov = Math.max(3, Math.min(75, f)); },
    turn(d) { view.yaw = (view.yaw + d + 360) % 360; view.follow = false; },
    tilt(d) { view.pitch = Math.max(-80, Math.min(60, view.pitch + d)); },
    front() { view.yaw = eye.headingTrue; view.pitch = -6; view.fov = 60; view.follow = false; },
    follow(v) { view.follow = v === undefined ? !view.follow : v; },
    lookAtRunway(id, final) {
      for (const r of apt.rwys) for (const e of r.ends) {
        if (e.id !== id) continue;
        if (final) {
          // 4 nm out on the extended centreline, at about 1,300 ft (a 3-degree glidepath)
          const h = e.dir * D2R, d = 7400;
          lookAt(e.thr.e - Math.sin(h) * d, e.thr.n - Math.cos(h) * d, 390);
        } else lookAt(e.thr.e, e.thr.n, 0);
        view.follow = false;
        return true;
      }
      return false;
    },
    pick, picked,
    stop() { running = false; cancelAnimationFrame(raf); clearInterval(feedTimer); clearInterval(metarTimer); ro.disconnect(); renderer.dispose(); }
  };
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c])); }
