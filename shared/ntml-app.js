/*
 * VATFLOW NTML: a simulation of the FAA National Traffic Management Log (NTML 5.04, NTML Reference Guide R11).
 *
 * Two databases, as on the real sign-in screen:
 *   TPCOPS  the shared log on the VATFLOW hub (ntml-sync.js): real facilities, real coordination. Approved
 *           restrictions go from the hub to the KUSA hub and on to the EDSTs of the ARTCCs involved as GI.
 *   TPCTRN  training: the same engine (shared/ntml-engine.js) runs in this browser, kept in localStorage, and
 *           simulated facilities accept, conference and approve (DCC) on their own, and now and then propose
 *           restrictions on you.
 *
 * Text formats and Pending/Log rules: shared/ntml-core.js. Layout and wording follow the guide's exhibits.
 */
import { getAccessApiBase } from "./vatflow-access-api.js";
import { initVatflowAuth, getStoredToken, getSession, isSignedIn } from "./vatflow-auth.js";

const E = window.NtmlEngine, C = window.NtmlCore;
const VERSION = "5.04.00";
const LS = { me: "vatflow.ntml.me.v1", trn: "vatflow.ntml.trn.v1", lib: "vatflow.ntml.lib.v1", opt: "vatflow.ntml.opt.v1", rem: "vatflow.ntml.rem.v1" };
const MIN = 60e3;

/* ================================================================ small DOM helpers */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === "class") el.className = v;
    else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "html") el.innerHTML = v;
    else if (k in el && k !== "list") { try { el[k] = v; } catch (_) { el.setAttribute(k, v); } }
    else el.setAttribute(k, v === true ? "" : v);
  }
  const list = [];
  const walk = (k) => { if (k == null || k === false) return; if (Array.isArray(k) || (typeof NodeList !== "undefined" && k instanceof NodeList)) Array.from(k).forEach(walk); else list.push(k); };
  walk(kids);
  for (const c of list) el.append(c.nodeType ? c : document.createTextNode(String(c)));
  return el;
}
const txt = (cls = "", size, extra = {}) => h("input", { type: "text", class: cls, size: size || 6, ...extra });
const lab = (s, req) => h("label", { class: "l" + (req ? " r" : "") }, s);
function radios(name, opts, val, onchange) {
  const wrap = h("span", { class: "row", style: { gap: "8px" } });
  const els = opts.map((o) => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    const r = h("input", { type: "radio", name, value: v, checked: v === val, onchange: () => onchange && onchange(v) });
    wrap.append(h("label", null, r, " " + l));
    return r;
  });
  return { el: wrap, get value() { const r = els.find((x) => x.checked); return r ? r.value : ""; },
    set value(v) { els.forEach((x) => { x.checked = x.value === v; }); }, els };
}
function select(opts, val, cls = "") {
  const s = h("select", { class: cls });
  for (const o of opts) { const [v, l] = Array.isArray(o) ? o : [o, o]; s.append(h("option", { value: v, selected: v === val }, l)); }
  return s;
}
function combo(id, opts, cls = "", size = 10) {
  const dl = h("datalist", { id }, opts.map((o) => h("option", { value: o })));
  const i = txt(cls, size); i.setAttribute("list", id);
  return [i, dl];
}
let uid = 0;
const nid = (p) => p + "_" + (++uid);
const esc = (s) => String(s == null ? "" : s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const up = (s) => String(s || "").toUpperCase().trim();
function load(k, d) { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (_) { return d; } }
function store(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} }

/* ================================================================ state */
const S = {
  mode: null,              // "TPCOPS" | "TPCTRN"
  me: null,                // { fac, pos, oi, name, trainee }
  entries: [],
  online: [],
  connected: false,
  tab: "Log",
  opt: Object.assign({ current: true, filters: null, subs: "", tabs: C.TABS.slice(), simPropose: true, miscHours: 4 }, load(LS.opt, {})),
  fb: "",
  logSel: new Set(),
  pendSel: new Set(),
  search: "",
  seenPend: new Set(),
  seenEmrg: new Set(),
};
let desk, mainWin, paneHost, tabsEl, statusEls = {}, titleEl;
const panels = {};          // tab name -> panel object (built once)

function saveOpt() { store(LS.opt, S.opt); }
function subsList() {
  const base = [{ fac: "DCC", mode: "NOTIFY", types: ["EDCT", "RSTN", "OTHER"] }];   // every facility has DCC NOTIFY: EDCT RSTN OTHER
  return base.concat(C.parseSubs(S.opt.subs));
}
const byId = (id) => S.entries.find((e) => e.id === id);
const now = () => Date.now();

/* ================================================================ database: TPCOPS (hub) / TPCTRN (local) */
const db = {
  ws: null, acks: new Map(), ref: 0, engine: null, retry: 0, wantSignin: null,
  apply(op) {
    if (S.mode === "TPCTRN") {
      const r = this.engine.apply(op, ctxMe());
      if (r.ok) { this.persistTrn(); changed(); simSchedule(); }
      return Promise.resolve(r);
    }
    return new Promise((resolve) => {
      if (!this.ws || this.ws.readyState !== 1 || !S.connected) { resolve({ ok: false, error: "db_disconnected" }); return; }
      const ref = ++this.ref;
      this.acks.set(ref, resolve);
      this.ws.send(JSON.stringify({ type: "ntml-op", op, ref }));
      setTimeout(() => { if (this.acks.has(ref)) { this.acks.delete(ref); resolve({ ok: false, error: "db_timeout" }); } }, 10000);
    });
  },
  persistTrn() { store(LS.trn, this.engine.snapshot()); S.entries = this.engine.entries(); },
  startTrn() {
    const saved = load(LS.trn, {});
    this.engine = E.createNtmlEngine({ entries: saved.entries || [], seq: saved.seq, idPrefix: "t" });
    this.engine.prune(now());
    S.entries = this.engine.entries();
    S.connected = true;
  },
  connect(onReady) {
    let ws;
    try { ws = new WebSocket(getAccessApiBase().replace(/^http/, "ws")); } catch (_) { onReady && onReady({ ok: false, error: "db_disconnected" }); return; }
    this.ws = ws;
    let signinCb = onReady;
    ws.onopen = () => {
      this.retry = 0;
      const t = getStoredToken();
      if (t) ws.send(JSON.stringify({ type: "auth", token: t }));
      ws.send(JSON.stringify({ type: "ntml-hello" }));
      if (this.wantSignin) ws.send(JSON.stringify({ type: "ntml-signin", ...this.wantSignin }));
    };
    ws.onmessage = (ev) => {
      let m; try { m = JSON.parse(ev.data); } catch (_) { return; }
      if (m.type === "ntml") {
        S.entries = Array.isArray(m.entries) ? m.entries : [];
        S.online = Array.isArray(m.online) ? m.online : [];
        if (S.me) changed();
        return;
      }
      if (m.type === "ntml-ack") {
        if (m.op === "ntml-signin") {
          S.connected = !!m.ok;
          if (signinCb) { const cb = signinCb; signinCb = null; cb(m); }
          else if (S.me) renderStatus();
          return;
        }
        if (m.op === "ntml-op" && m.ref && this.acks.has(m.ref)) { const cb = this.acks.get(m.ref); this.acks.delete(m.ref); cb(m); }
      }
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      S.connected = false;
      for (const cb of this.acks.values()) cb({ ok: false, error: "db_disconnected" });
      this.acks.clear();
      if (signinCb) { const cb = signinCb; signinCb = null; cb({ ok: false, error: "db_disconnected" }); }
      if (S.me) renderStatus();
      if (S.mode !== "TPCOPS") return;
      this.retry = Math.min(this.retry + 1, 6);
      setTimeout(() => { if (S.mode === "TPCOPS" && this.ws === ws) this.connect(null); }, 1500 * this.retry);
    };
    ws.onerror = () => { try { ws.close(); } catch (_) {} };
  },
  close() { const ws = this.ws; this.ws = null; if (ws) { try { ws.send(JSON.stringify({ type: "ntml-signoff" })); ws.close(); } catch (_) {} } },
};
function ctxMe() { return { fac: S.me.fac, pos: S.me.pos, oi: S.me.oi, name: S.me.name, now: now() }; }

/* ================================================================ training: simulated facilities */
const NEIGHBORS = {
  ZAB: ["ZLA", "ZDV", "ZKC", "ZFW", "ZHU"], ZAU: ["ZMP", "ZKC", "ZID", "ZOB"], ZBW: ["ZNY", "ZOB"], ZDC: ["ZNY", "ZOB", "ZID", "ZTL", "ZJX"],
  ZDV: ["ZLC", "ZMP", "ZKC", "ZAB", "ZLA"], ZFW: ["ZAB", "ZKC", "ZME", "ZHU"], ZHU: ["ZAB", "ZFW", "ZME", "ZJX"], ZID: ["ZAU", "ZOB", "ZDC", "ZTL", "ZME", "ZKC"],
  ZJX: ["ZTL", "ZDC", "ZMA", "ZHU"], ZKC: ["ZMP", "ZAU", "ZID", "ZME", "ZFW", "ZAB", "ZDV"], ZLA: ["ZOA", "ZLC", "ZDV", "ZAB"], ZLC: ["ZSE", "ZOA", "ZLA", "ZDV", "ZMP"],
  ZMA: ["ZJX"], ZME: ["ZKC", "ZID", "ZTL", "ZHU", "ZFW"], ZMP: ["ZLC", "ZDV", "ZKC", "ZAU"], ZNY: ["ZBW", "ZOB", "ZDC"], ZOA: ["ZSE", "ZLC", "ZLA"],
  ZOB: ["ZAU", "ZID", "ZDC", "ZNY", "ZBW"], ZSE: ["ZOA", "ZLC"], ZTL: ["ZID", "ZDC", "ZJX", "ZME"],
};
const FIXES = ["WHITE", "WOODS", "J64", "J80", "J6", "SWANN", "PAATS", "BUCKO", "LEEON", "FLASK", "JAXSN", "SHAFF", "MAIER", "CHPPR", "ERLIN", "SLT"];
const APTS = ["ATL", "ORD", "EWR", "JFK", "LGA", "DCA", "IAD", "BWI", "PHL", "BOS", "CLT", "DFW", "IAH", "DEN", "MIA", "MCO", "DTW", "MSP"];
const sim = { timers: new Map(), next: 0, prop: null };
const rnd = (a, b) => a + Math.random() * (b - a);
const pick = (a) => a[Math.floor(Math.random() * a.length)];
function simCtx(fac) { return { fac, pos: fac === "DCC" ? "99" : "TMU01", oi: fac === "DCC" ? "PH" : fac.slice(1, 3), name: "Sim " + fac, now: now() }; }
function simAct(key, delay, fn) {
  if (sim.timers.has(key)) return;
  sim.timers.set(key, setTimeout(() => {
    sim.timers.delete(key);
    if (S.mode !== "TPCTRN" || !db.engine) return;
    if (fn()) { db.persistTrn(); changed(); simSchedule(); }
  }, delay));
}
function simSchedule() {
  if (S.mode !== "TPCTRN") return;
  const me = S.me.fac;
  for (const e of db.engine.entries()) {
    if (e.kind !== "RSTN" || e.st !== "coord") continue;
    for (const p of e.prov) {
      if (p === me || e.ps[p] === "Y") continue;
      const conf = Math.random() < 0.15 && e.ps[p] !== "C";
      simAct(e.id + ":" + p, rnd(6, 18) * 1000, () => {
        const x = db.engine.get(e.id);
        if (!x || x.st !== "coord" || x.ps[p] === "Y") return false;
        if (conf) { db.engine.apply({ type: "conf", id: x.id }, simCtx(p)); setTimeout(() => simSchedule(), 100); sim.timers.delete(e.id + ":" + p); return true; }
        return db.engine.apply({ type: "accept", id: x.id }, simCtx(p)).ok;
      });
    }
    if (e.appr && me !== "DCC" && e.prov.every((p) => e.ps[p] === "Y")) {
      simAct(e.id + ":DCC", rnd(8, 20) * 1000, () => {
        const x = db.engine.get(e.id);
        if (!x || x.st !== "coord") return false;
        if (!x.prov.every((p) => x.ps[p] === "Y")) return false;
        return db.engine.apply({ type: "approve", id: x.id }, simCtx("DCC")).ok;
      });
    }
    // The requester is simulated and a provider accepted: it logs it once approved (nothing to do: logging is per facility).
  }
  // Simulated facilities log what they handled, so their Pending doesn't matter; and now and then propose on us.
  if (S.opt.simPropose && me !== "DCC" && !sim.prop) {
    sim.prop = setTimeout(() => { sim.prop = null; simPropose(); simSchedule(); }, rnd(150, 330) * 1000);
  }
}
function simPropose() {
  if (S.mode !== "TPCTRN" || !S.opt.simPropose) return;
  const me = S.me.fac;
  const ns = NEIGHBORS[me] || ["ZDC", "ZNY", "ZOB", "ZID", "ZTL"].filter((x) => x !== me);
  const req = pick(ns);
  const t = now();
  const start = Math.ceil((t + 15 * MIN) / (15 * MIN)) * 15 * MIN;
  const type = Math.random() < 0.8 ? "MIT" : "MINIT";
  const r = db.engine.apply({ type: "submit", entry: {
    kind: "RSTN", req, prov: me, startAt: start, endAt: start + pick([90, 120, 180]) * MIN,
    f: { type, value: String(type === "MIT" ? pick([10, 15, 20, 25, 30, 40]) : pick([5, 10, 15])), apt: pick(APTS), via: pick(FIXES), dir: pick(["A", "E"]),
      ac: pick(["ALL", "ALL", "JETS"]), qual: Math.random() < 0.3 ? ["AS ONE"] : [], cause: pick(["WX:Thunderstorms", "VOL:Volume", "VOL:Arrival Demand", "WX:Low Ceilings"]) },
  } }, simCtx(req));
  if (r.ok) { db.persistTrn(); changed(); }
}

/* ================================================================ dialogs */
function dialog(title, body, { buttons = [], width, onClose, modal = true, icon = "N" } = {}) {
  const wrap = h("div", { class: "modal" + (modal ? " dim" : "") });
  const close = () => { wrap.remove(); onClose && onClose(); };
  const win = h("div", { class: "win dlg", style: width ? { width: width + "px" } : null },
    h("div", { class: "tb" }, h("span", { class: "ico" }, icon), h("span", { class: "t" }, title), h("span", { class: "x red", onclick: close }, "\u2715")),
    h("div", { class: "in" }, body, buttons.length ? h("div", { class: "btns" }, buttons.map((b) => h("button", {
      disabled: b.disabled, onclick: () => { const keep = b.fn && b.fn(); if (keep !== true) close(); },
    }, b.label))) : null));
  wrap.append(win);
  document.body.append(wrap);
  dragWin(win);
  const first = win.querySelector("input:not([readonly]),textarea,select");
  if (first) setTimeout(() => first.focus(), 0);
  return { close, win, wrap };
}
function dragWin(win) {
  const tb = win.querySelector(".tb");
  tb.addEventListener("mousedown", (ev) => {
    if (ev.target.classList.contains("x")) return;
    const r = win.getBoundingClientRect();
    win.style.transform = "none"; win.style.left = r.left + "px"; win.style.top = r.top + "px";
    const dx = ev.clientX - r.left, dy = ev.clientY - r.top;
    const mv = (e) => { win.style.left = (e.clientX - dx) + "px"; win.style.top = Math.max(0, e.clientY - dy) + "px"; };
    const upf = () => { removeEventListener("mousemove", mv); removeEventListener("mouseup", upf); };
    addEventListener("mousemove", mv); addEventListener("mouseup", upf);
  });
}
function msgBox(title, kind, text, buttons) {
  return new Promise((resolve) => {
    const icon = { err: "\u2716", warn: "!", q: "?", info: "i" }[kind] || "i";
    const d = dialog(title, h("div", { class: "msg" }, h("div", { class: "bigico " + kind }, icon), h("pre", null, text)), {
      buttons: (buttons || ["OK"]).map((b) => ({ label: b, fn: () => resolve(b) })), onClose: () => resolve(null),
    });
    const btn = d.win.querySelector(".btns button"); if (btn) setTimeout(() => btn.focus(), 0);
  });
}
const errorBox = (text) => msgBox("ERROR", "err", text);
const warnBox = (text) => msgBox("WARNING", "warn", text);
const confirmBox = (title, text, yes = "Yes", no = "No") => msgBox(title, "q", text, [yes, no]).then((b) => b === yes);

function feedback(s) { S.fb = s; if (statusEls.fb) statusEls.fb.textContent = s; }

