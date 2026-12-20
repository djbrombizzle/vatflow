/**
 * Approach page (approach.html): tools for a TRACON controller. Advisory only: it sends nothing anywhere.
 *   SEQUENCE   landing order per runway, scheduled times, lose / gain (approach-core sequence)
 *   CENTER     what the center wants from us and what it owes us (vNAS rules + NTML; approach-center)
 *   DEPARTURES climbing, level, leaving below what center wants, in trail (approach-core climbAlerts + approach-center)
 *   WEATHER    approaches that work in this weather, ATIS / altimeter (approach-minima, approach-core atisAlerts)
 *   MVA        IFR aircraft below or about to go below the MVA (approach-mva; FAA MVA charts)
 *   SPLIT      positions needed in the next hour (approach-core splitForecast)
 * The map is a plain canvas: TRACON boundary, MVA sectors, finals, traffic.
 */
import {
  traconRings, traconAirports, ringsBox, sequence, createClimbLog, climbAlerts, atisInfo, atisAlerts, splitForecast, SPLIT_DEFAULTS,
  departureAt, fromPilot, groundAt, fmtZ, fmtMin, distNm, inRings, wakeCat, workloadForecast, workloadLevel, WORK_MIN
} from "./approach-core.js";
import { traconRules, makeResolver, crossingAlerts, handoffFtFor, trailLimits, trailAlerts, flowOf } from "./approach-center.js";
import { chartMvaAt, mvaAlerts } from "./approach-mva.js";
import { approachesFor, wxVsApproaches } from "./approach-minima.js";
import { parseRestriction } from "./dside-ntml.js";
import { setVatsimAtis, atisRunways, ensureDatis } from "./taxi-atis.js";
import { fetchStations } from "./datis-fetch.js";
import { parseMetar } from "./cab-view-core.js";
import { fetchArtccBoundaries, artccForPoint } from "./artcc-scope.js";

const HUB = "https://vatflow-hub-production.up.railway.app";
const FEED = "https://data.vatsim.net/v3/vatsim-data.json";
const FEED_MS = 15000, METAR_MS = 120000, RVR_MS = 120000, VNAS_MS = 3600000, NTML_MS = 120000;
const MAX_AIRPORTS = 14;
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const fl3 = (ft) => String(Math.round(ft / 100)).padStart(3, "0");
const getJson = async (u) => { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error("HTTP " + r.status); return r.json(); };
const getText = async (u) => { const r = await fetch(u, { cache: "no-store" }); if (!r.ok) throw new Error("HTTP " + r.status); return r.text(); };

const S = {
  tracon: "", name: "", rings: [], airports: [], primary: null, artcc: null, prefixes: [],
  runways: null, fixes: null, navaids: null, resolve: null, approaches: null, mva: null, mvaFac: "",
  rules: { give: [], receive: [], skipped: [], center: null }, rulesErr: "", ntml: [], ntmlErr: "",
  flights: [], ground: [], online: [], atis: {}, metars: {}, rvr: {}, elev: {}, arrRwys: {}, rwySrc: {},
  log: createClimbLog(), seqs: [], out: {}, feedAt: 0, feedErr: "", limits: { ...SPLIT_DEFAULTS }, sel: null,
  view: { cLat: 0, cLon: 0, nmPerPx: 0.25 }, layers: { mva: true, tags: true, others: false }, timers: [],
  ceilingFt: +(localStorage.getItem("vatflow_approach_ceiling") || 17000), ntmlAt: 0,
  prefiles: [], workAt: +(localStorage.getItem("vatflow_approach_workload") || 0), workAck: null
};
window.approachPage = S;

/* ---------------------------------------------------------------- start-up */

async function start() {
  const qs = new URLSearchParams(location.search);
  const want = (qs.get("tracon") || localStorage.getItem("vatflow_approach_tracon") || "").toUpperCase().trim();
  $("tracon").value = want;
  const [geo, runways, fixes, navaids] = await Promise.all([
    getJson("data/approach-boundaries.geojson"), getJson("data/nav/runways.json"), getJson("data/nav/fixes.json"), getJson("data/nav/navaids.json")
  ]);
  S.geo = geo; S.runways = runways; S.fixes = fixes; S.navaids = navaids;
  const list = $("traconList");
  list.innerHTML = geo.features.map((f) => `<option value="${esc(f.properties.id)}">${esc(f.properties.name || "")}</option>`).join("");
  getJson("data/nav/approaches.json").then((j) => { S.approaches = j; render(); }).catch(() => { S.approaches = null; });
  fetchArtccBoundaries("").catch(() => 0);
  if (want) open(want); else { $("loading").textContent = "TYPE A TRACON (A80, PCT, N90, C90 …)"; }
}

