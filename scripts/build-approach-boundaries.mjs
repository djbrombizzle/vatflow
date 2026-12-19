// Builds data/approach-boundaries.geojson: the outer boundary of every US approach control, for the GPD.
//
//   node scripts/build-approach-boundaries.mjs <TRACONBoundaries.geojson>
//
// Input: a release of the SimAware TRACON Project (https://github.com/vatsimnetwork/simaware-tracon-project, CC BY-SA 4.0).
// The result is adapted from it, so it stays under CC BY-SA 4.0 and must keep the credit (it is also shown in the GPD's
// Map Features menu). Only US facilities are kept, and a facility's areas are merged: lines between two of its own areas go.
import { readFileSync, writeFileSync } from "node:fs";

const src = process.argv[2];
if (!src) { console.error("usage: node scripts/build-approach-boundaries.mjs <TRACONBoundaries.geojson>"); process.exit(1); }
const root = new URL("../", import.meta.url);
const gj = JSON.parse(readFileSync(src, "utf8"));
const centers = JSON.parse(readFileSync(new URL("data/artcc-boundaries-low.geojson", root), "utf8"));

const polys = (g) => (g.type === "Polygon" ? [g.coordinates] : g.coordinates);
const inRing = (x, y, r) => {
  let c = false;
  for (let i = 0, j = r.length - 1; i < r.length; j = i++) {
    if (r[i][1] > y !== r[j][1] > y && x < ((r[j][0] - r[i][0]) * (y - r[i][1])) / (r[j][1] - r[i][1]) + r[i][0]) c = !c;
  }
  return c;
};
const centerRings = centers.features.flatMap((f) => polys(f.geometry).map((p) => p[0]));
const OUTSIDE_US = /^(MBPV|MY..|TNCM)$/;                 // inside ZMA's or ZSU's airspace, but foreign
const isUs = (id, [x, y]) => /^[A-Z0-9]{2,3}$/.test(id) && (centerRings.some((r) => inRing(x, y, r))
  || (y > 51 && y < 72 && x > -180 && x < -130)          // Alaska
  || (y > 18 && y < 23 && x > -161 && x < -154)          // Hawaii
  || (id === "GUM"));

const byId = new Map();
for (const f of gj.features) {
  for (const p of polys(f.geometry)) {
    const r = p[0].map((c) => [+c[0], +c[1]]);
    const c = [r.reduce((s, q) => s + q[0], 0) / r.length, r.reduce((s, q) => s + q[1], 0) / r.length];
    const id = f.properties.id;
    if (OUTSIDE_US.test(id) || !isUs(id, c)) continue;
    if (!byId.has(id)) byId.set(id, { name: f.properties.name, rings: [] });
    byId.get(id).rings.push(r);
  }
}

const EPS = 0.004;                                       // degrees, about 0.25 NM: the areas don't meet exactly
/** The outline of the union of rings, as polylines. */
function outline(rings) {
  const cov = (x, y) => rings.some((r) => inRing(x, y, r));
  const segs = [];
  for (const r of rings) {
    for (let i = 0; i < r.length; i++) {
      const a = r[i], b = r[(i + 1) % r.length];
      const dx = b[0] - a[0], dy = b[1] - a[1], len = Math.hypot(dx, dy);
      if (len < 1e-6) continue;
      const cuts = [0, 1];
      for (const q of rings) {
        if (q === r) continue;
        for (let k = 0; k < q.length; k++) {
          const c = q[k], d = q[(k + 1) % q.length];
          const t = ((c[0] - a[0]) * dx + (c[1] - a[1]) * dy) / (len * len);
          if (t > 0 && t < 1 && Math.abs((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / len < EPS) cuts.push(t);
          const ex = d[0] - c[0], ey = d[1] - c[1], den = dx * ey - dy * ex;
          if (Math.abs(den) < 1e-12) continue;
          const u = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / den, v = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / den;
          if (u > 0 && u < 1 && v >= 0 && v <= 1) cuts.push(u);
        }
      }
      cuts.sort((x, y) => x - y);
      const nx = (-dy / len) * EPS, ny = (dx / len) * EPS;
      for (let k = 0; k < cuts.length - 1; k++) {
        const t0 = cuts[k], t1 = cuts[k + 1];
        if ((t1 - t0) * len < 1e-6) continue;
        const m = (t0 + t1) / 2, x = a[0] + dx * m, y = a[1] + dy * m;
        if (cov(x + nx, y + ny) !== cov(x - nx, y - ny)) segs.push([[a[0] + dx * t0, a[1] + dy * t0], [a[0] + dx * t1, a[1] + dy * t1]]);
      }
    }
  }
  // Join the pieces end to end; the same stretch from two areas counts once.
  const key = (p) => Math.round(p[0] / EPS) + ":" + Math.round(p[1] / EPS);
  const seen = new Set(), ends = new Map(), list = [];
  for (const s of segs) {
    const k = [key(s[0]), key(s[1])];
    if (k[0] === k[1]) continue;
    const id = k.slice().sort().join("|");
    if (seen.has(id)) continue;
    seen.add(id);
    const e = { k, p: s, used: false };
    list.push(e);
    for (const x of k) { if (!ends.has(x)) ends.set(x, []); ends.get(x).push(e); }
  }
  const lines = [];
  for (const s of list) {
    if (s.used) continue;
    s.used = true;
    const line = s.p.slice();
    let lo = s.k[0], hi = s.k[1];
    for (const back of [false, true]) {
      for (;;) {
        const at = back ? lo : hi, n = (ends.get(at) || []).find((e) => !e.used);
        if (!n) break;
        n.used = true;
        const i = n.k[0] === at ? 1 : 0;
        if (back) { line.unshift(n.p[i]); lo = n.k[i]; } else { line.push(n.p[i]); hi = n.k[i]; }
      }
    }
    lines.push(line.map((p) => p.map((v) => +v.toFixed(4))));
  }
  return lines;
}

const features = [...byId].sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([id, f]) => {
  const ring = (r) => { const q = r.map((p) => p.map((v) => +v.toFixed(4))); if (String(q[0]) !== String(q[q.length - 1])) q.push(q[0]); return q; };
  const lines = f.rings.length === 1 ? [ring(f.rings[0])] : outline(f.rings);
  return { type: "Feature", properties: { id, name: f.name }, geometry: { type: "MultiLineString", coordinates: lines } };
});
const out = {
  type: "FeatureCollection",
  attribution: "Approach boundaries adapted from the SimAware TRACON Project (VATSIM)",
  source: "https://github.com/vatsimnetwork/simaware-tracon-project",
  license: "CC-BY-SA-4.0 https://creativecommons.org/licenses/by-sa/4.0/",
  changes: "US facilities only; the areas of one facility merged into its outer boundary; coordinates rounded",
};
writeFileSync(new URL("data/approach-boundaries.geojson", root),
  JSON.stringify(out).slice(0, -1) + ',"features":[\n' + features.map((f) => JSON.stringify(f)).join(",\n") + "\n]}\n");
console.log(features.length + " approach controls, " + features.reduce((n, f) => n + f.geometry.coordinates.length, 0) + " lines");
for (const f of features) if (f.geometry.coordinates.length > 1) console.log(f.properties.id, f.geometry.coordinates.map((l) => l.length).join(" "));