/* ---------------- Send To (Exhibit 5-8) */
function sendToDialog(cur, { allowExt = true, emergency = false, onOk }) {
  const mk = (items, sel, extraVal) => {
    const boxes = items.filter((x) => x !== S.me.fac).map((x) => h("input", { type: "checkbox", value: x, checked: sel.includes(x) }));
    const free = txt("", 18, { value: extraVal || "" });
    return { boxes, free, grid: h("div", { class: "chkgrid", style: { "--cols": 6 } }, boxes.map((b) => h("label", null, b, " " + b.value))) };
  };
  const split = (list, known) => [list.filter((x) => known.includes(x)), list.filter((x) => !known.includes(x)).join(",")];
  const [e1, e2] = split(cur.esis || [], C.ESIS_AREAS), [p1, p2] = split(cur.pos || [], C.INT_POS), [f1, f2] = split(cur.fac || [], C.EXT_FACS);
  const g1 = mk(C.ESIS_AREAS, e1, e2), g2 = mk(C.INT_POS, p1, p2), g3 = mk(C.EXT_FACS, f1, f2);
  if (!allowExt) { g3.boxes.forEach((b) => { b.disabled = true; b.checked = false; }); g3.free.disabled = true; }
  const emrg = h("input", { type: "checkbox", checked: !!cur.emergency });
  const group = (title, g, disabled) => h("fieldset", null, h("legend", null, title), g.grid,
    h("div", { class: "row", style: { marginTop: "4px" } }, g.free,
      h("button", { disabled, onclick: () => g.boxes.forEach((b) => { if (!b.disabled) b.checked = true; }) }, "Select All"),
      h("button", { disabled, onclick: () => { g.boxes.forEach((b) => { b.checked = false; }); g.free.value = ""; } }, "Clear")));
  const body = h("div", { style: { display: "flex", flexDirection: "column", gap: "6px" } },
    group("ESIS", g1), group("Internal Positions", g2), group("External Facilities", g3, !allowExt),
    h("div", { class: "row" }, h("label", { class: "muted" }, h("input", { type: "checkbox", disabled: true }), " MyLog"),
      S.me.fac === "DCC" && emergency ? h("label", null, emrg, " Emergency Broadcast") : null));
  const vals = (g) => g.boxes.filter((b) => b.checked).map((b) => b.value)
    .concat(g.free.value.split(/[\s,\/]+/).map(up).filter(Boolean));
  dialog("Send To:", body, { width: 520, buttons: [
    { label: "Ok", fn: () => {
      const pos = vals(g2), fac = vals(g3);
      if (pos.includes(S.me.pos.replace(/^TMU/, "")) || pos.includes(S.me.pos)) { errorBox("You may not forward to your own position."); return true; }
      if (fac.includes(S.me.fac)) { errorBox("You may not forward to your own facility.\nUse 'Forward to POSITION'."); return true; }
      const res = { esis: vals(g1), pos, fac: fac.includes("ALL") ? C.EXT_FACS.filter((x) => x !== S.me.fac && !/^FAC/.test(x)) : fac, emergency: emrg.checked };
      onOk(res);
      if (S.mode === "TPCOPS" && res.fac.length) {
        const off = res.fac.filter((f) => !S.online.some((o) => o.fac === f));
        if (off.length) warnBox("No Users currently logged in at " + off.join("/") + ".");
      }
    } },
    { label: "Cancel" },
  ] });
}

/* ---------------- Causal Factor */
function causeDialog(cur, onOk) {
  const [c0, k0] = String(cur || "").includes(":") ? [cur.slice(0, cur.lastIndexOf(":")), cur.slice(cur.lastIndexOf(":") + 1)] : ["WX", ""];
  const cat = h("select", { size: 8, style: { height: "auto", width: "130px" } }, Object.keys(C.CAUSES).map((c) => h("option", { value: c, selected: c === c0 }, c)));
  const cause = h("select", { size: 8, style: { height: "auto", width: "220px" } });
  const fill = () => { cause.innerHTML = ""; (C.CAUSES[cat.value] || []).forEach((x) => cause.append(h("option", { value: x, selected: x === k0 }, x))); };
  cat.onchange = fill; fill();
  dialog("Causal Factor", h("div", { class: "row", style: { alignItems: "flex-start" } },
    h("div", null, lab("Category:"), h("br"), cat), h("div", null, lab("Cause:"), h("br"), cause)), { buttons: [
    { label: "Ok", fn: () => { if (!cause.value) { errorBox("Please select a causal factor."); return true; } onOk(cat.value + ":" + cause.value); } },
    { label: "Clear", fn: () => onOk("") }, { label: "Cancel" },
  ] });
}

/* ---------------- NTML Date Selection */
function dateDialog(cur, onOk) {
  const d0 = new Date(cur || now());
  let y = d0.getUTCFullYear(), m = d0.getUTCMonth(), sel = d0.getUTCDate();
  const box = h("div");
  const draw = () => {
    box.innerHTML = "";
    const first = new Date(Date.UTC(y, m, 1)).getUTCDay(), days = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
    const t = h("table", { class: "tbl" }, h("tr", null, ["S", "M", "T", "W", "T", "F", "S"].map((d) => h("th", null, d))));
    let tr = h("tr"); for (let i = 0; i < first; i++) tr.append(h("td"));
    for (let d = 1; d <= days; d++) {
      tr.append(h("td", { style: { textAlign: "center", cursor: "default", background: d === sel ? "#0a246a" : "", color: d === sel ? "#fff" : "" }, onclick: () => { sel = d; draw(); } }, d));
      if ((first + d) % 7 === 0) { t.append(tr); tr = h("tr"); }
    }
    t.append(tr);
    box.append(h("div", { class: "row" }, h("button", { onclick: () => { m--; if (m < 0) { m = 11; y--; } draw(); } }, "<"),
      h("b", { style: { flex: 1, textAlign: "center" } }, ["JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE", "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER"][m] + " " + y),
      h("button", { onclick: () => { m++; if (m > 11) { m = 0; y++; } draw(); } }, ">")), t);
  };
  draw();
  dialog("NTML Date Selection", box, { buttons: [{ label: "Ok", fn: () => onOk(Date.UTC(y, m, sel)) }, { label: "Cancel" }] });
}

/* ================================================================ standard header / footer (5.2.x) */
function makeHeader(types, opts = {}) {
  const name = h("span", { class: "name" });
  const rt = radios(nid("rt"), types, "Initiate", (v) => opts.onType && opts.onType(v));
  rt.els.forEach((r) => { if (r.value !== "Initiate") r.disabled = true; });
  const time = txt("req", 4, { maxLength: 4 });
  const clr = h("input", { type: "checkbox", checked: opts.clear !== false });
  let live = true, base = now();
  time.addEventListener("input", () => { live = false; base = now(); });
  const el = h("div", { class: "hdr" },
    h("span", null, name),
    types.length ? h("span", { class: "row" }, lab("Request Type:"), rt.el) : null,
    h("span", { class: "row" }, lab("Entry Time:", true), time),
    h("label", null, clr, " Clear on Submit"));
  const hd = {
    el, rt, time, clr,
    tick() {
      name.textContent = S.me ? S.me.name + (S.me.trainee ? " (T)" : "") : "";
      if (live) time.value = C.hhmm(now());
      time.classList.toggle("stale", !live && now() - base > 5 * MIN);
    },
    reset() { live = true; rt.value = "Initiate"; rt.els.forEach((r) => { if (r.value !== "Initiate") r.disabled = true; }); hd.tick(); },
    recall(type, at) {
      rt.els.forEach((r) => { r.disabled = false; });
      rt.value = type;
      if (at) { live = false; base = now(); time.value = C.hhmm(at); }
    },
    entryAt() { const t = C.parseHhmm(time.value, now()); return t && t > now() + 12 * 60 * MIN ? t - 864e5 : t || now(); },
  };
  return hd;
}
function makeFooter(p, opts = {}) {
  let send = { esis: [], pos: [], fac: [], emergency: false };
  const esis = txt("ro", 14, { readOnly: true }), pos = txt("ro", 10, { readOnly: true }), fac = txt("ro", 22, { readOnly: true });
  const coord = h("input", { type: "checkbox" });
  const rem = txt("", 4, { maxLength: 4 }), no = txt("", 8, { maxLength: 8 });
  const show = () => { esis.value = send.esis.join(","); pos.value = send.pos.join(","); fac.value = (send.emergency ? "EMRG:" : "") + send.fac.join(","); };
  const sendBtn = h("button", { disabled: opts.noSend, onclick: () => sendToDialog(send, { allowExt: !opts.noExt, emergency: opts.emergency, onOk: (r) => { send = r; show(); } }) }, "Send To...");
  const submit = h("button", { onclick: () => submitPanel(p) }, "Submit");
  const spell = opts.noSpell ? null : h("button", { onclick: () => feedback("Spell Check: no errors found.") }, "Spelling");
  const clear = h("button", { onclick: () => { p.clear(); feedback(""); } }, "Clear");
  const saveAs = h("button", { onclick: () => saveAsDialog(p) }, "Save As");
  const extra = (opts.extraButtons || []).map((b) => h("button", { onclick: b.fn }, b.label));
  const el = h("div", { class: "ftr" },
    opts.noRow ? null : h("div", { class: "row" }, sendBtn, lab("ESIS:"), esis, lab("Pos:"), pos, lab("Fac:"), fac),
    opts.noRow ? null : h("div", { class: "row" }, h("label", null, "Coordination Complete ", coord), h("span", { class: "sp" }),
      lab("Reminder (Z):"), rem, lab("Entry #:"), no),
    h("div", { class: "btns" }, submit, spell, clear, extra, saveAs));
  return {
    el, submit, coord, rem, no,
    get send() { return send; }, set send(v) { send = Object.assign({ esis: [], pos: [], fac: [], emergency: false }, v || {}); show(); },
    reset() { send = { esis: [], pos: [], fac: [], emergency: false }; show(); coord.checked = false; rem.value = ""; no.value = ""; },
  };
}

/* ================================================================ panels */
/*
 * Each panel: { tab, kind, el, hd, ft, collect() -> {f, h, entry} | null, load(entry, type), clear(), multi?() }
 */
function timePair(label, opts = {}) {
  // Start/End with date buttons and Set UFA (MISC, EQ, SUA)
  let date = null, ufa = false;
  const t = txt(opts.req ? "req" : "", 4, { maxLength: 4 });
  const d = txt("ro", 12, { readOnly: true });
  const btn = h("button", { onclick: () => dateDialog(date, (v) => { date = v; d.value = C.dateField(v); }) }, opts.dateLabel || label.replace(" Time", " Date"));
  const el = h("span", { class: "row" }, lab(label + ":", opts.req), t, btn, d);
  return { el, t, d, get date() { return date; }, set date(v) { date = v; d.value = v ? C.dateField(v) : ""; },
    get ufa() { return ufa; }, set ufa(v) { ufa = v; if (v) { t.value = "UFA"; d.value = "UFA"; } },
    reset() { date = null; ufa = false; t.value = ""; d.value = ""; } };
}
function startEnd(p, opts = {}) {
  const st = timePair("Start Time", { req: opts.startReq !== false });
  const en = timePair("End Time", { req: true });
  const ufaBtn = h("button", { onclick: () => { if (!st.t.value) { st.t.value = C.hhmm(now()); st.date = now(); } en.ufa = true; } }, "Set UFA");
  en.el.append(ufaBtn);
  en.t.addEventListener("input", () => { if (en.t.value !== "UFA") { en.ufa = false; if (en.d.value === "UFA") en.d.value = ""; } });
  return {
    st, en, els: [st.el, en.el],
    defaults() { st.t.value = C.hhmm(now()); st.date = now(); },
    h() { return { start: st.t.value, end: en.ufa ? "" : en.t.value, ufa: en.ufa }; },
    times() {
      const sdate = st.date || now();
      const s = C.parseHhmm(st.t.value, sdate);
      if (en.ufa) return { startAt: s, endAt: null, ufa: true };
      const e = en.date ? C.parseHhmm(en.t.value, en.date) : C.parseHhmm(en.t.value, sdate, s);
      return { startAt: s, endAt: e && s && e <= s ? e + 864e5 : e, ufa: false };
    },
    load(e) {
      st.t.value = C.hhmm(e.startAt); st.date = e.startAt;
      if (e.ufa) en.ufa = true; else { en.t.value = C.hhmm(e.endAt); en.date = e.endAt; }
    },
    reset() { st.reset(); en.reset(); },
  };
}
/** Start/End for restrictions: today, the end rolling to the next day when it is not after the start. */
function rstnTimes(sv, ev) {
  const t = now();
  let s = C.parseHhmm(sv, t);
  if (s != null && s < t - 12 * 60 * MIN) s += 864e5;
  let e = C.parseHhmm(ev, s || t, s);
  return { startAt: s, endAt: e };
}

/* ---------------- Misc (6.3.1) */
function panelMisc() {
  const p = { tab: "Misc", kind: "MISC" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const sub = radios(nid("mt"), C.MISC_TYPES, "General", (v) => { if (v === "Security" || v === "VIP") local.checked = true; });
  const local = h("input", { type: "checkbox" }), message = h("input", { type: "checkbox" });
  local.onchange = () => { if (local.checked) message.checked = false; };
  message.onchange = () => { if (message.checked) local.checked = false; };
  const se = startEnd(p, { startReq: false });
  const rmk = h("textarea", { class: "req", rows: 9, style: { width: "100%" } });
  p.ft = makeFooter(p, { emergency: true });
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("fieldset", null, h("legend", null, "Type of Log Entry"), h("div", { class: "chkgrid", style: { "--cols": 5 } }, sub.el.childNodes)),
    h("div", { class: "row" }, lab("Qualifier:"), h("label", null, local, " Local Only"), h("label", null, message, " Message")),
    se.els[0], se.els[1], lab("Remarks:", true), rmk, h("div", { class: "sp" }), p.ft.el);
  p.collect = () => {
    const tm = se.times();
    const hh = { ...se.h(), local: local.checked, facs: p.ft.send.fac };
    return { f: { sub: sub.value, remarks: rmk.value }, h: hh,
      entry: { local: local.checked, message: message.checked, emergency: p.ft.send.emergency, startAt: se.st.t.value ? tm.startAt : null, endAt: tm.endAt, ufa: tm.ufa } };
  };
  p.load = (e) => { sub.value = e.f.sub || "General"; local.checked = !!e.local; message.checked = !!e.message; rmk.value = e.f.remarks || ""; if (e.startAt) se.load(e); };
  p.clear = () => { p.hd.reset(); sub.value = "General"; local.checked = false; message.checked = false; se.reset(); rmk.value = ""; p.ft.reset(); };
  return p;
}