async function open(id) {
  id = String(id || "").toUpperCase().trim();
  const feat = S.geo.features.find((f) => f.properties.id === id);
  if (!feat) { $("loading").textContent = `NO TRACON "${id}" IN THE BOUNDARY DATA`; $("loading").classList.add("err"); return; }
  for (const t of S.timers) clearInterval(t);
  S.timers = [];
  Object.assign(S, { tracon: id, name: feat.properties.name || id, rings: traconRings(feat), seqs: [], out: {}, flights: [], ground: [], atis: {}, metars: {}, rvr: {}, arrRwys: {}, rwySrc: {},
    rules: { give: [], receive: [], skipped: [], center: null }, rulesErr: "", ntml: [], mva: null, mvaFac: "", sel: null });
  S.log = createClimbLog();
  localStorage.setItem("vatflow_approach_tracon", id);
  history.replaceState(null, "", "?tracon=" + id);
  S.prefixes = (typeof TRACON_PREFIX_MAP !== "undefined" && TRACON_PREFIX_MAP[id]) || [];
  const all = traconAirports(S.rings, S.runways, S.prefixes);
  const want = new Set(S.prefixes.flatMap((p) => ["K" + p, "P" + p, p]));
  // the TRACON's own airports first, then the bigger fields nearest the main one
  const prim = all.filter((a) => want.has(a.icao)), main = prim[0] || all[0];
  const rest = all.filter((a) => !want.has(a.icao) && a.longestFt >= 5000)
    .sort((a, b) => distNm(a.lat, a.lon, main.lat, main.lon) - distNm(b.lat, b.lon, main.lat, main.lon));
  S.airports = [...prim, ...rest].slice(0, MAX_AIRPORTS);
  if (!S.airports.length) S.airports = all.slice(0, 3);
  S.primary = S.airports[0] || null;
  const box = ringsBox(S.rings);
  S.view.cLat = S.primary ? S.primary.lat : (box.s + box.n) / 2;
  S.view.cLon = S.primary ? S.primary.lon : (box.w + box.e) / 2;
  fitView(box);
  S.resolve = makeResolver([S.fixes, S.navaids], S.primary ? [S.primary.lat, S.primary.lon] : [S.view.cLat, S.view.cLon]);
  $("traconName").textContent = `${id} · ${S.name}`;
  $("aptChips").innerHTML = S.airports.map((a) => `<span class="chip apt" data-icao="${a.icao}">${a.icao}</span>`).join("");
  $("loading").textContent = ""; $("loading").classList.remove("err");
  loadMva(id);
  await fetchArtccBoundaries("").catch(() => 0);
  S.artcc = S.primary ? artccForPoint(S.primary.lat, S.primary.lon) : null;
  pollFeed(); pollMetars(); pollRvr(); pollVnas(); pollNtml();
  S.timers.push(setInterval(pollFeed, FEED_MS), setInterval(pollMetars, METAR_MS), setInterval(pollRvr, RVR_MS),
    setInterval(pollVnas, VNAS_MS), setInterval(pollNtml, NTML_MS));
  render();
}

function fitView(box) {
  const c = $("scope"), w = c.clientWidth || 800, h = c.clientHeight || 600;
  const nmW = (box.e - box.w) * 60 * Math.cos((S.view.cLat * Math.PI) / 180), nmH = (box.n - box.s) * 60;
  S.view.nmPerPx = Math.max(0.05, Math.min(2, Math.max(nmW / w, nmH / h) * 1.08));
}

async function loadMva(id) {
  try {
    const idx = await getJson("data/mva/index.json");
    let key = idx[id] ? id : Object.keys(idx).find((k) => k.startsWith(id + "_"));
    if (!key && S.primary) {
      // a TRACON with another name for its chart: the one whose box holds the airport, smallest first
      key = Object.entries(idx).filter(([, v]) => v.bbox && S.primary.lon >= v.bbox[0] && S.primary.lon <= v.bbox[2] && S.primary.lat >= v.bbox[1] && S.primary.lat <= v.bbox[3])
        .sort((a, b) => (a[1].bbox[2] - a[1].bbox[0]) * (a[1].bbox[3] - a[1].bbox[1]) - (b[1].bbox[2] - b[1].bbox[0]) * (b[1].bbox[3] - b[1].bbox[1]))
        .map(([k]) => k)[0];
    }
    if (!key) { S.mva = null; S.mvaFac = ""; render(); return; }
    S.mva = await getJson(`data/mva/${key}.json`); S.mvaFac = key;
  } catch (_) { S.mva = null; }
  render();
}

/* ---------------------------------------------------------------- feeds */

async function pollFeed() {
  const id = S.tracon;
  try {
    const j = await getJson(FEED);
    if (id !== S.tracon) return;
    S.feedAt = Date.now(); S.feedErr = "";
    const box = ringsBox(S.rings), pad = 3;
    const near = (p) => p.latitude > box.s - pad && p.latitude < box.n + pad && p.longitude > box.w - pad * 1.3 && p.longitude < box.e + pad * 1.3;
    const ours = new Set(S.airports.map((a) => a.icao));
    const flights = [], ground = [];
    for (const p of j.pilots || []) {
      const fp = p.flight_plan || {};
      const mine = ours.has(fp.arrival) || ours.has(fp.departure);
      if (!near(p) && !(mine && ours.has(fp.arrival))) continue;
      const f = fromPilot(p);
      if (!Number.isFinite(f.lat)) continue;
      const at = S.airports.find((a) => groundAt(f, a));
      if (at) { if (!(at.icao in S.elev) || f.alt < S.elev[at.icao]) S.elev[at.icao] = f.alt; ground.push({ ...f, at: at.icao }); continue; }
      f.status = "AIRBORNE";
      S.log.add(f.callsign, f.t || Date.now(), f.alt);
      flights.push(f);
    }
    S.log.prune(new Set(flights.map((f) => f.callsign)));
    S.flights = flights; S.ground = ground; S.prefiles = j.prefiles || [];
    // ATIS: the arrival one when a field has two
    S.atis = {};
    for (const a of j.atis || []) {
      const icao = a.callsign.split("_")[0];
      if (!ours.has(icao)) continue;
      const text = (a.text_atis || []).join(" ");
      if (!S.atis[icao] || /_A_ATIS$/.test(a.callsign)) S.atis[icao] = { text, cs: a.callsign, freq: a.frequency };
    }
    // Runways in use: VATFLOW's shared reading (taxi-atis.js), the VATSIM ATIS first, else the FAA D-ATIS
    setVatsimAtis(j.atis || []);
    readRunways();
    for (const ap of datisFields()) ensureDatis(ap.icao, ap.ends.map((e) => e[0])).then((got) => { if (got && id === S.tracon) { readRunways(); compute(); render(); } });
    // positions open in the TRACON: <prefix>_..._APP / _DEP
    const pre = new Set(S.prefixes.concat(S.airports.map((a) => a.icao.replace(/^K/, ""))));
    S.online = (j.controllers || []).filter((c) => /_(APP|DEP)$/.test(c.callsign) && pre.has(c.callsign.split("_")[0]) && c.facility === 5)
      .map((c) => ({ callsign: c.callsign, freq: c.frequency, name: c.name }));
    compute();
  } catch (e) { S.feedErr = /HTTP|fetch/i.test(String(e && e.message)) ? "VATSIM FEED NOT REACHABLE" : "FEED ERROR: " + (e && e.message); console.error(e); }
  render();
}

