/**
 * FSM (fsm.html) user interface kit: internal frames (the FSM's component windows, each with a
 * title "Component: ELEMENT dd/hhmm MODE", a menu bar and an optional toolbar), menu bars, popup
 * menus, modal dialogs (FSM Information / Question), tabs, and small table helpers. The look is
 * the Java Swing look of the TFMS FSM client on Windows (FSM User's Guide v13.0, Figures 2-2, 3-51).
 */

export const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function h(html) {
  const t = document.createElement("template");
  t.innerHTML = html.trim();
  return t.content.firstElementChild;
}

/** The 20 colours of the Bar Graph / Time Line colour palette (FSM Table 3-6, in order). */
export const PALETTE20 = ["#FF0000", "#0000FF", "#00FF00", "#00FFFF", "#FFFF00", "#FFC800", "#FF00FF", "#FFFFFF", "#FFAFAF", "#000080",
  "#800000", "#004000", "#663300", "#660066", "#CCFFFF", "#999933", "#666666", "#D2C8A0", "#00FF80", "#FF0066"];

/* ---------------------------------------------------------------- windows */

const wins = new Map();
let zTop = 10;
let desk = null;
const winListeners = new Set();
export function onWindowsChanged(fn) { winListeners.add(fn); }
const changed = () => { for (const fn of winListeners) try { fn(); } catch (e) { console.error(e); } };

export function setDesktop(el) { desk = el; }
export function windows() { return [...wins.values()]; }
export function getWindow(id) { return wins.get(id) || null; }

/**
 * Open (or focus) an internal frame.
 * o: {id, title, icon, w, h, x, y, menus: [{label, items}] | () => menus, toolbar: html | null,
 *     render(win), onClose(win), resizable (true), minW, minH, cls, modal}
 * Returns the window: {id, el, body, toolbar, setTitle, setMenus, render, close, focus, data}
 */
export function openWindow(o) {
  const had = wins.get(o.id);
  if (had) { had.focus(); if (had.el.classList.contains("min")) had.restore(); return had; }
  const n = wins.size;
  const W = Math.min(o.w || 600, (desk?.clientWidth || 1200) - 10);
  const H = Math.min(o.h || 420, (desk?.clientHeight || 800) - 10);
  const x = o.x ?? 20 + (n % 8) * 26, y = o.y ?? 10 + (n % 8) * 22;
  const el = h(`<div class="jif ${o.cls || ""}" style="left:${x}px;top:${y}px;width:${W}px;height:${H}px">
    <div class="jifTitle"><span class="jifIcon">${o.icon || "&#9992;"}</span><span class="jifText"></span>
      <span class="jifBtns"><button class="jb min" title="Minimize">_</button><button class="jb max" title="Maximize">&#9633;</button><button class="jb cls" title="Close">&#10005;</button></span></div>
    <div class="jifMenu"></div>
    <div class="jifTool"></div>
    <div class="jifBody"></div>
    ${o.resizable === false ? "" : '<div class="jifGrip"></div>'}
  </div>`);
  desk.appendChild(el);
  const win = {
    id: o.id, el, o, data: o.data || {},
    body: el.querySelector(".jifBody"), toolbar: el.querySelector(".jifTool"), menuEl: el.querySelector(".jifMenu"),
    setTitle(t) { this.title = t; el.querySelector(".jifText").textContent = t; changed(); },
    setMenus(m) { buildMenuBar(this.menuEl, m); this.menuEl.style.display = m && m.length ? "" : "none"; },
    setToolbar(html) { this.toolbar.innerHTML = html || ""; this.toolbar.style.display = html ? "" : "none"; },
    render() { try { o.render && o.render(this); } catch (e) { console.error(`${o.id} render:`, e); } },
    focus() { el.style.zIndex = ++zTop; for (const w of wins.values()) w.el.classList.toggle("active", w === this); changed(); },
    close() {
      if (!wins.has(o.id)) return;
      try { o.onClose && o.onClose(this); } catch (e) { console.error(e); }
      el.remove(); wins.delete(o.id); changed();
    },
    minimize() { el.classList.add("min"); changed(); },
    restore() { el.classList.remove("min"); this.focus(); this.render(); },
    toggleMax() {
      if (this.saved) { Object.assign(el.style, this.saved); this.saved = null; }
      else { this.saved = { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height }; Object.assign(el.style, { left: "0px", top: "0px", width: desk.clientWidth + "px", height: desk.clientHeight + "px" }); }
      this.render();
    },
  };
  wins.set(o.id, win);
  win.setTitle(o.title || "");
  win.setMenus(typeof o.menus === "function" ? o.menus(win) : o.menus || []);
  win.setToolbar(o.toolbar || "");
  el.addEventListener("mousedown", () => win.focus(), true);
  el.querySelector(".cls").onclick = () => win.close();
  el.querySelector(".min").onclick = () => win.minimize();
  el.querySelector(".max").onclick = () => win.toggleMax();
  el.querySelector(".jifTitle").ondblclick = (e) => { if (!e.target.closest(".jb")) win.toggleMax(); };
  drag(el.querySelector(".jifTitle"), (dx, dy, s) => {
    el.style.left = Math.max(-W + 60, s.l + dx) + "px";
    el.style.top = Math.max(0, s.t + dy) + "px";
  }, () => ({ l: el.offsetLeft, t: el.offsetTop }));
  const grip = el.querySelector(".jifGrip");
  if (grip) {
    let raf = 0;
    drag(grip, (dx, dy, s) => {
      el.style.width = Math.max(o.minW || 260, s.w + dx) + "px";
      el.style.height = Math.max(o.minH || 160, s.h + dy) + "px";
      cancelAnimationFrame(raf); raf = requestAnimationFrame(() => win.render());
    }, () => ({ w: el.offsetWidth, h: el.offsetHeight }));
  }
  win.focus();
  win.render();
  return win;
}