/* ---------------- RSTN (6.3.2) */
const RT_ICON = { MIT: "\uD83D\uDCCF", MINIT: "\u23F0", STOP: "\uD83D\uDED1", DSP: "\u21F6", APREQ: "\u260E", TBM: "\u231A", TXT: "\uD83D\uDCDD" };
function panelRstn() {
  const p = { tab: "RSTN", kind: "RSTN" };
  p.hd = makeHeader(["Initiate", "Modify", "Cancel", "Delete"]);
  const isDcc = () => S.me && S.me.fac === "DCC";
  const orig = txt("ro", 5, { readOnly: true });
  const req = txt("req", 6), prov = txt("req", 14);
  const type = select(E.RTYPES.map((t) => [t, RT_ICON[t] + " " + t]), "MIT");
  const valLab = h("label", { class: "l" }, "MIT:");
  const value = txt("", 4, { maxLength: 3 });
  const ac = radios(nid("ac"), [["ALL", "All"], ["JETS", "Jet"], ["PROPS", "Prop"], ["OTHER", "Other"]], "ALL");
  const acOther = txt("", 8);
  const start = txt("req", 4, { maxLength: 4 }), end = txt("req", 4, { maxLength: 4 });
  let cause = "";
  const causeF = txt("ro", 26, { readOnly: true });
  const dir = radios(nid("dir"), [["E", "En Route"], ["D", "Departure"], ["A", "Arrival"]], "E");
  const apt = txt("", 12), via = txt("", 16), loc = txt("", 12);
  const altOp = select(["AT", "AOA", "AOB"], "AT"), alt = txt("", 4, { maxLength: 7 }), spd = txt("", 4, { maxLength: 3 });
  const qual = select(C.QUALIFIERS, "NONE");
  const quals = txt("ro", 20, { readOnly: true });
  let qlist = [];
  const excl = txt("", 20), svr = h("input", { type: "checkbox" });
  const rmkLab = h("label", { class: "l" }, "Justification/Remarks:");
  const rmk = h("textarea", { rows: 3, style: { width: "100%" } });
  const crit = h("textarea", { rows: 2, style: { width: "100%" } });
  const appr = radios(nid("ap"), [["approve", "Approve"], ["disapprove", "Disapprove"]], "approve");
  const apprRow = h("span", { class: "row" }, lab("Approval:"), appr.el);
  const origRow = h("span", { class: "row" }, lab("Originator:"), orig);
  p.recall = null;      // { id, passbackOf }
  const showType = () => {
    const t = type.value;
    valLab.textContent = t + ":";
    const hasVal = t === "MIT" || t === "MINIT" || t === "DSP";
    value.disabled = !hasVal; if (!hasVal) value.value = "";
    const dirOk = t !== "TXT" && t !== "APREQ" && t !== "DSP";
    dir.els.forEach((r) => { r.disabled = !dirOk && r.value !== "D"; });
    if (!p.recall) dir.value = C.defaultDir(t);
    if (t === "APREQ" || t === "DSP") dir.value = "D";
    alt.disabled = altOp.disabled = spd.disabled = t === "APREQ";
    apt.disabled = via.disabled = t === "TXT";
    rmkLab.textContent = t === "TXT" ? "Text:" : "Justification/Remarks:";
    rmkLab.classList.toggle("r", t === "TXT"); rmk.classList.toggle("req", t === "TXT");
    if (t === "STOP" && !start.value) stopDefaults();
  };
  const stopDefaults = () => {
    const t = now(); start.value = C.hhmm(t);
    const q = 15 * MIN; let e = t + 30 * MIN; e = Math.ceil(e / q) * q;
    end.value = C.hhmm(e);
  };
  type.onchange = showType;
  qual.onchange = () => { if (qual.value === "NONE") qlist = []; else if (!qlist.includes(qual.value)) qlist.push(qual.value); quals.value = qlist.join(" "); };
  const delQual = h("button", { onclick: () => { qlist.pop(); quals.value = qlist.join(" "); } }, "Del");
  p.ft = makeFooter(p, { noExt: true });
  const g = (l, r, ...els) => [lab(l, r), h("span", { class: "row" }, ...els)];
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", { class: "row" }, origRow, apprRow),
    h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr auto 1fr" } },
      ...g("Requesting:", true, req), ...g("Providing (/):", true, prov),
      ...g("Type:", false, type), ...[valLab, h("span", { class: "row" }, value)],
      ...g("Aircraft Type:", false, ac.el, acOther), ...g("Start/End:", true, start, "-", end, h("span", { class: "muted" }, "Z")),
      ...g("", false, h("button", { onclick: () => causeDialog(cause, (v) => { cause = v; causeF.value = v; }) }, "Causal Factor...")), ...g("", false, causeF),
      ...g("Restriction:", false, dir.el), ...g("Location (/):", false, loc),
      ...g("Airport (/):", false, apt), ...g("Via (/):", false, via),
      ...g("Altitude:", false, altOp, alt), ...g("Speed:", false, spd, h("span", { class: "muted" }, "kts")),
      ...g("Qualifier (/):", false, qual, delQual), ...g("", false, quals),
      ...g("Exclusions:", false, excl), ...g("", false, h("label", null, svr, " Severe Weather Reroute"))),
    rmkLab, rmk, h("label", { class: "l" }, "ATCSCC Remarks/Critique:"), crit, h("div", { class: "sp" }), p.ft.el);
  p.tick = () => {
    const d = isDcc();
    apprRow.style.display = d && p.recall && p.recall.dccOpen ? "" : "none";
    origRow.style.display = d ? "" : "none";
    crit.disabled = !d;
    if (!req.value && !d && !p.recall) req.value = S.me ? S.me.fac : "";
  };
  p.collect = () => {
    const t = type.value;
    const f = { type: t, value: value.value.trim(), ac: ac.value === "OTHER" ? up(acOther.value) || "OTHER" : ac.value, dir: t === "TXT" ? "" : dir.value,
      apt: up(apt.value), via: up(via.value), loc: up(loc.value), altOp: altOp.value, alt: up(alt.value), spd: spd.value.trim(),
      qual: qlist.slice(), excl: up(excl.value), svr: svr.checked, cause, remarks: rmk.value.trim(), critique: crit.value.trim() };
    const tm = rstnTimes(start.value, end.value);
    return { f, h: { req: up(req.value), prov: up(prov.value), start: start.value, end: end.value },
      entry: { req: up(req.value), prov: up(prov.value), startAt: tm.startAt, endAt: tm.endAt, passbackOf: p.recall && p.recall.passbackOf } };
  };
  p.load = (e, mode) => {
    const f = e.f || {};
    req.value = e.req || ""; prov.value = (e.prov || []).join("/"); orig.value = e.fac || "";
    type.value = f.type || "MIT"; value.value = f.value || "";
    ac.value = ["ALL", "JETS", "PROPS"].includes(f.ac) || !f.ac ? (f.ac || "ALL") : "OTHER"; acOther.value = ac.value === "OTHER" ? f.ac : "";
    start.value = C.hhmm(e.startAt); end.value = C.hhmm(e.endAt);
    cause = f.cause || ""; causeF.value = cause; dir.value = f.dir || C.defaultDir(f.type);
    apt.value = f.apt || ""; via.value = f.via || ""; loc.value = f.loc || ""; altOp.value = f.altOp || "AT"; alt.value = f.alt || ""; spd.value = f.spd || "";
    qlist = Array.isArray(f.qual) ? f.qual.slice() : []; quals.value = qlist.join(" "); excl.value = f.excl || ""; svr.checked = !!f.svr;
    rmk.value = f.remarks || ""; crit.value = f.critique || "";
    showType();
  };
  p.clear = () => {
    p.hd.reset(); p.recall = null;
    [req, prov, value, acOther, start, end, causeF, apt, via, loc, alt, spd, quals, excl, orig].forEach((i) => { i.value = ""; });
    cause = ""; qlist = []; type.value = "MIT"; ac.value = "ALL"; altOp.value = "AT"; qual.value = "NONE"; svr.checked = false; rmk.value = ""; crit.value = "";
    appr.value = "approve";
    showType(); p.ft.reset(); p.tick();
  };
  p.setStop = (from) => { p.clear(); if (from) p.load({ ...from, f: { ...from.f, type: "STOP", value: "" } }); type.value = "STOP"; start.value = ""; showType(); stopDefaults(); req.value = S.me.fac; };
  p.decision = () => appr.value;
  showType();
  return p;
}

/* ---------------- MRSTN (6.3.3): up to 10 restrictions */
function panelMrstn() {
  const p = { tab: "MRSTN", kind: "RSTN", multi: true };
  p.hd = makeHeader([]);
  const req = txt("req", 6);
  let cause = ""; const causeF = txt("ro", 26, { readOnly: true });
  const loc = txt("", 12), excl = txt("", 20);
  const rows = [];
  const tb = h("table", { class: "tbl cells" }, h("tr", null, ["Incl", "E/D/A", "Providing", "Airport", "Via", "Rstn", "Value", "Start", "End", "AC_Type/Qualifier", "Spd", "", "Alt", "", "Ext"].map((x) => h("th", null, x))));
  const cyc = (vals) => { const b = h("button", { style: { minHeight: "19px", padding: "0 4px", width: "36px" } }, vals[0]); b.onclick = () => { b.textContent = vals[(vals.indexOf(b.textContent) + 1) % vals.length]; }; return b; };
  for (let i = 0; i < 10; i++) {
    const r = { incl: h("input", { type: "checkbox" }), eda: cyc(["E", "D", "A"]), prov: txt("req", 6), apt: txt("", 6), via: txt("", 8),
      type: select(["MIT", "MINIT", "STOP", "DSP", "APREQ", "TBM"], "MIT"), value: txt("", 3), start: txt("req", 4), end: txt("req", 4),
      ac: select(["ALL", "JETS", "PROPS"].concat(C.QUALIFIERS.slice(1)), "ALL"), spd: txt("", 3), spdOp: cyc(["=", "\u2264", "\u2265"]), alt: txt("", 3), altOp: cyc(["AT", "AOA", "AOB"]), ext: txt("", 6) };
    [r.prov, r.apt, r.via, r.value, r.start, r.end, r.spd, r.alt, r.ext].forEach((x) => x.addEventListener("input", () => { r.incl.checked = true; }));
    rows.push(r);
    tb.append(h("tr", null, [r.incl, r.eda, r.prov, r.apt, r.via, r.type, r.value, r.start, r.end, r.ac, r.spd, r.spdOp, r.alt, r.altOp, r.ext].map((x) => h("td", { style: { textAlign: "center" } }, x))));
  }
  p.ft = makeFooter(p, { noExt: true });
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", { class: "row" }, lab("Requesting:", true), req, h("button", { onclick: () => causeDialog(cause, (v) => { cause = v; causeF.value = v; }) }, "Causal Factor..."), causeF,
      lab("Location (/):"), loc, lab("Exclusions:"), excl),
    h("div", { class: "tblwrap" }, tb), h("div", { class: "sp" }), p.ft.el);
  p.tick = () => { if (!req.value && S.me) req.value = S.me.fac === "DCC" ? "" : S.me.fac; };
  p.collectAll = () => {
    const out = [], errs = [];
    rows.forEach((r, i) => {
      if (!r.incl.checked) return;
      const q = C.QUALIFIERS.includes(r.ac.value) ? [r.ac.value] : [];
      const f = { type: r.type.value, value: r.value.value.trim(), dir: { E: "E", D: "D", A: "A" }[r.eda.textContent], apt: up(r.apt.value), via: up(r.via.value), loc: up(loc.value),
        ac: q.length ? "ALL" : r.ac.value, qual: q, spd: r.spd.value.trim(), alt: up(r.alt.value), altOp: r.altOp.textContent, excl: up(excl.value), cause, ext: up(r.ext.value) };
      const hh = { req: up(req.value), prov: up(r.prov.value), start: r.start.value, end: r.end.value };
      const e = C.validate("RSTN", f, hh);
      if (e.length) errs.push(...e.map((x) => "Line " + (i + 1) + ": ERROR - " + x.replace("Airport or via NAS ELEMENT", "via NAS ELEMENT")));
      const tm = rstnTimes(r.start.value, r.end.value);
      out.push({ f, h: hh, entry: { req: hh.req, prov: hh.prov, startAt: tm.startAt, endAt: tm.endAt } });
    });
    if (!out.length) errs.push("No lines selected. Check the Incl box for each restriction to submit.");
    return { out, errs };
  };
  p.loadMany = (list) => {
    p.clear();
    list.slice(0, 10).forEach((e, i) => {
      const r = rows[i], f = e.f || {};
      r.incl.checked = true; r.eda.textContent = f.dir || "E"; r.prov.value = (e.prov || []).join("/"); r.apt.value = f.apt || ""; r.via.value = f.via || "";
      r.type.value = f.type || "MIT"; r.value.value = f.value || ""; r.start.value = C.hhmm(e.startAt); r.end.value = C.hhmm(e.endAt);
      r.ac.value = (f.qual && f.qual[0]) || f.ac || "ALL"; r.spd.value = f.spd || ""; r.alt.value = f.alt || ""; r.altOp.textContent = f.altOp || "AT";
      if (i === 0) { req.value = e.req || ""; cause = f.cause || ""; causeF.value = cause; loc.value = f.loc || ""; excl.value = f.excl || ""; }
    });
  };
  p.clear = () => {
    p.hd.reset(); req.value = ""; cause = ""; causeF.value = ""; loc.value = ""; excl.value = "";
    rows.forEach((r) => { r.incl.checked = false; [r.prov, r.apt, r.via, r.value, r.start, r.end, r.spd, r.alt, r.ext].forEach((x) => { x.value = ""; }); r.type.value = "MIT"; r.ac.value = "ALL"; r.eda.textContent = "E"; r.altOp.textContent = "AT"; r.spdOp.textContent = "="; });
    p.ft.reset(); p.tick();
  };
  return p;
}

/* ---------------- Delay (6.3.4) */
function panelDelay() {
  const p = { tab: "Delay", kind: "DELAY" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const aptLab = h("label", { class: "l r" }, "Arriving:");
  const dt = radios(nid("dt"), [["E", "En Route"], ["A", "Arrival"], ["D", "Departure"]], "", (v) => {
    fac.disabled = v === "D"; aptLab.textContent = v === "D" ? "DPT Airport:" : "Arriving:";
  });
  const fac = txt("req", 6), apt = txt("req", 5);
  let cause = ""; const causeF = txt("ro", 26, { readOnly: true });
  const lens = ["Holding"].concat(Array.from({ length: 41 }, (_, i) => String(i * 15)));
  const rows = [];
  const tb = h("table", { class: "tbl cells" }, h("tr", null, ["+/-", "Length", "Time", "Number of AC"].map((x) => h("th", null, x))));
  for (let i = 0; i < 12; i++) {
    const nm = nid("pm");
    const plus = h("input", { type: "radio", name: nm, checked: true }), minus = h("input", { type: "radio", name: nm });
    const [len, dl] = combo(nid("dl"), lens, "", 7);
    len.addEventListener("input", () => { if (/^h/i.test(len.value)) len.value = "Holding"; else if (/^Holdin$/.test(len.value)) len.value = ""; });
    const time = txt("", 4, { maxLength: 4 }), n = txt("", 4, { maxLength: 4 });
    rows.push({ plus, minus, len, time, n });
    tb.append(h("tr", null, h("td", null, h("label", null, plus, "+"), " ", h("label", null, minus, "-")), h("td", null, len, dl), h("td", null, time), h("td", null, n)));
  }
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", { class: "row" }, lab("Type of Delay:", true), dt.el),
    h("div", { class: "row" }, lab("Facility Holding:", true), fac, aptLab, apt,
      h("button", { onclick: () => causeDialog(cause, (v) => { cause = v; causeF.value = v; }) }, "Causal Factor..."), causeF),
    h("div", { class: "tblwrap", style: { maxWidth: "420px" } }, tb), h("div", { class: "sp" }), p.ft.el);
  p.tick = () => { if (!fac.value && S.me && dt.value !== "D") fac.value = S.me.fac; };
  p.collect = () => ({
    f: { dtype: dt.value, fac: up(fac.value), apt: up(apt.value), cause,
      rows: rows.map((r) => ({ sign: r.minus.checked ? "-" : "+", len: r.len.value.trim(), time: r.time.value.trim(), n: r.n.value.trim() })).filter((r) => r.len || r.time) },
    h: {}, entry: {},
  });
  p.extraCheck = async (c) => {
    const d = c.f;
    const active = S.entries.filter((e) => e.kind === "DELAY" && E.isCurrent(e, now()) && e.f.apt === d.apt && (e.f.fac || e.fac) === (d.fac || S.me.fac));
    const r0 = d.rows[0];
    if (!r0) return true;
    if (r0.sign === "-" && /^hold/i.test(r0.len) && !active.some((e) => /^hold/i.test((e.f.rows[0] || {}).len || ""))) { await errorBox("No holding found. Entry ignored."); return false; }
    if (d.dtype === "A" && (r0.sign === "-" && r0.len === "15" || r0.len === "0") && !active.length) { await errorBox("No delay found.  Entry ignored."); return false; }
    if (d.dtype === "A" && (r0.sign === "-" || r0.len === "0") && !/^hold/i.test(r0.len) && active.some((e) => /^hold/i.test((e.f.rows[0] || {}).len || ""))) {
      if (await confirmBox("Question", "Are you also out of Holding?")) {
        d.rows.unshift({ sign: "-", len: "Holding", time: C.hhmm(now()), n: "" });
      }
    }
    return true;
  };
  p.load = (e) => {
    const f = e.f; dt.value = f.dtype; fac.value = f.fac || ""; apt.value = f.apt || ""; cause = f.cause || ""; causeF.value = cause;
    rows.forEach((r, i) => { const x = f.rows[i] || {}; r.plus.checked = x.sign !== "-"; r.minus.checked = x.sign === "-"; r.len.value = x.len || ""; r.time.value = x.time || ""; r.n.value = x.n || ""; });
  };
  p.clear = () => { p.hd.reset(); dt.value = ""; fac.disabled = false; fac.value = ""; apt.value = ""; cause = ""; causeF.value = ""; rows.forEach((r) => { r.plus.checked = true; r.len.value = r.time.value = r.n.value = ""; }); p.ft.reset(); p.tick(); };
  return p;
}