/**
 * Fields worth asking for a D-ATIS: the ones on atis.info's station list. Most satellites have none, and asking each
 * one costs a burst of failed requests.
 */
let datisStations = null, stationsAsked = false;
function datisFields() {
  const prim = new Set(S.prefixes.flatMap((p) => ["K" + p, "P" + p, p]));
  if (!stationsAsked) { stationsAsked = true; fetchStations().then((l) => { if (l && l.length) datisStations = new Set(l); }).catch(() => 0); }
  const listed = (a) => datisStations.has(a.icao) || datisStations.has(a.icao.replace(/^K/, ""));
  // until the station list is in: the main fields and any with a long runway (where D-ATIS usually is)
  return S.airports.filter((a) => (datisStations ? listed(a) : prim.has(a.icao) || a.longestFt >= 8000));
}

function readRunways() {
  S.arrRwys = {}; S.rwySrc = {};
  for (const ap of S.airports) {
    const r = atisRunways(ap.icao, ap.ends.map((e) => e[0]));
    // a departure-only reading still tells the flow: land on those when no arrival runway is named
    const arr = r.arr.length ? r.arr : r.dep;
    if (arr.length) { S.arrRwys[ap.icao] = arr; S.rwySrc[ap.icao] = r.label + (r.code ? " " + r.code : "") + (r.arr.length ? "" : " (DEP RWYS)"); continue; }
    // no ATIS names a runway: land into a wind of 5 kt or more (true headings both); calm = the flow traffic lines up on
    const m = S.metars[ap.icao] && parseMetar(S.metars[ap.icao]);
    if (m && m.windDir != null && m.windKt >= 5) {
      // the ends best lined up with the wind (and their parallels), not every end with a headwind
      const off = (e) => Math.abs(((e[3] - m.windDir + 540) % 360) - 180);
      const best = Math.min(...ap.ends.map(off));
      const into = best < 90 ? ap.ends.filter((e) => off(e) <= best + 15).map((e) => e[0]) : [];
      if (into.length) { S.arrRwys[ap.icao] = into; S.rwySrc[ap.icao] = `NO ATIS: INTO THE WIND ${String(m.windDir).padStart(3, "0")}/${m.windKt}`; }
    }
  }
}

async function pollMetars() {
  const ids = S.airports.map((a) => a.icao);
  if (!ids.length) return;
  try {
    const t = await getText("https://metar.vatsim.net/metar.php?id=" + ids.join(","));
    for (const line of t.split("\n").map((l) => l.trim()).filter(Boolean)) S.metars[line.split(" ")[0]] = line;
    readRunways(); compute();
  } catch (_) { /* keeps the last */ }
  render();
}

async function pollRvr() {
  const a = S.primary;
  if (!a || !/^K/.test(a.icao)) return;
  try { const j = await getJson(`${HUB}/hub/rvr?airport=${a.icao}`); if (j.ok) S.rvr[a.icao] = j; } catch (_) { /* no RVR */ }
  render();
}

async function pollVnas() {
  const id = S.tracon;
  if (!S.artcc) { S.rulesErr = "CENTER NOT KNOWN"; return; }
  try {
    const j = await getJson(`${HUB}/hub/vnas-restrictions?artcc=${S.artcc}`);
    if (id !== S.tracon) return;
    if (!j || !j.ok) throw new Error((j && j.error) || "no data");
    S.rules = traconRules(j, S.tracon); S.rulesErr = "";
  } catch (e) { S.rulesErr = "vNAS RESTRICTIONS NOT REACHABLE"; }
  compute(); render();
}

async function pollNtml() {
  try {
    const j = await getJson(`${HUB}/hub/ntml`);
    S.ntml = (j.items || []).map((x) => ({ ...x, p: parseRestriction(x.restriction) })); S.ntmlAt = Date.now();
    S.ntmlErr = j.enabled === false ? "NTML IS OFF ON THE HUB" : j.error ? "NTML: " + j.error : "";
  } catch (_) { S.ntmlErr = "NTML NOT REACHABLE"; }
  render();
}

/* ---------------------------------------------------------------- the tools */

function compute() {
  const now = Date.now(), ours = new Set(S.airports.map((a) => a.icao));
  const env = { resolve: S.resolve, airports: ours, rate: (cs) => { const r = S.log.rate(cs); return r ? r.fpm : null; },
    flowOf: (icao) => { const ap = S.airports.find((a) => a.icao === icao), r = (S.arrRwys[icao] || [])[0]; const e = ap && r && ap.ends.find((x) => x[0] === r); return e ? flowOf(e[3]) : null; } };
  // 10 arrival sequence, for each airport with arrivals
  S.seqs = S.airports.map((a) => {
    const arr = S.flights.filter((f) => f.arr === a.icao);
    if (!arr.length) return null;
    return { icao: a.icao, ...sequence({ icao: a.icao, lat: a.lat, lon: a.lon, ends: a.ends }, arr, S.arrRwys[a.icao] || []) };
  }).filter(Boolean);
  // 11 center
  const center = crossingAlerts(S.flights, S.rules, S.rings, env);
  // 12 departures
  const deps = S.flights.filter((f) => ours.has(f.dep) && f.arr !== f.dep && inRings(f.lat, f.lon, S.rings))
    .map((f) => ({ ...f, elevFt: S.elev[f.dep] || 0 }));
  const climb = climbAlerts(deps, S.log, S.rings, handoffFtFor(S.rules, env));
  const trail = trailAlerts(deps, trailLimits(S.rules, S.ntml, S.tracon, env));
  // 14 MVA: IFR only, not on a final
  let mva = [];
  if (S.mva) {
    const onFinal = new Set(S.seqs.flatMap((s) => s.runways.flatMap((r) => r.list.filter((x) => x.state === "FINAL" || x.state === "JOINING").map((x) => x.callsign))));
    const aps = Object.fromEntries(S.airports.map((a) => [a.icao, { lat: a.lat, lon: a.lon, elevFt: S.elev[a.icao] || 0 }]));
    mva = mvaAlerts(S.flights.filter((f) => f.rules !== "V" && !onFinal.has(f.callsign) && inRings(f.lat, f.lon, S.rings))
      .map((f) => ({ cs: f.callsign, lat: f.lat, lon: f.lon, alt: f.alt, gs: f.gs, hdg: f.hdg, vs: env.rate(f.callsign), arr: f.arr, dep: f.dep })), S.mva, { airports: aps });
  }
  // 15 split
  const depsSoon = S.ground.map((g) => ({ callsign: g.callsign, dep: g.at, at: departureAt(g, now) })).filter((d) => d.at);
  const split = splitForecast(S.seqs, depsSoon, S.online, S.limits, now);
  // workload threshold: connected aircraft (red) and with prefiles from our fields (yellow), next WORK_MIN minutes
  const work = workloadForecast({ flights: S.flights, ground: S.ground, prefiles: S.prefiles, airports: S.airports, rings: S.rings, now });
  S.out = { center, climb, trail, mva, split, deps, depsSoon, work };
}

