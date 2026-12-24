/**
 * Tower SUP desk (sup.html): one airport's runway configuration, SIDs per runway and IDS
 * information, saved to the vatflow hub's shared tower config (POST /taxi/config) so every tower
 * screen for that airport follows it. Pure parts: shared/sup-desk-core.js.
 *
 * Who may save: the hub decides (same rule as the IDST config): a signed-in VATFLOW user on
 * TWR / GND / DEL at the field, on its center's CTR, or an ARTCC editor for it. Everyone else sees
 * the airport's settings read-only.
 */
import { mountVatflowNav } from "./vatflow-nav.js";
import { initVatflowAuth, isSignedIn, login } from "./vatflow-auth.js";
import {
  loadTaxiConfig, saveTaxiConfig, syncTaxiConfigs, syncTaxiPermissions, canEditTaxiConfig,
  writableFields, taxiConfigAge, isTaxiConfigSynced,
} from "./taxi-config-store.js";
import { loadRunwayEnds, loadSidRunways, sidRunwaysFor } from "./taxi-runways.js";
import { atisRunways, ensureDatis, setVatsimAtis } from "./taxi-atis.js";
import { sidBase } from "./taxi-estimate.js";
import {
  APPROACHES, FLOWS, deskPatch, samePatch, notamLinesFromText, runwayPairs, sidRunwayEnds, idsText,
} from "./sup-desk-core.js";