/* ---------------- RWY (6.3.5): 15 airports */
function panelRwy() {
  const p = { tab: "RWY", kind: "RWY", multi: true };
  // Edit/Delete work on the top line only: the other rows grey out and Apt is not editable (6.3.5.3).
  const applyType = (v) => rows.forEach((r, i) => {
    const dis = v !== "Initiate" && i > 0;
    Object.values(r).forEach((x) => { if (x && x.tagName) x.disabled = dis; });
    r.apt.disabled = v !== "Initiate" ? true : dis; r.strat.disabled = true;
  });
  p.applyType = applyType;
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"], { onType: applyType });
  const groupRmk = {};   // colour -> text
  const rows = [];
  const tb = h("table", { class: "tbl cells" }, h("tr", null, ["Incl", "Apt", "WX", "Arrival Runway", "Departure Runway", "Strat AAR", "AAR Adjustment", "Dyn AAR", "ADR", "", "Rmks"].map((x) => h("th", null, x))));
  for (let i = 0; i < 15; i++) {
    const r = { incl: h("input", { type: "checkbox" }), apt: txt("req", 4), wx: select(C.WX_COND, "VMC"), arr: txt("", 14), dep: txt("", 10), strat: txt("", 3, { disabled: true }),
      adj: select(C.AAR_ADJ.map((a) => [a[1], a[1]]), ""), dyn: txt("", 3), adr: txt("", 3), color: -1, rmk: "" };
    r.colorBtn = h("span", { style: { display: "inline-block", width: "13px", height: "13px", borderRadius: "50%", border: "1px solid #404040", background: "#fff", margin: "2px" } });
    r.colorBtn.onclick = () => { r.color = r.color + 1 >= C.RWY_COLORS.length ? -1 : r.color + 1; r.colorBtn.style.background = r.color < 0 ? "#fff" : ["#ff00ff", "#d4a017", "#8b4513", "#000", "#00ffff", "#9acd32", "#0000ff"][r.color]; };
    r.rBtn = h("button", { style: { minHeight: "18px", padding: "0 5px" }, onclick: () => {
      const col = r.color >= 0 ? C.RWY_COLORS[r.color] : null;
      const ta = h("textarea", { rows: 8, style: { width: "360px" } }, col ? (groupRmk[col] || r.rmk) : r.rmk);
      dialog("", h("div", null, h("div", null, "Remarks for " + (up(r.apt.value) || "----") + (col ? " (" + col + ")" : "")), ta), { buttons: [
        { label: "OK", fn: () => { r.rmk = ta.value; if (col) groupRmk[col] = ta.value; r.incl.checked = true; } },
        { label: "Clear", fn: () => { ta.value = ""; return true; } }, { label: "Cancel" }, { label: "Spelling", fn: () => true },
      ] });
    } }, "R");
    r.adj.onchange = () => { r.dyn.classList.toggle("req", !!r.adj.value); };
    r.dep.addEventListener("input", () => r.adr.classList.toggle("req", !!r.dep.value));
    r.apt.addEventListener("change", () => { if (r.apt.value) r.incl.checked = true; });
    [r.arr, r.dep, r.dyn, r.adr].forEach((x) => x.addEventListener("input", () => { r.incl.checked = true; }));
    rows.push(r);
    tb.append(h("tr", null, [r.incl, r.apt, r.wx, r.arr, r.dep, r.strat, r.adj, r.dyn, r.adr, r.colorBtn, r.rBtn].map((x) => h("td", { style: { textAlign: "center" } }, x))));
  }
  p.ft = makeFooter(p, { noSpell: true });
  p.el = h("div", { class: "pane" }, p.hd.el, h("div", { class: "tblwrap" }, tb), h("div", { class: "sp" }), p.ft.el);
  const rowF = (r) => {
    const col = r.color >= 0 ? C.RWY_COLORS[r.color] : null;
    return { apt: up(r.apt.value), wx: r.wx.value, arr: r.arr.value.trim().toUpperCase(), dep: r.dep.value.trim().toUpperCase(), strat: r.strat.value, adj: r.adj.value,
      dyn: r.dyn.value.trim(), adr: r.adr.value.trim(), rmk: col ? (groupRmk[col] || r.rmk) : r.rmk };
  };
  p.collectAll = () => {
    const out = [], errs = [], incomplete = [];
    rows.forEach((r, i) => {
      if (!r.incl.checked || r.apt.disabled && i > 0) return;
      const f = rowF(r);
      if (!f.arr && !f.dep) { incomplete.push(f.apt || "----"); return; }
      C.validate("RWY", f, {}).forEach((e) => errs.push(f.apt + ": " + e));
      out.push({ f, h: {}, entry: {} });
    });
    if (incomplete.length) return { out: [], errs: [], warn: "Runway Information is not complete.\nPlease enter appropriate configurations\nfor the following airports:\n\n" + incomplete.join(" ") };
    if (!out.length && !errs.length) errs.push("Apt is a required field.");
    return { out, errs };
  };
  p.load = (e) => {
    p.clear(); const r = rows[0], f = e.f;
    r.incl.checked = true; r.apt.value = f.apt || ""; r.wx.value = f.wx || "VMC"; r.arr.value = f.arr || ""; r.dep.value = f.dep || ""; r.strat.value = f.strat || "";
    r.adj.value = (C.AAR_ADJ.find((a) => a[0] === f.adj || a[1] === f.adj) || ["", ""])[1]; r.dyn.value = f.dyn || ""; r.adr.value = f.adr || ""; r.rmk = f.rmk || "";
  };
  p.collect = () => ({ f: rowF(rows[0]), h: {}, entry: {} });
  p.clear = () => {
    p.hd.reset(); rows.forEach((r) => { r.incl.checked = false; [r.apt, r.arr, r.dep, r.strat, r.dyn, r.adr].forEach((x) => { x.value = ""; x.disabled = false; }); r.strat.disabled = true; r.wx.value = "VMC"; r.adj.value = ""; r.rmk = ""; r.color = -1; r.colorBtn.style.background = "#fff"; });
    (S.opt.rwyDefaults || []).slice(0, 15).forEach((a, i) => { rows[i].apt.value = a; });
    p.ft.reset();
  };
  return p;
}