/* ---------------------------------------------------------------- panels */

function render() {
  const now = Date.now();
  $("stat").textContent = S.feedErr || (S.feedAt ? `FEED ${fmtZ(S.feedAt)} · ${S.flights.length} AIRBORNE · ${S.ground.length} ON THE GROUND` : "LOADING…");
  $("stat").classList.toggle("err", !!S.feedErr);
  $("online").textContent = S.online.length ? S.online.map((o) => `${o.callsign} ${o.freq}`).join(" · ") : "NO APPROACH POSITION ONLINE";
  renderWork(); renderSeq(); renderCenter(); renderNtml(); renderDeps(); renderWx(); renderMva(); renderSplit();
  $("ceilVal").textContent = S.ceilingFt >= 30000 ? "ALL" : fl3(S.ceilingFt);
  const n = (S.out.center || []).length + (S.out.climb || []).length + (S.out.trail || []).length + (S.out.mva || []).length;
  document.title = (n ? `(${n}) ` : "") + `Approach ${S.tracon} — VATFLOW`;
  draw();
}

const hilite = (cs) => `<a class="cs${S.sel === cs ? " sel" : ""}" data-cs="${esc(cs)}">${esc(cs)}</a>`;
function head(id, title, count, cls = "") { $(id + "Head").innerHTML = `${title}${count != null ? ` <span class="n ${cls}">${count}</span>` : ""}`; }

function renderSeq() {
  const box = $("seqBody");
  if (!S.seqs.length) { head("seq", "ARRIVAL SEQUENCE", 0); box.innerHTML = `<div class="none">NO ARRIVALS INBOUND</div>`; return; }
  let n = 0, html = "";
  for (const s of S.seqs) {
    if (!s.runways.some((r) => r.list.length)) continue;
    const rwSrc = S.rwySrc[s.icao] || "NO ATIS: BY TRAFFIC";
    html += `<div class="sub">${s.icao} <span class="muted">LANDING ${s.runways.map((r) => r.id).join(" ") || "?"} (${rwSrc})</span></div>`;
    for (const rw of s.runways) {
      if (!rw.list.length) continue;
      html += `<table class="seq"><colgroup><col style="width:72px"><col style="width:46px"><col style="width:26px"><col style="width:30px"><col style="width:36px"><col style="width:40px"><col style="width:40px"><col></colgroup><tr><th colspan="2">${esc(rw.id)}</th><th>WK</th><th>NM</th><th>ALT</th><th>ETA</th><th>STA</th><th></th></tr>`;
      for (const r of rw.list.slice(0, 14)) {
        n++;
        const adv = r.tight ? `<span class="bad">${r.tight} NM SHORT</span>` : r.advice === "LOSE" ? `<span class="warn">LOSE ${fmtMin(r.adviceSec)}</span> <span class="muted">${esc(r.how)}</span>`
          : r.advice === "GAIN" ? `<span class="ok">GAIN ${fmtMin(r.adviceSec)}</span>` : r.frozen ? `<span class="muted">FROZEN</span>` : "";
        html += `<tr class="${r.state.toLowerCase()}"><td>${hilite(r.callsign)}</td><td class="muted">${esc(r.type)}</td><td>${r.wake === "B757" ? "7" : r.wake}</td><td>${r.distNm}</td>`
          + `<td>${fl3(r.alt)}</td><td>${fmtZ(r.eta).slice(0, 4)}</td><td>${fmtZ(r.sta).slice(0, 4)}</td><td>${adv}${r.gapNm ? ` <span class="muted">${r.gapNm}NM</span>` : ""}</td></tr>`;
      }
      if (rw.list.length > 14) html += `<tr><td colspan="8" class="muted">+${rw.list.length - 14} MORE</td></tr>`;
      html += `</table>`;
    }
  }
  head("seq", "ARRIVAL SEQUENCE", n);
  box.innerHTML = html || `<div class="none">NO ARRIVALS WITHIN 200 NM</div>`;
}

function renderCenter() {
  const a = S.out.center || [], r = S.rules;
  head("ctr", "WHAT CENTER WANTS", a.length, a.length ? "hot" : "");
  let html = "";
  if (S.rulesErr) html += `<div class="bad">${esc(S.rulesErr)}</div>`;
  html += a.length ? a.map((x) => `<div class="al ${x.kind.startsWith("WILL") ? "warn" : "bad"}">${hilite(x.callsign)} ${esc(x.text.slice(x.callsign.length + 1))}</div>`).join("")
    : `<div class="none">NO ARRIVAL OFF ITS LOA, NO DEPARTURE MISSING ITS FIX</div>`;
  const lines = (list, give) => list.map((x) => `<li>${give ? "→ " + esc(x.to) : "← " + esc(x.owner)}${(give ? x.toSectors : x.from).length ? " " + esc((give ? x.toSectors : x.from).join("/")) : ""}: ${esc(x.text)}${x.mit ? ` <b>${x.mit} MIT</b>` : ""}</li>`).join("");
  html += `<details><summary>LOA FROM vNAS (${S.artcc || "?"}): WE GIVE ${r.give.length} · WE GET ${r.receive.length}${r.skipped.length ? ` · ${r.skipped.length} NOT CHECKED` : ""}</summary>`
    + `<ul class="rules">${lines(r.give, true)}${lines(r.receive, false)}${r.skipped.map((s) => `<li class="muted">NOT CHECKED (${esc(s.why)}): ${esc(s.text)}</li>`).join("")}</ul></details>`;
  $("ctrBody").innerHTML = html;
}

