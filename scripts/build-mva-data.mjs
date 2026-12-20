// Builds data/mva/<FAC>.json and data/mva/index.json from the FAA's Minimum Vectoring Altitude charts (AIXM 5.1).
//
//   node scripts/build-mva-data.mjs                 download the list and the files from aeronav.faa.gov
//   node scripts/build-mva-data.mjs --dir <dir>     read <FAC>_MVA_FUS3.xml / _FUS5.xml from a local folder
//                                                   (and <dir>/index.html, the saved listing, if there is one)
//   --only PCT,A80                                  build just these facilities (index.json keeps the others)
//
// Only the <FAC>_MVA_FUS3 / _FUS5 files are used (FUS3 = 3 NM separation chart, FUS5 = 5 NM). Some names carry a
// year or version (DAB_MVA_FUS3_2026_v2.xml); when a facility has several, the newest by the listing's date wins,
// or by year and version without a listing. Center charts (ZxX_TAV) and charts without a FUS number are left out.
// The files are untrusted data: they are only read as text, never run.
import { readFileSync, writeFileSync, readdirSync, mkdirSync, existsSync } from "node:fs";
import { parseMvaAixm } from "../shared/approach-mva.js";

const BASE = "https://aeronav.faa.gov/MVA_Charts/AIXM/";
const TOL = 0.0005;      // Ramer-Douglas-Peucker tolerance, degrees (about 50 m)
const DIGITS = 4;        // about 11 m
const NAME = /^([A-Z0-9]+(?:_[A-Z0-9]+)*?)_MVA_FUS([35])(?:_(\d{4}))?(?:_[vV](\d+))?\.xml$/;

const args = process.argv.slice(2);
const opt = (k) => { const i = args.indexOf(k); return i >= 0 ? args[i + 1] : null; };
const dir = opt("--dir");
const only = opt("--only") ? new Set(opt("--only").toUpperCase().split(",")) : null;
const root = new URL("../", import.meta.url);
const outDir = new URL("data/mva/", root);
mkdirSync(outDir, { recursive: true });