/* ---------------- Sum (6.3.6) */
function panelSum() {
  const p = { tab: "Sum", kind: "SUM" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const rmk = h("textarea", { class: "req", style: { width: "100%", flex: 1, minHeight: "200px" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el, lab("Remarks:", true), rmk, p.ft.el);
  p.collect = () => ({ f: { remarks: rmk.value }, h: {}, entry: {} });
  p.load = (e) => { rmk.value = e.f.remarks || ""; };
  p.clear = () => { p.hd.reset(); rmk.value = ""; p.ft.reset(); };
  return p;
}

/* ---------------- EQ (6.3.7) */
function panelEq() {
  const p = { tab: "EQ", kind: "EQ" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"], { clear: false });
  const rep = txt("", 6, { maxLength: 5 }), fac = txt("req", 6, { maxLength: 5 });
  const outage = select([""].concat(C.OUTAGE_TYPES), "", "req");
  const outOther = txt("req", 20, { maxLength: 50, style: "display:none" });
  outage.onchange = () => { outOther.style.display = outage.value === "Other" ? "" : "none"; };
  const [equip, edl] = combo(nid("eq"), ["ARTS", "ASR", "ARSR", "ILS", "VOR", "VORTAC", "RTR", "ALS", "ASDE-X", "STARS", "ERAM", "RVR"], "req", 14);
  const planned = radios(nid("pl"), ["Unscheduled", "Scheduled"], "Unscheduled");
  const se = startEnd(p);
  const rlsd = h("input", { type: "checkbox" });
  const ots = h("input", { type: "radio" }), rs = h("input", { type: "radio" });
  const tog = (a, b) => { let was = false; a.addEventListener("mousedown", () => { was = a.checked; }); a.addEventListener("click", () => { if (was) a.checked = false; b.checked = false; }); };
  tog(ots, rs); tog(rs, ots);
  const ocl = h("input", { type: "checkbox" });
  const oclR = radios(nid("ocl"), C.OCL_TYPES, "");
  oclR.els.forEach((r) => { r.disabled = true; });
  ocl.onchange = () => oclR.els.forEach((r) => { r.disabled = !ocl.checked; if (!ocl.checked) r.checked = false; });
  const tech = h("input", { type: "checkbox" }), notified = txt("", 18, { disabled: true, maxLength: 50 });
  tech.onchange = () => { notified.disabled = !tech.checked; };
  const rmk = h("textarea", { rows: 4, style: { width: "100%" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", { class: "row", style: { alignItems: "flex-start", gap: "24px" } },
      h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } },
        lab("Reported By:"), rep, lab("Facility:", true), fac, lab("Outage Type:", true), h("span", { class: "row" }, outage, outOther),
        lab("Equipment ID:", true), h("span", null, equip, edl), lab("Planned:", true), planned.el),
      h("div", { style: { display: "flex", flexDirection: "column", gap: "4px" } },
        h("span", { class: "row" }, lab("Equipment Status:", true), h("label", null, rlsd, " Released to maintenance")),
        h("label", { style: { marginLeft: "110px" } }, ots, " Out of Service"), h("label", { style: { marginLeft: "110px" } }, rs, " Reduced Service"),
        h("label", null, ocl, " Operational Capability Level (OCL)"), h("div", { class: "chkgrid", style: { "--cols": 2, marginLeft: "18px" } }, oclR.el.childNodes),
        h("label", null, tech, " Tech Ops Notified"), h("span", { class: "row", style: { marginLeft: "18px" } }, lab("Notified By:"), notified))),
    se.els[0], se.els[1], lab("Remarks:"), rmk, h("div", { class: "sp" }), p.ft.el);
  p.tick = () => { if (!fac.value && S.me) { fac.value = S.me.fac; rep.value = S.me.fac; } if (!se.st.t.value) se.defaults(); };
  p.collect = () => {
    const tm = se.times();
    return { f: { reportedBy: up(rep.value), facility: up(fac.value), outage: outage.value === "Other" ? outOther.value.trim() : outage.value, equip: up(equip.value),
      sched: planned.value === "Scheduled", rlsd: rlsd.checked, status: ots.checked ? "OTS" : rs.checked ? "RS" : "", ocl: ocl.checked, oclType: oclR.value,
      techOps: tech.checked, notifiedBy: notified.value.trim(), remarks: rmk.value.trim() }, h: se.h(), entry: tm };
  };
  p.load = (e) => {
    const f = e.f; rep.value = f.reportedBy || ""; fac.value = f.facility || ""; outage.value = C.OUTAGE_TYPES.includes(f.outage) ? f.outage : "Other"; outage.onchange(); outOther.value = f.outage;
    equip.value = f.equip || ""; planned.value = f.sched ? "Scheduled" : "Unscheduled"; rlsd.checked = !!f.rlsd; ots.checked = f.status === "OTS"; rs.checked = f.status === "RS";
    ocl.checked = !!f.ocl; ocl.onchange(); oclR.value = f.oclType || ""; tech.checked = !!f.techOps; tech.onchange(); notified.value = f.notifiedBy || ""; rmk.value = f.remarks || ""; se.load(e);
  };
  p.clear = () => { p.hd.reset(); [rep, fac, outOther, equip, notified].forEach((x) => { x.value = ""; }); outage.value = ""; outage.onchange(); planned.value = "Unscheduled"; rlsd.checked = ots.checked = rs.checked = ocl.checked = tech.checked = false; ocl.onchange(); tech.onchange(); rmk.value = ""; se.reset(); p.ft.reset(); p.tick(); };
  return p;
}

/* ---------------- ICE (6.3.8) */
function panelIce() {
  const p = { tab: "ICE", kind: "ICE" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const st = radios(nid("ice"), ["In", "Out"], "In"), apt = txt("req", 5);
  const rmk = h("textarea", { rows: 6, style: { width: "100%" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el, h("div", { class: "row" }, lab("Deicing Status:"), st.el), h("div", { class: "row" }, lab("Airport:", true), apt),
    h("div", { style: { height: "120px" } }), lab("Remarks:"), rmk, h("div", { class: "sp" }), p.ft.el);
  p.collect = () => ({ f: { status: st.value, apt: up(apt.value), remarks: rmk.value.trim() }, h: {}, entry: {} });
  p.load = (e) => { st.value = e.f.status; apt.value = e.f.apt; rmk.value = e.f.remarks || ""; p.hd.rt.els.forEach((r) => { if (r.value === "Edit") r.disabled = true; }); };
  p.clear = () => { p.hd.reset(); st.value = "In"; apt.value = ""; rmk.value = ""; p.ft.reset(); };
  return p;
}

/* ---------------- SWAP (6.3.9) */
function panelSwap() {
  const p = { tab: "SWAP", kind: "SWAP" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const st = radios(nid("sw"), ["Enter", "Exit"], "Enter"), route = radios(nid("rs"), ["Usable", "Unusable"], "");
  const fac = txt("req", 6), until = txt("", 4, { maxLength: 4 }), fix = txt("", 40);
  const rmk = h("textarea", { rows: 5, style: { width: "100%" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el, h("div", { class: "row" }, lab("SWAP Status:"), st.el), h("div", { class: "row" }, lab("Route Status:"), route.el),
    h("div", { class: "row" }, lab("Facility:", true), fac), h("div", { class: "row" }, lab("SWAP Aircraft Until:"), until), h("div", { class: "row" }, lab("Fix or Route:"), fix),
    lab("Remarks:"), rmk, h("div", { class: "sp" }), p.ft.el);
  p.tick = () => { if (!fac.value && S.me) fac.value = S.me.fac; };
  p.collect = () => ({ f: { status: st.value, route: route.value, facility: up(fac.value), until: until.value.trim(), fix: up(fix.value), remarks: rmk.value.trim() }, h: {}, entry: {} });
  p.load = (e) => { const f = e.f; st.value = f.status; route.value = f.route || ""; fac.value = f.facility; until.value = f.until || ""; fix.value = f.fix || ""; rmk.value = f.remarks || ""; };
  p.clear = () => { p.hd.reset(); st.value = "Enter"; route.value = ""; fac.value = ""; until.value = ""; fix.value = ""; rmk.value = ""; p.ft.reset(); p.tick(); };
  return p;
}

/* ---------------- Count (6.3.10) */
function panelCount() {
  const p = { tab: "Count", kind: "COUNT" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const apt = txt("req", 14);
  const rmk = h("textarea", { rows: 8, style: { width: "100%" } });
  let utc = true;
  const off = -new Date().getTimezoneOffset() / 60;
  const startH = ((24 - off) % 24 + 24) % 24;     // local midnight in UTC
  const rows = [];
  const tbtn = h("button", { style: { minHeight: "18px" } }, "(UTC)Time");
  const tb = h("table", { class: "tbl cells" }, h("tr", null, h("th", null, tbtn), h("th", null, "Arrivals"), h("th", null, "Departures")));
  for (let i = 0; i < 24; i++) {
    const hu = (startH + i) % 24;
    const r = { hu, lab: h("td", { style: { color: "#666", padding: "0 6px" } }), arr: txt("", 5, { value: "0" }), dep: txt("", 5, { value: "0" }) };
    [r.arr, r.dep].forEach((x) => x.addEventListener("keydown", (ev) => { if (ev.key === "Enter") { const all = rows.flatMap((y) => [y.arr, y.dep]); const k = all.indexOf(x); if (all[k + 1]) all[k + 1].focus(); } }));
    rows.push(r); tb.append(h("tr", null, r.lab, h("td", null, r.arr), h("td", null, r.dep)));
  }
  const labels = () => { tbtn.textContent = utc ? "(UTC)Time" : "(Local)Time"; rows.forEach((r) => { r.lab.textContent = String(utc ? r.hu : (r.hu + off + 24) % 24).padStart(2, "0") + "00"; }); };
  tbtn.onclick = () => { utc = !utc; labels(); }; labels();
  const refresh = () => {
    const a = up(apt.value);
    const last = S.entries.filter((e) => e.kind === "COUNT" && e.f.apt === a).pop();
    rows.forEach((r) => { const x = last && last.f.rows.find((y) => +y.time.slice(0, 2) === r.hu); r.arr.value = x ? x.arr : "0"; r.dep.value = x ? x.dep : "0"; });
    feedback(last ? "Counts for " + a + " refreshed." : "No counts found for " + a + ".");
  };
  p.ft = makeFooter(p, { noSend: true, extraButtons: [{ label: "Refresh", fn: refresh }] });
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", { class: "row", style: { alignItems: "flex-start", gap: "16px", flex: 1, minHeight: 0 } },
      h("div", { style: { width: "45%", display: "flex", flexDirection: "column", gap: "4px" } }, h("span", { class: "row" }, lab("Airport:", true), apt), h("div", { style: { flex: 1 } }), lab("Remarks:"), rmk),
      h("div", { class: "tblwrap", style: { maxHeight: "380px" } }, tb)),
    p.ft.el);
  p.collect = () => ({ f: { apt: up(apt.value), remarks: rmk.value.trim(), rows: rows.map((r) => ({ time: String(r.hu).padStart(2, "0") + "00", arr: +r.arr.value || 0, dep: +r.dep.value || 0 })) }, h: {}, entry: {} });
  p.load = (e) => { apt.value = e.f.apt; rmk.value = e.f.remarks || ""; rows.forEach((r) => { const x = e.f.rows.find((y) => +y.time.slice(0, 2) === r.hu); r.arr.value = x ? x.arr : 0; r.dep.value = x ? x.dep : 0; }); };
  p.clear = () => { p.hd.reset(); apt.value = ""; rmk.value = ""; rows.forEach((r) => { r.arr.value = "0"; r.dep.value = "0"; }); p.ft.reset(); };
  return p;
}

/* ---------------- PIREP (6.3.11) */
function panelPirep() {
  const p = { tab: "PIREP", kind: "PIREP" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const ua = radios(nid("ua"), [["UA", "Routine Report (UA)"], ["UUA", "Urgent Report (UUA)"]], "UA");
  const [ov, ovl] = combo(nid("ov"), [], "req", 30), tm = txt("req", 4, { maxLength: 4 });
  const [fl, fll] = combo(nid("fl"), ["UNKN", "DURD", "DURC", "010", "050", "100", "180", "240", "310", "350", "390", "410"], "req", 12);
  const [tp, tpl] = combo(nid("tp"), ["UNKN", "B737", "B738", "A320", "A321", "CRJ9", "E175", "B763", "B77W", "C172"], "req", 12);
  const [sk, skl] = combo(nid("sk"), ["SKC", "FEW", "SCT", "BKN", "OVC", "OVC010-TOP025"], "", 30);
  const [wx, wxl] = combo(nid("wx"), ["FV99SM", "RA", "SN", "TS", "FU", "HZ", "BR", "FG"], "", 30);
  const ta = txt("", 30), wv = txt("", 30);
  const [tb, tbl] = combo(nid("tb"), C.TURB.filter(Boolean), "", 30), [ic, icl] = combo(nid("ic"), C.ICING.filter(Boolean), "", 30);
  const rmk = h("textarea", { rows: 4, style: { width: "100%" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", null, "Note: This template creates a PIREP log entry. The PIREP does NOT go to Service A or B."),
    h("div", { style: { fontSize: "13px" } }, ua.el),
    h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } },
      lab("Location (OV) (/):", true), h("span", null, ov, ovl), lab("Report Time (TM):", true), tm, lab("Altitude (FL):", true), h("span", null, fl, fll),
      lab("Aircraft Type (TP):", true), h("span", null, tp, tpl), lab("Sky Cover (SK):"), h("span", null, sk, skl), lab("Weather (WX):"), h("span", null, wx, wxl),
      lab("Temperature (TA):"), ta, lab("Wind (WV):"), wv, lab("Turbulence (TB):"), h("span", null, tb, tbl), lab("Icing (IC):"), h("span", null, ic, icl)),
    lab("Remarks:"), rmk, h("div", { class: "sp" }), p.ft.el);
  p.collect = () => ({ f: { urgent: ua.value === "UUA", ov: up(ov.value), tm: tm.value.trim(), fl: up(fl.value), tp: up(tp.value), sk: up(sk.value), wx: up(wx.value), ta: ta.value.trim(), wv: wv.value.trim(), tb: up(tb.value), ic: up(ic.value), remarks: rmk.value.trim() }, h: {}, entry: {} });
  p.load = (e) => { const f = e.f; ua.value = f.urgent ? "UUA" : "UA"; ov.value = f.ov; tm.value = f.tm; fl.value = f.fl; tp.value = f.tp; sk.value = f.sk || ""; wx.value = f.wx || ""; ta.value = f.ta || ""; wv.value = f.wv || ""; tb.value = f.tb || ""; ic.value = f.ic || ""; rmk.value = f.remarks || ""; };
  p.clear = () => { p.hd.reset(); ua.value = "UA"; [ov, tm, fl, tp, sk, wx, ta, wv, tb, ic].forEach((x) => { x.value = ""; }); rmk.value = ""; p.ft.reset(); };
  return p;
}

/* ---------------- MA (6.3.12) */
function panelMa() {
  const p = { tab: "MA", kind: "MA" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const loc = txt("req", 24), color = radios(nid("ma"), ["Yellow", "Red"], "Red");
  const st = txt("req", 4, { maxLength: 4 }), en = txt("req", 4, { maxLength: 4 });
  const act = h("textarea", { rows: 4, style: { width: "100%" } });
  const notified = radios(nid("an"), ["Yes", "No"], "Yes"), sector = radios(nid("as"), ["Split", "Combined"], "Split");
  const rmk = h("textarea", { rows: 4, style: { width: "100%" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el, h("div", { class: "row" }, lab("Sector/Airport:", true), loc),
    h("div", { class: "row" }, lab("Type of Alert:"), color.el, h("span", { class: "sp" }), lab("Start Time:", true), st, lab("End Time:", true), en),
    h("label", { class: "l", style: { fontWeight: "bold" } }, "Action Taken:"), act,
    h("div", { class: "row" }, lab("Area Notified:"), notified.el), h("div", { class: "row" }, lab("Alerted Sector:"), sector.el),
    lab("Remarks:"), rmk, h("div", { class: "sp" }), p.ft.el);
  p.collect = () => ({ f: { loc: up(loc.value), color: color.value, start: st.value.trim(), end: en.value.trim(), action: act.value.trim(), notified: notified.value, sector: sector.value, remarks: rmk.value.trim() }, h: {}, entry: {} });
  p.load = (e) => { const f = e.f; loc.value = f.loc; color.value = f.color; st.value = f.start; en.value = f.end; act.value = f.action || ""; notified.value = f.notified || "Yes"; sector.value = f.sector || "Split"; rmk.value = f.remarks || ""; };
  p.clear = () => { p.hd.reset(); loc.value = st.value = en.value = ""; color.value = "Red"; act.value = ""; notified.value = "Yes"; sector.value = "Split"; rmk.value = ""; p.ft.reset(); };
  return p;
}

/* ---------------- Telcon (6.3.13): no standard footer */
function panelTelcon() {
  const p = { tab: "Telcon", kind: "TELCON" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const ev = radios(nid("tc"), ["Planning", "Tactical"], "Planning");
  const [time, tl] = combo(nid("tt"), ["1115", "1215", "1230", "1315", "1415", "1515", "1615", "1715", "1815", "1915", "2015", "2115"], "req", 5);
  const [reason, rl] = combo(nid("tr"), C.TELCON_REASONS, "req", 40);
  const facil = txt("req", 60);
  const groups = {};
  const boxes = Object.entries(C.TELCON).map(([g, list]) => {
    groups[g] = list.map((x) => h("input", { type: "checkbox", value: x }));
    return h("fieldset", null, h("legend", null, g), h("div", { class: "chkgrid", style: { "--cols": 10 } }, groups[g].map((b) => h("label", null, b, " " + b.value))));
  });
  const rmk = h("textarea", { rows: 3, style: { width: "100%" } });
  p.ft = makeFooter(p, { noRow: true });
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("fieldset", null, h("legend", null, "Telcon Event"), h("div", { class: "row" }, ev.el, lab("Zulu Time:", true), time, tl, lab("Reason:", true), reason, rl),
      h("div", { class: "row", style: { marginTop: "4px" } }, lab("ATCSCC Facilitators:", true), facil)),
    boxes, lab("Remarks:"), rmk, p.ft.el);
  p.collect = () => {
    const parts = {}; for (const [g, bs] of Object.entries(groups)) parts[g] = bs.filter((b) => b.checked).map((b) => b.value);
    return { f: { event: ev.value, time: time.value.trim(), reason: reason.value.trim(), facilitators: facil.value.trim(), parts, remarks: rmk.value.trim() }, h: {}, entry: {} };
  };
  p.load = (e) => { const f = e.f; ev.value = f.event; time.value = f.time; reason.value = f.reason; facil.value = f.facilitators; for (const [g, bs] of Object.entries(groups)) bs.forEach((b) => { b.checked = ((f.parts || {})[g] || []).includes(b.value); }); rmk.value = f.remarks || ""; };
  p.clear = () => { p.hd.reset(); ev.value = "Planning"; time.value = reason.value = facil.value = ""; Object.values(groups).flat().forEach((b) => { b.checked = false; }); rmk.value = ""; };
  return p;
}

/* ---------------- SUA (6.3.14) */
function panelSua() {
  const p = { tab: "SUA", kind: "SUA" };
  p.hd = makeHeader(["Initiate", "Edit", "Cancel", "Delete"]);
  const [name, nl] = combo(nid("sua"), ["P56A", "P56B", "R4001A", "R2508", "W386", "W72", "R2501E", "R6601"], "req", 24);
  const type = select(["", "Prohibited", "Restricted", "Warning", "MOA", "Alert", "ATCAA"], "");
  const fac = txt("req", 40);
  const se = startEnd(p, { startReq: false });
  const low = txt("", 3, { value: "000", maxLength: 3 }), high = txt("req", 3, { value: "999", maxLength: 3 });
  const rmk = h("textarea", { rows: 4, style: { width: "100%" } });
  p.ft = makeFooter(p);
  p.el = h("div", { class: "pane" }, p.hd.el,
    h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } }, lab("SUA Name (/):", true), h("span", null, name, nl), lab("SUA Type:"), type, lab("Controlling Facility:", true), fac),
    se.els[0], se.els[1], h("div", { class: "row" }, lab("Low Altitude:"), low), h("div", { class: "row" }, lab("High Altitude:", true), high),
    lab("Remarks:"), rmk, h("div", { class: "sp" }), p.ft.el);
  p.tick = () => { if (!fac.value && S.me) fac.value = S.me.fac; if (!se.st.t.value) se.defaults(); };
  p.collect = () => ({ f: { name: up(name.value), suaType: type.value, facility: up(fac.value), low: low.value.trim(), high: high.value.trim(), remarks: rmk.value.trim() }, h: se.h(), entry: se.times() });
  p.load = (e) => { const f = e.f; name.value = f.name; type.value = f.suaType || ""; fac.value = f.facility; low.value = f.low; high.value = f.high; rmk.value = f.remarks || ""; se.load(e); };
  p.clear = () => { p.hd.reset(); name.value = ""; type.value = ""; fac.value = ""; low.value = "000"; high.value = "999"; rmk.value = ""; se.reset(); p.ft.reset(); p.tick(); };
  return p;
}

/* ---------------- Log (6.2.1) */
function panelLog() {
  const p = { tab: "Log", view: true };
  const list = h("div", { class: "log", tabindex: 0 });
  const showBtn = h("button", { onclick: () => { S.opt.current = !S.opt.current; saveOpt(); p.render(); } });
  const filtBtn = h("button", { onclick: () => filterDialog() });
  const flab = h("span");
  p.el = h("div", { class: "pane" },
    h("div", { class: "row" }, h("button", { onclick: () => printText("MyLog: " + S.me.fac + ":" + S.me.pos, logReport(true)) }, "Print"), showBtn, filtBtn,
      h("button", { onclick: () => filterDialog() }, "Configure..."), flab), list);
  p.render = () => {
    showBtn.textContent = S.opt.current ? "Showing Current Only" : "Showing All";
    const filt = S.opt.filters;
    filtBtn.textContent = filt ? "Filtered..." : "Unfiltered...";
    filtBtn.classList.toggle("yellow", !!filt);
    flab.textContent = "Filter List: " + (filt ? filt.join("/") : "ALL");
    const rows = C.logRows(S.entries, S.me.fac, { now: now(), current: S.opt.current, filters: filt, byId });
    const st = list.scrollTop, atEnd = list.scrollTop + list.clientHeight >= list.scrollHeight - 4;
    list.innerHTML = "";
    for (const r of rows) {
      const card = h("div", { class: "card" + (S.logSel.has(r.id) ? " sel" : "") + (S.search && r.text.toUpperCase().includes(S.search) ? " hit" : "") },
        h("span", null, r.time), h("span", null, r.text), h("span", { class: "oi" }, r.oi));
      card.onclick = (ev) => { if (!ev.ctrlKey && !ev.metaKey) S.logSel.clear(); S.logSel.has(r.id) && (ev.ctrlKey || ev.metaKey) ? S.logSel.delete(r.id) : S.logSel.add(r.id); p.render(); };
      card.ondblclick = () => recall(r.e);
      card.oncontextmenu = (ev) => { ev.preventDefault(); if (!S.logSel.has(r.id)) { S.logSel.clear(); S.logSel.add(r.id); p.render(); } logMenu(ev, r.e); };
      list.append(card);
    }
    if (!rows.length) list.append(h("div", { class: "muted", style: { padding: "8px" } }, "No entries."));
    list.scrollTop = atEnd ? list.scrollHeight : st;
  };
  list.addEventListener("keydown", (ev) => { if (ev.key === "Enter" && S.logSel.size === 1) recall(byId([...S.logSel][0])); });
  return p;
}
function logMenu(ev, e) {
  const isR = e.kind === "RSTN";
  const mineReq = isR && (e.req === S.me.fac || S.me.fac === "DCC");
  const live = E.isCurrent(e, now());
  ctxMenu(ev, [
    { label: "ESIS", fn: () => feedback("ESIS  entry forwarded to ESIS.") },
    { label: "STOP", dis: !isR || !live || e.f.type === "STOP", fn: () => { showTab("RSTN"); panels.RSTN.setStop(e); } },
    { label: "Reminder", fn: () => reminderPrompt(e) },
    { label: "Passback", dis: !(isR && e.st === "apvd" && (e.prov || []).includes(S.me.fac) && e.act !== "modify" && S.me.fac !== "DCC"), fn: () => passback(e) },
    { label: "Cancel", dis: !live || (isR && !mineReq && !(e.prov.length === 1 && e.prov[0] === e.req)) || (!isR && e.fac !== S.me.fac) || e.kind === "ICE", fn: () => recall(e, "Cancel") },
    { label: "Print", fn: () => printText("NTML Entry", C.entryText(e, { byId })) },
    { label: "Copy", fn: () => copyText([...S.logSel].map((id) => C.entryText(byId(id), { byId })).join("\n\n")) },
    { label: "Links", dis: S.logSel.size < 2, fn: () => db.apply({ type: "link", ids: [...S.logSel] }).then((r) => feedback(r.ok ? "Entries linked." : C.errorText(r.error))) },
  ]);
}
function filterDialog() {
  const cur = S.opt.filters || C.FILTERS;
  const boxes = C.FILTERS.map((f) => h("input", { type: "checkbox", value: f, checked: cur.includes(f) }));
  const apply = () => { const v = boxes.filter((b) => b.checked).map((b) => b.value); S.opt.filters = v.length === C.FILTERS.length ? null : v; saveOpt(); renderPane(); };
  dialog("Configure Filters", h("div", null, h("div", { class: "chkgrid", style: { "--cols": 4 } }, boxes.map((b) => h("label", null, b, " " + b.value))),
    h("div", { class: "btns", style: { marginTop: "6px" } }, h("button", { onclick: () => boxes.forEach((b) => { b.checked = true; }) }, "Select All"), h("button", { onclick: () => boxes.forEach((b) => { b.checked = false; }) }, "Clear"))),
  { buttons: [{ label: "Ok", fn: apply }, { label: "Cancel" }, { label: "Apply", fn: () => { apply(); return true; } }] });
}

/* ---------------- Pending (6.2.5) */
const ICON_HTML = {
  "!": '<span class="ic-warn"><b>!</b></span>', "?": '<span class="ic-q">?</span>', conf: '<span class="ic-conf">\u260E</span>',
  ok: '<span class="ic-ok">\u2714</span>', x: '<span class="ic-x">\u2718</span>', wd: '<span class="ic-wd">WD</span>', "": "",
};
function panelPending() {
  const p = { tab: "Pending", view: true };
  const name = h("span", { class: "name" });
  const awaiting = txt("ro", 3, { readOnly: true }), onMe = txt("ro", 3, { readOnly: true });
  const tbody = h("tbody");
  let sortKey = "time", sortDir = -1;
  const th = (k, l) => h("th", { onclick: () => { sortDir = sortKey === k ? -sortDir : 1; sortKey = k; p.render(); } }, l);
  const table = h("table", { class: "tbl pend", style: { width: "100%", tableLayout: "fixed" } },
    h("colgroup", null, [44, 48, 56, 48, null, 96].map((w) => h("col", { style: w ? { width: w + "px" } : null }))), h("thead", null, h("tr", null, th("icon", "Aprvl"), th("time", "Time"), th("type", "Type"), th("fac", "Fac"), th("text", "Message"), th("status", "Status"))), tbody);
  const btns = h("div", { class: "btns" });
  p.el = h("div", { class: "pane" }, h("div", { class: "row" }, name, h("span", { class: "sp" }), lab("Requests Awaiting Approval:"), awaiting, lab("Proposed RSTNs on me:"), onMe),
    h("div", { class: "tblwrap", style: { flex: 1 } }, table), btns);
  const sel = () => [...S.pendSel].map(byId).filter(Boolean);
  const B = (label, fn) => h("button", { onclick: fn }, label);
  p.render = () => {
    name.textContent = S.me.name + (S.me.trainee ? " (T)" : "");
    const t = C.pendingTallies(S.entries, S.me.fac);
    awaiting.value = t.awaiting; onMe.value = S.me.fac === "DCC" ? "" : t.onMe;
    let rows = C.pendingRows(S.entries, S.me.fac, { subs: subsList(), now: now(), byId });
    const key = { icon: (r) => C.ICON_ORDER[r.icon], time: (r) => r.e.sub, type: (r) => r.type, fac: (r) => r.fac, text: (r) => r.text, status: (r) => r.status }[sortKey];
    rows.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0) * sortDir);
    for (const id of [...S.pendSel]) if (!rows.some((r) => r.id === id)) S.pendSel.delete(id);
    tbody.innerHTML = "";
    for (const r of rows) {
      const tr = h("tr", { class: S.pendSel.has(r.id) ? "sel" : "" },
        h("td", { class: "ic", html: ICON_HTML[r.icon] || "" }), h("td", null, r.time), h("td", null, r.type), h("td", null, r.fac), h("td", null, r.text), h("td", null, r.status));
      tr.onclick = (ev) => { if (!ev.ctrlKey && !ev.metaKey) S.pendSel.clear(); S.pendSel.has(r.id) && (ev.ctrlKey || ev.metaKey) ? S.pendSel.delete(r.id) : S.pendSel.add(r.id); p.render(); };
      tr.ondblclick = () => openPending(r.e);
      tr.oncontextmenu = (ev) => { ev.preventDefault(); if (!S.pendSel.has(r.id)) { S.pendSel.clear(); S.pendSel.add(r.id); p.render(); }
        ctxMenu(ev, [{ label: "Print", fn: () => printText("Pending", sel().map((e) => C.entryText(e, { byId })).join("\n\n")) },
          { label: "Copy", fn: () => copyText(sel().map((e) => C.entryText(e, { byId })).join("\n\n")) },
          { label: "Force Accept", dis: !(r.e.kind === "RSTN" && r.e.st === "coord" && r.e.req === S.me.fac && !r.e.appr), fn: () => forceAccept(r.e) }]); };
      tbody.append(tr);
    }
    btns.innerHTML = "";
    if (S.me.fac === "DCC") btns.append(B("Log/Approve", () => pendLog(true)), B("Disapprove", pendDisapprove), B("Open", () => sel()[0] && openPending(sel()[0])), B("Refresh", () => { changed(); feedback("Pending list refreshed."); }), B("Remove", pendRemove));
    else btns.append(B("Log", () => pendLog(false)), B("Passbk", () => sel()[0] && passback(sel()[0])), B("Accept", pendAccept), B("Conf", pendConf), B("Open", () => sel()[0] && openPending(sel()[0])), B("Refresh", () => { changed(); feedback("Pending list refreshed."); }), B("Remove", pendRemove));
  };
  async function pendLog(dcc) {
    const list = sel(); if (!list.length) return;
    const ok = [];
    for (const e of list) {
      if (e.kind === "RSTN" && e.st === "coord") {
        if (dcc && e.appr) { const r = await db.apply({ type: "approve", id: e.id }); if (!r.ok) { await errorBox(C.errorText(r.error)); continue; } ok.push(e.id); continue; }
        if (!dcc && e.req === S.me.fac && !e.appr) {
          // Override: the requester logs a restriction not all providers accepted (6.3.2.10).
          if (!(await confirmBox("Please Confirm", "WARNING!\n\nNot all providing facilities have accepted this restriction.\n" + C.entryText(e) + "\n\nDo you want to override?"))) continue;
          const r = await db.apply({ type: "force", id: e.id }); if (!r.ok) { await errorBox(C.errorText(r.error)); continue; }
          ok.push(e.id); continue;
        }
        await errorBox("Coordination for this restriction is not complete.\n" + C.rstnKey(e, now()));
        continue;
      }
      ok.push(e.id);
    }
    if (ok.length) { const r = await db.apply({ type: "log", ids: ok }); feedback(r.ok ? "Log  " + ok.length + " entr" + (ok.length > 1 ? "ies" : "y") + " moved to the Log." : C.errorText(r.error)); }
  }
  async function pendAccept() {
    for (const e of sel()) {
      if (e.kind !== "RSTN") continue;
      const r = await db.apply({ type: "accept", id: e.id });
      if (!r.ok) await errorBox(C.errorText(r.error)); else feedback("RSTN  Accept sent to database.");
    }
  }
  async function pendConf() {
    for (const e of sel()) {
      if (e.kind !== "RSTN") continue;
      const r = await db.apply({ type: "conf", id: e.id });
      if (!r.ok) await errorBox(C.errorText(r.error)); else feedback("RSTN  Conference requested.");
    }
  }
  async function pendDisapprove() {
    for (const e of sel()) {
      const r = await db.apply({ type: "disapprove", id: e.id });
      if (!r.ok) await errorBox(C.errorText(r.error)); else feedback("RSTN  Disapproval sent to database.");
    }
  }
  async function pendRemove() {
    const list = sel(); if (!list.length) return;
    const r = await db.apply({ type: "remove", ids: list.map((e) => e.id) });
    if (r.refused && r.refused.length) await warnBox(S.me.fac === "DCC" ? "One or more Restrictions from your selections need to be approved, and were not removed." : "One or more Restrictions from your selections are still being coordinated, and were not removed.");
  }
  return p;
}
async function forceAccept(e) {
  if (!(await confirmBox("Please Confirm", "WARNING!\n\nNot all providing facilities have accepted this restriction.\n" + C.entryText(e) + "\n\nDo you want to force accept for the providing facilities that have not accepted?"))) return;
  const r = await db.apply({ type: "force", id: e.id });
  if (!r.ok) errorBox(C.errorText(r.error)); else feedback("RSTN  Force Accept sent to database.");
}
function openPending(e) {
  if (e.kind === "RSTN" && S.me.fac === "DCC" && e.st === "coord" && e.appr) { recall(e, "Modify", { dccOpen: true }); return; }
  recall(e);
}
function passback(e) {
  if (!(e.kind === "RSTN" && e.st === "apvd" && (e.prov || []).includes(S.me.fac) && e.act !== "modify" && S.me.fac !== "DCC")) { errorBox(C.errorText("no_passback")); return; }
  showTab("RSTN");
  const p = panels.RSTN;
  p.clear();
  p.load({ ...e, req: S.me.fac, prov: [] });
  p.recall = { passbackOf: e.id };
  p.hd.recall("Initiate");
  feedback("Passback: enter the facility you pass the restriction back to in Providing.");
}

/* ---------------- MyEntry (6.2.2) */
function libLoad() { return load(LS.lib, { folders: ["NTML Library"], items: [] }); }
function libSave(l) { store(LS.lib, l); }
function panelMyEntry() {
  const p = { tab: "MyEntry", view: true };
  const tree = h("div", { class: "tree" });
  let selKey = null;
  p.el = h("div", { class: "pane" }, tree, h("div", { class: "muted" }, "Double-click an entry to open it in its panel. Right-click for more."));
  p.render = () => {
    const lib = libLoad();
    tree.innerHTML = "";
    for (const fol of lib.folders) {
      const fn = h("div", { class: "node fold" + (selKey === "F:" + fol ? " sel" : "") }, fol);
      fn.onclick = () => { selKey = "F:" + fol; p.render(); };
      fn.oncontextmenu = (ev) => { ev.preventDefault(); selKey = "F:" + fol; menu(ev, null, fol); };
      tree.append(fn);
      lib.items.filter((i) => (i.folder || "NTML Library") === fol).forEach((it) => {
        const n = h("div", { class: "node " + (it.complete ? "ok" : "bad") + (selKey === "I:" + it.id ? " sel" : ""), style: { paddingLeft: "22px" } }, it.name);
        n.onclick = () => { selKey = "I:" + it.id; p.render(); };
        n.ondblclick = () => openLib(it);
        n.oncontextmenu = (ev) => { ev.preventDefault(); selKey = "I:" + it.id; p.render(); menu(ev, it, fol); };
        tree.append(n);
      });
    }
  };
  let clip = null;
  function menu(ev, it, fol) {
    ctxMenu(ev, [
      { label: "Open", dis: !it, fn: () => openLib(it) },
      { label: "Load", dis: !it || it.kind !== "RSTN", fn: () => { const l = libLoad(); const rs = l.items.filter((x) => (x.folder || "NTML Library") === fol && x.kind === "RSTN").slice(0, 10);
        showTab("MRSTN"); panels.MRSTN.loadMany(rs.map((x) => x.entry)); } },
      { label: "Print", dis: true },
      { label: "Cut", dis: !it, fn: () => { clip = { it, cut: true }; } },
      { label: "Copy", dis: !it, fn: () => { clip = { it, cut: false }; } },
      { label: "Paste", dis: !clip, fn: () => { const l = libLoad(); const src = l.items.find((x) => x.id === clip.it.id) || clip.it;
        if (clip.cut) src.folder = fol; else l.items.push({ ...src, id: "m" + Date.now(), folder: fol, name: src.name + " (copy)" }); libSave(l); clip = null; p.render(); } },
      { label: "Delete", fn: () => { const l = libLoad(); if (it) l.items = l.items.filter((x) => x.id !== it.id); else if (fol !== "NTML Library") { l.folders = l.folders.filter((f) => f !== fol); l.items = l.items.filter((x) => x.folder !== fol); } libSave(l); p.render(); } },
      { label: "Rename", fn: () => { const v = prompt("Rename:", it ? it.name : fol); if (!v) return; const l = libLoad(); if (it) l.items.find((x) => x.id === it.id).name = v; else if (fol !== "NTML Library") { l.folders = l.folders.map((f) => (f === fol ? v : f)); l.items.forEach((x) => { if (x.folder === fol) x.folder = v; }); } libSave(l); p.render(); } },
      { label: "New Folder", fn: () => { const v = prompt("New Folder name:"); if (!v) return; const l = libLoad(); if (!l.folders.includes(v)) l.folders.push(v); libSave(l); p.render(); } },
    ]);
  }
  return p;
}
const KIND_TAB = { MISC: "Misc", RSTN: "RSTN", DELAY: "Delay", RWY: "RWY", SUM: "Sum", EQ: "EQ", ICE: "ICE", SWAP: "SWAP", COUNT: "Count", PIREP: "PIREP", MA: "MA", TELCON: "Telcon", SUA: "SUA" };
function openLib(it) {
  const tab = it.tab || KIND_TAB[it.kind];
  showTab(tab);
  const p = panels[tab];
  p.clear();
  if (it.many) p.loadMany(it.many); else p.load(it.entry, "Initiate");
  feedback("MyEntry  " + it.name + " opened.");
}
function saveAsDialog(p) {
  let entry, many = null, kind = p.kind;
  if (p.tab === "MRSTN") { const c = p.collectAll(); many = c.out.map((x) => ({ ...x.entry, f: x.f, prov: E.facList(x.entry.prov) })); kind = "MRSTN"; entry = many[0] || {}; }
  else { const c = p.collect(); entry = { ...c.entry, f: c.f, prov: c.entry.prov ? E.facList(c.entry.prov) : undefined, local: c.entry.local, message: c.entry.message }; }
  const hh = p.collect ? p.collect().h : {};
  const complete = p.tab === "MRSTN" ? many.length > 0 : C.validate(p.kind, entry.f, hh).length === 0 && !(p.kind === "EQ" && !entry.ufa);
  const lib = libLoad();
  const name = txt("", 40, { value: C.myEntryName(kind, entry.f, hh, now()) });
  const fol = select(lib.folders, lib.folders[0]);
  dialog("Save As", h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } }, lab("Name:"), name, lab("Folder:"), fol), { buttons: [
    { label: "Ok", fn: () => {
      const l = libLoad();
      l.items.push({ id: "m" + Date.now(), name: name.value || "Untitled", folder: fol.value, kind: p.kind, tab: p.tab, entry, many, complete, saved: now() });
      libSave(l); feedback("MyEntry  " + name.value + " saved."); if (panels.MyEntry) panels.MyEntry.render && S.tab === "MyEntry" && panels.MyEntry.render();
    } }, { label: "Cancel" }] });
}

/* ---------------- SISO (6.2.3) */
function panelSiso() {
  const p = { tab: "SISO", view: true };
  const info = h("div");
  p.el = h("div", { class: "pane" }, h("div", { class: "faa" }, h("div", { class: "seal" }, "FAA"), h("h1", null, "National Traffic Management Log"), h("h2", null, "Federal Aviation Administration")),
    info,
    h("div", { class: "btns" }, h("button", { onclick: () => replaceUser() }, "Replace User"), h("button", { onclick: () => signOff(false) }, "Sign Off User"),
      h("button", { onclick: () => replaceUser(true) }, "Sign On User"), h("button", { onclick: () => combineDialog() }, "Combine"), h("button", { disabled: true }, "Close Workstation")),
    h("div", { class: "btns" }, h("label", null, h("input", { type: "checkbox", id: "printOnExit" }), " Print Log on Exit"), h("button", { onclick: () => signOff(true) }, "Exit Position")));
  p.render = () => {
    info.innerHTML = "";
    info.append(h("div", { class: "row", style: { justifyContent: "center", marginTop: "10px" } }, lab("Specialist ID:"), txt("ro", 3, { readOnly: true, value: S.me.oi }), "/", txt("ro", 20, { readOnly: true, value: S.me.name }),
      lab("Position:"), txt("ro", 6, { readOnly: true, value: S.me.pos }), lab("Facility:"), txt("ro", 4, { readOnly: true, value: S.me.fac })));
  };
  return p;
}
async function replaceUser(add) {
  const oi = txt("req", 2, { maxLength: 2 }), nm = txt("req", 24), tr = h("input", { type: "checkbox" });
  dialog(add ? "Sign On User" : "Replace User", h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } }, lab("Specialist ID (OI):", true), oi, lab("Name:", true), nm, lab("Trainee:"), tr), { buttons: [
    { label: "Submit", fn: () => {
      if (up(oi.value).length !== 2 || !nm.value.trim()) { errorBox("Specialist ID is a required field."); return true; }
      db.apply({ type: "submit", entry: { kind: "SISO", f: { name: S.me.name, oi: S.me.oi, pos: S.me.pos, action: "off" } } });
      S.me = { ...S.me, oi: up(oi.value), name: nm.value.trim(), trainee: tr.checked }; store(LS.me, S.me);
      if (S.mode === "TPCOPS" && db.ws) { db.wantSignin = { fac: S.me.fac, pos: S.me.pos, oi: S.me.oi, name: S.me.name }; db.ws.send(JSON.stringify({ type: "ntml-signin", ...db.wantSignin })); }
      setTimeout(() => db.apply({ type: "submit", entry: { kind: "SISO", f: { name: S.me.name, oi: S.me.oi, pos: S.me.pos, action: "on" } } }), 300);
      renderAll();
    } }, { label: "Cancel" }] });
}
function combineDialog() {
  const pos = txt("req", 6);
  dialog("Combine", h("div", { class: "row" }, lab("Combine position:", true), pos), { buttons: [
    { label: "Ok", fn: () => { if (!pos.value.trim()) return true; db.apply({ type: "submit", entry: { kind: "SISO", f: { name: S.me.name, oi: S.me.oi, pos: S.me.pos, action: "combine", with: up(pos.value) } } }); } }, { label: "Cancel" }] });
}
async function signOff(exit) {
  if (!(await confirmBox("Question", exit ? "Exit position " + S.me.pos + "?" : "Sign off " + S.me.name + " (" + S.me.oi + ")?"))) return;
  await db.apply({ type: "submit", entry: { kind: "SISO", f: { name: S.me.name, oi: S.me.oi, pos: S.me.pos, action: "off" } } });
  const el = document.getElementById("printOnExit");
  if (el && el.checked) printText("MyLog: " + S.me.fac + ":" + S.me.pos, logReport(true));
  if (S.mode === "TPCOPS") db.close();
  for (const t of sim.timers.values()) clearTimeout(t); sim.timers.clear(); if (sim.prop) { clearTimeout(sim.prop); sim.prop = null; }
  S.me = null; S.mode = null;
  showSignin();
}