/** NTML from the hub (the vATCSCC Discord channel, ntml-discord.js on the hub): what this TRACON and its center have to give or get. */
function renderNtml() {
  const now = Date.now(), up = (x) => String(x || "").toUpperCase();
  const ours = new Set(S.airports.map((a) => a.icao));
  const covers = (p) => (p.dests || []).some((d) => ours.has(d) || ours.has("K" + d));
  const rows = S.ntml.filter((x) => !(x.stopAt <= now)).map((x) => {
    const prov = up(x.providing), req = up(x.requesting);
    const role = prov === S.tracon ? "WE GIVE" : req === S.tracon ? "WE GET" : prov === S.artcc || req === S.artcc ? (covers(x.p) ? "OUR FIELDS" : "CENTER") : covers(x.p) ? "OUR FIELDS" : "";
    return role ? { x, role, prov, req } : null;
  }).filter(Boolean);
  const rank = { "WE GIVE": 0, "WE GET": 1, "OUR FIELDS": 2, CENTER: 3 };
  rows.sort((a, b) => rank[a.role] - rank[b.role] || (a.x.startAt || 0) - (b.x.startAt || 0));
  head("ntml", "NTML", rows.length, rows.some((r) => r.role === "WE GIVE") ? "hot" : "");
  const hhmm = (t) => (t ? fmtZ(t) : "");
  let html = S.ntmlErr ? `<div class="bad">${esc(S.ntmlErr)}</div>` : "";
  html += rows.length ? rows.map(({ x, role, prov, req }) => {
    const live = !x.startAt || x.startAt <= now;
    return `<div class="al ${role === "WE GIVE" ? "warn" : ""}"><span class="chip tag">${role}</span> <b>${esc(prov)} → ${esc(req)}</b> ${esc(up(x.restriction))}`
      + ` <span class="muted">${live ? "UNTIL " + hhmm(x.stopAt) : hhmm(x.startAt) + "-" + hhmm(x.stopAt)}${x.p.kind === "raw" ? " · NOT CHECKED" : ""}</span></div>`;
  }).join("") : `<div class="none">NO NTML LOGGED FOR ${esc(S.tracon)}${S.artcc ? " OR " + esc(S.artcc) : ""}</div>`;
  html += `<div class="foot muted">FROM THE vATCSCC NTML DISCORD CHANNEL${S.ntmlAt ? ", CHECKED " + fmtZ(S.ntmlAt) : ""}. MIT WE GIVE IS CHECKED UNDER DEPARTURES.</div>`;
  $("ntmlBody").innerHTML = html;
}

function renderDeps() {
  const c = S.out.climb || [], t = S.out.trail || [];
  head("dep", "DEPARTURES", c.length + t.length, c.length + t.length ? "hot" : "");
  let html = c.map((x) => `<div class="al ${x.kind === "LEVEL" ? "warn" : "bad"}">${hilite(x.callsign)} ${esc(x.text)}</div>`).join("")
    + t.map((x) => `<div class="al warn">${hilite(x.trail)} ${esc(x.text.slice(x.trail.length + 1))}</div>`).join("");
  if (!html) html = `<div class="none">DEPARTURES CLIMBING NORMALLY${(S.out.deps || []).length ? ` (${S.out.deps.length} IN THE AIR)` : ""}</div>`;
  $("depBody").innerHTML = html;
}