const FEED_URL = "https://data.vatsim.net/v3/vatsim-data.json";
const POLL_MS = 60000;
const $ = id => document.getElementById(id);
const esc = s => String(s == null ? "" : s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

const S = {
  icao: "",
  ends: [],          // [{id, hdg, ...}]
  sids: [],          // [{base, pub: [ends]}]
  draft: null,       // {rwyMode, activeRunways, arrRunways, sidRules, ids}
  stored: null,      // the same, as on the hub
  canEdit: false,
  controllers: [],
  saving: false,
};

mountVatflowNav($("vatflowAppNav"), "sup");

/* ------------------------------------------------------------------ opening an airport */

function icaoOf(v) {
  let s = String(v || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (s.length === 3 && /^[A-Z]/.test(s)) s = "K" + s;
  return s.length === 4 ? s : "";
}

function draftFrom(cfg) {
  return deskPatch({
    rwyMode: cfg.rwyMode, activeRunways: cfg.activeRunways, arrRunways: cfg.arrRunways,
    sidRules: cfg.sidRules, ids: cfg.ids,
  });
}

async function openAirport(raw) {
  const icao = icaoOf(raw);
  if (!icao) { setAccess("ro", "Type a 4-letter airport (or a 3-letter US one), e.g. KATL."); return; }
  if (S.draft && S.icao && S.icao !== icao && dirty() && !confirm(`Drop the unsaved changes for ${S.icao}?`)) return;
  S.icao = icao;
  $("icao").value = icao;
  try { localStorage.setItem("vatflow.sup.icao", icao); } catch (e) { /* private mode */ }
  const u = new URL(location.href);
  u.searchParams.set("icao", icao);
  history.replaceState(null, "", u);
  $("links").innerHTML = `<a href="ids.html?icao=${icao}" target="_blank" rel="noopener">IDS page</a>` +
    `<a href="cab.html" target="_blank" rel="noopener">Web Cab</a><a href="idst.html" target="_blank" rel="noopener">IDST</a>`;
  setAccess("", `Loading ${icao}...`);

  const [ends, sidIdx] = await Promise.all([loadRunwayEnds(icao), loadSidRunways(), syncTaxiConfigs({ force: true })]);
  if (S.icao !== icao) return;
  S.ends = ends || [];
  const endIds = S.ends.map(e => e.id);
  const bySid = new Map();
  for (const [name, toks] of Object.entries(sidRunwaysFor(icao) || (sidIdx && sidIdx[icao]) || {})) {
    const b = sidBase(name);
    if (!b) continue;
    const set = bySid.get(b) || new Set();
    sidRunwayEnds(toks, endIds).forEach(r => set.add(r));
    bySid.set(b, set);
  }
  S.stored = draftFrom(loadTaxiConfig(icao));
  // SIDs the stored config names but the nav data doesn't (an old rule) stay listed so they can be cleared
  for (const b of [...Object.keys(S.stored.sidRules), ...Object.keys(S.stored.ids.intervals)]) if (!bySid.has(b)) bySid.set(b, new Set());
  S.sids = [...bySid.entries()].map(([base, set]) => ({ base, pub: [...set].sort() })).sort((a, b) => a.base.localeCompare(b.base));
  S.draft = JSON.parse(JSON.stringify(S.stored));
  $("desk").hidden = false;
  await refreshAccess();
  renderAll();
  refreshFeed();
}

async function refreshAccess() {
  await syncTaxiPermissions([S.icao]);
  S.canEdit = canEditTaxiConfig(S.icao);
  const how = { "artcc-editor": "an ARTCC editor for it", position: "you're working it", center: "you're on its center" };
  const rule = `You can change ${S.icao} while you're on its TWR, GND or DEL, on its center's CTR, or as an ARTCC editor for it.`;
  if (!isSignedIn()) {
    setAccess("ro", `Viewing only. <a href="#" id="signIn">Sign in with VATSIM</a> to make changes. ${esc(rule)}`);
    $("signIn")?.addEventListener("click", e => { e.preventDefault(); login(); });
  } else if (!S.canEdit) {
    setAccess("ro", `Viewing only: you can't change ${esc(S.icao)} right now. ${esc(rule)}`);
  } else {
    const via = (writableFields().get(S.icao) || {}).via || "";
    setAccess("ok", `You can change ${esc(S.icao)}${how[via] ? " (" + how[via] + ")" : ""}. Saved changes reach every tower screen for it within about a minute.`);
  }
}

function setAccess(kind, html) {
  const el = $("access");
  el.className = "access" + (kind ? " " + kind : "");
  el.innerHTML = html;
}

/* ------------------------------------------------------------------ drawing */

function dirty() { return !!(S.draft && S.stored) && !samePatch(S.draft, S.stored); }

function renderAll() {
  renderRunways();
  renderIds();
  renderSids();
  renderSaveBar();
}

function rwyState(id) {
  const d = S.draft.activeRunways.includes(id), a = S.draft.arrRunways.includes(id);
  return d && a ? "both" : d ? "dep" : a ? "arr" : "off";
}

function renderRunways() {
  const dis = !S.canEdit;
  document.querySelectorAll("#mode button").forEach(b => {
    b.classList.toggle("on", b.dataset.mode === S.draft.rwyMode);
    b.disabled = dis;
  });
  $("modeNote").textContent = S.draft.rwyMode === "manual"
    ? "The runways below are used whatever the ATIS says."
    : "The ATIS decides while it names runways; the runways below are used when it names none (no ATIS online).";
  const pairs = runwayPairs(S.ends);
  if (!pairs.length) { $("rwys").innerHTML = `<tr><td colspan="2" class="empty">No runway data for ${esc(S.icao)}.</td></tr>`; return; }
  const label = { off: "", dep: "DEP", arr: "ARR", both: "DEP+ARR" };
  $("rwys").innerHTML = pairs.map(p => `<tr><td class="rw">${p.join("/")}</td><td>` + p.map(id => {
    const st = rwyState(id), cls = st === "both" ? "dep arr" : st === "off" ? "" : st;
    return `<span class="chip ${cls}${dis ? " dis" : ""}" data-rwy="${id}" title="${dis ? "" : "Click: off, departures, arrivals, both"}"` +
      (st === "both" ? ' style="background:linear-gradient(90deg,#12361d 50%,#142c4a 50%)"' : "") + `>${id}${label[st] ? " " + label[st] : ""}</span>`;
  }).join("") + "</td></tr>").join("");
  renderRwyNow();
}

function renderRwyNow() {
  const endIds = S.ends.map(e => e.id);
  const r = atisRunways(S.icao, endIds);
  const ctl = S.controllers.filter(c => {
    const cs = String(c.callsign || "").toUpperCase(), pre = cs.split("_")[0], lid = S.icao.startsWith("K") ? S.icao.slice(1) : S.icao;
    return (pre === S.icao || pre === lid) && /_(DEL|GND|TWR|RMP)$/.test(cs);
  }).map(c => c.callsign);
  const age = taxiConfigAge(S.icao);
  $("rwyNow").innerHTML = `ATIS now (${esc(r.label)}${r.code ? " " + esc(r.code) : ""}): ` +
    `DEP <b>${esc(r.dep.join(" ") || "--")}</b> ARR <b>${esc(r.arr.join(" ") || "--")}</b>` +
    ` &middot; online: <b>${esc(ctl.join(" ") || "none")}</b>` +
    (age ? ` &middot; last saved ${esc(age)}` : isTaxiConfigSynced() ? " &middot; never set up" : "");
}

function triOpts(sel, val) {
  sel.innerHTML = ["auto", "on", "off"].map(v => `<option value="${v}"${v === val ? " selected" : ""}>${v.toUpperCase()}</option>`).join("");
}

function renderIds() {
  const ids = S.draft.ids, dis = !S.canEdit;
  $("approachList").innerHTML = APPROACHES.map(a => `<option value="${a}">`).join("");
  $("approach").value = ids.approach;
  for (const k of ["LC", "GC", "CD"]) $("sp" + k).value = ids.splits[k];
  triOpts($("fta"), ids.fta);
  triOpts($("ftd"), ids.ftd);
  triOpts($("rnav"), ids.rnav);
  $("flow").innerHTML = `<option value="">AUTO</option>` + FLOWS.map(f => `<option value="${f}"${f === ids.flow ? " selected" : ""}>${f}</option>`).join("");
  $("notams").value = ids.notams.join("\n");
  for (const id of ["approach", "spLC", "spGC", "spCD", "fta", "ftd", "rnav", "flow", "notams"]) $(id).disabled = dis;
}

function renderSids() {
  const dis = !S.canEdit, endIds = S.ends.map(e => e.id);
  if (!S.sids.length) { $("sids").innerHTML = `<tr><td colspan="4" class="empty">No SIDs published for ${esc(S.icao)} in the nav data.</td></tr>`; return; }
  $("sids").innerHTML = S.sids.map(s => {
    const cur = S.draft.sidRules[s.base] || "";
    const opts = [...new Set([...s.pub, ...endIds, ...(cur ? [cur] : [])])];
    return `<tr><td class="sid">${esc(s.base)}</td><td class="pub">${esc(s.pub.join(" ") || "-")}</td>` +
      `<td><select data-sid="${esc(s.base)}"${dis ? " disabled" : ""}><option value="">AUTO</option>` +
      opts.map(r => `<option value="${r}"${r === cur ? " selected" : ""}>${r}${s.pub.length && !s.pub.includes(r) ? " (not published)" : ""}</option>`).join("") +
      `</select></td><td><input class="iv" data-iv="${esc(s.base)}" maxlength="16" placeholder="-" value="${esc(S.draft.ids.intervals[s.base] || "")}"${dis ? " disabled" : ""}></td></tr>`;
  }).join("");
}

function renderSaveBar(msg, kind) {
  const d = dirty();
  $("save").disabled = !S.canEdit || !d || S.saving;
  $("revert").disabled = !d || S.saving;
  if (msg !== undefined) { $("msg").textContent = msg; $("msg").className = "msg" + (kind ? " " + kind : ""); }
  else if (d) { $("msg").textContent = "Unsaved changes."; $("msg").className = "msg"; }
}

/* ------------------------------------------------------------------ editing */

$("openForm").addEventListener("submit", e => { e.preventDefault(); openAirport($("icao").value); });

$("mode").addEventListener("click", e => {
  const b = e.target.closest("button[data-mode]");
  if (!b || !S.canEdit) return;
  S.draft.rwyMode = b.dataset.mode;
  renderRunways();
  renderSaveBar();
});

$("rwys").addEventListener("click", e => {
  const c = e.target.closest("[data-rwy]");
  if (!c || !S.canEdit) return;
  const id = c.dataset.rwy, next = { off: "dep", dep: "arr", arr: "both", both: "off" }[rwyState(id)];
  const dep = S.draft.activeRunways.filter(r => r !== id), arr = S.draft.arrRunways.filter(r => r !== id);
  if (next === "dep" || next === "both") dep.push(id);
  if (next === "arr" || next === "both") arr.push(id);
  S.draft.activeRunways = dep;
  S.draft.arrRunways = arr;
  renderRunways();
  renderSaveBar();
});

$("sids").addEventListener("change", e => {
  const sel = e.target.closest("select[data-sid]");
  if (!sel) return;
  if (sel.value) S.draft.sidRules[sel.dataset.sid] = sel.value; else delete S.draft.sidRules[sel.dataset.sid];
  renderSaveBar();
});
$("sids").addEventListener("input", e => {
  const inp = e.target.closest("input[data-iv]");
  if (!inp) return;
  const t = idsText(inp.value, 16);
  if (t) S.draft.ids.intervals[inp.dataset.iv] = t; else delete S.draft.ids.intervals[inp.dataset.iv];
  renderSaveBar();
});

function readIdsForm() {
  const ids = S.draft.ids;
  ids.approach = idsText($("approach").value, 16);
  for (const k of ["LC", "GC", "CD"]) ids.splits[k] = idsText($("sp" + k).value, 16);
  ids.fta = $("fta").value;
  ids.ftd = $("ftd").value;
  ids.rnav = $("rnav").value;
  ids.flow = $("flow").value;
  ids.notams = notamLinesFromText($("notams").value);
  renderSaveBar();
}
for (const id of ["approach", "spLC", "spGC", "spCD", "notams"]) $(id).addEventListener("input", readIdsForm);
for (const id of ["fta", "ftd", "rnav", "flow"]) $(id).addEventListener("change", readIdsForm);

$("revert").addEventListener("click", () => {
  S.draft = JSON.parse(JSON.stringify(S.stored));
  renderAll();
  renderSaveBar("Changes undone.");
});

const ERRORS = {
  auth_required: "Sign in with VATSIM first.",
  forbidden_airport: "The hub refused: you can't change this airport right now (not on its TWR / GND / DEL or center, and not an ARTCC editor for it).",
  hub_unreachable: "The VATFLOW hub can't be reached. Nothing was sent; try again.",
};

$("save").addEventListener("click", async () => {
  if (!S.canEdit || S.saving) return;
  S.saving = true;
  renderSaveBar("Saving...");
  const icao = S.icao, patch = deskPatch(S.draft);
  const res = await saveTaxiConfig(icao, patch);
  S.saving = false;
  if (S.icao !== icao) return;
  if (res.ok) {
    S.stored = draftFrom(res.config);
    S.draft = JSON.parse(JSON.stringify(S.stored));
    renderAll();
    renderSaveBar(`Saved. Every tower screen for ${icao} picks it up within about a minute.`, "ok");
  } else {
    // the store applied it locally before asking the hub: read the hub's copy back
    await syncTaxiConfigs({ force: true });
    S.stored = draftFrom(loadTaxiConfig(icao));
    renderSaveBar(ERRORS[res.error] || `Not saved (${res.error}).`, "err");
    if (res.error === "forbidden_airport" || res.error === "auth_required") { await refreshAccess(); renderAll(); }
  }
});

window.addEventListener("beforeunload", e => { if (dirty()) { e.preventDefault(); e.returnValue = ""; } });

/* ------------------------------------------------------------------ live data */

function refreshFeed() {
  fetch(FEED_URL, { cache: "no-store" })
    .then(r => (r.ok ? r.json() : null))
    .then(d => {
      if (!d) return;
      setVatsimAtis(d.atis || []);
      S.controllers = d.controllers || [];
      if (S.icao && S.draft) {
        renderRwyNow();
        ensureDatis(S.icao, S.ends.map(e => e.id)).then(got => { if (got) renderRwyNow(); });
      }
    })
    .catch(() => { /* the ATIS line just stays as it was */ });
}

setInterval(async () => {
  refreshFeed();
  if (!S.icao || !S.draft) return;
  await syncTaxiConfigs({ force: true });
  const fresh = draftFrom(loadTaxiConfig(S.icao));
  if (samePatch(fresh, S.stored)) return;
  // someone else saved: follow it unless this desk has unsaved changes of its own
  if (dirty()) { S.stored = fresh; renderSaveBar(`Someone else saved ${S.icao} meanwhile. Saving will replace their settings.`, "err"); return; }
  S.stored = fresh;
  S.draft = JSON.parse(JSON.stringify(fresh));
  renderAll();
  renderSaveBar("Updated with a change saved elsewhere.", "ok");
}, POLL_MS);

(async function start() {
  await initVatflowAuth();
  let first = new URLSearchParams(location.search).get("icao") || "";
  if (!first) { try { first = localStorage.getItem("vatflow.sup.icao") || ""; } catch (e) { first = ""; } }
  if (first) openAirport(first);
})();