/* ---------------- INFO (6.2.4) */
const INFO_PAGES = {
  "ntml://vatflow/welcome": `<h2>VATFLOW NTML</h2>
<p>A simulation of the FAA <b>National Traffic Management Log</b> (NTML 5.04) for VATSIM traffic management units, built from the NTML Reference Guide (R11).</p>
<ul><li><b>TPCOPS</b>: the shared log on the VATFLOW hub. Sign in with VATSIM on a whitelisted VATFLOW account; you can sign in at a facility in your ARTCCs (a TRACON or tower counts for its ARTCC). The ATCSCC position <b>DCC</b> is for global (national) users.</li>
<li><b>TPCTRN</b>: training, in this browser only. Simulated facilities accept, conference and approve (DCC) your restrictions, and propose restrictions on you now and then (Options &gt; Training).</li></ul>
<h3>vUSAlink EDST</h3>
<p>When a restriction is approved in TPCOPS (or goes straight to the Log, like a STOP on yourself), the KUSA hub sends it as a <b>GI message</b> to the EDST of every ARTCC involved (requesting, providing and the airports' centers): <code>NTML RSTN APVD: ...</code>. A cancelled restriction follows as <code>NTML RSTN CANCELLED: ...</code>. Controllers see them in the EDST GI list, and in CRC through vUSALink App and vUSALink-Lite.</p>
<h3>Quick start</h3>
<ol><li>RSTN tab: Requesting, Providing, Type, value, Start/End, Airport or Via, Causal Factor. Submit.</li>
<li>Pending tab: providers Accept (or Conf); the ATCSCC approves when the restriction needs approval; the requester Logs it once coordination is complete.</li>
<li>Log tab: double-click recalls an entry (Modify/Cancel); right-click for STOP, Passback, Cancel, Links.</li></ol>`,
  "ntml://vatflow/approval": `<h2>Restrictions that need ATCSCC approval (6.3.2.4)</h2>
<ul><li>Center to center (N90 counts as a center): MIT more than 10; MIT 10 or less, 0 or blank with an altitude or speed; MINIT under the same rules; TXT.</li>
<li>A blank or 0 value with a qualifier needs no approval.</li>
<li>STOP and TBM: whenever the requesting facility is not the providing facility, unless the provider enters it on itself. A STOP or TBM on your own facility goes straight into your Log.</li>
<li>Restrictions the ATCSCC enters are approved when entered.</li>
<li>Cancelling and modifying a restriction go through the same coordination as a new one.</li></ul>
<h3>Approval icons</h3><p>&#9670;! must act &middot; ? coordinating &middot; &#9742; conference &middot; &#10004; approved &middot; &#10008; disapproved &middot; WD withdrawn</p>`,
  "ntml://vatflow/formats": `<h2>Log text formats</h2><pre>ORD Arivl via WOODS 30 Mit JETS
1700-1900, WX:Thunderstorms,
ZDC:ZAU, RSTN: APVD 1912/DCC:99/PH

STOP: ZTL to ATL via WHITE
1608-2030, WX:Thunderstorms,
ZME:ZTL, STOP: APVD

ZTL A/D to ATL, +15/1610/30 ACFT, +30/1610/85 ACFT EQ:FAA
ATL VMC ARR:08L/09R/10 DEP:27L AAR(Strat/Dyn):126/126 ADR:120  (updated at 1613 by ZTL)
DEN in deicing at 1614
ZTL Entered SWAP J21 usable at 11 04 2008 1619 until 1900
P56A active NOV 04, 2008 1619 - UFA  ALTS 000-180</pre>`,
};
function panelInfo() {
  const p = { tab: "INFO", view: true };
  const addr = select(Object.keys(INFO_PAGES), "ntml://vatflow/welcome");
  addr.style.width = "320px";
  const view = h("div", { style: { flex: 1, background: "#fff", overflow: "auto", padding: "8px 14px", border: "2px solid", borderColor: "#808080 #fff #fff #808080", fontSize: "12px" } });
  addr.onchange = () => { view.innerHTML = INFO_PAGES[addr.value]; };
  p.el = h("div", { class: "pane" }, h("div", { class: "row" }, lab("Address:"), addr), view);
  p.render = () => { if (!view.innerHTML) addr.onchange(); };
  return p;
}