function drag(handle, move, start) {
  handle.addEventListener("mousedown", (e) => {
    if (e.button !== 0 || e.target.closest("button,input,select")) return;
    e.preventDefault();
    const s = start(), x0 = e.clientX, y0 = e.clientY;
    const mm = (ev) => move(ev.clientX - x0, ev.clientY - y0, s);
    const mu = () => { document.removeEventListener("mousemove", mm); document.removeEventListener("mouseup", mu); };
    document.addEventListener("mousemove", mm);
    document.addEventListener("mouseup", mu);
  });
}

/** Window menu helpers: cascade and tile the open frames. */
export function cascade() {
  let i = 0;
  for (const w of windows()) { if (w.el.classList.contains("min")) continue; Object.assign(w.el.style, { left: 10 + i * 24 + "px", top: 10 + i * 24 + "px" }); w.focus(); i++; }
}
export function tile() {
  const list = windows().filter((w) => !w.el.classList.contains("min"));
  if (!list.length) return;
  const cols = Math.ceil(Math.sqrt(list.length)), rows = Math.ceil(list.length / cols);
  const W = desk.clientWidth / cols, H = desk.clientHeight / rows;
  list.forEach((w, i) => {
    Object.assign(w.el.style, { left: (i % cols) * W + "px", top: Math.floor(i / cols) * H + "px", width: W - 2 + "px", height: H - 2 + "px" });
    w.render();
  });
}

/* ---------------------------------------------------------------- menus */

/**
 * menus: [{label, items: [item]}]. item: {label, act, chk (bool), radio (bool), off (bool), key, sub: [item]} | "-" separator.
 * Items can be a function returning the list (built when the menu opens).
 */
export function buildMenuBar(el, menus) {
  el.innerHTML = "";
  for (const m of menus || []) {
    const mb = h(`<div class="jmb">${mnemonic(m.label)}</div>`);
    mb.addEventListener("mousedown", (e) => {
      e.stopPropagation();
      if (mb.classList.contains("open")) { closeMenus(); return; }
      closeMenus();
      mb.classList.add("open");
      const r = mb.getBoundingClientRect();
      showMenu(r.left, r.bottom, typeof m.items === "function" ? m.items() : m.items, () => mb.classList.remove("open"));
    });
    mb.addEventListener("mouseenter", () => {
      if (document.querySelector(".jmb.open") && !mb.classList.contains("open")) mb.dispatchEvent(new MouseEvent("mousedown"));
    });
    el.appendChild(mb);
  }
}
const mnemonic = (label) => { const s = esc(label); return s.replace(/^([A-Za-z])/, "<u>$1</u>"); };