// Listing: "4/8/2026  7:45 AM  229778 <A HREF="/MVA_Charts/AIXM/AVP_MVA_FUS3.xml">" -> {file: time}
function listingDates(html) {
  const out = {};
  for (const line of html.split(/<br>/i)) {
    const m = /(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(AM|PM)[\s\S]*?HREF="[^"]*\/([^"/]+\.xml)"/i.exec(line);
    if (!m) continue;
    const h = (+m[4] % 12) + (m[6].toUpperCase() === "PM" ? 12 : 0);
    out[m[7]] = Date.UTC(+m[3], +m[1] - 1, +m[2], h, +m[5]);
  }
  return out;
}

async function fetchText(url) {
  for (let i = 0; ; i++) {
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      return await r.text();
    } catch (e) {
      if (i >= 2) throw new Error(`${url}: ${e.message}`);
      await new Promise((res) => setTimeout(res, 2000));
    }
  }
}

let files, dates = {}, read;
if (dir) {
  files = readdirSync(dir).filter((f) => f.endsWith(".xml"));
  if (existsSync(`${dir}/index.html`)) dates = listingDates(readFileSync(`${dir}/index.html`, "utf8"));
  read = async (f) => readFileSync(`${dir}/${f}`, "utf8");
} else {
  const html = await fetchText(BASE);
  dates = listingDates(html);
  files = [...new Set([...html.matchAll(/HREF="[^"]*\/AIXM\/([^"/]+\.xml)"/gi)].map((m) => m[1]))];
  read = (f) => fetchText(BASE + encodeURIComponent(f));
}

// Pick one file per facility and chart.
const pick = {};
const rank = (f, m) => [dates[f] ?? 0, +(m[3] || 0), +(m[4] || 0), -f.length];
const better = (a, b) => { for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return a[i] > b[i]; return false; };
const skipped = [];
for (const f of files) {
  const m = NAME.exec(f);
  if (!m) { skipped.push(f); continue; }
  const fac = m[1], fus = `fus${m[2]}`;
  if (only && !only.has(fac)) continue;
  const r = rank(f, m);
  pick[fac] ??= {};
  if (!pick[fac][fus] || better(r, pick[fac][fus].rank)) pick[fac][fus] = { f, rank: r };
}

// Ramer-Douglas-Peucker on a closed flat ring (no closing point). Keeps the two points farthest apart as anchors.
function simplifyRing(r, tol) {
  const n = r.length / 2;
  if (n <= 4) return r.slice();
  const pts = Array.from({ length: n }, (_, i) => [r[2 * i], r[2 * i + 1]]);
  let far = 0, fd = -1;
  for (let i = 1; i < n; i++) { const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2; if (d > fd) { fd = d; far = i; } }
  const keep = new Uint8Array(n);
  keep[0] = keep[far] = 1;
  const seg = (a, b) => {                       // a..b along the ring (b may wrap)
    const stack = [[a, b]];
    while (stack.length) {
      const [s, e] = stack.pop();
      const P = pts[s], Q = pts[e % n];
      const dx = Q[0] - P[0], dy = Q[1] - P[1], L = Math.hypot(dx, dy);
      let best = -1, bd = tol;
      for (let k = s + 1; k < e; k++) {
        const R = pts[k % n];
        const d = L ? Math.abs(dy * (R[0] - P[0]) - dx * (R[1] - P[1])) / L : Math.hypot(R[0] - P[0], R[1] - P[1]);
        if (d > bd) { bd = d; best = k; }
      }
      if (best >= 0) { keep[best % n] = 1; stack.push([s, best], [best, e]); }
    }
  };
  seg(0, far);
  seg(far, n);
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(pts[i][0], pts[i][1]);
  return out.length >= 6 ? out : r.slice();
}
const round = (v) => +v.toFixed(DIGITS);

const notes = [];
function sectorsOf(xml, fac, fus, file) {
  const out = [];
  for (const s of parseMvaAixm(xml)) {
    if (s.ft == null) { notes.push(`${file}: ${s.n} has no usable MVA (${s.raw} ${s.uom}), left out`); continue; }
    if (s.ref && s.ref.toUpperCase() !== "MSL") { notes.push(`${file}: ${s.n} is referenced to ${s.ref}, left out`); continue; }
    if (s.uom !== "FT") notes.push(`${file}: ${s.n} in ${s.uom}, converted to feet`);
    const r = s.rings.map((ring) => simplifyRing(ring, TOL).map(round)).filter((ring, i) => i === 0 || ring.length >= 6);
    out.push({ n: s.n, ft: s.ft, r });
  }
  if (!out.length) notes.push(`${file}: no sectors`);
  return out.length ? out : null;
}

const indexUrl = new URL("index.json", outDir);
const index = only && existsSync(indexUrl) ? JSON.parse(readFileSync(indexUrl, "utf8")) : {};
const built = new Date().toISOString().slice(0, 10);
let total = 0;
for (const fac of Object.keys(pick).sort()) {
  const doc = { fac, src: "FAA MVA chart (AIXM)", fus3: null, fus5: null, files: {}, built };
  for (const fus of ["fus3", "fus5"]) {
    const p = pick[fac][fus];
    if (!p) continue;
    doc[fus] = sectorsOf(await read(p.f), fac, fus, p.f);
    doc.files[fus] = p.f;
  }
  if (!doc.fus3 && !doc.fus5) continue;
  const bbox = [Infinity, Infinity, -Infinity, -Infinity];
  for (const s of [...(doc.fus3 || []), ...(doc.fus5 || [])]) {
    const r = s.r[0];
    for (let i = 0; i < r.length; i += 2) {
      bbox[0] = Math.min(bbox[0], r[i]); bbox[1] = Math.min(bbox[1], r[i + 1]);
      bbox[2] = Math.max(bbox[2], r[i]); bbox[3] = Math.max(bbox[3], r[i + 1]);
    }
  }
  const text = JSON.stringify(doc);
  writeFileSync(new URL(`${fac}.json`, outDir), text + "\n");
  total += text.length + 1;
  index[fac] = { bbox, fus3: !!doc.fus3, fus5: !!doc.fus5 };
}
const sorted = Object.fromEntries(Object.keys(index).sort().map((k) => [k, index[k]]));
writeFileSync(indexUrl, JSON.stringify(sorted) + "\n");

const n = Object.keys(pick).length;
console.log(`${n} facilities, ${(total / 1e6).toFixed(2)} MB of charts`);
const only3 = Object.keys(index).filter((k) => index[k].fus3 && !index[k].fus5);
const only5 = Object.keys(index).filter((k) => !index[k].fus3 && index[k].fus5);
if (only3.length) console.log(`FUS3 only: ${only3.join(" ")}`);
if (only5.length) console.log(`FUS5 only: ${only5.join(" ")}`);
if (skipped.length) console.log(`not used (no FUS number): ${skipped.join(" ")}`);
for (const x of notes) console.log(x);