/* ================================================================ submit / recall */
const ACT = { Initiate: "initiate", Modify: "modify", Cancel: "cancel" };
async function submitPanel(p) {
  if (!S.connected) { errorBox("DB Disconnected. The entry was not sent."); return; }
  const type = p.hd.rt.value || "Initiate";
  // MRSTN and RWY submit one entry per included line.
  if ((p.tab === "MRSTN" || p.tab === "RWY") && type === "Initiate") {
    const c = p.collectAll();
    if (c.warn) { warnBox(c.warn); return; }
    if (c.errs.length) { errorBox(c.errs.join("\n")); return; }
    let n = 0, errs = [];
    for (const x of c.out) {
      const r = await db.apply({ type: "submit", entry: { kind: p.kind, act: "initiate", at: p.hd.entryAt(), f: x.f, send: p.ft.send, coord: p.ft.coord.checked, entryNo: p.ft.no.value, ...x.entry } });
      if (r.ok) n++; else errs.push(C.errorText(r.error));
    }
    if (errs.length) errorBox(errs.join("\n"));
    feedback(p.tab + "  INSERT data sent to database. (" + n + ")");
    if (n && p.hd.clr.checked) p.clear();
    return;
  }
  const c = p.collect();
  const errs = type === "Delete" || type === "Cancel" ? [] : C.validate(p.kind, c.f, c.h);
  if (errs.length) { errorBox(errs.join("\n")); return; }
  if (p.extraCheck && type !== "Delete" && !(await p.extraCheck(c))) return;
  const orig = p.recall && p.recall.id ? byId(p.recall.id) : null;
  let op;
  if (type === "Delete") {
    if (!orig) { errorBox("Recall an entry from the Log to delete it."); return; }
    if (!(await confirmBox("Question", "Delete this entry from your Log?\n\n" + C.entryText(orig)))) return;
    op = { type: "delete", ids: [orig.id] };
  } else if (type === "Edit") {
    if (!orig) { errorBox("Recall an entry from the Log to edit it."); return; }
    op = { type: "edit", id: orig.id, entry: { f: c.f, ...pick2(c.entry, ["startAt", "endAt", "ufa", "local", "message"]) } };
  } else {
    const entry = { kind: p.kind, act: ACT[type] || "initiate", at: p.hd.entryAt(), f: c.f, send: { ...p.ft.send }, coord: p.ft.coord.checked, entryNo: p.ft.no.value, ...c.entry };
    delete entry.send.emergency;
    if (orig && entry.act !== "initiate") entry.orig = orig.id;
    if (orig && p.kind === "RSTN" && entry.act === "cancel") Object.assign(entry, { f: orig.f, req: orig.req, prov: orig.prov, startAt: orig.startAt, endAt: orig.endAt });
    if (p.kind === "RSTN" && orig && orig.st === "coord" && entry.act !== "initiate" && S.me.fac !== "DCC") {
      if (!(await confirmBox("Question", C.rstnKey(orig, now()) + "\nA modified version of this restriction has been requested and is waiting approval.\n\nPress OK if you want to WITHDRAW that request and SUBMIT this one.", "OK", "Cancel"))) return;
    }
    if (p.kind === "RSTN" && entry.act === "modify" && !orig) {
      if (!(await confirmBox("Question", "No existing Restriction found to modify.\nDo you wish to submit this as a new Restriction?"))) return;
      entry.act = "initiate";
    }
    if (p.kind === "MISC" && entry.emergency) {
      const facs = C.EXT_FACS.filter((x) => x !== "DCC" && !/^FAC/.test(x));
      const ok = await new Promise((res) => {
        dialog("Emergency Broadcast Confirmation", h("div", null, h("b", { style: { color: "#c00" } }, "WARNING: NTML Emergency Broadcast"), h("div", null, "Message Text:"),
          h("div", { class: "preview", style: { whiteSpace: "pre-wrap" } }, c.f.remarks), h("div", null, "will be sent to: " + facs.join(" "))),
        { buttons: [{ label: "Confirm and Send", fn: () => res(true) }, { label: "Cancel and Return to Template", fn: () => res(false) }], onClose: () => res(false) });
      });
      if (!ok) return;
      entry.send.fac = facs;
    }
    op = { type: "submit", entry };
    if (p.recall && p.recall.dccOpen && orig) { op.decision = p.decision(); entry.orig = orig.id; entry.act = orig.act; }
  }
  const r = await db.apply(op);
  if (!r.ok) { errorBox(C.errorText(r.error)); return; }
  const verb = { Delete: "DELETE", Edit: "UPDATE", Cancel: "CANCEL", Modify: "MODIFY" }[type] || "INSERT";
  feedback(({ MISC: "FreeForm", RSTN: "RSTN" }[p.kind] || p.tab) + "  " + verb + " data sent to database.");
  if (p.ft.rem && p.ft.rem.value && r.id) setReminder(r.id, p.ft.rem.value);
  if (p.kind === "RSTN" && r.st === "direct") feedback("RSTN  " + verb + " data sent to database. (no coordination: logged)");
  if (p.hd.clr.checked) p.clear(); else { p.recall = null; p.hd.reset(); }
}
function pick2(o, keys) { const x = {}; keys.forEach((k) => { if (o[k] !== undefined) x[k] = o[k]; }); return x; }
function recall(e, type, extra = {}) {
  if (!e) return;
  const tab = KIND_TAB[e.kind];
  if (!tab || !panels[tab]) { feedback("This entry cannot be recalled."); return; }
  showTab(tab);
  const p = panels[tab];
  p.clear();
  p.load(e, type);
  p.recall = { id: e.id, ...extra };
  const t = type || (e.kind === "RSTN" ? "Modify" : e.kind === "ICE" ? "Initiate" : "Edit");
  p.hd.recall(t, e.at);
  if (e.kind === "ICE") p.hd.rt.els.forEach((r) => { if (r.value === "Edit") r.disabled = true; });
  if (p.applyType) p.applyType(t);
  if (e.send && p.ft) p.ft.send = e.send;
  if (extra.dccOpen) { p.tick && p.tick(); feedback("Open  make any changes, select Approve or Disapprove, and Submit."); }
}

/* ================================================================ reminders */
function setReminder(id, hhmm) {
  const t = C.parseHhmm(hhmm, now(), now() - MIN);
  if (!t) { errorBox("Reminder (Z) must be HHMM."); return; }
  const rem = load(LS.rem, {}); rem[id] = t; store(LS.rem, rem);
}
function reminderPrompt(e) {
  const t = txt("req", 4, { maxLength: 4 });
  dialog("Reminder", h("div", { class: "row" }, lab("Reminder (Z):", true), t), { buttons: [{ label: "Ok", fn: () => setReminder(e.id, t.value) }, { label: "Cancel" }] });
}
function checkReminders() {
  const rem = load(LS.rem, {});
  let ch = false;
  for (const [id, t] of Object.entries(rem)) {
    if (t > now()) continue;
    delete rem[id]; ch = true;
    const e = byId(id); if (!e) continue;
    const ta = h("textarea", { rows: 4, readOnly: true, style: { width: "380px" } }, C.entryText(e, { byId }));
    dialog("Reminder for the " + C.hhmm(t) + " " + (e.kind === "RSTN" ? "RSTN" : KIND_TAB[e.kind]), h("div", null, h("div", { class: "msg" }, h("div", { class: "bigico info" }, "i"), h("pre", null, "Action may be necessary for:")), ta), { buttons: [
      { label: "Ok" }, { label: "Snooze", fn: () => { const r = load(LS.rem, {}); r[id] = now() + 5 * MIN; store(LS.rem, r); } }, { label: "Go To Template", fn: () => recall(e) }] });
  }
  if (ch) store(LS.rem, rem);
}

/* ================================================================ menus */
function ctxMenu(ev, items) {
  closeMenus();
  const m = h("div", { class: "menu ctx", style: { left: ev.clientX + "px", top: ev.clientY + "px" } },
    items.map((it) => (it === "-" ? h("div", { class: "msep" }) : h("div", { class: "mi" + (it.dis ? " dis" : ""), onclick: (e) => { e.stopPropagation(); if (it.dis) return; closeMenus(); it.fn && it.fn(); } }, it.label))));
  m.dataset.ctx = "1";
  document.body.append(m);
  const r = m.getBoundingClientRect();
  if (r.bottom > innerHeight) m.style.top = Math.max(0, innerHeight - r.height - 4) + "px";
  if (r.right > innerWidth) m.style.left = Math.max(0, innerWidth - r.width - 4) + "px";
}
function closeMenus() {
  document.querySelectorAll(".menu.ctx").forEach((m) => m.remove());
  document.querySelectorAll(".mb.open").forEach((m) => m.classList.remove("open"));
}
document.addEventListener("click", (ev) => { if (!ev.target.closest(".mb") && !ev.target.closest(".menu.ctx")) closeMenus(); });

function menuDefs() {
  const dcc = S.me && S.me.fac === "DCC";
  const notSim = () => msgBox("Information", "info", "Not available in the VATFLOW NTML simulation.");
  return [
    ["Options", [
      { label: "Log Tabs", sub: [{ label: "Showing Current Only", chk: S.opt.current, fn: () => { S.opt.current = !S.opt.current; saveOpt(); renderPane(); } }, { label: "Configure Filters...", fn: filterDialog }] },
      { label: "Input Tabs...", fn: tabsDialog },
      { label: "Subscriptions...", fn: subsDialog },
      { label: "Configure LINKs...", fn: () => msgBox("Configure LINKs", "info", "Linked entries show \" - LNK: <facilities>\".\nSelect two or more entries in the Log (Ctrl+click), right-click, Links.") },
      { label: "Include Advisories", dis: !dcc, fn: notSim },
      { label: "Spell Check Config...", dis: true },
      { label: "Colors", sub: [{ label: "Default (Windows)", chk: true }] },
      { label: "Fonts", sub: [{ label: "Log font: Courier 12", chk: true }] },
      { label: "Training", sub: [{ label: "Simulated facilities propose restrictions", chk: S.opt.simPropose, dis: S.mode !== "TPCTRN", fn: () => { S.opt.simPropose = !S.opt.simPropose; saveOpt(); simSchedule(); } },
        { label: "Reset training database...", dis: S.mode !== "TPCTRN", fn: resetTraining }] },
      "-",
      { label: "Save", fn: () => { saveOpt(); feedback("Options saved."); } },
    ]],
    ["Edit", [{ label: "Print...", fn: () => window.print() }, { label: "Copy", fn: () => document.execCommand("copy") }, { label: "Cut", fn: () => document.execCommand("cut") }, { label: "Paste", fn: () => navigator.clipboard && navigator.clipboard.readText().then((t) => document.execCommand("insertText", false, t)).catch(() => {}) }]],
    ["View", [
      { label: "My Log", fn: () => viewWindow("MyLog: " + S.me.fac + ":" + S.me.pos + "     " + C.titleTime(now()), (e) => e.logged && e.logged[S.me.fac] && e.pos === S.me.pos) },
      { label: "My Facility Log", sub: [{ label: S.me ? S.me.fac : "", fn: () => showTab("Log") }] },
      { label: "Other Logs", sub: facsSeen().filter((f) => f !== S.me.fac).map((f) => ({ label: f, fn: () => viewWindow("Log: " + f + "     " + C.titleTime(now()), (e) => e.logged && e.logged[f]) })) },
      "-", { label: "Create View...", dis: true }, { label: "Edit View...", dis: true }, { label: "Delete View...", dis: true }, { label: "Activate/Deactivate View...", dis: true },
    ]],
    ["Tools", [{ label: "Spell Check", dis: true }, { label: "Reconstruct Log", fn: () => { changed(); feedback("Log reconstructed from the database."); } },
      { label: "Clear History Files...", fn: () => { store(LS.rem, {}); feedback("History files cleared."); } }, { label: "Force Close-of-Business...", dis: !dcc, fn: notSim }]],
    ["Information", [{ label: "Facility OI List", fn: () => listWindow("Facility OI List", ["FAC", "POS", "OI", "Name"], onlineRows().map((o) => [o.fac, o.pos, o.oi, o.name])) },
      { label: "Aliases", fn: () => listWindow("Aliases", ["Alias", "Facilities"], [["ALL", "All external facilities"], ["DCC", "ATCSCC (Command Center)"], ["NE", "ZBW ZNY ZOB ZDC"], ["SE", "ZTL ZJX ZMA ZME ZHU"], ["CEN", "ZAU ZID ZKC ZMP ZFW"], ["WEST", "ZLA ZOA ZSE ZLC ZDV ZAB"]]) },
      { label: "All-Airport Information...", fn: () => listWindow("All-Airport Information", ["Airport", "ARTCC"], Object.entries(E.FAC_ARTCC).filter(([k]) => /^[A-Z]{3}$/.test(k) && !/^[A-Z]\d/.test(k)).map(([k, v]) => [k, v])) },
      { label: "Logged On Users", fn: () => listWindow("Logged On Users", ["FAC", "POS", "OI", "HostName", "Login Time", "Combined Positions"], onlineRows().map((o) => [o.fac, o.pos, o.oi, o.host || "vatflow", o.at ? C.hhmm(o.at) : "", ""])) },
      { label: "View All Subscriptions", fn: () => listWindow("All Subscriptions", ["Subscription"], subsList().map((s) => [s.fac + " " + s.mode + ": " + s.types.join(" ")])) }]],
    ["Print", [{ label: "My Log...", fn: () => printText("MyLog", logReport(true)) }, { label: "My Fac Log...", fn: () => printText("Facility Log", logReport(false)) }, { label: "Other Logs...", dis: true }, { label: "Group Logs", sub: [{ label: "(none)", dis: true }] }]],
    ["Reports", [{ label: "Log Report...", fn: () => reportDialog("Log") }, { label: "Link Report...", fn: () => reportDialog("Link") }, { label: "Shift Summary Report...", fn: () => reportDialog("Shift Summary") },
      { label: "Exec Summary Report...", dis: true }, { label: "Summary Report...", fn: () => reportDialog("Summary") }, "-", { label: "Advanced Reports...", dis: true }]],
    ["Link", [{ label: "Link Selected Log Entries", dis: S.logSel.size < 2, fn: () => db.apply({ type: "link", ids: [...S.logSel] }).then((r) => feedback(r.ok ? "Entries linked." : C.errorText(r.error))) }]],
    ["Search", [{ label: "Search Current Log...", fn: () => { const v = prompt("Search Current Log for:", S.search); if (v == null) return; S.search = up(v); showTab("Log"); } },
      { label: "Clear Previous Search Results", fn: () => { S.search = ""; renderPane(); } }]],
    ["Help", [{ label: "Contents", fn: () => showTab("INFO") }, { label: "Quick Reference", dis: true }, { label: "System State Report", fn: () => msgBox("System State Report", "info", "Database: " + S.mode + (S.connected ? "" : " (DB Disconnected)") + "\nEntries: " + S.entries.length + "\nLogged on users: " + onlineRows().length + "\nVersion: " + VERSION) },
      { label: "Tech Support", fn: () => msgBox("Tech Support", "info", "VATFLOW NTML is part of VATFLOW (vatflow.io).\nReport problems to the VATFLOW team.") }, { label: "Feedback to Developer...", fn: () => msgBox("Feedback to Developer", "info", "Send feedback to the VATFLOW team.") },
      { label: "About", fn: () => msgBox("About NTML", "info", "National Traffic Management Log\nVersion " + VERSION + "\n\nVATFLOW simulation for VATSIM. Not affiliated with the FAA;\nnot for real-world air traffic control.") }], true],
  ];
}
function buildMenubar(bar) {
  bar.innerHTML = "";
  for (const [title, items, right] of menuDefs()) {
    const mb = h("div", { class: "mb" + (right ? " right" : "") }, title);
    const build = (list) => h("div", { class: "menu" }, list.map((it) => {
      if (it === "-") return h("div", { class: "msep" });
      const mi = h("div", { class: "mi" + (it.dis ? " dis" : "") + (it.sub ? " sub" : "") + (it.chk ? " chk" : "") }, it.label);
      if (it.sub) mi.append(build(it.sub));
      mi.onclick = (ev) => { ev.stopPropagation(); if (it.dis || it.sub) return; closeMenus(); it.fn && it.fn(); };
      return mi;
    }));
    mb.onclick = (ev) => {
      if (ev.target !== mb) return;
      const was = mb.classList.contains("open"), idx = [...bar.children].indexOf(mb);
      closeMenus();
      if (!was) { buildMenubar(bar); bar.children[idx].classList.add("open"); }   // rebuilt: items follow the current state
    };
    mb.onmouseenter = () => { if (bar.querySelector(".mb.open") && !mb.classList.contains("open")) { closeMenus(); mb.classList.add("open"); } };
    mb.append(build(items));
    bar.append(mb);
  }
}
function facsSeen() { const s = new Set(); S.entries.forEach((e) => s.add(e.fac)); onlineRows().forEach((o) => s.add(o.fac)); return [...s].sort(); }
function onlineRows() {
  if (S.mode === "TPCTRN") return [{ fac: S.me.fac, pos: S.me.pos, oi: S.me.oi, name: S.me.name, host: "localhost", at: S.me.at }].concat(
    ["DCC"].concat(NEIGHBORS[S.me.fac] || []).filter((f) => f !== S.me.fac).map((f) => ({ fac: f, pos: f === "DCC" ? "99" : "TMU01", oi: simCtx(f).oi, name: "Simulated " + f, host: "sim" })));
  return S.online;
}
function listWindow(title, cols, rows) {
  dialog(title, h("div", { class: "tblwrap", style: { maxHeight: "60vh" } }, h("table", { class: "tbl" }, h("tr", null, cols.map((c) => h("th", null, c))), rows.map((r) => h("tr", null, r.map((c) => h("td", null, c)))))), { buttons: [{ label: "Close" }] });
}
function viewWindow(title, filter) {
  const rows = S.entries.filter(filter).sort((a, b) => a.sub - b.sub);
  const list = h("div", { class: "log", style: { height: "60vh", width: "720px" } }, rows.map((e) => h("div", { class: "card" }, h("span", null, C.hhmm(e.at)), h("span", null, C.entryText(e, { byId })), h("span", { class: "oi" }, e.oi))));
  dialog(title, list, { buttons: [{ label: "Close" }] });
}
function tabsDialog() {
  const boxes = C.TABS.map((t) => h("input", { type: "checkbox", value: t, checked: S.opt.tabs.includes(t), disabled: t === "Log" || t === "Pending" }));
  dialog("Input Tabs", h("div", { class: "chkgrid", style: { "--cols": 4 } }, boxes.map((b) => h("label", null, b, " " + b.value))), { buttons: [
    { label: "Ok", fn: () => { S.opt.tabs = C.TABS.filter((t) => boxes.find((b) => b.value === t).checked); saveOpt(); renderTabs(); } }, { label: "Cancel" }] });
}
function subsDialog() {
  const ta = h("textarea", { rows: 10, style: { width: "460px", fontFamily: "var(--mono)" } }, S.opt.subs);
  dialog("Subscriptions", h("div", null, h("div", null, "Format: [FAC] NOTIFY|APPROVE: TYPES   (FAC = a facility or ALL)"), h("div", { class: "muted" }, "Types: " + C.SUB_TYPES.join(" ")),
    h("div", { class: "muted" }, "Always on: DCC NOTIFY: EDCT RSTN OTHER"), ta), { buttons: [{ label: "Ok", fn: () => { S.opt.subs = ta.value; saveOpt(); changed(); } }, { label: "Cancel" }] });
}
async function resetTraining() {
  if (!(await confirmBox("Question", "Delete every entry in the TPCTRN training database?"))) return;
  for (const t of sim.timers.values()) clearTimeout(t); sim.timers.clear();
  store(LS.trn, {}); db.startTrn(); changed();
}