let menuStack = [];
export function closeMenus() {
  for (const m of menuStack) { m.el.remove(); m.onClose && m.onClose(); }
  menuStack = [];
  for (const mb of document.querySelectorAll(".jmb.open")) mb.classList.remove("open");
}
if (typeof document !== "undefined") {
  document.addEventListener("mousedown", (e) => { if (!e.target.closest(".jmenu")) closeMenus(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeMenus(); });
}

/** Show a popup menu at a page position (right-click menus, drop-down arrows). */
export function showMenu(x, y, items, onClose, level = 0) {
  menuStack.splice(level).forEach((m) => { m.el.remove(); m.onClose && m.onClose(); });
  const el = h(`<div class="jmenu"></div>`);
  for (const it of items || []) {
    if (it === "-" || it?.sep) { el.appendChild(h(`<div class="jsep"></div>`)); continue; }
    if (!it) continue;
    const row = h(`<div class="jmi${it.off ? " off" : ""}${it.sub ? " hasSub" : ""}${it.bold ? " bold" : ""}"><span class="jck">${it.chk ? (it.radio ? "&#9679;" : "&#10003;") : ""}</span><span class="jlb">${esc(it.label)}</span><span class="jky">${esc(it.key || "")}</span></div>`);
    if (it.title) row.title = it.title;
    row.addEventListener("mouseenter", () => {
      menuStack.splice(level + 1).forEach((m) => m.el.remove());
      if (it.sub && !it.off) {
        const r = row.getBoundingClientRect();
        showMenu(r.right - 2, r.top - 2, typeof it.sub === "function" ? it.sub() : it.sub, null, level + 1);
      }
    });
    row.addEventListener("mousedown", (e) => e.stopPropagation());
    row.addEventListener("click", (e) => {
      e.stopPropagation();
      if (it.off || it.sub) return;
      closeMenus();
      try { it.act && it.act(); } catch (err) { console.error(err); }
    });
    el.appendChild(row);
  }
  document.body.appendChild(el);
  const r = el.getBoundingClientRect();
  el.style.left = Math.max(0, Math.min(x, innerWidth - r.width - 2)) + "px";
  el.style.top = Math.max(0, Math.min(y, innerHeight - r.height - 2)) + "px";
  menuStack.push({ el, onClose });
  return el;
}

/* ---------------------------------------------------------------- dialogs */

/**
 * Modal dialog. o: {title, html, w, buttons: [{label, act(dlg) → false keeps it open, def, off}], onOpen(dlg)}
 * Returns {el, body, close}.
 */
export function dialog(o) {
  const back = h(`<div class="jmodal"><div class="jdlg" style="width:${o.w || 380}px">
    <div class="jifTitle"><span class="jifIcon">${o.icon || "&#9992;"}</span><span class="jifText">${esc(o.title || "")}</span><span class="jifBtns"><button class="jb cls">&#10005;</button></span></div>
    <div class="jdlgBody">${o.html || ""}</div>
    <div class="jdlgBtns"></div></div></div>`);
  document.body.appendChild(back);
  const dlg = { el: back, body: back.querySelector(".jdlgBody"), close: () => { back.remove(); document.removeEventListener("keydown", key); o.onClose && o.onClose(); } };
  const bb = back.querySelector(".jdlgBtns");
  for (const b of o.buttons || [{ label: "OK", def: true }]) {
    const btn = h(`<button class="jbtn${b.def ? " def" : ""}"${b.off ? " disabled" : ""}>${esc(b.label)}</button>`);
    btn.onclick = () => { const r = b.act ? b.act(dlg) : undefined; if (r !== false) dlg.close(); };
    bb.appendChild(btn);
  }
  back.querySelector(".cls").onclick = () => dlg.close();
  const key = (e) => {
    if (e.key === "Escape") dlg.close();
    if (e.key === "Enter" && !e.target.closest("textarea")) { const d = bb.querySelector(".def"); if (d && !d.disabled) { e.preventDefault(); d.click(); } }
  };
  document.addEventListener("keydown", key);
  drag(back.querySelector(".jifTitle"), (dx, dy, s) => { const d = back.querySelector(".jdlg"); d.style.transform = `translate(${s.x + dx}px, ${s.y + dy}px)`; }, () => {
    const m = /translate\((-?[\d.]+)px, (-?[\d.]+)px\)/.exec(back.querySelector(".jdlg").style.transform || "");
    return { x: m ? +m[1] : 0, y: m ? +m[2] : 0 };
  });
  o.onOpen && o.onOpen(dlg);
  const first = back.querySelector("input,select,textarea");
  if (first) first.focus();
  return dlg;
}

/** FSM Information / Warning / Error message box (Figure 2-6 style). */
export function infoBox(text, title = "FSM Information", kind = "info") {
  const icon = kind === "warn" ? "&#9888;" : kind === "error" ? "&#10006;" : "&#8505;";
  return new Promise((res) => dialog({ title, w: 420, html: `<div class="jmsg"><span class="jmsgIcon ${kind}">${icon}</span><div>${esc(text).replace(/\n/g, "<br>")}</div></div>`, buttons: [{ label: "OK", def: true }], onClose: res }));
}
/** Question box: resolves with the label of the button pressed (or null when closed). */
export function askBox(text, buttons = ["Yes", "No"], title = "FSM Question") {
  return new Promise((res) => {
    let ans = null;
    dialog({ title, w: 440, html: `<div class="jmsg"><span class="jmsgIcon q">?</span><div>${esc(text).replace(/\n/g, "<br>")}</div></div>`,
      buttons: buttons.map((b, i) => ({ label: b, def: i === 0, act: () => { ans = b; } })), onClose: () => res(ans) });
  });
}
/** One-line input box. Resolves with the text, or null. */
export function inputBox(label, value = "", title = "FSM Input") {
  return new Promise((res) => {
    let ans = null;
    dialog({ title, w: 360, html: `<label class="jrow">${esc(label)} <input class="jin" id="jinv" value="${esc(value)}" style="flex:1"></label>`,
      buttons: [{ label: "OK", def: true, act: (d) => { ans = d.body.querySelector("#jinv").value; } }, { label: "Cancel" }], onClose: () => res(ans) });
  });
}

/** Text window (advisory preview, reports): read-only monospace text with Close. */
export function textBox(title, text, w = 620) {
  return dialog({ title, w, html: `<textarea class="jtext" readonly spellcheck="false">${esc(text)}</textarea>`, buttons: [{ label: "Copy", act: (d) => { navigator.clipboard?.writeText(text); return false; } }, { label: "Close", def: true }] });
}

/* ---------------------------------------------------------------- tabs, tables, status line */

/** Tabs: [{id, label}] → html; the active tab has class "on". */
export function tabsHtml(tabs, active, cls = "") {
  return `<div class="jtabs ${cls}">${tabs.map((t) => `<div class="jtab${t.id === active ? " on" : ""}${t.off ? " off" : ""}" data-tab="${esc(t.id)}">${t.icon || ""}${esc(t.label)}</div>`).join("")}</div>`;
}

/**
 * Sortable table: cols [{id, label, w, align, fmt(row) → text, sort(row) → value, cls(row)}], rows, opts
 * {sort: {id, dir}, onSort(id), rowCls(row), rowAttr(row), sel}. Returns html.
 */
export function tableHtml(cols, rows, opts = {}) {
  const s = opts.sort || {};
  const head = cols.map((c) => `<th data-col="${esc(c.id)}" style="${c.w ? `width:${c.w}px;` : ""}" class="${s.id === c.id ? "sorted" : ""}">${esc(c.label)}${s.id === c.id ? (s.dir < 0 ? " &#9660;" : " &#9650;") : ""}</th>`).join("");
  const body = rows.map((r) => `<tr class="${opts.rowCls ? opts.rowCls(r) : ""}" ${opts.rowAttr ? opts.rowAttr(r) : ""}>${cols.map((c) => `<td class="${c.align === "r" ? "r" : ""} ${c.cls ? c.cls(r) : ""}">${c.html ? c.html(r) : esc(c.fmt ? c.fmt(r) : r[c.id])}</td>`).join("")}</tr>`).join("");
  return `<table class="jtable"><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}
/** Sort rows by a column (numbers, then text); dir 1 or -1. */
export function sortRows(cols, rows, sort) {
  const c = cols.find((x) => x.id === sort?.id);
  if (!c) return rows;
  const key = c.sort || c.fmt || ((r) => r[c.id]);
  return [...rows].sort((a, b) => {
    const x = key(a), y = key(b);
    if (x == null && y == null) return 0;
    if (x == null) return 1;
    if (y == null) return -1;
    return (typeof x === "number" && typeof y === "number" ? x - y : String(x).localeCompare(String(y))) * (sort.dir || 1);
  });
}

/** Download text as a file (File > Save). */
export function download(name, text, type = "text/plain") {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}
/** Print one element (File > Print): opens a print window with its HTML. */
export function printHtml(title, html) {
  const w = window.open("", "_blank", "width=900,height=700");
  if (!w) return;
  w.document.write(`<!DOCTYPE html><title>${esc(title)}</title><style>body{font:12px Arial}table{border-collapse:collapse}td,th{border:1px solid #999;padding:1px 4px;font:11px monospace}pre{font:12px monospace}</style><h3>${esc(title)}</h3>${html}`);
  w.document.close();
  w.focus();
  w.print();
}

/** Small toolbar icon buttons (16×16 glyphs in Metal buttons). */
export const ICON = {
  save: "&#128190;", print: "&#128424;", legend: "&#9638;", rate: "&#9776;", cnx: "&#10006;", filter: "&#9663;",
  refresh: "&#10227;", map: "&#127758;", find: "&#128269;", graph: "&#128202;", list: "&#9776;", up: "&#9650;", down: "&#9660;",
  go: "&#10148;", reset: "&#8634;", time: "&#128339;", info: "&#8505;",
};
export const toolBtn = (id, glyph, title, on = false, off = false) => `<button class="jtb${on ? " on" : ""}" data-tb="${esc(id)}" title="${esc(title)}"${off ? " disabled" : ""}>${glyph}</button>`;