function rvrFor(icao, rwy) {
  const j = S.rvr[icao];
  const row = j && j.rows.find((r) => r.rwy === rwy);
  if (!row) return null;
  const v = String(row.td || "").replace(/[^\d<>]/g, "");
  if (/^>/.test(v)) return null;            // above the top of the scale
  const n = parseInt(v.replace(/[<>]/g, ""), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function renderWx() {
  let html = "", hot = 0;
  for (const a of S.airports.slice(0, 6)) {
    const raw = S.metars[a.icao];
    const at = S.atis[a.icao];
    const busy = S.seqs.some((s) => s.icao === a.icao && s.runways.some((r) => r.list.length)) || a === S.primary;
    // NO ATIS only matters where traffic is landing and someone could be running one
    const al = ((at || raw) ? atisAlerts(at ? at.text : null, raw) : []).filter((x) => x.kind !== "NO_ATIS" || (a === S.primary && S.online.length));
    if (!busy && !al.length) continue;
    const m = raw ? parseMetar(raw) : null;
    const rws = (S.arrRwys[a.icao] && S.arrRwys[a.icao].length ? S.arrRwys[a.icao] : (S.seqs.find((s) => s.icao === a.icao) || { runways: [] }).runways.map((r) => r.id));
    const ai = at ? atisInfo(at.text) : null;
    html += `<div class="sub">${a.icao} ${ai && ai.letter ? `<span class="chip">ATIS ${ai.letter}</span>` : ""} <span class="muted">${esc(raw || "NO METAR")}</span></div>`;
    html += `<div class="muted">RUNWAYS ${S.arrRwys[a.icao] ? esc(S.arrRwys[a.icao].join(" ")) + " FROM " + esc(S.rwySrc[a.icao]) : "NOT IN AN ATIS: BY TRAFFIC"}</div>`;
    for (const x of al) { if (x.kind !== "NO_ATIS") hot++; html += `<div class="al ${x.kind === "ALTIMETER" ? "bad" : "warn"}">${esc(x.text)}</div>`; }
    if (!m || !S.approaches) continue;
    const mvaFt = S.mva ? (chartMvaAt(S.mva, a.lat, a.lon) || {}).ft : null;
    for (const rw of rws.slice(0, 4)) {
      const list = approachesFor(S.approaches, a.icao, rw);
      if (!list.length) continue;
      const res = wxVsApproaches({ ceilingFt: m.ceilingFt, visSm: m.visSm, rvrFt: rvrFor(a.icao, rw), mvaFt }, list);
      const cls = res.summary === "VISUALS POSSIBLE" ? "ok" : /BELOW|ONLY/.test(res.summary) ? "warn" : "";
      if (cls === "warn") hot++;
      html += `<details class="wx"><summary><b>${esc(rw)}</b> <span class="${cls}">${esc(res.summary)}</span></summary><ul>`
        + `<li>VISUAL: ${esc(res.visual.status)} ${esc(res.visual.why)}</li>`
        + res.map((r) => `<li class="${r.status === "BELOW" ? "bad" : r.status === "MARGINAL" ? "warn" : ""}">${esc(r.name)}: ${esc(r.status)} · ${esc(r.why)}${r.lpv ? ` · ${esc(r.lpv.why)}` : ""}</li>`).join("") + `</ul></details>`;
    }
  }
  head("wx", "WEATHER VS APPROACHES", hot || null, hot ? "hot" : "");
  $("wxBody").innerHTML = (html || `<div class="none">NO WEATHER YET</div>`) + `<div class="foot muted">TYPICAL MINIMUMS (CAT C/D), NOT THE CHART'S. RVR FROM THE FAA WHERE PUBLISHED. CHECK THE PLATE.</div>`;
}

function renderMva() {
  const a = S.out.mva || [];
  head("mva", "BELOW MVA", a.length, a.length ? "hot" : "");
  if (!S.mva) { $("mvaBody").innerHTML = `<div class="none">NO FAA MVA CHART FOUND FOR ${esc(S.tracon)}</div>`; return; }
  $("mvaBody").innerHTML = (a.length ? a.map((x) => `<div class="al ${x.kind === "BELOW" ? "bad" : "warn"}">${hilite(x.cs)} ${x.kind === "BELOW" ? `${fl3(x.alt)} IN MVA ${fl3(x.mva)} (${x.below} FT LOW)` : `MVA ${fl3(x.mva)} IN ${x.in} S AT ${fl3(x.alt)}`}</div>`).join("")
    : `<div class="none">NO IFR AIRCRAFT BELOW THE MVA</div>`) + `<div class="foot muted">FAA MVA CHART ${esc(S.mvaFac)} (FUS3 / FUS5). IFR ONLY; FINALS AND DEPARTURES NEAR THE FIELD LEFT OUT. A HEADS-UP, NOT AN MSAW.</div>`;
}

/** The threshold popup: yellow = forecast over it with prefiles, red = connected aircraft over it. ACK hides it until it gets worse. */
function renderWork() {
  const w = S.out.work, t = S.workAt, lvl = workloadLevel(w, t), box = $("workAlert"), chip = $("workChip");
  chip.textContent = !t ? "OFF" : w ? `${w.connected}${w.prefiled ? "+" + w.prefiled : ""}/${t}` : `–/${t}`;
  chip.className = "wk " + lvl;
  chip.title = w ? `Next ${WORK_MIN} min: ${w.connected} connected aircraft, ${w.prefiled} prefiles from our fields` : "";
  const a = S.workAck;
  if (!lvl) S.workAck = null;
  const show = lvl && !(a && (a.level === lvl || (a.level === "red" && lvl === "yellow")) && w.total < a.total + 3);
  box.className = "workalert " + (show ? lvl : "");
  if (!show) return;
  box.innerHTML = lvl === "red"
    ? `<b>WORKLOAD: ${w.connected} CONNECTED AIRCRAFT IN THE NEXT ${WORK_MIN} MIN</b><span>OVER YOUR THRESHOLD OF ${t}${w.prefiled ? ` (+${w.prefiled} PREFILED)` : ""}. ASK FOR HELP NOW: OPEN ANOTHER POSITION.</span><button data-work="ack">ACK</button>`
    : `<b>FORECAST: ${w.total} AIRCRAFT IN THE NEXT ${WORK_MIN} MIN</b><span>${w.connected} CONNECTED + ${w.prefiled} PREFILED FROM OUR FIELDS, OVER YOUR THRESHOLD OF ${t}. CONSIDER ASKING FOR HELP.</span><button data-work="ack">ACK</button>`;
}

function renderSplit() {
  const f = S.out.split;
  if (!f) { head("split", "SPLITS", null); $("splitBody").innerHTML = ""; return; }
  head("split", "SPLITS", `${f.have}/${f.need}`, f.need > f.have ? "hot" : "");
  const max = Math.max(4, ...f.bins.map((b) => Math.max(b.arrivals, b.deps)));
  const bar = (n, cls) => `<span class="sb ${cls}" style="width:${Math.round((n / max) * 100)}%">${n || ""}</span>`;
  const w = S.out.work, lvl = workloadLevel(w, S.workAt);
  const work = w ? `<div class="sub">YOUR WORKLOAD, NEXT ${WORK_MIN} MIN <span class="${lvl === "red" ? "bad" : lvl === "yellow" ? "warn" : "muted"}">${w.connected} CONNECTED${w.prefiled ? ` + ${w.prefiled} PREFILED` : ""}${S.workAt ? ` · THRESHOLD ${S.workAt}` : " · NO THRESHOLD SET"}</span></div>`
    + `<details><summary>${w.total} AIRCRAFT</summary><ul>${w.list.map((x) => `<li class="${x.prefile ? "muted" : ""}">${x.prefile ? esc(x.callsign) : hilite(x.callsign)} ${esc(x.why)}${x.inMin ? " IN " + x.inMin + " MIN" : ""}</li>`).join("")}</ul></details>` : "";
  $("splitBody").innerHTML = work + f.bins.map((b) => `<div class="bin"><span class="muted">${fmtZ(b.start)}</span><div>${bar(b.arrivals, "arr")}${bar(b.deps, "dep")}</div></div>`).join("")
    + `<div class="muted legend"><span class="sw arr"></span>ARRIVALS <span class="sw dep"></span>DEPARTURES (NEXT HOUR, 15 MIN)</div>`
    + f.advice.map((x) => `<div class="al ${x.kind === "OPEN" ? "warn" : x.kind === "COMBINE" ? "ok" : ""}">${esc(x.text)}</div>`).join("")
    + `<div class="limits muted">ONE POSITION TAKES: FINAL <input data-k="finalPer15" value="${S.limits.finalPer15}"> FEEDER <input data-k="feederPer15" value="${S.limits.feederPer15}"> DEP <input data-k="depPer15" value="${S.limits.depPer15}"> / 15 MIN</div>`;
}

/* ---------------------------------------------------------------- the map */

function proj(lat, lon) {
  const c = $("scope"), k = Math.cos((S.view.cLat * Math.PI) / 180);
  return [c.clientWidth / 2 + ((lon - S.view.cLon) * 60 * k) / S.view.nmPerPx, c.clientHeight / 2 - ((lat - S.view.cLat) * 60) / S.view.nmPerPx];
}
function unproj(x, y) {
  const c = $("scope"), k = Math.cos((S.view.cLat * Math.PI) / 180);
  return [S.view.cLat - ((y - c.clientHeight / 2) * S.view.nmPerPx) / 60, S.view.cLon + ((x - c.clientWidth / 2) * S.view.nmPerPx) / 60 / k];
}

function draw() {
  const c = $("scope"), dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight;
  if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; }
  const g = c.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = "#05080c"; g.fillRect(0, 0, w, h);
  g.font = "11px ui-monospace, Menlo, Consolas, monospace";
  // MVA sectors
  if (S.mva && S.layers.mva) {
    const sectors = S.mva.fus3 && S.mva.fus3.length ? S.mva.fus3 : S.mva.fus5 || [];
    g.strokeStyle = "rgba(120,110,70,0.55)"; g.lineWidth = 1;
    for (const s of sectors) {
      let sx = 0, sy = 0, n = 0;
      for (const r of s.r) {
        g.beginPath();
        for (let i = 0; i < r.length; i += 2) { const [x, y] = proj(r[i + 1], r[i]); i ? g.lineTo(x, y) : g.moveTo(x, y); if (r === s.r[0]) { sx += x; sy += y; n++; } }
        g.closePath(); g.stroke();
      }
      if (n && S.view.nmPerPx < 0.5) { g.fillStyle = "rgba(170,155,95,0.75)"; g.fillText(String(Math.round(s.ft / 100)), sx / n - 8, sy / n + 4); }
    }
  }
  // range rings from the primary
  if (S.primary) {
    const [px, py] = proj(S.primary.lat, S.primary.lon);
    g.strokeStyle = "rgba(60,80,100,0.35)";
    for (let nm = 10; nm <= 60; nm += 10) { g.beginPath(); g.arc(px, py, nm / S.view.nmPerPx, 0, Math.PI * 2); g.stroke(); }
  }
  // TRACON boundary
  g.strokeStyle = "#3d6f8f"; g.lineWidth = 1.5;
  for (const r of S.rings) { g.beginPath(); r.forEach(([la, lo], i) => { const [x, y] = proj(la, lo); i ? g.lineTo(x, y) : g.moveTo(x, y); }); g.stroke(); }
  // runways and finals
  for (const a of S.airports) {
    g.strokeStyle = "#9aa7b3"; g.lineWidth = 2;
    const done = new Set();
    for (const e of a.ends) {
      if (done.has(e)) continue;
      const o = a.ends.find((x) => x !== e && !done.has(x) && Math.abs(((x[3] - e[3] + 540) % 360) - 180) > 170 && distNm(x[1], x[2], e[1], e[2]) < 3);
      if (!o) continue;
      done.add(e); done.add(o);
      const [x1, y1] = proj(e[1], e[2]), [x2, y2] = proj(o[1], o[2]);
      g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
    }
    const [ax, ay] = proj(a.lat, a.lon);
    g.fillStyle = "#6f8090"; g.fillText(a.icao, ax + 6, ay - 6);
    if (S.arrRwys[a.icao]) { g.fillStyle = "#5fd38d"; g.fillText(`LDG ${S.arrRwys[a.icao].join(" ")} · ${S.rwySrc[a.icao]}`, ax + 6, ay - 18); }
  }
  g.lineWidth = 1; g.setLineDash([6, 5]); g.strokeStyle = "rgba(90,200,140,0.55)";
  const finals = [];
  for (const a of S.airports) {
    const seq = S.seqs.find((s) => s.icao === a.icao);
    if (seq && seq.runways.length) seq.runways.forEach((rw) => rw.thr && finals.push(rw));
    else for (const id of S.arrRwys[a.icao] || []) { const e = a.ends.find((x) => x[0] === id); if (e) finals.push({ id, thr: [e[1], e[2]], hdg: e[3] }); }
  }
  for (const rw of finals) {
    const h0 = ((rw.hdg + 180) * Math.PI) / 180, k = Math.cos((rw.thr[0] * Math.PI) / 180);
    const far = [rw.thr[0] + (Math.cos(h0) * 15) / 60, rw.thr[1] + (Math.sin(h0) * 15) / 60 / k];
    const [x1, y1] = proj(rw.thr[0], rw.thr[1]), [x2, y2] = proj(far[0], far[1]);
    g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke();
  }
  g.setLineDash([]);
  // traffic
  const hot = new Map();
  for (const x of S.out.mva || []) hot.set(x.cs, x.kind === "BELOW" ? "#ff5a5a" : "#ffb347");
  for (const sq of S.seqs) for (const rw of sq.runways) for (const r of rw.list) if (r.tight && !hot.has(r.callsign)) hot.set(r.callsign, "#ff5a5a");
  for (const x of [...(S.out.center || []), ...(S.out.climb || [])]) if (!hot.has(x.callsign)) hot.set(x.callsign, "#ffb347");
  for (const x of S.out.trail || []) if (!hot.has(x.trail)) hot.set(x.trail, "#ffb347");
  const ours = new Set(S.airports.map((a) => a.icao));
  for (const f of S.flights) {
    const arr = ours.has(f.arr), dep = ours.has(f.dep) && !arr;
    if (!arr && !dep && !S.layers.others) continue;
    if (S.ceilingFt < 30000 && f.alt > S.ceilingFt && !hot.has(f.callsign) && S.sel !== f.callsign) continue;     // above the ceiling: hidden, unless alerting or picked
    const [x, y] = proj(f.lat, f.lon);
    if (x < -50 || y < -50 || x > w + 50 || y > h + 50) continue;
    const col = hot.get(f.callsign) || (S.sel === f.callsign ? "#fff36b" : arr ? "#5fd38d" : dep ? "#5cc8ff" : "#7c8792");
    g.strokeStyle = col; g.fillStyle = col;
    const hr = (f.hdg * Math.PI) / 180, lead = (f.gs / 60) / S.view.nmPerPx;     // one minute
    g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(hr) * lead, y - Math.cos(hr) * lead); g.stroke();
    g.fillRect(x - 2.5, y - 2.5, 5, 5);
    if (S.layers.tags || hot.has(f.callsign) || S.sel === f.callsign) {
      g.fillText(f.callsign, x + 7, y - 4);
      g.fillText(`${fl3(f.alt)} ${String(Math.round(f.gs / 10)).padStart(2, "0")} ${wakeCat(f.type) === "B757" ? "7" : wakeCat(f.type)}`, x + 7, y + 8);
    }
  }
  // scale
  g.fillStyle = "#56677a"; g.fillText(`${Math.round(S.view.nmPerPx * 100) / 100} NM/PX · RINGS 10 NM`, 10, h - 10);
}