/* ---------------- reports (8.x) */
function logReport(mine, day) {
  const fac = S.me.fac;
  const d = new Date(day || now());
  const rows = S.entries.filter((e) => e.logged && e.logged[fac] && !(e.deleted && e.deleted[fac]) && (!mine || e.pos === S.me.pos) && sameUtcDay(e.sub, d.getTime())).sort((a, b) => a.sub - b.sub);
  const out = ["LOG SUMMARY FOR " + C.dateNum(d.getTime()), "", "TIME  FAC/POS     ENTRY" + " ".repeat(58) + "OI", "-".repeat(90)];
  for (const e of rows) {
    const lines = C.entryLines(e, { byId });
    lines.forEach((l, i) => out.push((i ? "      " + " ".repeat(12) : C.hhmm(e.kind === "RSTN" ? e.sub : e.at) + "  " + (e.fac + "/" + e.pos).padEnd(12)) + l.padEnd(64) + (i ? "" : " " + e.oi)));
  }
  if (!rows.length) out.push("(no entries)");
  return out.join("\n");
}
function sameUtcDay(a, b) { return Math.floor(a / 864e5) === Math.floor(b / 864e5); }
function reportDialog(kind) {
  let day = now() - 864e5;
  const dateF = txt("ro", 12, { readOnly: true, value: C.dateField(day) });
  const fname = txt("req", 36, { value: "dayslog_" + S.me.fac + "_" + new Date(day).toISOString().slice(0, 10).replace(/-/g, "") + "_" + C.hhmm(now()) + ".txt" });
  const fac = txt("req", 16, { value: S.me.fac }), pos = txt("", 10);
  const mode = radios(nid("rp"), ["By Position", "Combined"], "Combined");
  dialog(kind + " Report", h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } },
    h("button", { onclick: () => dateDialog(day, (v) => { day = v; dateF.value = C.dateField(v); }) }, "Date"), dateF, lab("Filename:", true), fname, lab("FAC(/):", true), fac, lab("POS(/):"), pos, h("span"), mode.el),
  { buttons: [{ label: "Submit", fn: async () => {
    const text = kind === "Log" ? logReport(false, day) : kind === "Summary" ? summaryReport(day) : kind === "Shift Summary" ? shiftReport(day) : linkReport(day);
    if (await confirmBox("Question", "Report file: /etms/tmlog/reports/" + fname.value + " is ready. Would you like to view/print the report?")) printPreview(fname.value, text);
  } }, { label: "Clear", fn: () => { fac.value = S.me.fac; pos.value = ""; return true; } }, { label: "Cancel" }] });
}
function summaryReport(day) {
  const fac = S.me.fac;
  const out = ["SUMMARY REPORT FOR " + C.dateNum(day), "", "RESTRICTIONS"];
  S.entries.filter((e) => e.kind === "RSTN" && e.st === "apvd" && e.act !== "cancel" && sameUtcDay(e.startAt, day) && (fac === "DCC" || e.req === fac || e.prov.includes(fac) || !e.appr))
    .forEach((e) => { const f = e.f; out.push([f.apt || "", f.via || "", C.hhmm(e.startAt), C.hhmm(e.endAt), (f.value || "") + f.type, (f.ac || "ALL").padEnd(5), { A: "Arvls", D: "Depts", E: "EnRt" }[f.dir || C.defaultDir(f.type)] || "", f.cause || "", e.req + ":" + e.prov.join("/")].join(" ")); });
  return out.join("\n");
}
function shiftReport(day) {
  const out = ["SHIFT SUMMARY REPORT FOR " + C.dateNum(day), "", "ENTRY TIME | OPERATOR (POS) | TYPE SUMMARY | SHIFT REMARKS | OPERATOR IDENTIFIER"];
  S.entries.filter((e) => e.kind === "SUM" && e.fac === S.me.fac && sameUtcDay(e.at, day)).forEach((e) => out.push(C.hhmm(e.at) + " | " + e.name + " (" + e.pos + ") | SUM | " + (e.f.remarks || "").replace(/\n/g, " ") + " | " + e.oi));
  return out.join("\n");
}
function linkReport(day) {
  const out = ["LINK REPORT FOR " + C.dateNum(day), ""];
  S.entries.filter((e) => e.links && e.links.length && sameUtcDay(e.sub, day)).forEach((e) => out.push(C.hhmm(e.at) + "  " + C.entryLines(e, { byId })[0] + "  LINKS: " + e.links.map((id) => (byId(id) || {}).fac).join(",")));
  return out.join("\n");
}
function printPreview(title, text) {
  dialog(title, h("div", { class: "preview", style: { width: "760px", height: "60vh" } }, text), { buttons: [{ label: "Previous", disabled: true }, { label: "Next", disabled: true }, { label: "Close" }, { label: "Print", fn: () => { printText(title, text); return true; } }] });
}
function printText(title, text) {
  const w = window.open("", "_blank");
  if (!w) { copyText(text); feedback("Popup blocked: the text was copied to the clipboard."); return; }
  w.document.write("<title>" + esc(title) + "</title><pre style='font:12px Courier New,monospace'>" + esc(text) + "</pre>");
  w.document.close(); w.focus(); w.print();
}
function copyText(t) { if (navigator.clipboard) navigator.clipboard.writeText(t).then(() => feedback("Copied."), () => {}); }

/* ================================================================ main window */
const TAB_BUILD = { Misc: panelMisc, RSTN: panelRstn, MRSTN: panelMrstn, Delay: panelDelay, RWY: panelRwy, Sum: panelSum, EQ: panelEq, Log: panelLog, MyEntry: panelMyEntry,
  SISO: panelSiso, ICE: panelIce, SWAP: panelSwap, Count: panelCount, PIREP: panelPirep, MA: panelMa, Telcon: panelTelcon, INFO: panelInfo, SUA: panelSua, Pending: panelPending };
function getPanel(tab) {
  if (!panels[tab]) { panels[tab] = TAB_BUILD[tab](); if (panels[tab].clear && !panels[tab].view) panels[tab].clear(); }
  return panels[tab];
}
function showTab(tab) {
  S.tab = tab;
  for (const k of C.TABS) getPanel(k);
  paneHost.innerHTML = "";
  const p = getPanel(tab);
  paneHost.append(p.el);
  renderTabs(); renderPane();
}
function renderTabs() {
  if (!tabsEl) return;
  tabsEl.innerHTML = "";
  const [n, act] = C.pendingCounts(S.entries, S.me.fac, { subs: subsList(), now: now() });
  for (const t of S.opt.tabs) {
    tabsEl.append(h("div", { class: "vtab" + (t === S.tab ? " on" : "") + (t === "Log" ? " logtab" : "") + (t === "Pending" && act ? " flag" : ""), onclick: () => showTab(t) }, t));
  }
}
function renderPane() {
  const p = panels[S.tab];
  if (!p) return;
  if (p.render) p.render();
  if (p.tick) p.tick();
  if (p.hd) p.hd.tick();
}
function renderStatus() {
  if (!statusEls.db) return;
  const [n, act] = C.pendingCounts(S.entries, S.me.fac, { subs: subsList(), now: now() });
  statusEls.db.innerHTML = "";
  statusEls.db.append(h("span", { class: "dbico" + (S.connected ? "" : " off") }), S.connected ? S.mode : "DB Disconnected");
  statusEls.pend.textContent = "Pending: " + n + " / " + act;
  statusEls.fb.textContent = S.fb;
}
function renderTitle() { if (titleEl && S.me) titleEl.textContent = "NTML:  " + S.me.fac + "  " + S.me.pos + "     " + C.titleTime(now()); }
function renderAll() { renderTitle(); renderTabs(); renderPane(); renderStatus(); }

/** The entries changed: redraw the views, raise popups for emergency broadcasts, flag new Pending items. */
function changed() {
  if (!S.me) return;
  const rows = C.pendingRows(S.entries, S.me.fac, { subs: subsList(), now: now() });
  for (const r of rows) {
    if (r.e.emergency && !S.seenEmrg.has(r.id)) {
      S.seenEmrg.add(r.id);
      dialog("Emergency Broadcast Warning", h("div", null, h("div", { class: "preview", style: { whiteSpace: "pre-wrap", maxWidth: "520px" } }, C.hhmm(r.e.at) + " - UFA  " + (r.e.f.remarks || "") + "  Fwd by " + r.e.fac + "/" + r.e.pos + "/" + r.e.oi),
        h("div", { style: { color: "#c00", fontWeight: "bold" } }, "EMRG Message sent to Pending List")), { buttons: [{ label: "OK" }] });
    }
    if (!S.seenPend.has(r.id)) { S.seenPend.add(r.id); if (r.action && S.tab !== "Pending") feedback("Pending  new entry from " + r.fac + " needs action."); }
  }
  renderTabs(); renderStatus();
  const p = panels[S.tab];
  if (p && p.view && p.render) p.render();
}

function buildMain() {
  desk.innerHTML = "";
  titleEl = h("span", { class: "t" });
  const bar = h("div", { class: "menubar" });
  tabsEl = h("div", { class: "vtabs" });
  paneHost = h("div", { style: { flex: 1, display: "flex", minWidth: 0 } });
  statusEls = { db: h("div", { class: "cell db" }), pend: h("div", { class: "cell pend" }), fb: h("div", { class: "cell fb" }) };
  mainWin = h("div", { class: "win main" },
    h("div", { class: "tb" }, h("span", { class: "ico" }, "N"), titleEl, h("span", { class: "x" }, "_"), h("span", { class: "x" }, "\u25A1"), h("span", { class: "x red", onclick: () => signOff(true) }, "\u2715")),
    bar, h("div", { class: "body" }, tabsEl, paneHost), h("div", { class: "status" }, statusEls.db, statusEls.pend, statusEls.fb));
  desk.append(mainWin);
  buildMenubar(bar);
  for (const k in panels) delete panels[k];
  showTab(S.opt.tabs.includes(S.tab) ? S.tab : "Log");
  renderAll();
}

/* ================================================================ sign-in screen */
function showSignin(err) {
  desk.innerHTML = "";
  const me = load(LS.me, {});
  const session = getSession();
  const oi = txt("req", 2, { maxLength: 2, value: me.oi || "" });
  const name = txt("req", 22, { value: me.name || (session && session.name) || "" });
  const pos = txt("req", 6, { maxLength: 6, value: me.pos || "TMU01" });
  const fac = txt("req", 4, { maxLength: 3, value: me.fac || "" });
  const dbSel = select([["TPCOPS", "TPCOPS"], ["TPCTRN", "TPCTRN"]], me.db || (isSignedIn() ? "TPCOPS" : "TPCTRN"));
  const trainee = h("input", { type: "checkbox", checked: !!me.trainee });
  const time = txt("ro", 16, { readOnly: true });
  const note = h("div", { class: "simnote" });
  const showNote = () => {
    note.textContent = dbSel.value === "TPCOPS"
      ? (isSignedIn() ? "TPCOPS: the shared VATFLOW log. Signed in to VATFLOW as " + ((session && session.name) || "") + "." : "TPCOPS needs a VATFLOW sign-in (VATSIM) with full access. Use the VATFLOW menu to sign in, or pick TPCTRN for training.")
      : "TPCTRN: training in this browser, with simulated facilities.";
  };
  dbSel.onchange = showNote; showNote();
  const submit = h("button", { onclick: () => doSignin() }, "Submit");
  const win = h("div", { class: "win dlg", style: { width: "460px" } },
    h("div", { class: "tb" }, h("span", { class: "ico" }, "N"), h("span", { class: "t" }, "NTML Sign In")),
    h("div", { class: "in" },
      h("div", { class: "faa" }, h("div", { class: "seal" }, "FAA"), h("h1", null, "National Traffic Management Log"), h("h2", null, "Version " + VERSION), h("div", { class: "simnote" }, "VATFLOW simulation for VATSIM")),
      h("div", { class: "grid", style: { gridTemplateColumns: "auto 1fr" } },
        lab("Specialist ID:", true), h("span", { class: "row" }, oi, "/", name), lab("Position:", true), pos, lab("Facility:", true), h("span", { class: "row" }, fac, h("span", { class: "muted" }, "ZDC, PCT, N90 ... DCC = ATCSCC")),
        lab("Database:", true), dbSel, lab("Time:"), time, lab(""), h("label", null, trainee, " Trainee")),
      note, err ? h("div", { style: { color: "#c00" } }, err) : null,
      h("div", { class: "btns" }, submit, h("button", { disabled: true }, "Print Logs"), h("button", { onclick: () => { location.href = "command-center.html"; } }, "Exit"))));
  desk.append(h("div", { style: { position: "absolute", inset: 0 } }, win));
  const tick = () => { if (!document.body.contains(time)) return; time.value = C.titleTime(now()) + "Z"; setTimeout(tick, 1000); };
  tick();
  [oi, name, pos, fac].forEach((i) => i.addEventListener("keydown", (ev) => { if (ev.key === "Enter") doSignin(); }));
  async function doSignin() {
    const m = { oi: up(oi.value), name: name.value.trim(), pos: up(pos.value), fac: up(fac.value), db: dbSel.value, trainee: trainee.checked };
    const errs = [];
    if (!/^[A-Z0-9]{2}$/.test(m.oi)) errs.push("Specialist ID (2 character OI) is a required field.");
    if (!m.name) errs.push("Specialist name is a required field.");
    if (!/^[A-Z0-9]{1,6}$/.test(m.pos)) errs.push("Position is a required field.");
    if (!/^[A-Z0-9]{3}$/.test(m.fac)) errs.push("Facility is a required field (3 characters).");
    if (errs.length) { errorBox(errs.join("\n")); return; }
    store(LS.me, m);
    submit.disabled = true;
    if (m.db === "TPCTRN") {
      S.mode = "TPCTRN"; db.startTrn();
      enter(m);
      return;
    }
    S.mode = "TPCOPS";
    db.wantSignin = { fac: m.fac, pos: m.pos, oi: m.oi, name: m.name };
    db.connect((r) => {
      submit.disabled = false;
      if (!r.ok) {
        S.mode = null; db.close();
        const why = { not_signed_in: "Sign in to VATFLOW (VATSIM) first: TPCOPS needs a whitelisted VATFLOW account.", not_authorized: "You are not authorized for " + m.fac + ". TPCOPS lets you sign in at facilities in your ARTCCs; DCC needs national (global) access.",
          db_disconnected: "DB Disconnected: the VATFLOW hub did not answer.", bad_signin: "Check the Specialist ID, Position and Facility." }[r.error] || C.errorText(r.error);
        errorBox(why);
        return;
      }
      enter(m);
    });
  }
}
function enter(m) {
  S.me = { fac: m.fac, pos: m.pos, oi: m.oi, name: m.name, trainee: m.trainee, at: now() };
  S.seenPend = new Set(C.pendingRows(S.entries, m.fac, { subs: subsList(), now: now() }).map((r) => r.id));
  S.seenEmrg = new Set(S.entries.filter((e) => e.emergency).map((e) => e.id));
  S.fb = "";
  buildMain();
  db.apply({ type: "submit", entry: { kind: "SISO", f: { name: m.name, oi: m.oi, pos: m.pos, action: "on" } } }).then(() => feedback(S.mode + "  signed on " + m.fac + " " + m.pos + "."));
  simSchedule();
}

/* ================================================================ start */
export function startNtml(el) {
  desk = el;
  // Wait (briefly) for the VATFLOW sign-in, so the screen can say whether TPCOPS is available.
  Promise.race([initVatflowAuth().catch(() => {}), new Promise((r) => setTimeout(r, 2500))]).then(() => { if (!S.me) showSignin(); });
  setInterval(() => {
    if (!S.me) return;
    renderTitle();
    const p = panels[S.tab];
    if (p && p.hd) p.hd.tick();
    checkReminders();
  }, 1000);
  setInterval(() => { if (S.me && S.mode === "TPCTRN" && db.engine && db.engine.prune(now())) { db.persistTrn(); changed(); } }, 10 * MIN);
  setInterval(() => { if (S.me) changed(); }, 30000);   // Showing Current Only follows the clock
}