/* ---------------------------------------------------------------- interaction */

function wire() {
  $("bar").addEventListener("submit", (e) => { e.preventDefault(); open($("tracon").value); });
  const c = $("scope");
  let drag = null;
  c.addEventListener("pointerdown", (e) => { drag = { x: e.clientX, y: e.clientY, lat: S.view.cLat, lon: S.view.cLon, moved: false }; c.setPointerCapture(e.pointerId); });
  c.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
    if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
    const k = Math.cos((drag.lat * Math.PI) / 180);
    S.view.cLat = drag.lat + (dy * S.view.nmPerPx) / 60; S.view.cLon = drag.lon - (dx * S.view.nmPerPx) / 60 / k;
    draw();
  });
  c.addEventListener("pointerup", (e) => {
    if (drag && !drag.moved) {
      const r = c.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
      let best = null, bd = 12;
      for (const f of S.flights) { const [fx, fy] = proj(f.lat, f.lon), d = Math.hypot(fx - x, fy - y); if (d < bd) { bd = d; best = f.callsign; } }
      S.sel = best === S.sel ? null : best; render();
    }
    drag = null;
  });
  c.addEventListener("wheel", (e) => {
    e.preventDefault();
    const r = c.getBoundingClientRect(), [la, lo] = unproj(e.clientX - r.left, e.clientY - r.top);
    S.view.nmPerPx = Math.max(0.02, Math.min(3, S.view.nmPerPx * (e.deltaY > 0 ? 1.15 : 1 / 1.15)));
    const [la2, lo2] = unproj(e.clientX - r.left, e.clientY - r.top);
    S.view.cLat += la - la2; S.view.cLon += lo - lo2;
    draw();
  }, { passive: false });
  document.addEventListener("click", (e) => {
    const a = e.target.closest("[data-cs]");
    if (a) { S.sel = a.dataset.cs === S.sel ? null : a.dataset.cs; const f = S.flights.find((x) => x.callsign === S.sel); if (f) { S.view.cLat = f.lat; S.view.cLon = f.lon; } render(); }
    const ap = e.target.closest(".apt[data-icao]");
    if (ap) { const a2 = S.airports.find((x) => x.icao === ap.dataset.icao); if (a2) { S.view.cLat = a2.lat; S.view.cLon = a2.lon; S.view.nmPerPx = 0.12; draw(); } }
    const lay = e.target.closest("[data-layer]");
    if (lay) { S.layers[lay.dataset.layer] = !S.layers[lay.dataset.layer]; lay.classList.toggle("on", S.layers[lay.dataset.layer]); draw(); }
  });
  document.addEventListener("change", (e) => {
    const k = e.target.dataset && e.target.dataset.k;
    if (k) { const v = parseInt(e.target.value, 10); if (v > 0) { S.limits[k] = v; compute(); render(); } }
  });
  $("workAt").value = S.workAt || "";
  $("workAt").addEventListener("change", (e) => {
    const v = parseInt(e.target.value, 10);
    S.workAt = v > 0 ? v : 0; S.workAck = null;
    localStorage.setItem("vatflow_approach_workload", String(S.workAt)); render();
  });
  $("workAlert").addEventListener("click", (e) => {
    if (e.target.dataset.work === "ack") { const w = S.out.work; S.workAck = { level: workloadLevel(w, S.workAt), total: w ? w.total : 0 }; render(); }
  });
  $("ceil").value = String(Math.min(30000, S.ceilingFt));
  $("ceil").addEventListener("input", (e) => {
    S.ceilingFt = +e.target.value; localStorage.setItem("vatflow_approach_ceiling", String(S.ceilingFt));
    $("ceilVal").textContent = S.ceilingFt >= 30000 ? "ALL" : fl3(S.ceilingFt); draw();
  });
  window.addEventListener("resize", draw);
  for (const b of document.querySelectorAll("[data-layer]")) b.classList.toggle("on", !!S.layers[b.dataset.layer]);
}

wire();
start().catch((e) => { $("loading").textContent = "COULD NOT LOAD: " + (e && e.message); $("loading").classList.add("err"); });
